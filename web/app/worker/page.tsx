"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, CardHeader, EmptyState, errorText, PageHeader, ProgressBar, Spinner, StatCard, toast } from "@/components/ui";
import { useLocationId } from "@/components/useLocation";
import { WeekBoard } from "@/components/WeekBoard";
import { WeekPicker, useInitialWeek } from "@/components/WeekPicker";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { useSession } from "@/lib/session";
import { addDays, DAYS_LONG, fmtRange, hours, shortDate } from "@/lib/time";
import type { Shift, WeekView } from "@/lib/types";

type MyShift = Shift & { description: string; started: boolean };
type OpenShift = Shift & { description: string; eligible: boolean; reason: string | null };

export default function WorkerHome() {
  return (
    <AppShell role="worker">
      <MyWeek />
    </AppShell>
  );
}

function MyWeek() {
  const { user } = useSession();
  const locationId = useLocationId();
  const [week, setWeek] = useState(useInitialWeek());
  const [mine, setMine] = useState<{ shifts: MyShift[]; minutes: number; maxWeeklyMinutes: number } | null>(null);
  const [open, setOpen] = useState<OpenShift[]>([]);
  const [team, setTeam] = useState<WeekView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [view, setView] = useState<"mine" | "team">("mine");

  const load = useCallback(async () => {
    const [myShifts, openShifts, weekView] = await Promise.all([
      api.get<typeof mine>(`/me/shifts?week=${week}`),
      api.get<OpenShift[]>(`/me/open-shifts?week=${week}`),
      locationId ? api.get<WeekView>(`/schedules?locationId=${locationId}&week=${week}`) : Promise.resolve(null),
    ]);
    setMine(myShifts);
    setOpen(openShifts);
    setTeam(weekView);
  }, [week, locationId]);

  useEffect(() => {
    setMine(null);
    load();
  }, [load]);
  useLive(["schedule:updated", "schedule:published", "swap:updated"], () => load());

  async function claim(shift: OpenShift) {
    setBusy(shift._id);
    try {
      await api.post(`/shifts/${shift._id}/claim`);
      toast(`You picked up ${shift.description}`);
      await load();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  const published = Boolean(team?.schedule);
  const eligibleOpen = open.filter((shift) => shift.eligible);

  return (
    <>
      <PageHeader title={`Hi ${user?.name.split(" ")[0]}`} subtitle="Your shifts for the week, and open shifts you can pick up."
        actions={<WeekPicker week={week} onChange={setWeek} />} />

      {!mine && <Spinner />}
      {mine && !published && (
        <Card><EmptyState title="This week isn't published yet" body="You'll get a notification as soon as your manager publishes it." /></Card>
      )}
      {mine && published && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-3">
            <StatCard label="My shifts" value={mine.shifts.length} hint={`${hours(mine.minutes)} scheduled`} />
            <Card className="px-5 py-4">
              <p className="text-xs font-medium uppercase tracking-wide text-ink-500">Hours vs your cap</p>
              <p className="mt-1.5 text-2xl font-semibold text-ink-900">{hours(mine.minutes)} <span className="text-sm font-normal text-ink-500">of {hours(mine.maxWeeklyMinutes)}</span></p>
              <div className="mt-2"><ProgressBar value={mine.minutes} max={mine.maxWeeklyMinutes} /></div>
            </Card>
            <StatCard label="Open shifts for you" value={eligibleOpen.length} hint="Unfilled shifts you're allowed to take" tone={eligibleOpen.length ? "good" : "default"} />
          </div>

          <div className="mb-4 flex gap-1 border-b border-ink-100">
            {(["mine", "team"] as const).map((v) => (
              <button key={v} onClick={() => setView(v)}
                className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${view === v ? "border-brand-600 text-brand-700" : "border-transparent text-ink-500 hover:text-ink-700"}`}>
                {v === "mine" ? "My shifts" : "Whole team"}
              </button>
            ))}
          </div>

          {view === "team" && team && (
            <Card className="mb-6 p-4"><WeekBoard weekStart={week} shifts={team.shifts} highlightUserId={user?._id} /></Card>
          )}

          {view === "mine" && (
            <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
              <Card>
                <CardHeader title="My shifts" action={<Link href="/worker/swaps" className="text-xs font-medium text-brand-600 hover:underline">Need to swap one?</Link>} />
                {mine.shifts.length === 0 && <EmptyState title="No shifts this week" body="Pick up an open shift, or update your availability for next week." />}
                <ul className="divide-y divide-ink-100">
                  {mine.shifts.map((shift) => (
                    <li key={shift._id} className="flex items-center gap-4 px-5 py-3.5">
                      <div className="w-14 shrink-0 rounded-lg bg-brand-50 py-1.5 text-center">
                        <p className="text-[11px] font-semibold uppercase text-brand-700">{DAYS_LONG[shift.day].slice(0, 3)}</p>
                        <p className="text-lg font-semibold leading-tight text-ink-900">{shortDate(addDays(week, shift.day)).split(" ")[1]}</p>
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-semibold text-ink-900">{shift.label}</p>
                        <p className="whitespace-nowrap text-sm text-ink-500">{fmtRange(shift.startMin, shift.endMin)} · {hours(shift.endMin - shift.startMin)}</p>
                      </div>
                      <div className="hidden flex-wrap justify-end gap-1 sm:flex">
                        {shift.requiredCert && <Badge color="purple">{shift.requiredCert}</Badge>}
                        {shift.tags.map((weekView) => <Badge key={weekView}>{weekView}</Badge>)}
                        {shift.started && <Badge color="gray">done</Badge>}
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>

              <Card>
                <CardHeader title="Open shifts" subtitle="First come, first served. Rules are checked when you claim." />
                {open.length === 0 && <p className="px-5 py-6 text-sm text-ink-500">No open shifts this week.</p>}
                <ul className="divide-y divide-ink-100">
                  {open.map((shift) => (
                    <li key={shift._id} className="flex items-center justify-between gap-3 px-5 py-3">
                      <div>
                        <p className="text-sm font-medium text-ink-900">{shift.description}</p>
                        <p className={`text-xs ${shift.eligible ? "text-emerald-700" : "text-ink-500"}`}>{shift.eligible ? "You can take this" : `Can't: ${shift.reason}`}</p>
                      </div>
                      {shift.eligible && <Button variant="secondary" busy={busy === shift._id} onClick={() => claim(shift)}>Pick up</Button>}
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          )}
        </>
      )}
    </>
  );
}
