"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { hours } from "@/lib/time";
import type { Shift, WeekView } from "@/lib/types";
import { Badge, Button, errorText, Spinner, toast } from "./ui";

interface Candidate {
  id: string;
  name: string;
  minutes: number;
  maxWeeklyMinutes: number;
  current: boolean;
  eligible: boolean;
  reason: string | null;
}

export function ReassignPanel({ shift, onClose, onSaved }: { shift: Shift; onClose: () => void; onSaved: (view: WeekView) => void }) {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    api.get<{ candidates: Candidate[] }>(`/shifts/${shift._id}/candidates`).then((result) => setCandidates(result.candidates));
  }, [shift._id]);

  async function assign(userId: string | null) {
    setBusy(userId ?? "none");
    try {
      const view = await api.patch<WeekView>(`/shifts/${shift._id}`, { assignedUserId: userId, version: shift.version });
      toast(userId ? "Shift reassigned" : "Shift marked unfilled");
      onSaved(view);
      onClose();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  const eligible: Candidate[] = [];
  const blocked: Candidate[] = [];
  for (const candidate of candidates ?? []) {
    if (candidate.eligible) eligible.push(candidate);
    else blocked.push(candidate);
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-ink-900/30" onClick={onClose}>
      <div className="flex h-full w-full max-w-md flex-col bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-ink-100 px-6 py-5">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">Reassign shift</p>
              <h3 className="mt-1 text-lg font-semibold text-ink-900">{shift.description}</h3>
              <p className="text-sm text-ink-500">{shift.date} · currently {shift.assignedName ?? "unfilled"}</p>
            </div>
            <button onClick={onClose} className="rounded-md p-1 text-ink-500 hover:bg-ink-100" aria-label="Close">✕</button>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {shift.requiredCert && <Badge color="purple">Needs {shift.requiredCert}</Badge>}
            {shift.tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}
          </div>
          {shift.unfilledReason && !shift.assignedUserId && (
            <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Why it&apos;s unfilled: {shift.unfilledReason}</p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          {!candidates && <Spinner label="Checking who can work it" />}
          {candidates && (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">Can take it ({eligible.length})</p>
              {eligible.length === 0 && <p className="mt-2 text-sm text-ink-500">Nobody on the team can take this shift without breaking a rule.</p>}
              <ul className="mt-2 divide-y divide-ink-100">
                {eligible.map((candidate) => (
                  <li key={candidate.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <p className="text-sm font-medium text-ink-900">{candidate.name} {candidate.current && <Badge color="blue">assigned</Badge>}</p>
                      <p className="text-xs text-ink-500">{hours(candidate.minutes)} of {hours(candidate.maxWeeklyMinutes)} this week</p>
                    </div>
                    {!candidate.current && <Button variant="secondary" busy={busy === candidate.id} onClick={() => assign(candidate.id)}>Assign</Button>}
                  </li>
                ))}
              </ul>

              <button onClick={() => setShowAll(!showAll)} className="mt-5 text-xs font-semibold uppercase tracking-wide text-ink-500 hover:text-ink-700">
                {showAll ? "▾" : "▸"} Can&apos;t take it ({blocked.length})
              </button>
              {showAll && (
                <ul className="mt-2 divide-y divide-ink-100">
                  {blocked.map((candidate) => (
                    <li key={candidate.id} className="py-2.5">
                      <p className="text-sm font-medium text-ink-700">{candidate.name} {candidate.current && <Badge color="blue">assigned</Badge>}</p>
                      <p className="text-xs text-red-700">{candidate.reason}</p>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>

        {shift.assignedUserId && (
          <div className="border-t border-ink-100 px-6 py-4">
            <Button variant="danger" busy={busy === "none"} onClick={() => assign(null)} className="w-full">Remove {shift.assignedName} (leave unfilled)</Button>
          </div>
        )}
      </div>
    </div>
  );
}
