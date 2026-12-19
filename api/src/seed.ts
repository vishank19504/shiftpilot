import { randomUUID } from "node:crypto";
import type { SessionUser } from "./auth/session.js";
import { hashPassword } from "./auth/session.js";
import { findOptions } from "./domain/chains.js";
import { addDays, describeShift, hasStarted, today, weekStartOf } from "./domain/time.js";
import { logger } from "./logger.js";
import type { AppContext } from "./services/context.js";
import { generateSchedule, publishSchedule, rulesContext } from "./services/scheduling.js";
import type { ShiftTemplate, TimeSlot, User } from "./types.js";

export const DEMO_PASSWORD = "shiftpilot";
export const LOCATION_ID = "loc-hillside";
const H = (h: number, m = 0) => h * 60 + m;
const FH = "Food Handler";
const AL = "Allergen";

type Pattern = Record<number, [number, number][]>; // day -> [start, end] slots

const WORKERS: { id: string; name: string; certs: string[]; max: number; pattern: Pattern; preferred?: Pattern }[] = [
  { id: "u-vishank", name: "Vishank", certs: [FH, AL], max: 1200,
    pattern: { 0: [[H(16), H(23)]], 1: [[H(7), H(11)], [H(16), H(23)]], 2: [[H(16), H(23)]], 3: [[H(7), H(15)]], 4: [[H(11), H(23)]], 5: [[H(9), H(23)]], 6: [[H(9), H(20)]] },
    preferred: { 4: [[H(16), H(20)]] } },
  { id: "u-maya", name: "Maya Patel", certs: [FH, AL], max: 1200,
    pattern: { 0: [[H(7), H(15)]], 1: [[H(11), H(20)]], 2: [[H(7), H(15)]], 3: [[H(16), H(23)]], 4: [[H(7), H(15)]], 5: [[H(9), H(14)]] },
    preferred: { 3: [[H(16), H(20)]] } },
  { id: "u-leo", name: "Leo Kim", certs: [FH], max: 1200,
    pattern: { 0: [[H(11), H(23)]], 1: [[H(16), H(23)]], 2: [[H(11), H(23)]], 3: [[H(16), H(23)]], 5: [[H(16), H(23)]], 6: [[H(9), H(23)]] } },
  { id: "u-ana", name: "Ana Ruiz", certs: [FH], max: 960,
    pattern: { 0: [[H(7), H(11)]], 1: [[H(7), H(15)]], 2: [[H(7), H(11)]], 3: [[H(7), H(15)]], 4: [[H(7), H(11)]] } },
  { id: "u-sam", name: "Sam Lee", certs: [], max: 1200,
    pattern: { 0: [[H(19), H(23)]], 1: [[H(11), H(14)], [H(19), H(23)]], 2: [[H(19), H(23)]], 3: [[H(11), H(14)]], 4: [[H(19), H(23)]], 5: [[H(11), H(23)]], 6: [[H(11), H(23)]] } },
  { id: "u-priya", name: "Priya Shah", certs: [FH], max: 720,
    pattern: { 0: [[H(11), H(15)]], 1: [[H(7), H(11)]], 2: [[H(11), H(15)]], 3: [[H(7), H(11)]], 4: [[H(11), H(15)]] } },
  { id: "u-jordan", name: "Jordan Brooks", certs: [FH], max: 1200,
    pattern: { 0: [[H(16), H(20)]], 2: [[H(16), H(20)]], 4: [[H(16), H(23)]], 5: [[H(16), H(23)]], 6: [[H(16), H(23)]] } },
  { id: "u-emma", name: "Emma Chen", certs: [], max: 960,
    pattern: { 0: [[H(11), H(14)]], 2: [[H(11), H(14)]], 4: [[H(11), H(14)], [H(19), H(23)]], 5: [[H(11), H(23)]], 6: [[H(11), H(23)]] } },
  { id: "u-diego", name: "Diego Alvarez", certs: [FH], max: 1200,
    pattern: { 0: [[H(7), H(20)]], 1: [[H(11), H(20)]], 2: [[H(7), H(15)]], 3: [[H(11), H(20)]], 4: [[H(7), H(15)]] } },
  { id: "u-nora", name: "Nora Okafor", certs: [FH, AL], max: 1200,
    pattern: { 1: [[H(7), H(15)]], 2: [[H(11), H(20)]], 3: [[H(7), H(15)]], 4: [[H(11), H(20)]], 5: [[H(9), H(20)]], 6: [[H(9), H(14)]] } },
  { id: "u-tariq", name: "Tariq Hassan", certs: [FH], max: 1200,
    pattern: { 0: [[H(16), H(23)]], 1: [[H(16), H(23)]], 3: [[H(16), H(23)]], 5: [[H(9), H(14)], [H(16), H(23)]], 6: [[H(16), H(23)]] } },
  { id: "u-grace", name: "Grace Liu", certs: [FH], max: 960,
    pattern: { 1: [[H(11), H(15)]], 2: [[H(16), H(23)]], 3: [[H(11), H(15)]], 5: [[H(9), H(14)]], 6: [[H(9), H(14)], [H(16), H(20)]] } },
  { id: "u-kai", name: "Kai Nguyen", certs: [FH], max: 960,
    pattern: { 1: [[H(16), H(23)]], 3: [[H(16), H(23)]], 4: [[H(16), H(23)]], 5: [[H(9), H(23)]], 6: [[H(9), H(23)]] } },
  { id: "u-zoe", name: "Zoe Martin", certs: [FH, AL], max: 720,
    pattern: { 0: [[H(11), H(15)]], 1: [[H(11), H(15)]], 2: [[H(7), H(15)]], 3: [[H(11), H(20)]], 4: [[H(11), H(15)]] } },
];

