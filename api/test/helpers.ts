import request from "supertest";
import { createApp } from "../src/app.js";
import { randomUUID } from "node:crypto";
import { createDatabase, memoryDatabase } from "../src/db/index.js";
import { addDays, today, weekStartOf } from "../src/domain/time.js";
import { DEMO_PASSWORD, LOCATION_ID, seedDemo } from "../src/seed.js";
import { createContext, type AiClient } from "../src/services/context.js";

interface SolverShift { id: string; day: number; startMin: number; endMin: number; requiredCert: string | null }
interface SolverWorker { id: string; certifications: string[]; maxWeeklyMinutes: number; availability: { day: number; startMin: number; endMin: number }[] }

export function fakeAi(): AiClient {
  return {
    async get<T>(path: string) {
      return (path === "/health" ? { ok: true } : []) as T;
    },
    async post<T>(path: string, body: any) {
      if (path === "/solve") {
        const minutes = new Map<string, number>();
        const taken: { userId: string; shift: SolverShift }[] = [];
        const assignments: { shiftId: string; userId: string }[] = [];
        const unfilled: { shiftId: string; reason: string }[] = [];
        for (const s of [...body.shifts].sort((a: SolverShift, b: SolverShift) => a.day - b.day || a.startMin - b.startMin) as SolverShift[]) {
          const pick = (body.workers as SolverWorker[])
            .filter((w) => (!s.requiredCert || w.certifications.includes(s.requiredCert))
              && w.availability.some((a) => a.day === s.day && a.startMin <= s.startMin && s.endMin <= a.endMin)
              && (minutes.get(w.id) ?? 0) + (s.endMin - s.startMin) <= w.maxWeeklyMinutes
              && !taken.some((t) => t.userId === w.id && t.shift.day === s.day && t.shift.startMin < s.endMin + 600 && s.startMin < t.shift.endMin + 600))
            .sort((a, b) => (minutes.get(a.id) ?? 0) - (minutes.get(b.id) ?? 0))[0];
          if (pick) {
            assignments.push({ shiftId: s.id, userId: pick.id });
            taken.push({ userId: pick.id, shift: s });
            minutes.set(pick.id, (minutes.get(pick.id) ?? 0) + s.endMin - s.startMin);
          } else unfilled.push({ shiftId: s.id, reason: "nobody available" });
        }
        return { assignments, unfilled, stats: { status: "FAKE", runtimeMs: 1, filled: assignments.length, unfilled: unfilled.length,
          hoursSpreadMinutes: 0, preferredMatches: 0, minutesByWorker: {} } } as T;
      }
      if (path === "/swaps/parse") {
        return { intent: "give_away", matchedShiftId: body.myShifts[0]?.id ?? null, confidence: 0.9, followUp: null, summary: "test", mode: "offline" } as T;
      }
      return {} as T;
    },
  };
}

/**
 * Tests run on the in-memory store by default. Set TEST_MONGODB_URI (a replica
 * set, e.g. mongodb://localhost:27017/?replicaSet=rs0) to run the same tests
 * against real MongoDB; each setup() gets its own fresh database.
 */
async function testDatabase() {
  const base = process.env.TEST_MONGODB_URI;
  if (!base) return memoryDatabase();
  const url = new URL(base);
  url.pathname = `/sp_test_${randomUUID().slice(0, 8)}`;
  return createDatabase(url.toString());
}

export async function setup(options: { wideOpen?: boolean } = {}) {
  const db = await testDatabase();
  const ctx = createContext(db, undefined, fakeAi());
  await seedDemo(ctx);
  const app = createApp(ctx);
  const weekStart = addDays(weekStartOf(today()), 7);
  if (options.wideOpen) {
    const allWeek = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, startMin: 0, endMin: 1440 }));
    await db.users.updateMany({ role: "worker" }, { $set: { certifications: ["Food Handler", "Allergen"], maxWeeklyMinutes: 2400 } });
    await db.availability.updateMany({ weekStart }, { $set: { slots: allWeek } });
  }
  return { db, ctx, app, weekStart, locationId: LOCATION_ID };
}

export async function login(app: ReturnType<typeof createApp>, email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/v1/auth/login").send({ email, password: DEMO_PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  return agent;
}
