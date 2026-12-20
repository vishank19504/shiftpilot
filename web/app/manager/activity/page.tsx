"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Badge, Card, CardHeader, PageHeader, Spinner, StatCard } from "@/components/ui";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/time";
import type { AuditEntry } from "@/lib/types";

interface Trace { at: string; feature: string; provider: string; model: string; latencyMs: number; inputTokens: number; outputTokens: number; costUsd: number; ok: boolean }
interface FeatureSummary { calls: number; failures: number; costUsd: number; p50LatencyMs?: number; p95LatencyMs?: number }
interface Traces { recent: Trace[]; summary: Record<string, FeatureSummary> }

const FEATURE_NAMES: Record<string, string> = {
  swap_parser: "Swap requests",
  rules_parser: "Rules",
  copilot: "Copilot",
  policy_qa: "Handbook Q&A",
  forecast: "Forecast",
};

export default function ActivityPage() {
  return (
    <AppShell role="manager">
      <Activity />
    </AppShell>
  );
}

function Activity() {
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [traces, setTraces] = useState<Traces | null>(null);
  const [tab, setTab] = useState<"audit" | "ai">("audit");

  useEffect(() => {
    api.get<AuditEntry[]>("/audit?limit=150").then(setAudit);
    api.get<Traces>("/ai/traces").then(setTraces);
  }, []);

  const totals = { calls: 0, failures: 0, cost: 0 };
  for (const stats of Object.values(traces?.summary ?? {})) {
    totals.calls += stats.calls;
    totals.failures += stats.failures;
    totals.cost += stats.costUsd;
  }

  return (
    <>
      <PageHeader title="Activity & AI" subtitle="Who changed what, and every AI call with its model, latency and cost." />
      <div className="mb-5 flex gap-1 border-b border-ink-100">
        {(["audit", "ai"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === t ? "border-brand-600 text-brand-700" : "border-transparent text-ink-500 hover:text-ink-700"}`}>
            {t === "audit" ? "Audit log" : "AI calls"}
          </button>
        ))}
      </div>

      {tab === "audit" && (
        <Card>
          {!audit && <Spinner />}
          <ul className="divide-y divide-ink-100">
            {audit?.map((a) => (
              <li key={a._id} className="flex items-start justify-between gap-4 px-5 py-3">
                <div>
                  <p className="text-sm text-ink-900">{a.summary}</p>
                  <p className="text-xs text-ink-500">{a.actorName}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <code className="rounded bg-ink-100 px-1.5 py-0.5 font-mono text-[11px] text-ink-700">{a.action}</code>
                  <span className="w-20 text-right text-xs text-ink-500">{timeAgo(a.at)}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {tab === "ai" && (
        <>
          {!traces && <Spinner />}
          {traces && (
            <>
              <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatCard label="AI calls" value={totals.calls} hint="Since the AI service started" />
                <StatCard label="Failures" value={totals.failures} tone={totals.failures ? "warn" : "good"} hint="Fell back to safe defaults" />
                <StatCard label="Cost" value={`$${totals.cost.toFixed(4)}`} hint="Estimated from token counts" />
                <StatCard label="Mode" value={traces.recent[0]?.provider ?? "—"} hint={traces.recent[0]?.provider === "offline" ? "No API key set; using built-in parsers" : "Live model"} />
              </div>
              <Card className="mb-6">
                <CardHeader title="By feature" />
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-500">
                    <tr><th className="px-5 py-2">Feature</th><th>Calls</th><th>Failures</th><th>p50</th><th>p95</th><th>Cost</th></tr>
                  </thead>
                  <tbody className="divide-y divide-ink-100">
                    {Object.entries(traces.summary).map(([f, s]) => (
                      <tr key={f}>
                        <td className="px-5 py-2.5 font-medium text-ink-900">{FEATURE_NAMES[f] ?? f}</td>
                        <td>{s.calls}</td><td>{s.failures}</td>
                        <td>{s.p50LatencyMs ?? "—"} ms</td><td>{s.p95LatencyMs ?? "—"} ms</td>
                        <td>${s.costUsd.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
              <Card>
                <CardHeader title="Recent calls" />
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-500">
                    <tr><th className="px-5 py-2">When</th><th>Feature</th><th>Model</th><th>Latency</th><th>Tokens in/out</th><th>Status</th></tr>
                  </thead>
                  <tbody className="divide-y divide-ink-100">
                    {traces.recent.map((t, i) => (
                      <tr key={i}>
                        <td className="px-5 py-2 text-ink-500">{timeAgo(t.at)}</td>
                        <td className="text-ink-900">{FEATURE_NAMES[t.feature] ?? t.feature}</td>
                        <td className="font-mono text-xs text-ink-700">{t.model}</td>
                        <td>{t.latencyMs} ms</td>
                        <td>{t.inputTokens}/{t.outputTokens}</td>
                        <td><Badge color={t.ok ? "green" : "red"}>{t.ok ? "ok" : "failed"}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </>
          )}
        </>
      )}
    </>
  );
}
