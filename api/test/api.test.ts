import request from "supertest";
import { describe, expect, it } from "vitest";
import { login, setup } from "./helpers.js";

async function publishedWeek() {
  const env = await setup({ wideOpen: true });
  const manager = await login(env.app, "manager@shiftpilot.dev");
  const gen = await manager.post("/api/v1/schedules/generate").send({ locationId: env.locationId, weekStart: env.weekStart });
  expect(gen.status).toBe(200);
  const pub = await manager.post(`/api/v1/schedules/${gen.body.schedule._id}/publish`);
  expect(pub.status).toBe(200);
  return { ...env, manager, view: pub.body };
}

describe("auth and permissions", () => {
  it("rejects a wrong password with a generic message", async () => {
    const { app } = await setup();
    const res = await request(app).post("/api/v1/auth/login").send({ email: "maya@shiftpilot.dev", password: "nope" });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Email or password is incorrect.");
  });

  it("sets an httpOnly session cookie and returns the user without the password hash", async () => {
    const { app } = await setup();
    const res = await request(app).post("/api/v1/auth/login").send({ email: "maya@shiftpilot.dev", password: "shiftpilot" });
    expect(res.headers["set-cookie"][0]).toMatch(/HttpOnly/);
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it("blocks workers from manager actions on the server", async () => {
    const { app, locationId, weekStart } = await setup();
    const worker = await login(app, "maya@shiftpilot.dev");
    expect((await worker.post("/api/v1/schedules/generate").send({ locationId, weekStart })).status).toBe(403);
    expect((await worker.get("/api/v1/audit")).status).toBe(403);
    expect((await request(app).get("/api/v1/me")).status).toBe(401);
  });

  it("validates request bodies", async () => {
    const { app, locationId } = await setup();
    const manager = await login(app, "manager@shiftpilot.dev");
    const res = await manager.post("/api/v1/schedules/generate").send({ locationId, weekStart: "2027-01-05" });
    expect(res.status).toBe(400);
  });

  it("lets a manager add a worker who can sign in and appears on the team", async () => {
    const { app, locationId, weekStart } = await setup();
    const manager = await login(app, "manager@shiftpilot.dev");
    const details = { name: "Alex Rivera", email: "Alex@example.com", password: "local-test-password" };

    const added = await manager.post(`/api/v1/locations/${locationId}/workers`).send(details);
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      name: details.name,
      email: "alex@example.com",
      role: "worker",
      locationIds: [locationId],
    });
    expect(added.body.password).toBeUndefined();
    expect(added.body.passwordHash).toBeUndefined();

    const session = await request(app).post("/api/v1/auth/login").send({ email: details.email, password: details.password });
    expect(session.status).toBe(200);
    expect(session.body.user._id).toBe(added.body._id);
    const schedule = await manager.get(`/api/v1/dashboard?locationId=${locationId}&week=${weekStart}`);
    expect(schedule.body.team).toContainEqual(expect.objectContaining({ id: added.body._id, name: details.name, minutes: 0 }));
    expect(schedule.body.recentActivity).toContainEqual(expect.objectContaining({ summary: "Created worker Alex Rivera" }));
  });

  it("keeps worker creation scoped to authorized managers and their locations", async () => {
    const { app, db, locationId } = await setup();
    const manager = await login(app, "manager@shiftpilot.dev");
    const worker = await login(app, "maya@shiftpilot.dev");
    const details = { name: "Alex Rivera", email: "alex@example.com", password: "local-test-password" };
    const path = `/api/v1/locations/${locationId}/workers`;
    await db.locations.insertOne({ _id: "another-location", name: "Another location" });

    expect((await request(app).post(path).send(details)).status).toBe(401);
    expect((await worker.post(path).send(details)).status).toBe(403);
    expect((await manager.post("/api/v1/locations/another-location/workers").send(details)).status).toBe(403);
    expect((await manager.post(path).send({ ...details, role: "admin" })).status).toBe(400);
    expect((await manager.post(path).send({ ...details, locationIds: ["another-location"] })).status).toBe(400);
    expect((await manager.post("/api/v1/users").send({ ...details, role: "admin" })).status).toBe(403);
    expect(await db.users.count({ email: details.email })).toBe(0);
  });

  it("creates one worker when the same email is submitted twice", async () => {
    const { app, db, locationId } = await setup();
    const manager = await login(app, "manager@shiftpilot.dev");
    const path = `/api/v1/locations/${locationId}/workers`;
    const details = { name: "Alex Rivera", email: "alex@example.com", password: "local-test-password" };
    const responses = await Promise.all([
      manager.post(path).send(details),
      manager.post(path).send({ ...details, email: "Alex@EXAMPLE.com" }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await db.users.count({ email: details.email })).toBe(1);
  });
});

describe("scheduling", () => {
  it("generates, publishes and shows workers only published weeks", async () => {
    const env = await setup();
    const manager = await login(env.app, "manager@shiftpilot.dev");
    const worker = await login(env.app, "maya@shiftpilot.dev");
    const gen = await manager.post("/api/v1/schedules/generate").send({ locationId: env.locationId, weekStart: env.weekStart });
    expect(gen.body.coverage.total).toBeGreaterThan(40);
    const hidden = await worker.get(`/api/v1/schedules?locationId=${env.locationId}&week=${env.weekStart}`);
    expect(hidden.body.shifts).toHaveLength(0);
    await manager.post(`/api/v1/schedules/${gen.body.schedule._id}/publish`);
    const visible = await worker.get(`/api/v1/schedules?locationId=${env.locationId}&week=${env.weekStart}`);
    expect(visible.body.shifts.length).toBe(gen.body.coverage.total);
  });

  it("refuses a manual reassignment that breaks a rule, and stale edits", async () => {
    const { manager, view } = await publishedWeek();
    const grill = view.shifts.find((s: any) => s.requiredCert === "Food Handler" && s.assignedUserId);
    const busy = view.shifts.find((s: any) => s.assignedUserId && s.assignedUserId !== grill.assignedUserId
      && s.date === grill.date && s.startMin < grill.endMin && grill.startMin < s.endMin);
    const clash = await manager.patch(`/api/v1/shifts/${grill._id}`).send({ assignedUserId: busy.assignedUserId, version: grill.version });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatch(/already working/);

    const ok = await manager.patch(`/api/v1/shifts/${grill._id}`).send({ assignedUserId: null, version: grill.version });
    expect(ok.status).toBe(200);
    const stale = await manager.patch(`/api/v1/shifts/${grill._id}`).send({ assignedUserId: null, version: grill.version });
    expect(stale.status).toBe(409);
  });

  it("records an audit trail", async () => {
    const { manager } = await publishedWeek();
    const audit = await manager.get("/api/v1/audit");
    expect(audit.body.map((a: any) => a.action)).toEqual(expect.arrayContaining(["schedule.generate", "schedule.publish"]));
  });
});

describe("swap workflow", () => {
  async function postSwap() {
    const env = await publishedWeek();
    const mine = env.view.shifts.find((s: any) => s.assignedUserId === "u-maya");
    const maya = await login(env.app, "maya@shiftpilot.dev");
    const created = await maya.post("/api/v1/swaps").send({ shiftId: mine._id, message: "can't make it" });
    expect(created.status).toBe(201);
    const options = await env.manager.get(`/api/v1/swaps/${created.body._id}/options`);
    return { ...env, maya, swap: created.body, shift: mine, options: options.body };
  }

  it("goes open -> accepted -> pending approval -> approved, and moves the shift", async () => {
    const env = await postSwap();
    const direct = env.options.find((o: any) => o.kind === "direct");
    expect(direct).toBeDefined();
    const takerEmail = `${direct.moves[0].toName.split(" ")[0].toLowerCase()}@shiftpilot.dev`;
    const taker = await login(env.app, takerEmail);
    const accepted = await taker.post(`/api/v1/swaps/${env.swap._id}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe("pending_approval");
    expect(accepted.body.history.map((h: any) => h.to)).toEqual(["open", "accepted", "pending_approval"]);

    const approved = await env.manager.post(`/api/v1/swaps/${env.swap._id}/approve`);
    expect(approved.status).toBe(200);
    const week = await env.manager.get(`/api/v1/schedules?locationId=${env.locationId}&week=${env.weekStart}`);
    expect(week.body.shifts.find((s: any) => s._id === env.shift._id).assignedUserId).toBe(direct.moves[0].toUserId);
  });

  it("rejects transitions the state machine doesn't allow", async () => {
    const env = await postSwap();
    expect((await env.manager.post(`/api/v1/swaps/${env.swap._id}/approve`)).status).toBe(409);
    expect((await env.maya.post(`/api/v1/swaps/${env.swap._id}/cancel`)).status).toBe(200);
    expect((await env.maya.post(`/api/v1/swaps/${env.swap._id}/cancel`)).status).toBe(409);
  });

  it("won't let a requester accept their own swap or post someone else's shift", async () => {
    const env = await postSwap();
    expect((await env.maya.post(`/api/v1/swaps/${env.swap._id}/accept`)).status).toBe(400);
    const notMine = env.view.shifts.find((s: any) => s.assignedUserId && s.assignedUserId !== "u-maya");
    expect((await env.maya.post("/api/v1/swaps").send({ shiftId: notMine._id })).status).toBe(403);
  });

  it("parses a plain-English request through the AI service", async () => {
    const env = await publishedWeek();
    const maya = await login(env.app, "maya@shiftpilot.dev");
    const res = await maya.post("/api/v1/swaps/parse").send({ message: "can't do thursday" });
    expect(res.status).toBe(200);
    expect(res.body.intent).toBe("give_away");
  });
});
