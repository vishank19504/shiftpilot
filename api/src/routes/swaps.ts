import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { assertCanManage, assertMember, requireAuth, requireRole, type SessionUser } from "../auth/session.js";
import { findOptions, isValidSequence, type Move } from "../domain/chains.js";
import { checkEligibility, withChanges } from "../domain/rules.js";
import { nextState, type SwapEvent } from "../domain/swapMachine.js";
import { addDays, describeShift, hasStarted, today, weekStartOf } from "../domain/time.js";
import { asyncRoute, badRequest, conflict, forbidden, notFound } from "../errors.js";
import type { AppContext } from "../services/context.js";
import { rulesContext, solverShift } from "../services/scheduling.js";
import type { Shift, SwapRequest, SwapStatus, User } from "../types.js";
import { managersOf } from "./schedules.js";

const Parse = z.object({ message: z.string().min(1).max(500) });
const Create = z.object({ shiftId: z.string(), message: z.string().max(500).optional(), note: z.string().max(300).optional() });
const ChainChoice = z.object({ optionIndex: z.number().int().min(0) });
const Deny = z.object({ reason: z.string().max(300).optional() });

async function namesById(ctx: AppContext, ids: (string | null)[]) {
  const users = await ctx.db.users.find({ _id: { $in: ids.filter((id): id is string => Boolean(id)) } });
  return new Map(users.map((user) => [user._id, user.name]));
}

async function loadWeekFor(ctx: AppContext, shift: Shift) {
  const schedule = (await ctx.db.schedules.findOne({ _id: shift.scheduleId }))!;
  const week = await ctx.db.shifts.find({ scheduleId: shift.scheduleId });
  const contextFor = await rulesContext(ctx, shift.locationId, schedule.weekStart);
  const workers = await ctx.db.users.find({ locationIds: shift.locationId });
  return { week, contextFor, workers };
}

async function transition(ctx: AppContext, swap: SwapRequest, event: SwapEvent, by: SessionUser, extra: Partial<SwapRequest> = {}, note?: string) {
  const status = nextState(swap.status, event);
  const now = new Date().toISOString();
  const history = { at: now, by: by.name, from: swap.status, to: status, note };
  const updated = await ctx.db.swaps.findOneAndUpdate(
    { _id: swap._id, status: swap.status },
    { $set: { ...extra, status, updatedAt: now }, $push: { history } },
  );
  if (!updated) throw conflict("This swap changed a moment ago. Refresh to see its latest status.");
  return updated;
}

export async function swapView(ctx: AppContext, swap: SwapRequest, viewer?: User) {
  const shift = await ctx.db.shifts.findOne({ _id: swap.shiftId });
  const participantIds = swap.steps.flatMap((step) => [step.fromUserId, step.toUserId]);
  const people = await namesById(ctx, [swap.requesterId, swap.takerId, ...participantIds]);
  const stepIds = swap.steps.map((step) => step.shiftId);
  const stepShifts = await ctx.db.shifts.find({ _id: { $in: stepIds } });
  const shiftsById = new Map(stepShifts.map((item) => [item._id, item]));
  const view = {
    ...swap,
    shift: shift ? { ...shift, description: describeShift(shift) } : null,
    requesterName: people.get(swap.requesterId) ?? "Unknown",
    takerName: swap.takerId ? people.get(swap.takerId) ?? "Unknown" : null,
    steps: swap.steps.map((step) => {
      const shift = shiftsById.get(step.shiftId);
      return {
        ...step,
        fromName: step.fromUserId ? people.get(step.fromUserId) ?? null : null,
        toName: people.get(step.toUserId) ?? "Unknown",
        shiftDescription: shift ? `${describeShift(shift)} (${shift.date})` : "",
      };
    }),
    eligibleForMe: null as null | { ok: boolean; reason: string | null },
  };
  if (viewer && shift && swap.status === "open" && viewer._id !== swap.requesterId) {
    const { week, contextFor } = await loadWeekFor(ctx, shift);
    const withoutShift = withChanges(week, [{ shiftId: shift._id, toUserId: null }]);
    const check = checkEligibility(shift, viewer, contextFor(viewer, withoutShift));
    view.eligibleForMe = { ok: check.ok, reason: check.ok ? null : check.reason };
  }
  return view;
}

export async function expireSwaps(ctx: AppContext) {
  const active = await ctx.db.swaps.find({ status: { $in: ["open", "pending_approval"] } });
  const system: SessionUser = { id: "system", name: "ShiftPilot", role: "admin", locationIds: [] };
  for (const swap of active) {
    const shift = await ctx.db.shifts.findOne({ _id: swap.shiftId });
    if (shift && hasStarted(shift)) {
      try {
        await transition(ctx, swap, "expire", system, {}, "The shift started before the swap was completed");
        await ctx.notify([swap.requesterId], "Swap expired", `Your swap for ${describeShift(shift)} expired because the shift started.`);
      } catch {
        // The swap may have changed since the expiry scan.
      }
    }
  }
}

