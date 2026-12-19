"use client";

import { addDays, todayIso, weekLabel, weekStartOf } from "@/lib/time";

export function WeekPicker({ week, onChange }: { week: string; onChange: (w: string) => void }) {
  const current = weekStartOf(todayIso());
  return (
    <div className="flex items-center gap-1 rounded-lg border border-ink-300 bg-white p-1">
      <button onClick={() => onChange(addDays(week, -7))} className="rounded-md px-2 py-1 text-sm text-ink-700 hover:bg-ink-100" aria-label="Previous week">‹</button>
      <span className="min-w-36 px-2 text-center text-sm font-medium text-ink-900">{weekLabel(week)}</span>
      <button onClick={() => onChange(addDays(week, 7))} className="rounded-md px-2 py-1 text-sm text-ink-700 hover:bg-ink-100" aria-label="Next week">›</button>
      {week !== current && (
        <button onClick={() => onChange(current)} className="rounded-md px-2 py-1 text-xs font-medium text-brand-600 hover:bg-brand-50">This week</button>
      )}
    </div>
  );
}

export function useInitialWeek(): string {
  return weekStartOf(todayIso());
}
