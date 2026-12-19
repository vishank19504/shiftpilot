import type { ConstraintRule, Shift, TimeSlot, User } from "../types.js";
import { DAY_NAMES, formatRange, formatTime } from "./time.js";

export type Code =
  | "INVALID_SHIFT"
  | "NOT_AVAILABLE"
  | "MISSING_CERT"
  | "OVER_LIMIT"
  | "DOUBLE_BOOKED"
  | "MIN_REST"
  | "MAX_PER_DAY"
  | "MAX_CONSECUTIVE"
  | "NOT_TOGETHER"
  | "RULE_BLOCKED";

export type Eligibility = { ok: true } | { ok: false; code: Code; reason: string };

export interface Context {
  weekShifts: Shift[];
  /** Neighboring shifts count toward rest and consecutive days only. */
  nearby?: Shift[];
  availability: TimeSlot[];
  rules: ConstraintRule[];
}

export const shiftMinutes = (s: { startMin: number; endMin: number }) => s.endMin - s.startMin;
export const isValidShift = (s: { startMin: number; endMin: number }) => s.endMin > s.startMin;

export function fitsWindow(shift: { startMin: number; endMin: number }, window: { startMin: number; endMin: number }): boolean {
  return window.startMin <= shift.startMin && shift.endMin <= window.endMin;
}

export function overlaps(a: Shift, b: Shift): boolean {
  return a.date === b.date && a.startMin < b.endMin && b.startMin < a.endMin;
}

export function hasRequiredCert(shift: Shift, worker: User): boolean {
  return shift.requiredCert === null || worker.certifications.includes(shift.requiredCert);
}

export function isAvailable(shift: Shift, slots: TimeSlot[]): boolean {
  return slots.some((slot) => slot.day === shift.day && fitsWindow(shift, slot));
}

const dayNumbers = new Map<string, number>();
export const dayNumber = (s: { date?: string; day: number }): number => {
  if (!s.date) return s.day;
  let n = dayNumbers.get(s.date);
  if (n === undefined) {
    const parsed = Date.parse(`${s.date}T00:00:00Z`);
    // Fall back to the day index so malformed dates cannot create an endless run of days.
    n = Number.isFinite(parsed) ? Math.round(parsed / 86_400_000) : s.day;
    dayNumbers.set(s.date, n);
  }
  return n;
};
const absStart = (s: Shift) => dayNumber(s) * 1440 + s.startMin;
const absEnd = (s: Shift) => dayNumber(s) * 1440 + s.endMin;
const fail = (code: Code, reason: string): Eligibility => ({ ok: false, code, reason });

export function checkEligibility(shift: Shift, worker: User, ctx: Context): Eligibility {
  if (!isValidShift(shift)) return fail("INVALID_SHIFT", "end time must be after start time");

  if (!isAvailable(shift, ctx.availability)) {
    const today = ctx.availability.filter((s) => s.day === shift.day);
    const when = today.length ? `only available ${today.map((s) => formatRange(s.startMin, s.endMin)).join(", ")}` : `not available on ${DAY_NAMES[shift.day]}`;
    return fail("NOT_AVAILABLE", when);
  }

  if (!hasRequiredCert(shift, worker)) return fail("MISSING_CERT", `missing ${shift.requiredCert} certification`);

  const mine = ctx.weekShifts.filter((s) => s.assignedUserId === worker._id && s._id !== shift._id);
  const clash = mine.find((s) => overlaps(s, shift));
  if (clash) return fail("DOUBLE_BOOKED", `already working ${clash.label} ${formatRange(clash.startMin, clash.endMin)}`);

  const total = mine.reduce((sum, s) => sum + shiftMinutes(s), 0) + shiftMinutes(shift);
  if (total > worker.maxWeeklyMinutes) {
    return fail("OVER_LIMIT", `would exceed weekly limit by ${total - worker.maxWeeklyMinutes} minutes`);
  }

  for (const rule of ctx.rules) {
    const nearbyMine = (ctx.nearby ?? []).filter((s) => s.assignedUserId === worker._id);
    const problem = checkCustomRule(rule, shift, worker, mine, ctx.weekShifts, nearbyMine);
    if (problem) return problem;
  }
  return { ok: true };
}

function checkCustomRule(rule: ConstraintRule, shift: Shift, worker: User, mine: Shift[], week: Shift[], nearbyMine: Shift[] = []): Eligibility | null {
  const spec = rule.spec;
  switch (spec.type) {
    case "unavailable": {
      if (spec.userId !== worker._id) return null;
      const days = spec.days as number[];
      const start = spec.startMin as number;
      const end = spec.endMin as number;
      if (days.includes(shift.day) && shift.startMin < end && start < shift.endMin) {
        return fail("RULE_BLOCKED", `rule: ${rule.readback}`);
      }
      return null;
    }
    case "min_rest": {
      const minutes = spec.minutes as number;
      for (const other of [...mine, ...nearbyMine]) {
        const gap = absStart(shift) >= absEnd(other) ? absStart(shift) - absEnd(other) : absStart(other) - absEnd(shift);
        if (gap >= 0 && gap < minutes) return fail("MIN_REST", `needs ${minutes / 60} hours of rest between shifts`);
      }
      return null;
    }
    case "max_shifts_per_day": {
      const max = spec.max as number;
      if (mine.filter((s) => s.day === shift.day).length + 1 > max) return fail("MAX_PER_DAY", `at most ${max} shift(s) per day`);
      return null;
    }
    case "max_consecutive": {
      const applies = spec.appliesTo === "everyone" || spec.appliesTo === worker._id;
      const tag = spec.tag as string | null;
      if (!applies || (tag && !shift.tags.includes(tag))) return null;
      const days = new Set([...mine, ...nearbyMine].filter((s) => !tag || s.tags.includes(tag)).map(dayNumber));
      const today = dayNumber(shift);
      days.add(today);
      let run = 1;
      for (let d = today - 1; days.has(d); d--) run++;
      for (let d = today + 1; days.has(d); d++) run++;
      if (run > (spec.max as number)) return fail("MAX_CONSECUTIVE", `rule: ${rule.readback}`);
      return null;
    }
    case "not_together": {
      const ids = spec.userIds as string[];
      if (!ids.includes(worker._id)) return null;
      const partner = ids.find((id) => id !== worker._id);
      const together = week.some((s) => s.assignedUserId === partner && (s._id === shift._id || overlaps(s, shift)));
      return together ? fail("NOT_TOGETHER", `rule: ${rule.readback}`) : null;
    }
    default:
      return null;
  }
}

export function withChanges(week: Shift[], changes: { shiftId: string; toUserId: string | null }[]): Shift[] {
  const byId = new Map(changes.map((c) => [c.shiftId, c.toUserId]));
  return week.map((s) => (byId.has(s._id) ? { ...s, assignedUserId: byId.get(s._id)! } : s));
}

export function minutesByUser(week: Shift[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const s of week) {
    if (s.assignedUserId) totals.set(s.assignedUserId, (totals.get(s.assignedUserId) ?? 0) + shiftMinutes(s));
  }
  return totals;
}

export { formatTime };
