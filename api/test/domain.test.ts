import { describe, expect, it } from "vitest";
import { findOptions, isValidSequence } from "../src/domain/chains.js";
import { checkEligibility, type Context } from "../src/domain/rules.js";
import { canTransition, nextState } from "../src/domain/swapMachine.js";
import { addDays, dayOfWeek, formatDuration, formatRange, formatTime, weekStartOf } from "../src/domain/time.js";
import { matches } from "../src/db/store.js";
import type { ConstraintRule, Shift, User } from "../src/types.js";

const worker = (id: string, extra: Partial<User> = {}): User => ({
  _id: id, name: id, email: `${id}@x.dev`, passwordHash: "", role: "worker", certifications: ["Food Handler"],
  maxWeeklyMinutes: 1200, locationIds: ["l"], createdAt: "", ...extra,
});

let n = 0;
const shift = (day: number, start: number, end: number, extra: Partial<Shift> = {}): Shift => ({
  _id: `s${n++}`, scheduleId: "x", locationId: "l", templateId: null, label: "Shift", date: addDays("2027-01-04", day), day,
  startMin: start, endMin: end, requiredCert: null, tags: [], seat: 1, assignedUserId: null, version: 1, ...extra,
});

const allWeek = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, startMin: 0, endMin: 1440 }));
const ctx = (weekShifts: Shift[], rules: ConstraintRule[] = [], availability = allWeek): Context => ({ weekShifts, availability, rules });
const rule = (spec: Record<string, unknown>): ConstraintRule => ({
  _id: "r", locationId: "l", text: "", spec: spec as ConstraintRule["spec"], readback: "test rule", status: "confirmed", createdBy: "", createdAt: "",
});

describe("time helpers", () => {
  it("formats times, ranges and durations", () => {
    expect(formatTime(545)).toBe("09:05");
    expect(formatRange(420, 660)).toBe("07:00–11:00");
    expect(formatDuration(60)).toBe("1 hour");
    expect(formatDuration(270)).toBe("4.5 hours");
  });
  it("finds the Monday of a week", () => {
    expect(dayOfWeek("2027-01-04")).toBe(0);
    expect(weekStartOf("2027-01-07")).toBe("2027-01-04");
  });
});

describe("rules engine", () => {
  it("accepts an eligible worker", () => {
    expect(checkEligibility(shift(0, 420, 660), worker("a"), ctx([]))).toEqual({ ok: true });
  });

  it("rejects each hard rule with its own code", () => {
    const a = worker("a");
    expect(checkEligibility(shift(0, 420, 420), a, ctx([])).ok).toBe(false);
    const outside = checkEligibility(shift(0, 420, 660), a, ctx([], [], [{ day: 0, startMin: 480, endMin: 720 }]));
    expect(outside).toMatchObject({ ok: false, code: "NOT_AVAILABLE", reason: "only available 08:00–12:00" });
    expect(checkEligibility(shift(0, 420, 660, { requiredCert: "Allergen" }), a, ctx([]))).toMatchObject({ code: "MISSING_CERT" });
    const busy = shift(0, 600, 900, { assignedUserId: "a" });
    expect(checkEligibility(shift(0, 420, 660), a, ctx([busy]))).toMatchObject({ code: "DOUBLE_BOOKED" });
    const full = [0, 1, 2, 3, 4].map((d) => shift(d, 480, 720, { assignedUserId: "a" }));
    expect(checkEligibility(shift(5, 480, 720), a, ctx(full))).toMatchObject({ code: "OVER_LIMIT", reason: "would exceed weekly limit by 240 minutes" });
  });

  it("allows a shift that ends exactly at the edge of availability", () => {
    expect(checkEligibility(shift(0, 420, 660), worker("a"), ctx([], [], [{ day: 0, startMin: 420, endMin: 660 }])).ok).toBe(true);
  });

  it("enforces confirmed custom rules", () => {
    const a = worker("a");
    const close = (d: number, who: string | null = "a") => shift(d, 1140, 1380, { tags: ["closing"], assignedUserId: who });
    const three = [0, 1, 2].map((d) => close(d));
    expect(checkEligibility(close(3, null), a, ctx(three, [rule({ type: "max_consecutive", tag: "closing", max: 3, appliesTo: "everyone" })])))
      .toMatchObject({ code: "MAX_CONSECUTIVE" });
    const late = shift(0, 1140, 1380, { assignedUserId: "a" });
    expect(checkEligibility(shift(1, 420, 660), a, ctx([late], [rule({ type: "min_rest", minutes: 600 })]))).toMatchObject({ code: "MIN_REST" });
    expect(checkEligibility(shift(2, 420, 600), a, ctx([], [rule({ type: "unavailable", userId: "a", days: [2], startMin: 0, endMin: 600 })])))
      .toMatchObject({ code: "RULE_BLOCKED" });
    const partner = shift(0, 420, 660, { assignedUserId: "b" });
    expect(checkEligibility(shift(0, 420, 660), a, ctx([partner], [rule({ type: "not_together", userIds: ["a", "b"] })])))
      .toMatchObject({ code: "NOT_TOGETHER" });
  });
});

