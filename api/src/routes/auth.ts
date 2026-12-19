import { randomUUID } from "node:crypto";
import { Router } from "express";
import { MongoServerError } from "mongodb";
import { z } from "zod";
import {
  assertCanManage,
  checkPassword,
  clearFailures,
  COOKIE,
  hashPassword,
  recordFailure,
  tooManyFailures,
  publicUser,
  requireAuth,
  requireRole,
  setSessionCookie,
  signSession,
  type SessionUser,
} from "../auth/session.js";
import { asyncRoute, badRequest, conflict, HttpError, notFound } from "../errors.js";
import type { AppContext } from "../services/context.js";

const Login = z.object({ email: z.string().email(), password: z.string().min(1) });
const NewUser = z.object({
  name: z.string().min(1).max(80),
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(["admin", "manager", "worker"]),
  certifications: z.array(z.string()).default([]),
  maxWeeklyMinutes: z.number().int().min(60).max(40 * 60).default(1200),
  locationIds: z.array(z.string()).default([]),
});
const NewWorker = NewUser.pick({ name: true, email: true, password: true }).extend({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email(),
}).strict();
const UserPatch = z.object({
  certifications: z.array(z.string()).optional(),
  maxWeeklyMinutes: z.number().int().min(60).max(40 * 60).optional(),
});

export function authRoutes(ctx: AppContext) {
  const router = Router();
  const creatingEmails = new Set<string>();

  async function createUser(actor: SessionUser, input: z.output<typeof NewUser>) {
    const { password, ...details } = input;
    const email = details.email.toLowerCase();
    const duplicateEmail = () => conflict("That email is already in use.");
    if (creatingEmails.has(email)) throw duplicateEmail();
    creatingEmails.add(email);
    try {
      if (await ctx.db.users.findOne({ email })) throw duplicateEmail();
      const user = {
        ...details,
        _id: randomUUID(),
        email,
        passwordHash: await hashPassword(password),
        createdAt: new Date().toISOString(),
      };
      await ctx.db.transaction(async () => {
        await ctx.db.users.insertOne(user);
        await ctx.audit(actor, "user.create", "user", user._id, `Created ${user.role} ${user.name}`);
      });
      return publicUser(user);
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000) throw duplicateEmail();
      throw err;
    } finally {
      creatingEmails.delete(email);
    }
  }

  router.post("/auth/login", asyncRoute(async (req, res) => {
    const { email, password } = Login.parse(req.body);
    const key = `${req.ip}:${email.toLowerCase()}`;
    if (tooManyFailures(key)) throw new HttpError(429, "Too many failed sign-ins. Try again in a minute.");
    const user = await ctx.db.users.findOne({ email: email.toLowerCase() });
    if (!user || !(await checkPassword(password, user.passwordHash))) {
      recordFailure(key);
      throw new HttpError(401, "Email or password is incorrect.");
    }
    clearFailures(key);
    setSessionCookie(res, signSession(user));
    res.json({ user: publicUser(user) });
  }));

  router.post("/auth/logout", (_req, res) => {
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  router.get("/me", requireAuth, asyncRoute(async (req, res) => {
    const user = await ctx.db.users.findOne({ _id: req.user!.id });
    if (!user) throw notFound("User not found");
    const unread = await ctx.db.notifications.count({ userId: user._id, read: false });
    const locations = await ctx.db.locations.find({ _id: { $in: user.locationIds } });
    res.json({ user: publicUser(user), unreadNotifications: unread, locations });
  }));

  router.get("/notifications", requireAuth, asyncRoute(async (req, res) => {
    res.json(await ctx.db.notifications.find({ userId: req.user!.id }, { sort: { createdAt: -1 }, limit: 30 }));
  }));

  router.post("/notifications/read", requireAuth, asyncRoute(async (req, res) => {
    await ctx.db.notifications.updateMany({ userId: req.user!.id, read: false }, { $set: { read: true } });
    res.json({ ok: true });
  }));

  router.post("/users", requireAuth, requireRole("admin"), asyncRoute(async (req, res) => {
    const body = NewUser.parse(req.body);
    const user = await createUser(req.user!, body);
    res.status(201).json(user);
  }));

  router.post("/locations/:locationId/workers", requireAuth, requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { locationId } = req.params;
    assertCanManage(req.user, locationId);
    const details = NewWorker.parse(req.body);
    const location = await ctx.db.locations.findOne({ _id: locationId });
    if (!location) throw notFound("Location not found.");
    const body = NewUser.parse({ ...details, role: "worker", locationIds: [locationId] });
    const user = await createUser(req.user!, body);
    res.status(201).json(user);
  }));

  router.get("/users", requireAuth, requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const locationId = String(req.query.locationId ?? req.user!.locationIds[0] ?? "");
    const users = await ctx.db.users.find({ locationIds: locationId }, { sort: { name: 1 } });
    res.json(users.map(publicUser));
  }));

  router.patch("/users/:id", requireAuth, requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const patch = UserPatch.parse(req.body);
    const target = await ctx.db.users.findOne({ _id: req.params.id });
    if (!target) throw notFound("User not found");
    if (req.user!.role !== "admin" && !target.locationIds.some((l) => req.user!.locationIds.includes(l))) {
      throw badRequest("That person isn't on your team.");
    }
    const updated = await ctx.db.users.findOneAndUpdate({ _id: target._id }, { $set: patch });
    await ctx.audit(req.user!, "user.update", "user", target._id, `Updated ${target.name}`, publicUser(target), publicUser(updated!));
    res.json(publicUser(updated!));
  }));

  router.get("/locations", requireAuth, asyncRoute(async (req, res) => {
    const filter = req.user!.role === "admin" ? {} : { _id: { $in: req.user!.locationIds } };
    res.json(await ctx.db.locations.find(filter));
  }));

  return router;
}
