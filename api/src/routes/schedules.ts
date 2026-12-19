import { Router } from "express";
import { z } from "zod";
import { assertCanManage, assertMember, requireAuth, requireRole } from "../auth/session.js";
import { checkEligibility, minutesByUser, shiftMinutes, withChanges } from "../domain/rules.js";
import { describeShift, hasStarted, isMonday } from "../domain/time.js";
import { asyncRoute, badRequest, conflict, notFound } from "../errors.js";
import type { AppContext } from "../services/context.js";
import { generateSchedule, publishSchedule, rulesContext, shiftView } from "../services/scheduling.js";
import type { Shift } from "../types.js";

const Generate = z.object({ locationId: z.string(), weekStart: z.string().refine(isMonday, "weekStart must be a Monday") });
const Reassign = z.object({ assignedUserId: z.string().nullable(), version: z.number().int() });

export async function managersOf(ctx: AppContext, locationId: string): Promise<string[]> {
  const managers = await ctx.db.users.find({ locationIds: locationId, role: "manager" });
  return managers.map((m) => m._id);
}

export async function weekView(ctx: AppContext, locationId: string, weekStart: string) {
  const schedule = await ctx.db.schedules.findOne({ locationId, weekStart });
  const team = await ctx.db.users.find({ locationIds: locationId, role: "worker" }, { sort: { name: 1 } });
  const names = new Map(team.map((u) => [u._id, u.name]));
  const shifts = schedule ? await ctx.db.shifts.find({ scheduleId: schedule._id }) : [];
  shifts.sort((a, b) => a.day - b.day || a.startMin - b.startMin || a.seat - b.seat);
  const minutes = minutesByUser(shifts);
  const loads = team.map((u) => minutes.get(u._id) ?? 0);
  const filled = shifts.filter((s) => s.assignedUserId).length;
  return {
    schedule,
    shifts: shifts.map((s) => shiftView(s, names, schedule?.unfilledReasons)),
    team: team.map((u) => ({
      id: u._id,
      name: u.name,
      certifications: u.certifications,
      minutes: minutes.get(u._id) ?? 0,
      maxWeeklyMinutes: u.maxWeeklyMinutes,
    })),
    coverage: { filled, total: shifts.length },
    hoursSpreadMinutes: loads.length ? Math.max(...loads) - Math.min(...loads) : 0,
  };
}

async function publishedScheduleIds(ctx: AppContext, locationIds: string[], weekStart: string) {
  const schedules = await ctx.db.schedules.find({ locationId: { $in: locationIds }, weekStart, status: "published" });
  return schedules.map((s) => s._id);
}

