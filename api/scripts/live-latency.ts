import { writeFileSync } from "node:fs";
import { io } from "socket.io-client";

const API = process.env.API ?? "http://localhost:4000";
const RUNS = Number(process.env.RUNS ?? 50);

async function cookieFor(email: string) {
  const res = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "shiftpilot" }),
  });
  return res.headers.get("set-cookie")!.split(";")[0];
}

const manager = await cookieFor("manager@shiftpilot.dev");
const worker = await cookieFor("maya@shiftpilot.dev");
const socket = io(API, { transports: ["websocket"], extraHeaders: { cookie: worker } });
await new Promise<void>((resolve, reject) => { socket.on("connect", () => resolve()); socket.on("connect_error", reject); });

const now = new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()) + "T12:00:00Z");
now.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7) + 7);
const week = now.toISOString().slice(0, 10);
const call = (method: string, path: string, body?: unknown) =>
  fetch(`${API}/api/v1${path}`, { method, headers: { cookie: manager, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })
    .then((r) => r.json());

let view = await call("GET", `/schedules?locationId=loc-hillside&week=${week}`);
if (!view.schedule) view = await call("POST", "/schedules/generate", { locationId: "loc-hillside", weekStart: week });
const shift = view.shifts.find((s: any) => s.assignedUserId);
const owner = shift.assignedUserId;

const times: number[] = [];
for (let i = 0; i < RUNS; i++) {
  const current = (await call("GET", `/schedules?locationId=loc-hillside&week=${week}`)).shifts.find((s: any) => s._id === shift._id);
  const received = new Promise<number>((resolve) => socket.once("schedule:updated", () => resolve(performance.now())));
  const sent = performance.now();
  await call("PATCH", `/shifts/${shift._id}`, { assignedUserId: current.assignedUserId ? null : owner, version: current.version });
  times.push((await received) - sent);
}
socket.close();
times.sort((a, b) => a - b);
const result = { date: new Date().toISOString().slice(0, 10), runs: RUNS,
  medianMs: Math.round(times[Math.floor(RUNS / 2)] * 10) / 10, p95Ms: Math.round(times[Math.floor(RUNS * 0.95)] * 10) / 10,
  maxMs: Math.round(times[RUNS - 1] * 10) / 10 };
writeFileSync("live-latency.json", JSON.stringify(result, null, 2));
console.log(result);
