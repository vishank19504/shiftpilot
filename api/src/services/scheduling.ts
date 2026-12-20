import { randomUUID } from "node:crypto";
import type { SessionUser } from "../auth/session.js";
import { dayNumber, type Context } from "../domain/rules.js";
import { addDays, describeShift, isMonday } from "../domain/time.js";
import { badRequest, conflict, notFound } from "../errors.js";
import type { Availability, Schedule, Shift, ShiftTemplate, User } from "../types.js";
import type { AppContext } from "./context.js";

interface SolveResult {
  assignments: { shiftId: string; userId: string }[];
  unfilled: { shiftId: string; reason: string }[];
  stats: Schedule["solverStats"] & { minutesByWorker: Record<string, number> };
}

export function weekFromQuery(value: unknown): string {
  const week = String(value ?? "");
  if (!isMonday(week)) throw badRequest("Pass ?week=YYYY-MM-DD (a Monday).");
  return week;
}

export async function teamFor(ctx: AppContext, locationId: string): Promise<User[]> {
  return ctx.db.users.find({ locationIds: locationId, role: "worker" }, { sort: { name: 1 } });
}

export async function availabilityFor(ctx: AppContext, userIds: string[], weekStart: string) {
  const rows = await ctx.db.availability.find({ userId: { $in: userIds }, weekStart });
  return new Map(rows.map((r) => [r.userId, r]));
}

export async function nearbyShifts(ctx: AppContext, locationId: string, weekStart: string): Promise<Shift[]> {
  const schedules = await ctx.db.schedules.find({ locationId, weekStart: { $in: [addDays(weekStart, -7), addDays(weekStart, 7)] } });
  if (!schedules.length) return [];
  const shifts = await ctx.db.shifts.find({ scheduleId: { $in: schedules.map((s) => s._id) } });
  return shifts.filter((s) => s.assignedUserId);
}

export async function rulesContext(ctx: AppContext, locationId: string, weekStart: string) {
  const team = await ctx.db.users.find({ locationIds: locationId });
  const availability = await availabilityFor(ctx, team.map((u) => u._id), weekStart);
  const rules = await ctx.db.rules.find({ locationId });
  const nearby = await nearbyShifts(ctx, locationId, weekStart);
  return (worker: User, weekShifts: Shift[]): Context => ({
    weekShifts,
    availability: availability.get(worker._id)?.slots ?? [],
    rules,
    nearby,
  });
}

export function neighborShiftsFor(nearby: Shift[], weekStart: string) {
  const monday = dayNumber({ date: weekStart, day: 0 });
  return nearby.map((s) => ({ userId: s.assignedUserId!, day: dayNumber(s) - monday, startMin: s.startMin, endMin: s.endMin, tags: s.tags }));
}

export function expandTemplates(templates: ShiftTemplate[], schedule: Schedule): Shift[] {
  const shifts: Shift[] = [];
  for (const template of templates) {
    for (const day of template.days) {
      const seats = template.staffByDay?.[String(day)] ?? template.staffNeeded;
      for (let seat = 1; seat <= seats; seat++) {
        shifts.push({
          _id: randomUUID(),
          scheduleId: schedule._id,
          locationId: schedule.locationId,
          templateId: template._id,
          label: template.label,
          date: addDays(schedule.weekStart, day),
          day,
          startMin: template.startMin,
          endMin: template.endMin,
          requiredCert: template.requiredCert,
          tags: template.tags,
          seat,
          assignedUserId: null,
          version: 1,
        });
      }
    }
  }
  return shifts.sort((a, b) => a.day - b.day || a.startMin - b.startMin || a.seat - b.seat);
}

export function solverWorker(user: User, windows?: Availability) {
  return {
    id: user._id,
    name: user.name,
    certifications: user.certifications,
    maxWeeklyMinutes: user.maxWeeklyMinutes,
    availability: windows?.slots ?? [],
    preferred: windows?.preferred ?? [],
  };
}