describe("swap state machine", () => {
  it("follows only the allowed transitions", () => {
    expect(nextState("open", "accept")).toBe("accepted");
    expect(nextState("accepted", "submit")).toBe("pending_approval");
    expect(nextState("pending_approval", "approve")).toBe("approved");
    expect(() => nextState("open", "approve")).toThrow();
    expect(() => nextState("approved", "cancel")).toThrow();
    expect(canTransition("denied", "accept")).toBe(false);
  });
});

describe("rules across the week boundary", () => {
  it("enforces rest between last Sunday's close and this Monday's open", () => {
    const maya = worker("maya");
    const sundayClose = { ...shift(6, 1140, 1380, { assignedUserId: "maya", tags: ["closing"] }), date: "2027-01-03" };
    const mondayOpen = shift(0, 420, 660);
    const mondayClose = shift(0, 1140, 1380, { tags: ["closing"] });
    const rest = rule({ type: "min_rest", minutes: 600 });
    const base = { ...ctx([mondayOpen, mondayClose], [rest]), nearby: [sundayClose] };
    expect(checkEligibility(mondayOpen, maya, base)).toMatchObject({ ok: false, code: "MIN_REST" });
    expect(checkEligibility(mondayClose, maya, base).ok).toBe(true);
  });

  it("counts closes at the end of last week toward 'max 3 in a row'", () => {
    const leo = worker("leo");
    const lastWeek = ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"].slice(1)
      .map((date, i) => ({ ...shift(4 + i, 1140, 1380, { assignedUserId: "leo", tags: ["closing"] }), date }));
    const mondayClose = shift(0, 1140, 1380, { tags: ["closing"] });
    const maxThree = rule({ type: "max_consecutive", tag: "closing", max: 3, appliesTo: "everyone" });
    const withHistory = { ...ctx([mondayClose], [maxThree]), nearby: lastWeek };
    expect(checkEligibility(mondayClose, leo, withHistory)).toMatchObject({ ok: false, code: "MAX_CONSECUTIVE" });
    expect(checkEligibility(mondayClose, leo, { ...withHistory, nearby: lastWeek.slice(1) }).ok).toBe(true);
  });

  it("doesn't hang or misjudge on a malformed date", () => {
    const leo = worker("leo");
    const bad = { ...shift(6, 1140, 1380, { tags: ["closing"] }), date: "2027-01-010" };
    const maxThree = rule({ type: "max_consecutive", tag: "closing", max: 3, appliesTo: "everyone" });
    expect(checkEligibility(bad, leo, ctx([bad], [maxThree])).ok).toBe(true);
  });

  it("doesn't count last week's hours toward this week's limit", () => {
    const sam = worker("sam", { maxWeeklyMinutes: 240 });
    const lastWeek = { ...shift(6, 420, 660, { assignedUserId: "sam" }), date: "2027-01-03" };
    expect(checkEligibility(shift(3, 420, 660), sam, { ...ctx([]), nearby: [lastWeek] }).ok).toBe(true);
  });
});

