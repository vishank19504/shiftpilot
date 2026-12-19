import { writeFileSync } from "node:fs";
import { findOptions } from "../src/domain/chains.js";
import { addDays } from "../src/domain/time.js";
import { checkEligibility, shiftMinutes, withChanges, type Context } from "../src/domain/rules.js";
import type { ConstraintRule, Shift, TimeSlot, User } from "../src/types.js";

const H = (h: number) => h * 60;
const TEMPLATES = [
  { label: "Breakfast", days: [0, 1, 2, 3, 4], start: H(7), end: H(11), staff: 2, cert: "Food Handler", tags: ["opening"] },
  { label: "Brunch", days: [5, 6], start: H(9), end: H(14), staff: 2, cert: "Food Handler", tags: ["opening"] },
  { label: "Lunch", days: [0, 1, 2, 3, 4], start: H(11), end: H(15), staff: 2, cert: "Food Handler", tags: [] },
  { label: "Allergen station", days: [0, 1, 2, 3, 4], start: H(11), end: H(14), staff: 1, cert: "Allergen", tags: [] },
  { label: "Cashier", days: [0, 1, 2, 3, 4, 5, 6], start: H(11), end: H(14), staff: 1, cert: null, tags: [] },
  { label: "Dinner", days: [0, 1, 2, 3, 4, 5, 6], start: H(16), end: H(20), staff: 2, cert: "Food Handler", tags: [] },
  { label: "Close", days: [0, 1, 2, 3, 4, 5, 6], start: H(19), end: H(23), staff: 1, cert: null, tags: ["closing"] },
];
const RULES: ConstraintRule[] = [
  { spec: { type: "min_rest", minutes: 600 } },
  { spec: { type: "max_consecutive", tag: "closing", max: 3, appliesTo: "everyone" } },
].map((r, i) => ({ _id: `r${i}`, locationId: "l", text: "", readback: "", status: "confirmed", createdBy: "", createdAt: "", ...r }) as ConstraintRule);

function rng(seed: number) {
  let x = seed * 2654435761 + 1;
  return () => {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    return ((x >>> 0) % 1_000_000) / 1_000_000;
  };
}

function makeWeek(seed: number) {
  const r = rng(seed + 1);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const workers: User[] = [];
  const availability = new Map<string, TimeSlot[]>();
  for (let i = 0; i < 14; i++) {
    const certs = r() < 0.75 ? ["Food Handler"] : [];
    if (r() < 0.3) certs.push("Allergen");
    const id = `w${i}`;
    workers.push({ _id: id, name: id, email: `${id}@x`, passwordHash: "", role: "worker", certifications: certs,
      maxWeeklyMinutes: pick([12, 16, 20]) * 60, locationIds: ["l"], createdAt: "" });
    const slots: TimeSlot[] = [];
    for (let day = 0; day < 7; day++) {
      if (r() < 0.65) {
        const start = pick([7, 9, 11, 16]) * 60;
        slots.push({ day, startMin: start, endMin: Math.min(1440, start + pick([4, 6, 8, 12]) * 60) });
      }
    }
    availability.set(id, slots);
  }
  const shifts: Shift[] = [];
  for (const t of TEMPLATES) for (const day of t.days) for (let seat = 1; seat <= t.staff; seat++) {
    shifts.push({ _id: `${t.label}-${day}-${seat}`, scheduleId: "s", locationId: "l", templateId: null, label: t.label,
      date: addDays("2027-01-04", day), day, startMin: t.start, endMin: t.end, requiredCert: t.cert, tags: t.tags, seat,
      assignedUserId: null, version: 1 });
  }
  const contextFor = (w: User, weekShifts: Shift[]): Context => ({ weekShifts, availability: availability.get(w._id) ?? [], rules: RULES });

  let week = shifts;
  for (const s of [...shifts].sort((a, b) => a.day - b.day || a.startMin - b.startMin)) {
    const minutes = (id: string) => week.filter((x) => x.assignedUserId === id).reduce((m, x) => m + shiftMinutes(x), 0);
    const candidates = workers.filter((w) => checkEligibility(s, w, contextFor(w, week)).ok).sort((a, b) => minutes(a._id) - minutes(b._id));
    if (candidates[0]) week = withChanges(week, [{ shiftId: s._id, toUserId: candidates[0]._id }]);
  }
  return { workers, week, contextFor };
}

const arg = (name: string) => (process.argv.includes(name) ? Number(process.argv[process.argv.indexOf(name) + 1]) : undefined);
const weeks = arg("--weeks") ?? 50;
const maxPeople = arg("--max-people") ?? 3;
let requests = 0, direct = 0, noDirect = 0, resolved = 0;
const byKind: Record<string, number> = {};
const times: number[] = [];
for (let seed = 0; seed < weeks; seed++) {
  const { workers, week, contextFor } = makeWeek(seed);
  for (const shift of week.filter((s) => s.assignedUserId)) {
    requests++;
    const t0 = performance.now();
    const options = findOptions({ shift, requesterId: shift.assignedUserId!, workers, week, contextFor, maxPeople });
    times.push(performance.now() - t0);
    if (options.some((o) => o.kind === "direct")) { direct++; continue; }
    noDirect++;
    const best = options.find((o) => o.kind === "chain");
    if (best) {
      resolved++;
      const people = new Set(best.moves.flatMap((m) => [m.fromUserId, m.toUserId])).size;
      const key = `${people}-person ${best.shape}`;
      byKind[key] = (byKind[key] ?? 0) + 1;
    }
  }
}
times.sort((a, b) => a - b);
const result = {
  date: new Date().toISOString().slice(0, 10),
  weeks, maxPeople, requests, directMatches: direct, noDirectMatch: noDirect, resolvedByTrade: resolved,
  coveragePct: noDirect ? (100 * resolved) / noDirect : 0,
  bestOptionKinds: byKind,
  searchMs: { median: times[Math.floor(times.length / 2)], p95: times[Math.floor(times.length * 0.95)] },
};
writeFileSync(maxPeople === 3 ? "chain-coverage.json" : `chain-coverage-${maxPeople}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