export function scheduleRoutes(ctx: AppContext) {
  const router = Router();
  router.use(requireAuth);

  router.get("/schedules", asyncRoute(async (req, res) => {
    const locationId = String(req.query.locationId ?? "");
    const weekStart = String(req.query.week ?? "");
    if (!isMonday(weekStart)) throw badRequest("Pass ?week=YYYY-MM-DD (a Monday).");
    assertMember(req.user, locationId);
    const view = await weekView(ctx, locationId, weekStart);
    if (req.user!.role === "worker" && view.schedule?.status !== "published") {
      return res.json({ ...view, schedule: null, shifts: [], coverage: { filled: 0, total: 0 } });
    }
    res.json(view);
  }));

  router.post("/schedules/generate", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { locationId, weekStart } = Generate.parse(req.body);
    assertCanManage(req.user, locationId);
    await generateSchedule(ctx, req.user!, locationId, weekStart);
    res.json(await weekView(ctx, locationId, weekStart));
  }));

  router.post("/schedules/:id/publish", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const schedule = await ctx.db.schedules.findOne({ _id: req.params.id });
    if (!schedule) throw notFound("Schedule not found");
    assertCanManage(req.user, schedule.locationId);
    await publishSchedule(ctx, req.user!, schedule._id);
    res.json(await weekView(ctx, schedule.locationId, schedule.weekStart));
  }));

  router.patch("/shifts/:id", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { assignedUserId, version } = Reassign.parse(req.body);
    const shift = await ctx.db.shifts.findOne({ _id: req.params.id });
    if (!shift) throw notFound("Shift not found");
    assertCanManage(req.user, shift.locationId);
    const schedule = (await ctx.db.schedules.findOne({ _id: shift.scheduleId }))!;
    if (assignedUserId) {
      const worker = await ctx.db.users.findOne({ _id: assignedUserId, locationIds: shift.locationId });
      if (!worker) throw badRequest("That person isn't on this team.");
      const week = await ctx.db.shifts.find({ scheduleId: shift.scheduleId });
      const contextFor = await rulesContext(ctx, shift.locationId, schedule.weekStart);
      const check = checkEligibility(shift, worker, contextFor(worker, withChanges(week, [{ shiftId: shift._id, toUserId: null }])));
      if (!check.ok) throw conflict(`${worker.name} can't take this shift: ${check.reason}.`, check);
    }
    const updated = await ctx.db.shifts.findOneAndUpdate(
      { _id: shift._id, version },
      { $set: { assignedUserId }, $inc: { version: 1 } },
    );
    if (!updated) throw conflict("Someone else changed this shift a moment ago. Refresh and try again.");
    const stale = await ctx.db.swaps.find({ shiftId: shift._id, status: { $in: ["open", "accepted", "pending_approval"] } });
    for (const swap of stale) {
      const now = new Date().toISOString();
      const closed = await ctx.db.swaps.findOneAndUpdate({ _id: swap._id, status: swap.status }, {
        $set: { status: "cancelled", updatedAt: now },
        $push: { history: { at: now, by: req.user!.name, from: swap.status, to: "cancelled", note: "The manager reassigned this shift" } },
      });
      if (closed) await ctx.notify([swap.requesterId], "Swap closed", `Your manager reassigned ${describeShift(shift)}, so your swap request was closed.`);
    }
    if (stale.length) ctx.realtime.toLocation(shift.locationId, "swap:updated", {});
    const nameOf = async (id: string | null) => (id ? (await ctx.db.users.findOne({ _id: id }))?.name ?? "someone" : "unfilled");
    await ctx.audit(req.user!, "shift.reassign", "shift", shift._id,
      `${describeShift(shift)} (${shift.date}): ${await nameOf(shift.assignedUserId)} → ${await nameOf(assignedUserId)}`, shift, updated);
    if (schedule.status === "published") {
      const affected = [shift.assignedUserId, assignedUserId].filter((x): x is string => Boolean(x));
      await ctx.notify(affected, "Your schedule changed", `${describeShift(shift)} on ${shift.date} was reassigned by your manager.`);
    }
    ctx.realtime.toLocation(shift.locationId, "schedule:updated", { scheduleId: shift.scheduleId });
    res.json(await weekView(ctx, shift.locationId, schedule.weekStart));
  }));

  router.get("/shifts/:id/candidates", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const shift = await ctx.db.shifts.findOne({ _id: req.params.id });
    if (!shift) throw notFound("Shift not found");
    assertCanManage(req.user, shift.locationId);
    const schedule = (await ctx.db.schedules.findOne({ _id: shift.scheduleId }))!;
    const week = await ctx.db.shifts.find({ scheduleId: shift.scheduleId });
    const freed = withChanges(week, [{ shiftId: shift._id, toUserId: null }]);
    const contextFor = await rulesContext(ctx, shift.locationId, schedule.weekStart);
    const team = await ctx.db.users.find({ locationIds: shift.locationId, role: "worker" }, { sort: { name: 1 } });
    const minutes = minutesByUser(freed);
    const rows = team.map((u) => {
      const check = checkEligibility(shift, u, contextFor(u, freed));
      return { id: u._id, name: u.name, minutes: minutes.get(u._id) ?? 0, maxWeeklyMinutes: u.maxWeeklyMinutes,
        current: u._id === shift.assignedUserId, eligible: check.ok, reason: check.ok ? null : check.reason };
    });
    rows.sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.minutes - b.minutes);
    res.json({ shift: { ...shift, description: describeShift(shift) }, candidates: rows });
  }));

  router.get("/me/shifts", asyncRoute(async (req, res) => {
    const weekStart = String(req.query.week ?? "");
    if (!isMonday(weekStart)) throw badRequest("Pass ?week=YYYY-MM-DD (a Monday).");
    const scheduleIds = await publishedScheduleIds(ctx, req.user!.locationIds, weekStart);
    const mine = await ctx.db.shifts.find({ scheduleId: { $in: scheduleIds }, assignedUserId: req.user!.id });
    mine.sort((a, b) => a.day - b.day || a.startMin - b.startMin);
    const me = await ctx.db.users.findOne({ _id: req.user!.id });
    res.json({
      shifts: mine.map((s) => ({ ...s, description: describeShift(s), started: hasStarted(s) })),
      minutes: mine.reduce((sum, s) => sum + shiftMinutes(s), 0),
      maxWeeklyMinutes: me?.maxWeeklyMinutes ?? 0,
    });
  }));

  router.get("/me/open-shifts", asyncRoute(async (req, res) => {
    const weekStart = String(req.query.week ?? "");
    if (!isMonday(weekStart)) throw badRequest("Pass ?week=YYYY-MM-DD (a Monday).");
    const me = (await ctx.db.users.findOne({ _id: req.user!.id }))!;
    const out = [];
    for (const locationId of me.locationIds) {
      const schedule = await ctx.db.schedules.findOne({ locationId, weekStart, status: "published" });
      if (!schedule) continue;
      const week = await ctx.db.shifts.find({ scheduleId: schedule._id });
      const contextFor = await rulesContext(ctx, locationId, weekStart);
      for (const shift of week.filter((s) => !s.assignedUserId && !hasStarted(s))) {
        const check = checkEligibility(shift, me, contextFor(me, week));
        out.push({ ...shift, description: describeShift(shift), eligible: check.ok, reason: check.ok ? null : check.reason });
      }
    }
    res.json(out);
  }));

  router.post("/shifts/:id/claim", asyncRoute(async (req, res) => {
    const shift = await ctx.db.shifts.findOne({ _id: req.params.id });
    if (!shift) throw notFound("Shift not found");
    assertMember(req.user, shift.locationId);
    const schedule = (await ctx.db.schedules.findOne({ _id: shift.scheduleId }))!;
    if (schedule.status !== "published") throw conflict("This week isn't published yet.");
    if (hasStarted(shift)) throw conflict("This shift has already started.");
    const me = (await ctx.db.users.findOne({ _id: req.user!.id }))!;
    const week = await ctx.db.shifts.find({ scheduleId: shift.scheduleId });
    const contextFor = await rulesContext(ctx, shift.locationId, schedule.weekStart);
    const check = checkEligibility(shift, me, contextFor(me, week));
    if (!check.ok) throw conflict(`You can't take this shift: ${check.reason}.`, check);
    const claimed = await ctx.db.shifts.findOneAndUpdate(
      { _id: shift._id, assignedUserId: null },
      { $set: { assignedUserId: me._id }, $inc: { version: 1 } },
    );
    if (!claimed) throw conflict("Someone else just picked up this shift.");
    await ctx.audit(req.user!, "shift.claim", "shift", shift._id, `${me.name} picked up ${describeShift(shift)}`, shift, claimed);
    await ctx.notify(await managersOf(ctx, shift.locationId), "Open shift picked up", `${me.name} picked up ${describeShift(shift)} on ${shift.date}.`);
    ctx.realtime.toLocation(shift.locationId, "schedule:updated", { scheduleId: shift.scheduleId });
    res.json(claimed);
  }));

  router.get("/dashboard", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const locationId = String(req.query.locationId ?? "");
    const weekStart = String(req.query.week ?? "");
    if (!isMonday(weekStart)) throw badRequest("Pass ?week=YYYY-MM-DD (a Monday).");
    assertCanManage(req.user, locationId);
    const view = await weekView(ctx, locationId, weekStart);
    const pendingSwaps = await ctx.db.swaps.count({ locationId, status: "pending_approval" });
    const openSwaps = await ctx.db.swaps.count({ locationId, status: "open" });
    const recent = await ctx.db.audit.find({ locationIds: locationId }, { sort: { at: -1 }, limit: 6 });
    const byDay = Array.from({ length: 7 }, (_, day) => {
      const today = view.shifts.filter((s: Shift) => s.day === day);
      return { day, total: today.length, filled: today.filter((s) => s.assignedUserId).length };
    });
    res.json({ ...view, pendingSwaps, openSwaps, recentActivity: recent, coverageByDay: byDay });
  }));

  return router;
}