describe("trade chains", () => {
  const contextFor = (availability: Record<string, { day: number; startMin: number; endMin: number }[]>) =>
    (w: User, weekShifts: Shift[]) => ctx(weekShifts, [], availability[w._id] ?? allWeek);

  it("finds a three-person chain when nobody can take the shift outright", () => {
    const [maya, leo, priya] = [worker("maya"), worker("leo"), worker("priya")];
    const tueMaya = shift(1, 420, 660, { assignedUserId: "maya" });
    const tueLeo = shift(1, 480, 720, { assignedUserId: "leo" });
    const week = [tueMaya, tueLeo];
    const cf = contextFor({ priya: [{ day: 1, startMin: 480, endMin: 720 }] });
    const options = findOptions({ shift: tueMaya, requesterId: "maya", workers: [maya, leo, priya], week, contextFor: cf });
    expect(options.some((o) => o.kind === "direct")).toBe(false);
    const chain = options.find((o) => o.kind === "chain")!;
    expect(chain.shape).toBe("path");
    expect(chain.moves).toEqual([
      { shiftId: tueMaya._id, fromUserId: "maya", toUserId: "leo" },
      { shiftId: tueLeo._id, fromUserId: "leo", toUserId: "priya" },
    ]);
    expect(isValidSequence(chain.moves, [maya, leo, priya], week, cf)).toBe(true);
  });

  it("never proposes a trade that keeps the requester working the time they wanted off", () => {
    const [maya, leo] = [worker("maya"), worker("leo")];
    const tueMaya = shift(1, 420, 660, { assignedUserId: "maya" });
    const tueLeo = shift(1, 480, 720, { assignedUserId: "leo" });
    const options = findOptions({ shift: tueMaya, requesterId: "maya", workers: [maya, leo], week: [tueMaya, tueLeo], contextFor: contextFor({}) });
    expect(options).toEqual([]);
  });

  it("finds a straight two-person trade (a 2-cycle) when the taker is at their hour cap", () => {
    const [maya, leo] = [worker("maya"), worker("leo", { maxWeeklyMinutes: 240 })];
    const tueMaya = shift(1, 420, 660, { assignedUserId: "maya" });
    const wedLeo = shift(2, 420, 660, { assignedUserId: "leo" });
    const week = [tueMaya, wedLeo];
    const options = findOptions({ shift: tueMaya, requesterId: "maya", workers: [maya, leo], week, contextFor: contextFor({}) });
    expect(options).toHaveLength(1);
    expect(options[0].shape).toBe("cycle");
    expect(options[0].moves).toEqual([
      { shiftId: tueMaya._id, fromUserId: "maya", toUserId: "leo" },
      { shiftId: wedLeo._id, fromUserId: "leo", toUserId: "maya" },
    ]);
  });

  it("finds a three-way cycle when no direct cover, path or 2-person trade exists", () => {
    const notWed = allWeek.filter((d) => d.day !== 2);
    const [maya, leo, priya] = [worker("maya"), worker("leo", { maxWeeklyMinutes: 240 }), worker("priya", { maxWeeklyMinutes: 240 })];
    const tueMaya = shift(1, 420, 660, { assignedUserId: "maya" });
    const wedLeo = shift(2, 420, 660, { assignedUserId: "leo" });
    const thuPriya = shift(3, 420, 660, { assignedUserId: "priya" });
    const week = [tueMaya, wedLeo, thuPriya];
    const cf = contextFor({ maya: notWed, priya: [{ day: 2, startMin: 0, endMin: 1440 }, { day: 3, startMin: 0, endMin: 1440 }] });
    const options = findOptions({ shift: tueMaya, requesterId: "maya", workers: [maya, leo, priya], week, contextFor: cf });
    expect(options.some((o) => o.kind === "direct")).toBe(false);
    const cycle = options.find((o) => o.shape === "cycle" && o.moves.length === 3)!;
    expect(cycle.moves).toEqual([
      { shiftId: tueMaya._id, fromUserId: "maya", toUserId: "leo" },
      { shiftId: wedLeo._id, fromUserId: "leo", toUserId: "priya" },
      { shiftId: thuPriya._id, fromUserId: "priya", toUserId: "maya" },
    ]);
    expect(isValidSequence(cycle.moves, [maya, leo, priya], week, cf)).toBe(true);
  });

  it("never moves a shift that has already started", () => {
    const [maya, leo] = [worker("maya"), worker("leo", { maxWeeklyMinutes: 240 })];
    const tueMaya = shift(1, 420, 660, { assignedUserId: "maya" });
    const pastLeo = { ...shift(2, 420, 660, { assignedUserId: "leo" }), date: "2020-01-01" };
    const options = findOptions({ shift: tueMaya, requesterId: "maya", workers: [maya, leo], week: [tueMaya, pastLeo], contextFor: contextFor({}) });
    expect(options).toEqual([]);
  });

  it("lists direct covers first and never involves more than three people", () => {
    const people = ["a", "b", "c", "d", "e"].map((id) => worker(id, { maxWeeklyMinutes: 240 }));
    const mine = shift(1, 420, 660, { assignedUserId: "a" });
    const week = [mine, ...people.slice(1).map((p, i) => shift(2 + i, 420, 660, { assignedUserId: p._id }))];
    const free = worker("free");
    const options = findOptions({ shift: mine, requesterId: "a", workers: [...people, free], week, contextFor: contextFor({}) });
    expect(options[0]).toMatchObject({ kind: "direct", moves: [{ toUserId: "free" }] });
    for (const o of options) {
      expect(new Set(o.moves.flatMap((m) => [m.fromUserId, m.toUserId])).size).toBeLessThanOrEqual(3);
    }
  });
});

describe("memory store filters", () => {
  it("supports the operators the app uses", () => {
    const doc = { status: "open", n: 5, tags: ["a", "b"] };
    expect(matches(doc, { status: { $in: ["open", "accepted"] } })).toBe(true);
    expect(matches(doc, { n: { $gte: 5, $lt: 6 } })).toBe(true);
    expect(matches(doc, { tags: "b" })).toBe(true);
    expect(matches(doc, { status: { $ne: "open" } })).toBe(false);
  });
});
