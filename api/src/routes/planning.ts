import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { assertCanManage, assertMember, requireAuth, requireRole } from "../auth/session.js";
import { asyncRoute, badRequest, notFound } from "../errors.js";
import { isMonday } from "../domain/time.js";
import type { AppContext } from "../services/context.js";
import { weekFromQuery } from "../services/scheduling.js";
import type { Availability } from "../types.js";

const Slot = z
  .object({ day: z.number().int().min(0).max(6), startMin: z.number().int().min(0).max(1440), endMin: z.number().int().min(0).max(1440) })
  .refine((slot) => slot.endMin > slot.startMin, "A time slot must end after it starts");

const AvailabilityBody = z.object({
  weekStart: z.string().refine(isMonday, "weekStart must be a Monday (YYYY-MM-DD)"),
  slots: z.array(Slot).max(50),
  preferred: z.array(Slot).max(50).default([]),
});

const TemplateBody = z.object({
  locationId: z.string(),
  label: z.string().min(1).max(40),
  days: z.array(z.number().int().min(0).max(6)).min(1),
  startMin: z.number().int().min(0).max(1440),
  endMin: z.number().int().min(0).max(1440),
  staffNeeded: z.number().int().min(1).max(10),
  requiredCert: z.string().nullable().default(null),
  tags: z.array(z.string()).default([]),
}).refine((template) => template.endMin > template.startMin, "A shift must end after it starts");

export function planningRoutes(ctx: AppContext) {
  const router = Router();
  router.use(requireAuth);

  router.get("/availability/me", asyncRoute(async (req, res) => {
    const weekStart = weekFromQuery(req.query.week);
    const userId = req.user!.id;
    const availability = await ctx.db.availability.findOne({ _id: `${userId}:${weekStart}` });
    res.json(availability ?? { userId, weekStart, slots: [], preferred: [] });
  }));

  router.put("/availability/me", asyncRoute(async (req, res) => {
    const body = AvailabilityBody.parse(req.body);
    const user = req.user!;
    const id = `${user.id}:${body.weekStart}`;
    const doc = { _id: id, userId: user.id, ...body, updatedAt: new Date().toISOString() };
    const existing = await ctx.db.availability.findOne({ _id: id });
    if (existing) await ctx.db.availability.updateOne({ _id: id }, { $set: doc });
    else await ctx.db.availability.insertOne(doc);
    await ctx.audit(user, "availability.update", "availability", id, `${user.name} updated availability for ${body.weekStart}`);
    res.json(doc);
  }));

  router.get("/availability", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const weekStart = weekFromQuery(req.query.week);
    const locationId = String(req.query.locationId ?? "");
    assertCanManage(req.user, locationId);
    const team = await ctx.db.users.find({ locationIds: locationId, role: "worker" });
    const userIds = team.map((user) => user._id);
    const availability = await ctx.db.availability.find({ userId: { $in: userIds }, weekStart });
    const byUser = new Map<string, Availability>();
    for (const entry of availability) {
      if (!byUser.has(entry.userId)) byUser.set(entry.userId, entry);
    }
    res.json(team.map((user) => ({
      userId: user._id,
      name: user.name,
      ...(byUser.get(user._id) ?? { slots: [], preferred: [] }),
    })));
  }));

  router.get("/templates", asyncRoute(async (req, res) => {
    const locationId = String(req.query.locationId ?? "");
    assertMember(req.user, locationId);
    res.json(await ctx.db.templates.find({ locationId }, { sort: { startMin: 1 } }));
  }));

  router.post("/templates", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const body = TemplateBody.parse(req.body);
    assertCanManage(req.user, body.locationId);
    const doc = { _id: randomUUID(), ...body };
    await ctx.db.templates.insertOne(doc);
    await ctx.audit(req.user!, "template.create", "template", doc._id, `Added template ${doc.label}`);
    res.status(201).json(doc);
  }));

  router.put("/templates/:id", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const body = TemplateBody.parse(req.body);
    const existing = await ctx.db.templates.findOne({ _id: req.params.id });
    if (!existing) throw notFound("Template not found");
    assertCanManage(req.user, existing.locationId);
    if (body.locationId !== existing.locationId) throw badRequest("A template can't be moved to another location.");
    const updated = await ctx.db.templates.findOneAndUpdate({ _id: existing._id }, { $set: { ...body, staffByDay: {} } });
    await ctx.audit(req.user!, "template.update", "template", existing._id, `Edited template ${body.label}`, existing, updated);
    res.json(updated);
  }));

  router.delete("/templates/:id", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const existing = await ctx.db.templates.findOne({ _id: req.params.id });
    if (!existing) throw notFound("Template not found");
    assertCanManage(req.user, existing.locationId);
    await ctx.db.templates.deleteMany({ _id: existing._id });
    await ctx.audit(req.user!, "template.delete", "template", existing._id, `Removed template ${existing.label}`, existing);
    res.json({ ok: true });
  }));

  return router;
}
