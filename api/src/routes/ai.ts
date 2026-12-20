import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { assertCanManage, assertMember, requireAuth, requireRole } from "../auth/session.js";
import { checkEligibility, withChanges } from "../domain/rules.js";
import { describeShift, hasStarted, isMonday, today } from "../domain/time.js";
import { asyncRoute, badRequest, conflict, notFound } from "../errors.js";
import type { AppContext } from "../services/context.js";
import { availabilityFor, nearbyShifts, neighborShiftsFor, rulesContext, solverShift, solverWorker } from "../services/scheduling.js";
import type { AgentRun, CopilotChange, RuleSpec } from "../types.js";
import { applySteps } from "./swaps.js";

const RuleText = z.object({ locationId: z.string(), text: z.string().min(3).max(300) });
const RuleConfirm = RuleText.extend({ spec: z.record(z.unknown()).and(z.object({ type: z.string() })), readback: z.string() });
const CopilotBody = z.object({ locationId: z.string(), weekStart: z.string().refine(isMonday), message: z.string().min(3).max(500) });
const ForecastApply = z.object({
  locationId: z.string(),
  changes: z.array(z.object({ templateId: z.string(), day: z.number().int().min(0).max(6), staff: z.number().int().min(1).max(10) })).max(100),
});
const Question = z.object({ question: z.string().min(3).max(300) });
const Handbook = z.object({ markdown: z.string().min(20).max(200_000) });

