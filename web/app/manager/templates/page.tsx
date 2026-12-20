"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, CardHeader, errorText, PageHeader, Spinner, toast } from "@/components/ui";
import { useLocationId } from "@/components/useLocation";
import { api } from "@/lib/api";
import { DAYS, fmtRange, fmtTime, hours, minutesOptions } from "@/lib/time";

interface Template {
  _id: string;
  label: string;
  days: number[];
  startMin: number;
  endMin: number;
  staffNeeded: number;
  staffByDay?: Record<string, number>;
  requiredCert: string | null;
  tags: string[];
}

type Draft = Omit<Template, "_id"> & { _id?: string };

const BLANK: Draft = { label: "", days: [0, 1, 2, 3, 4], startMin: 660, endMin: 840, staffNeeded: 2, requiredCert: null, tags: [] };
const CERTS = ["Food Handler", "Allergen"];
const TAGS = ["opening", "closing"];

export default function TemplatesPage() {
  return (
    <AppShell role="manager">
      <Templates />
    </AppShell>
  );
}

function Templates() {
  const locationId = useLocationId();
  const [rows, setRows] = useState<Template[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (locationId) setRows(await api.get<Template[]>(`/templates?locationId=${locationId}`));
  }, [locationId]);
  useEffect(() => {
    load();
  }, [load]);

  async function save() {
    if (!draft) return;
    setBusy(true);
    try {
      const { label, days, startMin, endMin, staffNeeded, requiredCert, tags } = draft;
      const body = { locationId, label, days, startMin, endMin, staffNeeded, requiredCert, tags };
      if (draft._id) await api.put(`/templates/${draft._id}`, body);
      else await api.post("/templates", body);
      toast("Template saved. Generate a week to use it.");
      setDraft(null);
      await load();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  async function remove(t: Template) {
    if (!confirm(`Delete the ${t.label} template? Existing schedules keep their shifts.`)) return;
    await api.del(`/templates/${t._id}`);
    toast("Template deleted");
    await load();
  }

  let perWeek = 0;
  for (const template of rows ?? []) {
    const seats = template.days.reduce((total, day) => {
      return total + (template.staffByDay?.[String(day)] ?? template.staffNeeded);
    }, 0);
    perWeek += seats;
  }
  const toggle = <T,>(list: T[], value: T) => (
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
  );

  return (
    <>
      <PageHeader title="Shift templates" subtitle={rows ? `${rows.length} templates make ${perWeek} shifts a week. The solver fills these every time you generate a schedule.` : undefined}
        actions={<Button onClick={() => setDraft({ ...BLANK })}>New template</Button>} />

      {draft && (
        <Card className="mb-6">
          <CardHeader title={draft._id ? `Edit ${draft.label}` : "New template"} />
          <div className="grid gap-5 px-5 py-5 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label>Name</label>
              <input value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="e.g. Late Grill" maxLength={40} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label>People needed</label>
              <input type="number" min={1} max={10} value={draft.staffNeeded} onChange={(e) => setDraft({ ...draft, staffNeeded: Number(e.target.value) })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label>Starts</label>
              <select value={draft.startMin} onChange={(e) => setDraft({ ...draft, startMin: Number(e.target.value) })}>
                {minutesOptions.slice(0, -1).map((m) => <option key={m} value={m}>{fmtTime(m)}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label>Ends</label>
              <select value={draft.endMin} onChange={(e) => setDraft({ ...draft, endMin: Number(e.target.value) })}>
                {minutesOptions.slice(1).map((m) => <option key={m} value={m}>{fmtTime(m)}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1.5 md:col-span-2">
              <label>Days</label>
              <div className="flex flex-wrap gap-2">
                {DAYS.map((d, i) => (
                  <button key={d} type="button" onClick={() => setDraft({ ...draft, days: toggle(draft.days, i).sort() })}
                    className={`rounded-lg px-3 py-1.5 text-sm ${draft.days.includes(i) ? "bg-brand-600 text-white" : "bg-ink-100 text-ink-700"}`}>{d}</button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label>Certification required</label>
              <select value={draft.requiredCert ?? ""} onChange={(e) => setDraft({ ...draft, requiredCert: e.target.value || null })}>
                <option value="">None</option>
                {CERTS.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label>Tags (used by rules like &ldquo;max closings in a row&rdquo;)</label>
              <div className="flex gap-2">
                {TAGS.map((t) => (
                  <button key={t} type="button" onClick={() => setDraft({ ...draft, tags: toggle(draft.tags, t) })}
                    className={`rounded-lg px-3 py-1.5 text-sm ${draft.tags.includes(t) ? "bg-brand-600 text-white" : "bg-ink-100 text-ink-700"}`}>{t}</button>
                ))}
              </div>
            </div>
          </div>
          <div className="flex justify-between border-t border-ink-100 px-5 py-4">
            <p className="text-sm text-ink-500">
              {draft._id && draft.staffByDay && Object.keys(draft.staffByDay).length > 0 && (
                <span className="mr-2 text-amber-700">Saving replaces the per-day staffing applied from the forecast.</span>
              )}
              {draft.endMin > draft.startMin ? `${hours(draft.endMin - draft.startMin)} shift · ${draft.days.length * draft.staffNeeded} shifts a week` : "End must be after start"}
            </p>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
              <Button onClick={save} busy={busy} disabled={!draft.label || !draft.days.length || draft.endMin <= draft.startMin}>Save template</Button>
            </div>
          </div>
        </Card>
      )}

      <Card>
        {!rows && <Spinner />}
        {rows && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-500">
              <tr><th className="px-5 py-3">Shift</th><th>Time</th><th>Days</th><th>People</th><th>Needs</th><th></th></tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {rows.map((t) => (
                <tr key={t._id} className="hover:bg-ink-50">
                  <td className="px-5 py-3 font-medium text-ink-900">{t.label} {t.tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}</td>
                  <td className="text-ink-700">{fmtRange(t.startMin, t.endMin)}</td>
                  <td className="text-ink-700">{t.days.map((d) => DAYS[d]).join(" ")}</td>
                  <td className="text-ink-700">
                    {t.staffNeeded}
                    {t.staffByDay && Object.keys(t.staffByDay).length > 0 && (
                      <span className="ml-1 text-xs text-ink-500">({Object.entries(t.staffByDay).map(([d, n]) => `${DAYS[Number(d)]} ${n}`).join(", ")})</span>
                    )}
                  </td>
                  <td>{t.requiredCert ? <Badge color="purple">{t.requiredCert}</Badge> : <span className="text-ink-300">—</span>}</td>
                  <td className="pr-5 text-right">
                    <Button variant="ghost" onClick={() => setDraft({ ...t })}>Edit</Button>
                    <Button variant="ghost" onClick={() => remove(t)}>Delete</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