export function solverShift(s: Shift) {
  return {
    id: s._id,
    day: s.day,
    date: s.date,
    startMin: s.startMin,
    endMin: s.endMin,
    requiredCert: s.requiredCert,
    tags: s.tags,
    label: s.label,
    assignedUserId: s.assignedUserId,
  };
}

export async function generateSchedule(ctx: AppContext, actor: SessionUser, locationId: string, weekStart: string) {
  const existing = await ctx.db.schedules.findOne({ locationId, weekStart });
  if (existing?.status === "published") {
    throw conflict("This week is already published. Edit individual shifts instead of regenerating.");
  }
  const templates = await ctx.db.templates.find({ locationId });
  if (!templates.length) throw conflict("Add shift templates before generating a schedule.");

  const schedule: Schedule = existing ?? {
    _id: randomUUID(),
    locationId,
    weekStart,
    status: "draft",
    solverStats: null,
    unfilledReasons: {},
    createdAt: new Date().toISOString(),
    publishedAt: null,
  };
  const shifts = expandTemplates(templates, schedule);
  const team = await teamFor(ctx, locationId);
  const availability = await availabilityFor(ctx, team.map((u) => u._id), weekStart);
  const rules = await ctx.db.rules.find({ locationId });

  const result = await ctx.ai.post<SolveResult>("/solve", {
    workers: team.map((user) => solverWorker(user, availability.get(user._id))),
    shifts: shifts.map(solverShift),
    rules: rules.map((r) => r.spec),
    neighborShifts: neighborShiftsFor(await nearbyShifts(ctx, locationId, weekStart), weekStart),
    timeLimitSec: 10,
  });

  const assigned = new Map(result.assignments.map((a) => [a.shiftId, a.userId]));
  for (const shift of shifts) shift.assignedUserId = assigned.get(shift._id) ?? null;
  const { minutesByWorker: _m, ...stats } = result.stats;
  schedule.solverStats = stats;
  schedule.unfilledReasons = Object.fromEntries(result.unfilled.map((u) => [u.shiftId, u.reason]));

  if (existing) {
    await ctx.db.shifts.deleteMany({ scheduleId: schedule._id });
    await ctx.db.schedules.updateOne({ _id: schedule._id }, { $set: { solverStats: schedule.solverStats, unfilledReasons: schedule.unfilledReasons } });
  } else {
    await ctx.db.schedules.insertOne(schedule);
  }
  await ctx.db.shifts.insertMany(shifts);
  await ctx.audit(actor, "schedule.generate", "schedule", schedule._id,
    `Generated ${weekStart}: ${stats.filled} filled, ${stats.unfilled} unfilled in ${stats.runtimeMs} ms`);
  ctx.realtime.toLocation(locationId, "schedule:updated", { scheduleId: schedule._id });
  return { schedule, shifts };
}

export async function publishSchedule(ctx: AppContext, actor: SessionUser, scheduleId: string) {
  const schedule = await ctx.db.schedules.findOneAndUpdate(
    { _id: scheduleId, status: "draft" },
    { $set: { status: "published", publishedAt: new Date().toISOString() } },
  );
  if (!schedule) {
    const exists = await ctx.db.schedules.findOne({ _id: scheduleId });
    throw exists ? conflict("This schedule is already published.") : notFound("Schedule not found");
  }
  const shifts = await ctx.db.shifts.find({ scheduleId });
  const people = [...new Set(shifts.map((s) => s.assignedUserId).filter((id): id is string => Boolean(id)))];
  await ctx.notify(people, "New schedule published", `Your schedule for the week of ${schedule.weekStart} is ready.`);
  await ctx.audit(actor, "schedule.publish", "schedule", scheduleId, `Published the week of ${schedule.weekStart}`);
  ctx.realtime.toLocation(schedule.locationId, "schedule:published", { scheduleId });
  return schedule;
}

export function shiftView(s: Shift, names: Map<string, string>, reasons: Record<string, string> = {}) {
  return {
    ...s,
    assignedName: s.assignedUserId ? names.get(s.assignedUserId) ?? "Unknown" : null,
    description: describeShift(s),
    unfilledReason: s.assignedUserId ? null : reasons[s._id] ?? null,
  };
}
