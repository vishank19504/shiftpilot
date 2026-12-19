import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { applySteps } from "../src/routes/swaps.js";
import { login, setup } from "./helpers.js";

const ACCEPT_RUNS = 100;
const ACCEPT_PARALLEL = 50;
const CLAIM_REQUESTS = 5000;

const emailOf = (name: string) => `${name.split(" ")[0].toLowerCase()}@shiftpilot.dev`;

async function publishedWideOpenWeek() {
  const env = await setup({ wideOpen: true });
  const manager = await login(env.app, "manager@shiftpilot.dev");
  const gen = await manager.post("/api/v1/schedules/generate").send({ locationId: env.locationId, weekStart: env.weekStart });
  await manager.post(`/api/v1/schedules/${gen.body.schedule._id}/publish`);
  return { ...env, manager, shifts: gen.body.shifts as any[], scheduleId: gen.body.schedule._id as string };
}

async function contestedSwap(env: Awaited<ReturnType<typeof publishedWideOpenWeek>>) {
  for (const shift of env.shifts.filter((s) => s.assignedUserId)) {
    const owner = await login(env.app, emailOf(shift.assignedName));
    const created = await owner.post("/api/v1/swaps").send({ shiftId: shift._id });
    const options = (await env.manager.get(`/api/v1/swaps/${created.body._id}/options`)).body;
    const takers: string[] = options.filter((o: any) => o.kind === "direct").map((o: any) => o.moves[0].toName);
    if (takers.length >= 2) return { swapId: created.body._id as string, shift, owner, takers };
    await owner.post(`/api/v1/swaps/${created.body._id}/cancel`);
  }
  throw new Error("no contested shift found");
}

describe("concurrency", () => {
  it(`gives a swap to exactly one of ${ACCEPT_PARALLEL} simultaneous accepts, ${ACCEPT_RUNS} times in a row`, async () => {
    let doubleAssignments = 0;
    for (let run = 0; run < ACCEPT_RUNS; run++) {
      const env = await publishedWideOpenWeek();
      const { swapId, takers } = await contestedSwap(env);
      const agents = await Promise.all(takers.map((name) => login(env.app, emailOf(name))));
      const results = await Promise.all(
        Array.from({ length: ACCEPT_PARALLEL }, (_, i) => agents[i % agents.length].post(`/api/v1/swaps/${swapId}/accept`)),
      );
      const winners = results.filter((r) => r.status === 200);
      expect(results.filter((r) => r.status === 409)).toHaveLength(ACCEPT_PARALLEL - 1);
      if (winners.length !== 1) doubleAssignments++;
      const stored = await env.db.swaps.findOne({ _id: swapId });
      expect(stored!.status).toBe("pending_approval");
      expect(stored!.steps).toHaveLength(1);
    }
    expect(doubleAssignments).toBe(0);
  }, 300_000);

  it(`lets exactly one claim win out of ${CLAIM_REQUESTS} concurrent requests over HTTP`, async () => {
    const env = await setup({ wideOpen: true });
    const manager = await login(env.app, "manager@shiftpilot.dev");
    const gen = await manager.post("/api/v1/schedules/generate").send({ locationId: env.locationId, weekStart: env.weekStart });
    const target = gen.body.shifts.find((s: any) => s.assignedUserId && s.requiredCert === null);
    await manager.patch(`/api/v1/shifts/${target._id}`).send({ assignedUserId: null, version: target.version });
    await manager.post(`/api/v1/schedules/${gen.body.schedule._id}/publish`);

    const server = env.app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const workers = await env.db.users.find({ role: "worker" });
      const cookies: string[] = [];
      for (const w of workers) {
        const res = await fetch(`${base}/api/v1/auth/login`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: w.email, password: "shiftpilot" }),
        });
        cookies.push(res.headers.get("set-cookie")!.split(";")[0]);
      }
      const statuses = await Promise.all(Array.from({ length: CLAIM_REQUESTS }, (_, i) =>
        fetch(`${base}/api/v1/shifts/${target._id}/claim`, { method: "POST", headers: { cookie: cookies[i % cookies.length] } })
          .then(async (r) => { await r.arrayBuffer(); return r.status; }),
      ));
      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      expect(statuses.filter((s) => s !== 200 && s !== 409)).toEqual([]);
      const shift = await env.db.shifts.findOne({ _id: target._id });
      expect(shift!.assignedUserId).not.toBeNull();
      expect(await env.db.audit.count({ action: "shift.claim", entityId: target._id })).toBe(1);
    } finally {
      server.close();
    }
  }, 120_000);

  it("never half-applies a swap when approve and cancel race, 50 times", async () => {
    for (let run = 0; run < 50; run++) {
      const env = await publishedWideOpenWeek();
      const { swapId, shift, owner, takers } = await contestedSwap(env);
      const taker = await login(env.app, emailOf(takers[0]));
      await taker.post(`/api/v1/swaps/${swapId}/accept`).expect(200);

      const [approve, cancel] = await Promise.all([
        env.manager.post(`/api/v1/swaps/${swapId}/approve`),
        owner.post(`/api/v1/swaps/${swapId}/cancel`),
      ]);
      expect([approve.status, cancel.status].filter((s) => s === 200)).toHaveLength(1);

      const swap = (await env.db.swaps.findOne({ _id: swapId }))!;
      const after = (await env.db.shifts.findOne({ _id: shift._id }))!;
      if (swap.status === "approved") expect(after.assignedUserId).toBe(swap.steps[0].toUserId);
      else {
        expect(swap.status).toBe("cancelled");
        expect(after.assignedUserId).toBe(shift.assignedUserId);
      }
    }
  }, 300_000);

  it("never leaves a shift unassigned mid-swap, so a claim can't sneak in", async () => {
    const env = await publishedWideOpenWeek();
    const [a, b] = env.shifts.filter((s) => s.assignedUserId && s.assignedUserId !== env.shifts[0].assignedUserId);
    const seen: (string | null)[] = [];
    const original = env.db.shifts.findOneAndUpdate.bind(env.db.shifts);
    env.db.shifts.findOneAndUpdate = async (filter, update) => {
      const result = await original(filter, update);
      if (result) seen.push(result.assignedUserId);
      return result;
    };
    await applySteps(env.ctx, [
      { shiftId: a._id, fromUserId: a.assignedUserId, toUserId: b.assignedUserId },
      { shiftId: b._id, fromUserId: b.assignedUserId, toUserId: a.assignedUserId },
    ]);
    expect(seen).not.toContain(null);
  });

  it("undoes earlier moves when a later one finds the schedule changed", async () => {
    const env = await publishedWideOpenWeek();
    const [a, b] = env.shifts.filter((s) => s.assignedUserId);
    await expect(applySteps(env.ctx, [
      { shiftId: a._id, fromUserId: a.assignedUserId, toUserId: "u-maya" },
      { shiftId: b._id, fromUserId: "u-somebody-else", toUserId: "u-leo" },
    ])).rejects.toThrow(/schedule changed/);
    expect((await env.db.shifts.findOne({ _id: a._id }))!.assignedUserId).toBe(a.assignedUserId);
    expect((await env.db.shifts.findOne({ _id: b._id }))!.assignedUserId).toBe(b.assignedUserId);
  });
});