const TEMPLATES: Omit<ShiftTemplate, "_id" | "locationId">[] = [
  { label: "Breakfast", days: [0, 1, 2, 3, 4], startMin: H(7), endMin: H(11), staffNeeded: 2, requiredCert: FH, tags: ["opening"] },
  { label: "Brunch", days: [5, 6], startMin: H(9), endMin: H(14), staffNeeded: 2, requiredCert: FH, tags: ["opening"] },
  { label: "Lunch", days: [0, 1, 2, 3, 4], startMin: H(11), endMin: H(15), staffNeeded: 2, requiredCert: FH, tags: [] },
  { label: "Allergen station", days: [0, 1, 2, 3, 4], startMin: H(11), endMin: H(14), staffNeeded: 1, requiredCert: AL, tags: [] },
  { label: "Cashier", days: [0, 1, 2, 3, 4, 5, 6], startMin: H(11), endMin: H(14), staffNeeded: 1, requiredCert: null, tags: [] },
  { label: "Dinner", days: [0, 1, 2, 3, 4, 5, 6], startMin: H(16), endMin: H(20), staffNeeded: 2, requiredCert: FH, tags: [] },
  { label: "Close", days: [0, 1, 2, 3, 4, 5, 6], startMin: H(19), endMin: H(23), staffNeeded: 1, requiredCert: null, tags: ["closing"] },
];

const slots = (p: Pattern): TimeSlot[] =>
  Object.entries(p).flatMap(([day, ranges]) => ranges.map(([startMin, endMin]) => ({ day: Number(day), startMin, endMin })));

export const SYSTEM_MANAGER: SessionUser = { id: "u-morgan", name: "Morgan Reyes", role: "manager", locationIds: [LOCATION_ID] };

export async function seedDemo(ctx: AppContext) {
  const workerPassword = process.env.SEED_WORKER_PASSWORD ?? DEMO_PASSWORD;
  const managerPassword = process.env.SEED_MANAGER_PASSWORD ?? DEMO_PASSWORD;
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? DEMO_PASSWORD;
  const workerHash = await hashPassword(workerPassword);
  const managerHash = managerPassword === workerPassword ? workerHash : await hashPassword(managerPassword);
  const adminHash = adminPassword === workerPassword ? workerHash : await hashPassword(adminPassword);
  const now = new Date().toISOString();
  await ctx.db.locations.insertOne({ _id: LOCATION_ID, name: "Hillside Dining" });

  const users: User[] = [
    { _id: "u-admin", name: "Admin", email: "admin@shiftpilot.dev", role: "admin" as const, certifications: [], maxWeeklyMinutes: 2400, passwordHash: adminHash },
    { _id: "u-morgan", name: "Morgan Reyes", email: "manager@shiftpilot.dev", role: "manager" as const, certifications: [FH], maxWeeklyMinutes: 2400, passwordHash: managerHash },
    ...WORKERS.map((w) => ({
      _id: w.id, name: w.name, email: `${w.name.split(" ")[0].toLowerCase()}@shiftpilot.dev`, role: "worker" as const,
      certifications: w.certs, maxWeeklyMinutes: w.max, passwordHash: workerHash,
    })),
  ].map((u) => ({ ...u, locationIds: [LOCATION_ID], createdAt: now }));
  await ctx.db.users.insertMany(users);

  await ctx.db.templates.insertMany(TEMPLATES.map((t) => ({ ...t, _id: randomUUID(), locationId: LOCATION_ID })));

  const thisWeek = weekStartOf(today());
  for (const weekStart of [thisWeek, addDays(thisWeek, 7)]) {
    for (const w of WORKERS) {
      await ctx.db.availability.insertOne({
        _id: `${w.id}:${weekStart}`, userId: w.id, weekStart, slots: slots(w.pattern), preferred: slots(w.preferred ?? {}), updatedAt: now,
      });
    }
  }

  await ctx.db.rules.insertMany([
    { _id: randomUUID(), locationId: LOCATION_ID, text: "Nobody closes more than 3 nights in a row",
      spec: { type: "max_consecutive", tag: "closing", max: 3, appliesTo: "everyone" },
      readback: "At most 3 closing shifts in a row, for everyone.", status: "confirmed", createdBy: "u-morgan", createdAt: now },
    { _id: randomUUID(), locationId: LOCATION_ID, text: "At least 10 hours between shifts",
      spec: { type: "min_rest", minutes: 600 },
      readback: "At least 10 hours of rest between any two shifts, for everyone.", status: "confirmed", createdBy: "u-morgan", createdAt: now },
  ]);
  logger.info("Demo data seeded. Sign in as manager@shiftpilot.dev or vishank@shiftpilot.dev.");
}

