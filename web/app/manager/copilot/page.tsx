"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, errorText, PageHeader, toast } from "@/components/ui";
import { useLocationId } from "@/components/useLocation";
import { WeekPicker, useInitialWeek } from "@/components/WeekPicker";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/time";

interface Change { shiftId: string; shiftLabel: string; fromUserId: string | null; fromName?: string | null; toUserId: string; toName: string; reason?: string }
interface Run {
  _id: string;
  message: string;
  reply: string;
  changes: Change[];
  steps: { tool: string; args: Record<string, unknown>; result: string }[];
  mode: string;
  status: "proposed" | "approved" | "rejected";
  createdAt: string;
  weekStart: string;
}

const EXAMPLES = [
  "Emma is out Saturday, cover her shifts",
  "Kai is sick Sunday, cover his shifts and keep Vishank under 20 hours",
  "Who can work Saturday dinner?",
  "Why does Vishank have Saturday dinner?",
];

export default function CopilotPage() {
  return (
    <AppShell role="manager">
      <Copilot />
    </AppShell>
  );
}

function Copilot() {
  const locationId = useLocationId();
  const [week, setWeek] = useState(useInitialWeek());
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);

  useEffect(() => {
    api.get<Run[]>("/copilot/runs").then(setRuns);
  }, []);

  async function ask(e?: FormEvent, text?: string) {
    e?.preventDefault();
    const msg = (text ?? message).trim();
    if (!msg) return;
    setBusy("ask");
    try {
      const run = await api.post<Run>("/copilot", { locationId, weekStart: week, message: msg });
      setRuns((r) => [run, ...r]);
      setMessage("");
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  async function decide(run: Run, action: "approve" | "reject") {
    setBusy(`${action}:${run._id}`);
    try {
      await api.post(`/copilot/${run._id}/${action}`);
      setRuns((rs) => rs.map((r) => (r._id === run._id ? { ...r, status: action === "approve" ? "approved" : "rejected" } : r)));
      toast(action === "approve" ? "Changes applied to the schedule" : "Proposal dismissed");
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Copilot"
        subtitle="Ask for schedule changes in plain English. The copilot can only look things up and propose changes. Nothing changes until you approve, and the rules engine checks every change again when you do."
        actions={<WeekPicker week={week} onChange={setWeek} />}
      />

      <Card className="mb-6 p-5">
        <form onSubmit={ask} className="flex flex-col gap-3 sm:flex-row">
          <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Emma is out Saturday, cover her shifts" className="flex-1" maxLength={500} />
          <Button type="submit" busy={busy === "ask"} disabled={!message.trim()}>Ask copilot</Button>
        </form>
        <div className="mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((ex) => (
            <button key={ex} onClick={() => ask(undefined, ex)} disabled={busy === "ask"}
              className="rounded-full border border-ink-300 bg-white px-3 py-1 text-xs text-ink-700 hover:border-brand-500 hover:text-brand-700">{ex}</button>
          ))}
        </div>
      </Card>

      <div className="space-y-4">
        {runs.length === 0 && <p className="text-sm text-ink-500">Your requests and the copilot&apos;s proposals show up here.</p>}
        {runs.map((run) => (
          <Card key={run._id}>
            <div className="border-b border-ink-100 px-5 py-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs text-ink-500">You asked · {timeAgo(run.createdAt)} · week of {run.weekStart}</p>
                  <p className="mt-0.5 text-sm font-medium text-ink-900">{run.message}</p>
                </div>
                <Badge color={run.status === "approved" ? "green" : run.status === "rejected" ? "gray" : run.changes.length ? "amber" : "blue"}>
                  {run.status === "proposed" ? (run.changes.length ? "Waiting for you" : "Answer") : run.status}
                </Badge>
              </div>
            </div>
            <div className="grid gap-0 lg:grid-cols-[1fr_320px]">
              <div className="px-5 py-4">
                <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-brand-600">✦ Copilot <span className="font-normal normal-case text-ink-500">({run.mode})</span></p>
                <p className="mt-1.5 whitespace-pre-line text-sm text-ink-900">{run.reply}</p>
                {run.changes.length > 0 && (
                  <div className="mt-4 rounded-lg border border-ink-100">
                    <p className="border-b border-ink-100 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-ink-500">Proposed changes</p>
                    <ul className="divide-y divide-ink-100">
                      {run.changes.map((c) => (
                        <li key={c.shiftId} className="px-3 py-2 text-sm text-ink-700">
                          <span className="font-medium text-ink-900">{c.shiftLabel}</span>: {c.fromName ?? "unfilled"} → <span className="font-medium text-emerald-700">{c.toName}</span>
                          {c.reason && <span className="block text-xs text-ink-500">{c.reason}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {run.status === "proposed" && run.changes.length > 0 && (
                  <div className="mt-4 flex gap-2">
                    <Button busy={busy === `approve:${run._id}`} onClick={() => decide(run, "approve")}>Approve and apply</Button>
                    <Button variant="secondary" busy={busy === `reject:${run._id}`} onClick={() => decide(run, "reject")}>Dismiss</Button>
                  </div>
                )}
              </div>
              <div className="border-t border-ink-100 bg-ink-50 px-5 py-4 lg:border-l lg:border-t-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">What it looked up ({run.steps.length})</p>
                <ol className="mt-2 space-y-2">
                  {run.steps.map((s, i) => (
                    <li key={i} className="text-xs">
                      <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-brand-700 ring-1 ring-ink-100">{s.tool}</code>
                      <span className="ml-1 text-ink-500">
                        {Object.entries(s.args).filter(([k]) => !["shiftId", "toUserId", "userId"].includes(k)).map(([, v]) => String(v)).join(", ")}
                      </span>
                      <p className="mt-0.5 text-ink-700">{s.result}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

