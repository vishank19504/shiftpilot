import autocannon from "autocannon";
import { writeFileSync } from "node:fs";

const API = process.env.API ?? "http://localhost:4000";
const SECONDS = Number(process.env.SECONDS ?? 20);
const CONNECTIONS = Number(process.env.CONNECTIONS ?? 50);

async function cookieFor(email: string) {
  const res = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "shiftpilot" }),
  });
  if (!res.ok) throw new Error(`login failed for ${email}: ${res.status}`);
  return res.headers.get("set-cookie")!.split(";")[0];
}

function weekStart(): string {
  const now = new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()) + "T12:00:00Z");
  now.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  return now.toISOString().slice(0, 10);
}

const manager = await cookieFor("manager@shiftpilot.dev");
const worker = await cookieFor("vishank@shiftpilot.dev");
const week = weekStart();
const targets = [
  { name: "manager dashboard", path: `/api/v1/dashboard?locationId=loc-hillside&week=${week}`, cookie: manager },
  { name: "week schedule", path: `/api/v1/schedules?locationId=loc-hillside&week=${week}`, cookie: manager },
  { name: "worker's own shifts", path: `/api/v1/me/shifts?week=${week}`, cookie: worker },
  { name: "open swaps", path: "/api/v1/swaps?scope=available", cookie: worker },
];

const results = [];
for (const t of targets) {
  const r = await autocannon({ url: `${API}${t.path}`, connections: CONNECTIONS, duration: SECONDS, headers: { cookie: t.cookie } });
  const row = {
    endpoint: t.name, requests: r.requests.total, errors: r.errors + r.non2xx, rps: Math.round(r.requests.average),
    p50ms: r.latency.p50, p95ms: 0, p99ms: r.latency.p99,
  };
  const p90 = r.latency.p90, p975 = r.latency.p97_5;
  row.p95ms = Math.round(p90 + ((p975 - p90) * (95 - 90)) / (97.5 - 90));
  results.push(row);
  console.log(row);
}
const out = { date: new Date().toISOString().slice(0, 10), api: API, connections: CONNECTIONS, secondsPerEndpoint: SECONDS, results };
writeFileSync("load-test.json", JSON.stringify(out, null, 2));