export async function setUpDemoWeek(ctx: AppContext, attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    try {
      await ctx.ai.get("/health");
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  const weekStart = weekStartOf(today());
  const { schedule } = await generateSchedule(ctx, SYSTEM_MANAGER, LOCATION_ID, weekStart);
  await publishSchedule(ctx, SYSTEM_MANAGER, schedule._id);
  await seedSwaps(ctx, schedule._id, weekStart);
  logger.info("Demo week generated and published.");
}

async function seedSwaps(ctx: AppContext, scheduleId: string, weekStart: string) {
  const week = await ctx.db.shifts.find({ scheduleId });
  const workers = await ctx.db.users.find({ locationIds: LOCATION_ID });
  const contextFor = await rulesContext(ctx, LOCATION_ID, weekStart);
  const upcoming = week.filter((s) => s.assignedUserId && !hasStarted(s)).sort((a, b) => b.day - a.day || b.startMin - a.startMin);
  const now = new Date().toISOString();
  const used = new Set<string>();

  const bestOption = (shift: (typeof upcoming)[number]) => {
    const options = findOptions({ shift, requesterId: shift.assignedUserId!, workers, week, contextFor });
    return options.find((o) => o.kind === "direct") ?? options[0];
  };

  const makeSwap = async (requesterId: string, message: string, accept: boolean) => {
    const candidates = [
      ...upcoming.filter((s) => s.assignedUserId === requesterId),
      ...upcoming.filter((s) => s.assignedUserId !== requesterId && s.assignedUserId !== "u-vishank"),
    ].filter((s) => !used.has(s._id));
    const shift = accept ? candidates.find((s) => bestOption(s)) : candidates[0];
    if (!shift) return;
    used.add(shift._id);
    const requester = workers.find((w) => w._id === shift.assignedUserId)!;
    const option = accept ? bestOption(shift) : undefined;
    const taker = option ? workers.find((w) => w._id === option.moves.find((m) => m.shiftId === shift._id)!.toUserId) : undefined;
    const history = [{ at: now, by: requester.name, from: null, to: "open" as const, note: message }];
    if (option && taker) {
      if (option.kind === "direct") {
        history.push({ at: now, by: taker.name, from: "open", to: "accepted", note: `Accepted by ${taker.name}` } as never);
        history.push({ at: now, by: taker.name, from: "accepted", to: "pending_approval", note: "Sent to the manager for approval" } as never);
      } else {
        history.push({ at: now, by: "ShiftPilot", from: "open", to: "pending_approval", note: "Found a trade chain" } as never);
      }
    }
    await ctx.db.swaps.insertOne({
      _id: randomUUID(), locationId: LOCATION_ID, shiftId: shift._id, requesterId: requester._id,
      takerId: taker?._id ?? null, kind: option?.kind ?? "direct",
      steps: option ? option.moves : [],
      status: option ? "pending_approval" : "open", rawMessage: message, note: null, history, createdAt: now, updatedAt: now,
    });
    await ctx.audit({ id: requester._id, name: requester.name, role: "worker", locationIds: [LOCATION_ID] },
      "swap.create", "swap", shift._id, `${requester.name} posted ${describeShift(shift)} (${shift.date})`);
    if (option) await ctx.notify(["u-morgan"], "Swap needs approval", `${requester.name}'s ${describeShift(shift)} (${shift.date}) has a cover ready.`);
  };

  await makeSwap("u-maya", "Something came up, can anyone cover?", false);
  await makeSwap("u-leo", "Can't make it, I have a study group", true);
}
