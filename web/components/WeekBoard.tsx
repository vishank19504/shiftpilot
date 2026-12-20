"use client";

import { addDays, DAYS, fmtRange, shortDate, todayIso } from "@/lib/time";
import type { Shift } from "@/lib/types";

const LABEL_COLORS = ["border-l-sky-500", "border-l-emerald-500", "border-l-amber-500", "border-l-violet-500", "border-l-rose-500", "border-l-teal-500", "border-l-orange-500"];

function compareShifts(a: Shift, b: Shift) {
  return a.startMin - b.startMin || a.label.localeCompare(b.label) || a.seat - b.seat;
}

export function WeekBoard({ weekStart, shifts, onPick, highlightUserId }: {
  weekStart: string;
  shifts: Shift[];
  onPick?: (s: Shift) => void;
  highlightUserId?: string;
}) {
  const shiftsByDay = new Map<number, Shift[]>();
  const labelColors = new Map<string, string>();
  for (const shift of shifts) {
    const day = shiftsByDay.get(shift.day);
    if (day) day.push(shift);
    else shiftsByDay.set(shift.day, [shift]);

    if (!labelColors.has(shift.label)) {
      labelColors.set(shift.label, LABEL_COLORS[labelColors.size % LABEL_COLORS.length]);
    }
  }
  const today = todayIso();
  return (
    <div className="grid grid-cols-7 gap-2 overflow-x-auto">
      {DAYS.map((name, day) => {
        const date = addDays(weekStart, day);
        const items = shiftsByDay.get(day)?.sort(compareShifts) ?? [];
        const unfilled = items.filter((shift) => !shift.assignedUserId).length;
        return (
          <div key={day} className="min-w-[132px]">
            <div className={`mb-2 rounded-lg px-2 py-1.5 ${date === today ? "bg-brand-600 text-white" : "bg-white text-ink-900 ring-1 ring-ink-100"}`}>
              <p className="text-xs font-semibold">{name} <span className="font-normal opacity-75">{shortDate(date)}</span></p>
              <p className={`text-[11px] ${date === today ? "text-brand-100" : unfilled ? "text-amber-700" : "text-ink-500"}`}>
                {items.length - unfilled}/{items.length} filled
              </p>
            </div>
            <div className="space-y-1.5">
              {items.map((shift) => {
                const mine = highlightUserId && shift.assignedUserId === highlightUserId;
                return (
                  <button key={shift._id} onClick={() => onPick?.(shift)} disabled={!onPick}
                    className={`w-full rounded-md border-l-4 px-2 py-1.5 text-left text-xs shadow-sm transition ${labelColors.get(shift.label)} ${
                      !shift.assignedUserId ? "bg-amber-50 ring-1 ring-amber-200" : mine ? "bg-brand-50 ring-1 ring-brand-200" : "bg-white ring-1 ring-ink-100"
                    } ${onPick ? "hover:ring-brand-500" : "cursor-default"}`}>
                    <p className="font-semibold text-ink-900">{shift.label}</p>
                    <p className="text-ink-500">{fmtRange(shift.startMin, shift.endMin)}</p>
                    <p className={`mt-0.5 truncate font-medium ${shift.assignedUserId ? "text-ink-700" : "text-amber-800"}`}>
                      {shift.assignedName ?? "Unfilled"}
                    </p>
                  </button>
                );
              })}
              {items.length === 0 && <p className="px-1 text-xs text-ink-300">No shifts</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
