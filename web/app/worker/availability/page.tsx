"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Button, Card, CardHeader, errorText, PageHeader, Spinner, toast } from "@/components/ui";
import { WeekPicker } from "@/components/WeekPicker";
import { api } from "@/lib/api";
import { addDays, DAYS_LONG, fmtTime, hours, minutesOptions, todayIso, weekStartOf } from "@/lib/time";

interface Slot { day: number; startMin: number; endMin: number }
interface Availability { slots: Slot[]; preferred: Slot[] }

const sameSlot = (a: Slot, b: Slot) => a.day === b.day && a.startMin === b.startMin && a.endMin === b.endMin;
const PRESETS = [
  { label: "Mornings", startMin: 420, endMin: 720 },
  { label: "Afternoons", startMin: 660, endMin: 1020 },
  { label: "Evenings", startMin: 960, endMin: 1380 },
  { label: "All day", startMin: 420, endMin: 1380 },
];

export default function AvailabilityPage() {
  return (
    <AppShell role="worker">
      <AvailabilityEditor />
    </AppShell>
  );
}

function AvailabilityEditor() {
  const [week, setWeek] = useState(addDays(weekStartOf(todayIso()), 7));
  const [data, setData] = useState<Availability | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setData(null);
    const a = await api.get<Availability>(`/availability/me?week=${week}`);
    setData({ slots: a.slots, preferred: a.preferred ?? [] });
    setDirty(false);
  }, [week]);
  useEffect(() => {
    load();
  }, [load]);

  function update(next: Availability) {
    setData(next);
    setDirty(true);
  }

  function editWindow(index: number, change: Partial<Slot>) {
    if (!data) return;
    const before = data.slots[index];
    const after = { ...before, ...change };
    update({
      slots: data.slots.map((slot, i) => i === index ? after : slot),
      preferred: data.preferred.map((slot) => sameSlot(slot, before) ? after : slot),
    });
  }

  function removeWindow(index: number) {
    if (!data) return;
    const removed = data.slots[index];
    update({
      slots: data.slots.filter((_, i) => i !== index),
      preferred: data.preferred.filter((slot) => !sameSlot(slot, removed)),
    });
  }

  function togglePreferred(slot: Slot) {
    if (!data) return;
    const starred = data.preferred.some((preferred) => sameSlot(preferred, slot));
    const preferred = starred
      ? data.preferred.filter((window) => !sameSlot(window, slot))
      : [...data.preferred, slot];
    update({ ...data, preferred });
  }

  async function copyLastWeek() {
    const prev = await api.get<Availability>(`/availability/me?week=${addDays(week, -7)}`);
    update({ slots: prev.slots, preferred: prev.preferred ?? [] });
    toast(prev.slots.length ? "Copied last week. Save to keep it." : "Last week was empty", "info");
  }

  async function save() {
    if (!data) return;
    const bad = data.slots.find((s) => s.endMin <= s.startMin);
    if (bad) return toast(`${DAYS_LONG[bad.day]}: end time must be after start time`, "error");
    setBusy(true);
    try {
      const preferred = data.preferred.filter((p) => data.slots.some((slot) => sameSlot(slot, p)));
      await api.put("/availability/me", { weekStart: week, slots: data.slots, preferred });
      setDirty(false);
      toast("Availability saved. Your manager will use it next time they generate this week.");
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  const total = data?.slots.reduce((sum, s) => sum + Math.max(0, s.endMin - s.startMin), 0) ?? 0;
  const windowsByDay = new Map<number, { slot: Slot; index: number }[]>();
  data?.slots.forEach((slot, index) => {
    const windows = windowsByDay.get(slot.day);
    if (windows) windows.push({ slot, index });
    else windowsByDay.set(slot.day, [{ slot, index }]);
  });

  return (
    <>
      <PageHeader title="Availability" subtitle="When you can work each day. Starred windows are the times you'd most like; the scheduler tries to give you those."
        actions={
          <>
            <WeekPicker week={week} onChange={setWeek} />
            <Button variant="secondary" onClick={copyLastWeek}>Copy last week</Button>
            <Button onClick={save} busy={busy} disabled={!dirty}>{dirty ? "Save changes" : "Saved"}</Button>
          </>
        } />

      {!data && <Spinner />}
      {data && (
        <Card>
          <CardHeader title={`${hours(total)} available this week`} subtitle="Leave a day empty if you can't work it at all." />
          <ul className="divide-y divide-ink-100">
            {DAYS_LONG.map((name, day) => {
              const slots = windowsByDay.get(day) ?? [];
              return (
                <li key={day} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-start">
                  <div className="w-32 shrink-0 pt-2">
                    <p className="text-sm font-semibold text-ink-900">{name}</p>
                    <p className="text-xs text-ink-500">{addDays(week, day)}</p>
                  </div>
                  <div className="flex-1 space-y-2">
                    {slots.length === 0 && <p className="pt-2 text-sm text-ink-500">Not available</p>}
                    {slots.map(({ slot, index }) => {
                      const starred = data.preferred.some((p) => sameSlot(p, slot));
                      return (
                        <div key={index} className="flex flex-wrap items-center gap-2">
                          <select value={slot.startMin} onChange={(e) => editWindow(index, { startMin: Number(e.target.value) })}>
                            {minutesOptions.slice(0, -1).map((m) => <option key={m} value={m}>{fmtTime(m)}</option>)}
                          </select>
                          <span className="text-sm text-ink-500">to</span>
                          <select value={slot.endMin} onChange={(e) => editWindow(index, { endMin: Number(e.target.value) })}>
                            {minutesOptions.slice(1).map((m) => <option key={m} value={m}>{fmtTime(m)}</option>)}
                          </select>
                          <button onClick={() => togglePreferred(slot)}
                            className={`rounded-md px-2 py-1 text-sm ${starred ? "text-amber-500" : "text-ink-300 hover:text-amber-500"}`} title="Preferred time">★</button>
                          <button onClick={() => removeWindow(index)}
                            className="rounded-md px-2 py-1 text-sm text-ink-500 hover:bg-red-50 hover:text-red-700" aria-label="Remove window">Remove</button>
                          {slot.endMin <= slot.startMin && <span className="text-xs text-red-700">End must be after start</span>}
                        </div>
                      );
                    })}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {PRESETS.map((p) => (
                        <button key={p.label} onClick={() => update({ ...data, slots: [...data.slots, { day, startMin: p.startMin, endMin: p.endMin }] })}
                          className="rounded-full border border-dashed border-ink-300 px-2.5 py-0.5 text-xs text-ink-700 hover:border-brand-500 hover:text-brand-700">+ {p.label}</button>
                      ))}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}