export function aiRoutes(ctx: AppContext) {
  const router = Router();
  router.use(requireAuth);

  router.post("/rules/parse", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { locationId, text } = RuleText.parse(req.body);
    assertCanManage(req.user, locationId);
    const team = await ctx.db.users.find({ locationIds: locationId, role: "worker" });
    const roster = team.map((worker) => ({ id: worker._id, name: worker.name }));
    res.json(await ctx.ai.post("/rules/parse", { text, roster }));
  }));

  router.post("/rules", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const body = RuleConfirm.parse(req.body);
    assertCanManage(req.user, body.locationId);
    // Re-parse server-side so a client can't save a spec the parser didn't produce.
    const team = await ctx.db.users.find({ locationIds: body.locationId, role: "worker" });
    const roster = team.map((worker) => ({ id: worker._id, name: worker.name }));
    const check = await ctx.ai.post<{ status: string; spec: RuleSpec | null }>(
      "/rules/parse",
      { text: body.text, roster },
    );
    if (check.status !== "parsed" || JSON.stringify(check.spec) !== JSON.stringify(body.spec)) {
      throw conflict("That rule no longer parses the same way. Preview it again before saving.");
    }
    const rule = {
      _id: randomUUID(),
      locationId: body.locationId,
      text: body.text,
      spec: body.spec as RuleSpec,
      readback: body.readback,
      status: "confirmed" as const,
      createdBy: req.user!.id,
      createdAt: new Date().toISOString(),
    };
    await ctx.db.rules.insertOne(rule);
    await ctx.audit(req.user!, "rule.create", "rule", rule._id, `Added rule: ${rule.readback}`);
    res.status(201).json(rule);
  }));

  router.get("/rules", asyncRoute(async (req, res) => {
    const locationId = String(req.query.locationId ?? "");
    assertMember(req.user, locationId);
    res.json(await ctx.db.rules.find({ locationId }, { sort: { createdAt: 1 } }));
  }));

  router.delete("/rules/:id", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const rule = await ctx.db.rules.findOne({ _id: req.params.id });
    if (!rule) throw notFound("Rule not found");
    assertCanManage(req.user, rule.locationId);
    await ctx.db.rules.deleteMany({ _id: rule._id });
    await ctx.audit(req.user!, "rule.delete", "rule", rule._id, `Removed rule: ${rule.readback}`, rule);
    res.json({ ok: true });
  }));

  router.post("/copilot", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { locationId, weekStart, message } = CopilotBody.parse(req.body);
    assertCanManage(req.user, locationId);
    const schedule = await ctx.db.schedules.findOne({ locationId, weekStart });
    if (!schedule) throw conflict("Generate this week's schedule before asking the copilot to change it.");
    const shifts = await ctx.db.shifts.find({ scheduleId: schedule._id });
    const team = await ctx.db.users.find({ locationIds: locationId, role: "worker" });
    const availability = await availabilityFor(ctx, team.map((u) => u._id), weekStart);
    const rules = await ctx.db.rules.find({ locationId });

    const reply = await ctx.ai.post<Pick<AgentRun, "reply" | "changes" | "steps" | "mode">>("/copilot", {
      message,
      today: today(),
      workers: team.map((user) => solverWorker(user, availability.get(user._id))),
      shifts: shifts.map(solverShift),
      rules: rules.map((rule) => rule.spec),
      lockedShiftIds: shifts.filter((s) => hasStarted(s)).map((s) => s._id),
      neighborShifts: neighborShiftsFor(await nearbyShifts(ctx, locationId, weekStart), weekStart),
    });
    const run: AgentRun = {
      _id: randomUUID(), userId: req.user!.id, locationId, weekStart, message, reply: reply.reply,
      changes: reply.changes, steps: reply.steps, mode: reply.mode, status: "proposed", applied: [],
      createdAt: new Date().toISOString(),
    };
    await ctx.db.agentRuns.insertOne(run);
    res.json(run);
  }));

  router.get("/copilot/runs", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    res.json(await ctx.db.agentRuns.find({ userId: req.user!.id }, { sort: { createdAt: -1 }, limit: 10 }));
  }));

  router.post("/copilot/:id/approve", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const run = await ctx.db.agentRuns.findOne({ _id: req.params.id, status: "proposed" });
    if (!run) throw notFound("No pending proposal with that id");
    assertCanManage(req.user, run.locationId);
    if (!run.changes.length) throw badRequest("This proposal has no changes to apply.");
    const schedule = (await ctx.db.schedules.findOne({ locationId: run.locationId, weekStart: run.weekStart }))!;
    let week = await ctx.db.shifts.find({ scheduleId: schedule._id });
    const contextFor = await rulesContext(ctx, run.locationId, run.weekStart);
    const team = await ctx.db.users.find({ locationIds: run.locationId });
    const workers = new Map(team.map((worker) => [worker._id, worker]));

    for (const change of run.changes as CopilotChange[]) {
      const shift = week.find((s) => s._id === change.shiftId);
      const worker = workers.get(change.toUserId);
      if (shift && hasStarted(shift)) throw conflict(`${change.shiftLabel} has already started, so it can't be reassigned.`);
      if (!shift || !worker || shift.assignedUserId !== change.fromUserId) {
        throw conflict(`The schedule changed since the proposal (${change.shiftLabel}). Ask the copilot again.`);
      }
      const freed = withChanges(week, [{ shiftId: shift._id, toUserId: null }]);
      const check = checkEligibility(shift, worker, contextFor(worker, freed));
      if (!check.ok) throw conflict(`${worker.name} can't take ${change.shiftLabel}: ${check.reason}.`);
      week = withChanges(week, [{ shiftId: shift._id, toUserId: worker._id }]);
    }
    // Claim the proposal first so it can't be applied twice, then apply it.
    await ctx.db.transaction(async () => {
      const claimed = await ctx.db.agentRuns.findOneAndUpdate(
        { _id: run._id, status: "proposed" },
        { $set: { status: "approved", applied: run.changes.map((c) => c.shiftId) } },
      );
      if (!claimed) throw conflict("This proposal was already handled.");
      try {
        await applySteps(ctx, run.changes);
      } catch (err) {
        await ctx.db.agentRuns.updateOne({ _id: run._id, status: "approved" }, { $set: { status: "proposed", applied: [] } });
        throw err;
      }
    });
    await ctx.audit(req.user!, "copilot.approve", "agentRun", run._id, `Applied ${run.changes.length} copilot change(s): "${run.message}"`);
    if (schedule.status === "published") {
      const affected = run.changes.flatMap((c) => [c.fromUserId, c.toUserId]).filter((x): x is string => Boolean(x));
      await ctx.notify(affected, "Your schedule changed", `Your manager updated shifts for the week of ${run.weekStart}.`);
    }
    ctx.realtime.toLocation(run.locationId, "schedule:updated", { scheduleId: schedule._id });
    res.json({ ok: true, applied: run.changes.length });
  }));

  router.post("/copilot/:id/reject", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const ok = await ctx.db.agentRuns.updateOne({ _id: req.params.id, userId: req.user!.id, status: "proposed" }, { $set: { status: "rejected" } });
    if (!ok) throw notFound("No pending proposal with that id");
    res.json({ ok: true });
  }));

  router.get("/forecasts", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const locationId = String(req.query.locationId ?? "");
    assertCanManage(req.user, locationId);
    const nextWeekType = String(req.query.weekType ?? "normal");
    if (!["normal", "midterms", "finals", "break"].includes(nextWeekType)) throw badRequest("Unknown week type");
    const templates = await ctx.db.templates.find({ locationId });
    res.json(await ctx.ai.post("/forecast", {
      locationId, nextWeekType,
      templates: templates.map((t) => ({ id: t._id, label: t.label, days: t.days, startMin: t.startMin, endMin: t.endMin, staffNeeded: t.staffNeeded, staffByDay: t.staffByDay ?? {} })),
    }));
  }));

  router.post("/forecasts/apply", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { locationId, changes } = ForecastApply.parse(req.body);
    assertCanManage(req.user, locationId);
    for (const change of changes) {
      const template = await ctx.db.templates.findOne({ _id: change.templateId, locationId });
      if (!template) throw badRequest("Unknown template in forecast changes");
      const staffByDay = { ...(template.staffByDay ?? {}), [String(change.day)]: change.staff };
      await ctx.db.templates.updateOne({ _id: template._id }, { $set: { staffByDay } });
    }
    await ctx.audit(req.user!, "forecast.apply", "location", locationId, `Applied ${changes.length} staffing suggestion(s) from the forecast`);
    res.json({ ok: true });
  }));

  router.post("/policy/ask", asyncRoute(async (req, res) => {
    res.json(await ctx.ai.post("/policy/ask", Question.parse(req.body)));
  }));

  router.get("/policy/sections", asyncRoute(async (_req, res) => {
    res.json(await ctx.ai.get("/policy/sections"));
  }));

  router.put("/policy/document", requireRole("admin"), asyncRoute(async (req, res) => {
    const sections = await ctx.ai.post("/policy/document", Handbook.parse(req.body));
    await ctx.audit(req.user!, "policy.update", "handbook", "handbook", "Uploaded a new employee handbook");
    res.json(sections);
  }));

  router.get("/ai/traces", requireRole("manager", "admin"), asyncRoute(async (_req, res) => {
    res.json(await ctx.ai.get("/traces?limit=40"));
  }));

  router.get("/audit", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 100), 300);
    const locationId = String(req.query.locationId ?? req.user!.locationIds[0] ?? "");
    assertCanManage(req.user, locationId);
    res.json(await ctx.db.audit.find({ locationIds: locationId }, { sort: { at: -1 }, limit }));
  }));

  router.get("/shifts/:id/describe", asyncRoute(async (req, res) => {
    const shift = await ctx.db.shifts.findOne({ _id: req.params.id });
    if (!shift) throw notFound("Shift not found");
    assertMember(req.user, shift.locationId);
    res.json({ description: describeShift(shift), date: shift.date });
  }));

  return router;
}