export function swapRoutes(ctx: AppContext) {
  const router = Router();
  router.use(requireAuth);

  router.post("/swaps/parse", asyncRoute(async (req, res) => {
    const { message } = Parse.parse(req.body);
    const t = today();
    const weeks = [weekStartOf(t), addDays(weekStartOf(t), 7)];
    const schedules = await ctx.db.schedules.find({ locationId: { $in: req.user!.locationIds }, weekStart: { $in: weeks }, status: "published" });
    const mine = (await ctx.db.shifts.find({ scheduleId: { $in: schedules.map((s) => s._id) }, assignedUserId: req.user!.id }))
      .filter((s) => !hasStarted(s))
      .sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin)
      .slice(0, 14);
    const parsed = await ctx.ai.post<Record<string, unknown>>("/swaps/parse", { message, today: t, myShifts: mine.map(solverShift) });
    const matched = mine.find((s) => s._id === parsed.matchedShiftId);
    res.json({ ...parsed, shift: matched ? { ...matched, description: `${describeShift(matched)} (${matched.date})` } : null });
  }));

  router.post("/swaps", asyncRoute(async (req, res) => {
    const body = Create.parse(req.body);
    const shift = await ctx.db.shifts.findOne({ _id: body.shiftId });
    if (!shift) throw notFound("Shift not found");
    if (shift.assignedUserId !== req.user!.id) throw forbidden("You can only post your own shifts.");
    if (hasStarted(shift)) throw conflict("That shift has already started.");
    const schedule = await ctx.db.schedules.findOne({ _id: shift.scheduleId });
    if (schedule?.status !== "published") throw conflict("That week isn't published yet.");
    const active = await ctx.db.swaps.findOne({ shiftId: shift._id, status: { $in: ["open", "accepted", "pending_approval"] } });
    if (active) throw conflict("There's already an active swap for this shift.");

    const now = new Date().toISOString();
    const swap: SwapRequest = {
      _id: randomUUID(), locationId: shift.locationId, shiftId: shift._id, requesterId: req.user!.id, takerId: null,
      kind: "direct", steps: [], status: "open", rawMessage: body.message ?? null, note: body.note ?? null,
      history: [{ at: now, by: req.user!.name, from: null, to: "open", note: body.message }], createdAt: now, updatedAt: now,
    };
    await ctx.db.swaps.insertOne(swap);

    const { week, contextFor, workers } = await loadWeekFor(ctx, shift);
    const options = findOptions({ shift, requesterId: req.user!.id, workers, week, contextFor });
    const directTakers = options.filter((o) => o.kind === "direct").map((o) => o.moves[0].toUserId);
    await ctx.notify(directTakers, "Shift up for grabs", `${req.user!.name} is giving away ${describeShift(shift)} on ${shift.date}. You're eligible.`);
    await ctx.audit(req.user!, "swap.create", "swap", swap._id, `${req.user!.name} posted ${describeShift(shift)} (${shift.date})`);
    ctx.realtime.toLocation(shift.locationId, "swap:updated", { swapId: swap._id });
    res.status(201).json(await swapView(ctx, swap));
  }));

  router.get("/swaps", asyncRoute(async (req, res) => {
    const scope = String(req.query.scope ?? "mine");
    const me = (await ctx.db.users.findOne({ _id: req.user!.id }))!;
    let rows: SwapRequest[];
    if (scope === "mine") {
      const all = await ctx.db.swaps.find({ locationId: { $in: me.locationIds } }, { sort: { createdAt: -1 } });
      rows = all.filter((s) => s.requesterId === me._id || s.takerId === me._id || s.steps.some((st) => st.toUserId === me._id));
    } else if (scope === "available") {
      rows = (await ctx.db.swaps.find({ locationId: { $in: me.locationIds }, status: "open" }, { sort: { createdAt: -1 } }))
        .filter((s) => s.requesterId !== me._id);
    } else if (scope === "manage") {
      const locationId = String(req.query.locationId ?? "");
      assertCanManage(req.user, locationId);
      rows = await ctx.db.swaps.find({ locationId }, { sort: { createdAt: -1 }, limit: 50 });
    } else {
      throw badRequest("scope must be mine, available or manage");
    }
    res.json(await Promise.all(rows.map((s) => swapView(ctx, s, me))));
  }));

  router.get("/swaps/:id/options", asyncRoute(async (req, res) => {
    const swap = await ctx.db.swaps.findOne({ _id: req.params.id });
    if (!swap) throw notFound("Swap not found");
    if (swap.requesterId !== req.user!.id) assertCanManage(req.user, swap.locationId);
    const shift = (await ctx.db.shifts.findOne({ _id: swap.shiftId }))!;
    const { week, contextFor, workers } = await loadWeekFor(ctx, shift);
    const options = findOptions({ shift, requesterId: swap.requesterId, workers, week, contextFor });
    const people = new Map(workers.map((w) => [w._id, w.name]));
    const shifts = new Map(week.map((s) => [s._id, s]));
    res.json(options.map((o, index) => ({
      index,
      kind: o.kind,
      shape: o.shape ?? null,
      people: new Set(o.moves.flatMap((m) => [m.fromUserId, m.toUserId])).size,
      moves: o.moves.map((move) => {
        const shift = shifts.get(move.shiftId)!;
        return {
          ...move,
          fromName: move.fromUserId ? people.get(move.fromUserId) : null,
          toName: people.get(move.toUserId),
          shiftDescription: `${describeShift(shift)} (${shift.date})`,
        };
      }),
    })));
  }));

  router.post("/swaps/:id/accept", asyncRoute(async (req, res) => {
    const swap = await ctx.db.swaps.findOne({ _id: req.params.id });
    if (!swap) throw notFound("Swap not found");
    assertMember(req.user, swap.locationId);
    if (swap.requesterId === req.user!.id) throw badRequest("You can't accept your own swap.");
    if (swap.status !== "open") throw conflict("Someone else already took this shift.");
    const shift = (await ctx.db.shifts.findOne({ _id: swap.shiftId }))!;
    if (hasStarted(shift)) throw conflict("This shift has already started.");
    const me = (await ctx.db.users.findOne({ _id: req.user!.id }))!;
    const { week, contextFor } = await loadWeekFor(ctx, shift);
    const withoutShift = withChanges(week, [{ shiftId: shift._id, toUserId: null }]);
    const check = checkEligibility(shift, me, contextFor(me, withoutShift));
    if (!check.ok) throw conflict(`You can't take this shift: ${check.reason}.`, check);

    const step = { shiftId: shift._id, fromUserId: swap.requesterId, toUserId: me._id };
    const accepted = await transition(ctx, swap, "accept", req.user!, { takerId: me._id, steps: [step], kind: "direct" }, `Accepted by ${me.name}`);
    const pending = await transition(ctx, accepted, "submit", req.user!, {}, "Sent to the manager for approval");
    await ctx.notify([swap.requesterId], "Your shift was accepted", `${me.name} will take ${describeShift(shift)} once a manager approves.`);
    await ctx.notify(await managersOf(ctx, swap.locationId), "Swap needs approval", `${me.name} accepted ${describeShift(shift)} (${shift.date}).`);
    await ctx.audit(req.user!, "swap.accept", "swap", swap._id, `${me.name} accepted ${describeShift(shift)}`);
    ctx.realtime.toLocation(swap.locationId, "swap:updated", { swapId: swap._id });
    res.json(await swapView(ctx, pending));
  }));

  router.post("/swaps/:id/propose-chain", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { optionIndex } = ChainChoice.parse(req.body);
    const swap = await ctx.db.swaps.findOne({ _id: req.params.id });
    if (!swap) throw notFound("Swap not found");
    assertCanManage(req.user, swap.locationId);
    const shift = (await ctx.db.shifts.findOne({ _id: swap.shiftId }))!;
    const { week, contextFor, workers } = await loadWeekFor(ctx, shift);
    const option = findOptions({ shift, requesterId: swap.requesterId, workers, week, contextFor })[optionIndex];
    if (!option) throw badRequest("That option is no longer available.");
    const updated = await transition(ctx, swap, "propose_chain", req.user!, {
      steps: option.moves, kind: option.kind, takerId: option.moves.find((m) => m.shiftId === shift._id)!.toUserId,
    }, `${req.user!.name} chose a ${option.kind === "chain" ? "trade chain" : "direct cover"}`);
    const involved = option.moves.flatMap((m) => [m.toUserId, m.fromUserId ?? ""]).filter(Boolean);
    await ctx.notify(involved, "Shift trade proposed", `Your manager proposed a shift trade involving ${describeShift(shift)}.`);
    ctx.realtime.toLocation(swap.locationId, "swap:updated", { swapId: swap._id });
    res.json(await swapView(ctx, updated));
  }));

  router.post("/swaps/:id/approve", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const swap = await ctx.db.swaps.findOne({ _id: req.params.id });
    if (!swap) throw notFound("Swap not found");
    assertCanManage(req.user, swap.locationId);
    if (swap.status !== "pending_approval") throw conflict("Only swaps waiting for approval can be approved.");
    const shift = (await ctx.db.shifts.findOne({ _id: swap.shiftId }))!;
    const { week, contextFor, workers } = await loadWeekFor(ctx, shift);

    for (const step of swap.steps) {
      const current = week.find((s) => s._id === step.shiftId);
      if (!current || current.assignedUserId !== step.fromUserId) {
        throw conflict("The schedule changed since this swap was requested. Deny it and ask for a new one.");
      }
      if (hasStarted(current)) throw conflict(`${describeShift(current)} (${current.date}) has already started, so this swap can't be applied.`);
    }
    if (!isValidSequence(swap.steps as Move[], workers, week, contextFor)) {
      throw conflict("This swap would now break a scheduling rule (hours, overlap or availability).");
    }
    // Claim the swap before changing shifts to prevent concurrent approvals or cancellations.
    const approved = await ctx.db.transaction(async () => {
      const claimed = await transition(ctx, swap, "approve", req.user!, {}, `Approved by ${req.user!.name}`);
      try {
        await applySteps(ctx, swap.steps as Move[]);
      } catch (err) {
        await ctx.db.swaps.updateOne(
          { _id: swap._id, status: "approved" },
          { $set: { status: "pending_approval", history: swap.history, updatedAt: swap.updatedAt } },
        );
        throw err;
      }
      return claimed;
    });

    const involved = [...new Set(swap.steps.flatMap((s) => [s.fromUserId, s.toUserId]).filter((x): x is string => Boolean(x)))];
    await ctx.notify(involved, "Swap approved", `${describeShift(shift)} (${shift.date}) is updated on your schedule.`);
    await ctx.audit(req.user!, "swap.approve", "swap", swap._id, `Approved swap for ${describeShift(shift)} (${swap.steps.length} move(s))`);
    ctx.realtime.toLocation(swap.locationId, "schedule:updated", { scheduleId: shift.scheduleId });
    ctx.realtime.toLocation(swap.locationId, "swap:updated", { swapId: swap._id });
    res.json(await swapView(ctx, approved));
  }));

  router.post("/swaps/:id/deny", requireRole("manager", "admin"), asyncRoute(async (req, res) => {
    const { reason } = Deny.parse(req.body ?? {});
    const swap = await ctx.db.swaps.findOne({ _id: req.params.id });
    if (!swap) throw notFound("Swap not found");
    assertCanManage(req.user, swap.locationId);
    const denied = await transition(ctx, swap, "deny", req.user!, {}, reason ?? `Denied by ${req.user!.name}`);
    const involved = [swap.requesterId, ...swap.steps.map((s) => s.toUserId)];
    await ctx.notify(involved, "Swap denied", reason ?? "Your manager denied the swap. The original schedule stands.");
    await ctx.audit(req.user!, "swap.deny", "swap", swap._id, `Denied swap${reason ? `: ${reason}` : ""}`);
    ctx.realtime.toLocation(swap.locationId, "swap:updated", { swapId: swap._id });
    res.json(await swapView(ctx, denied));
  }));

  router.post("/swaps/:id/cancel", asyncRoute(async (req, res) => {
    const swap = await ctx.db.swaps.findOne({ _id: req.params.id });
    if (!swap) throw notFound("Swap not found");
    if (swap.requesterId !== req.user!.id) throw forbidden("Only the person who posted a swap can cancel it.");
    const cancelled = await transition(ctx, swap, "cancel", req.user!, {}, "Cancelled by the requester");
    await ctx.audit(req.user!, "swap.cancel", "swap", swap._id, `${req.user!.name} cancelled a swap`);
    ctx.realtime.toLocation(swap.locationId, "swap:updated", { swapId: swap._id });
    res.json(await swapView(ctx, cancelled));
  }));

  return router;
}

// Restore earlier moves if a later move fails on a standalone database.
export async function applySteps(ctx: AppContext, moves: Move[]) {
  const applied: Move[] = [];
  for (const move of moves) {
    const updated = await ctx.db.shifts.findOneAndUpdate(
      { _id: move.shiftId, assignedUserId: move.fromUserId },
      { $set: { assignedUserId: move.toUserId }, $inc: { version: 1 } },
    );
    if (!updated) {
      for (const undo of applied.reverse()) {
        await ctx.db.shifts.updateOne(
          { _id: undo.shiftId, assignedUserId: undo.toUserId },
          { $set: { assignedUserId: undo.fromUserId }, $inc: { version: 1 } },
        );
      }
      throw conflict("The schedule changed while applying this swap. Nothing was changed.");
    }
    applied.push(move);
  }
}

export type { SwapStatus };
