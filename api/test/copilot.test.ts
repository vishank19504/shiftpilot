import { describe, expect, it } from "vitest";
import { addDays, today } from "../src/domain/time.js";
import { login, setup } from "./helpers.js";

async function withProposal() {
  const env = await setup({ wideOpen: true });
  const week = env.weekStart;
  const manager = await login(env.app, "manager@shiftpilot.dev");
  const gen = await manager.post("/api/v1/schedules/generate").send({ locationId: env.locationId, weekStart: week });
  const shift = gen.body.shifts.find((s: any) => s.assignedUserId);
  const other = (await env.db.users.find({ role: "worker" })).find((u) => u._id !== shift.assignedUserId)!;
  const sentToAi: any[] = [];
  const realPost = env.ctx.ai.post.bind(env.ctx.ai);
  env.ctx.ai.post = (async (path: string, body: any) => {
    if (path !== "/copilot") return realPost(path, body);
    sentToAi.push(body);
    return {
      reply: "Proposed one change.", mode: "offline", steps: [],
      changes: [{ shiftId: shift._id, shiftLabel: shift.description, fromUserId: shift.assignedUserId,
        fromName: shift.assignedName, toUserId: other._id, toName: other.name }],
    };
  }) as typeof env.ctx.ai.post;
  return { env, manager, shift, other, week, sentToAi };
}

describe("copilot", () => {
  it("writes nothing until a manager approves, then applies exactly the proposal", async () => {
    const { env, manager, shift, other, week } = await withProposal();
    const before = await env.db.shifts.find({});
    const run = await manager.post("/api/v1/copilot").send({ locationId: env.locationId, weekStart: week, message: "cover it" });
    expect(run.status).toBe(200);
    expect(await env.db.shifts.find({})).toEqual(before);

    const approved = await manager.post(`/api/v1/copilot/${run.body._id}/approve`);
    expect(approved.status).toBe(200);
    expect((await env.db.shifts.findOne({ _id: shift._id }))!.assignedUserId).toBe(other._id);
    expect((await manager.post(`/api/v1/copilot/${run.body._id}/approve`)).status).toBe(404);
  });

  it("is only available to managers of that location", async () => {
    const { env, week } = await withProposal();
    const worker = await login(env.app, "maya@shiftpilot.dev");
    const res = await worker.post("/api/v1/copilot").send({ locationId: env.locationId, weekStart: week, message: "cover it" });
    expect(res.status).toBe(403);
  });

  it("tells the AI which shifts have started, and refuses to approve a change to one", async () => {
    const { env, manager, shift, week, sentToAi } = await withProposal();
    await env.db.shifts.updateOne({ _id: shift._id }, { $set: { date: addDays(today(), -1) } });
    const run = await manager.post("/api/v1/copilot").send({ locationId: env.locationId, weekStart: week, message: "cover it" });
    expect(sentToAi[0].lockedShiftIds).toContain(shift._id);
    const approved = await manager.post(`/api/v1/copilot/${run.body._id}/approve`);
    expect(approved.status).toBe(409);
    expect(approved.body.error).toMatch(/already started/);
    expect((await env.db.shifts.findOne({ _id: shift._id }))!.assignedUserId).toBe(shift.assignedUserId);
  });
});
