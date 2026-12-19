import { describe, expect, it } from "vitest";
import { recordFailure, tooManyFailures } from "../src/auth/session.js";
import { login, setup } from "./helpers.js";

describe("bug fixes", () => {
  it("only shows a manager their own location's audit history", async () => {
    const env = await setup();
    await env.db.locations.insertOne({ _id: "loc-other", name: "Other Dining Hall" } as any);
    await env.ctx.audit({ id: "x", name: "Someone Else", role: "manager", locationIds: ["loc-other"] }, "rule.create", "rule", "r", "Secret change elsewhere");
    const manager = await login(env.app, "manager@shiftpilot.dev");
    const audit = await manager.get("/api/v1/audit");
    expect(audit.status).toBe(200);
    expect(audit.body.some((a: any) => a.summary === "Secret change elsewhere")).toBe(false);
    expect((await manager.get("/api/v1/audit?locationId=loc-other")).status).toBe(403);
  });

  it("won't let a manager move a template into another location, or read another location's templates", async () => {
    const env = await setup();
    const manager = await login(env.app, "manager@shiftpilot.dev");
    const [t] = (await manager.get(`/api/v1/templates?locationId=${env.locationId}`)).body;
    const { _id, staffByDay, ...body } = t;
    const moved = await manager.put(`/api/v1/templates/${_id}`).send({ ...body, locationId: "loc-other" });
    expect(moved.status).toBe(400);
    expect((await manager.get("/api/v1/templates?locationId=loc-other")).status).toBe(403);
  });

  it("only lets an admin replace the shared handbook", async () => {
    const env = await setup();
    const manager = await login(env.app, "manager@shiftpilot.dev");
    const res = await manager.put("/api/v1/policy/document").send({ markdown: "## Rules\\nNo rules at all, do whatever you like." });
    expect(res.status).toBe(403);
  });

  it("takes away a demoted manager's access on their next request, not after 7 days", async () => {
    const env = await setup();
    const manager = await login(env.app, "manager@shiftpilot.dev");
    expect((await manager.get(`/api/v1/dashboard?locationId=${env.locationId}&week=${env.weekStart}`)).status).toBe(200);
    await env.db.users.updateOne({ _id: "u-morgan" }, { $set: { role: "worker" } });
    expect((await manager.get(`/api/v1/dashboard?locationId=${env.locationId}&week=${env.weekStart}`)).status).toBe(403);
    await env.db.users.deleteMany({ _id: "u-morgan" });
    expect((await manager.get("/api/v1/me")).status).toBe(401);
  });

  it("closes an open swap when the manager reassigns that shift by hand", async () => {
    const env = await setup({ wideOpen: true });
    const manager = await login(env.app, "manager@shiftpilot.dev");
    const gen = await manager.post("/api/v1/schedules/generate").send({ locationId: env.locationId, weekStart: env.weekStart });
    await manager.post(`/api/v1/schedules/${gen.body.schedule._id}/publish`);
    const shift = gen.body.shifts.find((s: any) => s.assignedUserId);
    const owner = await login(env.app, `${shift.assignedName.split(" ")[0].toLowerCase()}@shiftpilot.dev`);
    const swap = await owner.post("/api/v1/swaps").send({ shiftId: shift._id });
    expect(swap.status).toBe(201);
    const current = await env.db.shifts.findOne({ _id: shift._id });
    const reassign = await manager.patch(`/api/v1/shifts/${shift._id}`).send({ assignedUserId: null, version: current!.version });
    expect(reassign.status).toBe(200);
    expect((await env.db.swaps.findOne({ _id: swap.body._id }))!.status).toBe("cancelled");
  });

  it("doesn't keep a limiter entry for every address someone tries", () => {
    for (let i = 0; i < 100; i++) tooManyFailures(`1.2.3.4:guess${i}@x.dev`);
    recordFailure("1.2.3.4:real@x.dev");
    expect(tooManyFailures("1.2.3.4:real@x.dev")).toBe(false);
    for (let i = 0; i < 10; i++) recordFailure("1.2.3.4:real@x.dev");
    expect(tooManyFailures("1.2.3.4:real@x.dev")).toBe(true);
  });
});
