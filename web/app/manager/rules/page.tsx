"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, CardHeader, EmptyState, errorText, PageHeader, Spinner, toast } from "@/components/ui";
import { useLocationId } from "@/components/useLocation";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/time";

interface Rule { _id: string; text: string; readback: string; spec: { type: string }; createdAt: string }
interface Parsed { status: "parsed" | "needs_clarification" | "unsupported"; spec: { type: string } | null; readback: string; message: string; mode: string }

const TYPE_NAMES: Record<string, string> = {
  max_consecutive: "Max in a row",
  min_rest: "Rest between shifts",
  unavailable: "Time off",
  max_shifts_per_day: "Shifts per day",
  not_together: "Keep apart",
  prefer: "Preference",
};

const EXAMPLES = [
  "Maya can't work Fridays",
  "Nobody works more than one shift a day",
  "Don't schedule Leo and Sam together",
  "Ana prefers morning shifts",
  "Pay everyone overtime on Sundays",
];

export default function RulesPage() {
  return (
    <AppShell role="manager">
      <Rules />
    </AppShell>
  );
}

function Rules() {
  const locationId = useLocationId();
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<(Parsed & { text: string }) | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (locationId) setRules(await api.get<Rule[]>(`/rules?locationId=${locationId}`));
  }, [locationId]);
  useEffect(() => {
    load();
  }, [load]);

  async function parse(e?: FormEvent, example?: string) {
    e?.preventDefault();
    const draft = (example ?? text).trim();
    if (!draft) return;
    setText(draft);
    setBusy("parse");
    try {
      const parsed = await api.post<Parsed>("/rules/parse", { locationId, text: draft });
      setPreview({ ...parsed, text: draft });
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!preview?.spec) return;
    setBusy("save");
    try {
      await api.post("/rules", { locationId, text: preview.text, spec: preview.spec, readback: preview.readback });
      toast("Rule saved. It applies the next time you generate or change a schedule.");
      setPreview(null);
      setText("");
      await load();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  async function remove(rule: Rule) {
    if (!confirm(`Remove "${rule.readback}"?`)) return;
    setBusy(rule._id);
    try {
      await api.del(`/rules/${rule._id}`);
      await load();
      toast("Rule removed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Rules" subtitle="Write a rule the way you'd say it. ShiftPilot turns it into one of a fixed set of rule types and reads it back to you before anything is saved." />

      <Card className="mb-6 p-5">
        <form onSubmit={parse} className="flex flex-col gap-3 sm:flex-row">
          <input value={text} onChange={(e) => { setText(e.target.value); setPreview(null); }} placeholder="e.g. Maya can't work Fridays" className="flex-1" maxLength={300} />
          <Button type="submit" variant="secondary" busy={busy === "parse"} disabled={!text.trim()}>Preview rule</Button>
        </form>
        <div className="mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((ex) => (
            <button key={ex} onClick={() => parse(undefined, ex)} className="rounded-full border border-ink-300 px-3 py-1 text-xs text-ink-700 hover:border-brand-500 hover:text-brand-700">{ex}</button>
          ))}
        </div>

        {preview && (
          <div className={`mt-5 rounded-lg border px-4 py-4 ${preview.status === "parsed" ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
            {preview.status === "parsed" ? (
              <>
                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Here&apos;s how I understood it</p>
                <p className="mt-1 text-base font-medium text-ink-900">{preview.readback}</p>
                <p className="mt-2 text-xs text-ink-500">Type: {TYPE_NAMES[preview.spec!.type] ?? preview.spec!.type} · parser: {preview.mode}</p>
                <pre className="mt-2 overflow-x-auto rounded-md bg-white/70 px-3 py-2 font-mono text-xs text-ink-700">{JSON.stringify(preview.spec, null, 2)}</pre>
                <div className="mt-3 flex gap-2">
                  <Button onClick={save} busy={busy === "save"}>Yes, save this rule</Button>
                  <Button variant="ghost" onClick={() => setPreview(null)}>No, let me rephrase</Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">{preview.status === "unsupported" ? "Not something ShiftPilot can enforce" : "I need a bit more"}</p>
                <p className="mt-1 text-sm text-ink-900">{preview.message}</p>
              </>
            )}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Active rules" subtitle="Checked by the solver, by every swap and claim, and by every manual change" />
        {!rules && <Spinner />}
        {rules?.length === 0 && <EmptyState title="No custom rules yet" body="Built-in rules (certifications, availability, no overlaps, weekly hour caps) always apply." />}
        <ul className="divide-y divide-ink-100">
          {rules?.map((r) => (
            <li key={r._id} className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div>
                <p className="text-sm font-medium text-ink-900">{r.readback}</p>
                <p className="mt-0.5 text-xs text-ink-500">
                  <Badge>{TYPE_NAMES[r.spec.type] ?? r.spec.type}</Badge> <span className="ml-1">&ldquo;{r.text}&rdquo; · {timeAgo(r.createdAt)}</span>
                </p>
              </div>
              <Button variant="ghost" busy={busy === r._id} onClick={() => remove(r)}>Remove</Button>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
