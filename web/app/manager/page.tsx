"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { ReassignPanel } from "@/components/ReassignPanel";
import { Badge, Button, Card, CardHeader, EmptyState, errorText, PageHeader, ProgressBar, Spinner, StatCard, toast } from "@/components/ui";
import { useLocationId } from "@/components/useLocation";
import { WeekBoard } from "@/components/WeekBoard";
import { WeekPicker, useInitialWeek } from "@/components/WeekPicker";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { hours, timeAgo } from "@/lib/time";
import type { Dashboard, Shift, User, WeekView } from "@/lib/types";

export default function ManagerHome() {
  return (
    <AppShell role="manager">
      <ScheduleScreen />
    </AppShell>
  );
}

function ScheduleScreen() {
  const locationId = useLocationId();
  const [week, setWeek] = useState(useInitialWeek());
  const [data, setData] = useState<Dashboard | null>(null);
  const [busy, setBusy] = useState<"generate" | "publish" | null>(null);
  const [selectedShift, setSelectedShift] = useState<Shift | null>(null);
  const [showAddWorker, setShowAddWorker] = useState(false);

  const load = useCallback(async () => {
    if (!locationId) return;
    setData(await api.get<Dashboard>(`/dashboard?locationId=${locationId}&week=${week}`));
  }, [locationId, week]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  useLive(["schedule:updated", "swap:updated"], () => load());

  async function generate() {
    if (data?.schedule?.status === "draft" && !confirm("Regenerate this draft? Any manual changes to it will be replaced.")) return;
    setBusy("generate");
    try {
      await api.post<WeekView>("/schedules/generate", { locationId, weekStart: week });
      await load();
      toast("Schedule generated");
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    if (!data?.schedule) return;
    setBusy("publish");
    try {
      await api.post(`/schedules/${data.schedule._id}/publish`);
      await load();
      toast("Published. The team has been notified.");
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  const stats = data?.schedule?.solverStats;
  const unfilled = data?.shifts.filter((s) => !s.assignedUserId) ?? [];
  const maxMinutes = Math.max(1, ...(data?.team.map((t) => t.maxWeeklyMinutes) ?? [1]));

  return (
    <>
      <PageHeader
        title="Schedule"
        subtitle={data?.schedule
          ? <>Week is <Badge color={data.schedule.status === "published" ? "green" : "amber"}>{data.schedule.status}</Badge>{stats && <> · solver {stats.status.toLowerCase()} in {(stats.runtimeMs / 1000).toFixed(1)}s</>}</>
          : "No schedule for this week yet"}
        actions={
          <>
            <WeekPicker week={week} onChange={setWeek} />
            {locationId && (
              <Button variant="secondary" aria-expanded={showAddWorker} onClick={() => setShowAddWorker(true)}>Add worker</Button>
            )}
            {data?.schedule?.status !== "published" && (
              <Button variant="secondary" onClick={generate} busy={busy === "generate"}>{data?.schedule ? "Regenerate" : "Generate schedule"}</Button>
            )}
            {data?.schedule?.status === "draft" && <Button onClick={publish} busy={busy === "publish"}>Publish</Button>}
          </>
        }
      />

      {locationId && showAddWorker && (
        <AddWorkerForm
          key={locationId}
          locationId={locationId}
          onClose={() => setShowAddWorker(false)}
          onAdded={() => {
            setShowAddWorker(false);
            load().catch(() => toast("Worker added. Refresh the schedule to see the updated team.", "info"));
          }}
        />
      )}

      {!data && <Spinner />}
      {data && !data.schedule && (
        <Card>
          <EmptyState title="Nothing scheduled for this week"
            body="Generate a schedule and the solver will fill every shift it can, following certifications, availability, rest rules and your custom rules, while keeping hours even across the team."
            action={<Button onClick={generate} busy={busy === "generate"}>Generate schedule</Button>} />
        </Card>
      )}

      {data?.schedule && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Coverage" value={`${data.coverage.filled}/${data.coverage.total}`}
              hint={unfilled.length ? `${unfilled.length} shift${unfilled.length > 1 ? "s" : ""} unfilled` : "Every shift is filled"} tone={unfilled.length ? "warn" : "good"} />
            <StatCard label="Hours spread" value={hours(data.hoursSpreadMinutes)} hint="Most hours minus fewest hours" />
            <StatCard label="Swaps to approve" value={data.pendingSwaps} hint={<Link className="text-brand-600 hover:underline" href="/manager/swaps">Open queue →</Link>} tone={data.pendingSwaps ? "warn" : "default"} />
            <StatCard label="Open swap posts" value={data.openSwaps} hint="Waiting for a coworker" />
          </div>

          <div className="grid gap-6 xl:grid-cols-[1fr_300px]">
            <Card className="p-4">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-semibold text-ink-900">Week board</p>
                <p className="text-xs text-ink-500">
                  {data.schedule.status === "published" ? "Published weeks change one shift at a time: click a shift to reassign it" : "Click a shift to reassign it"}
                </p>
              </div>
              <WeekBoard weekStart={week} shifts={data.shifts} onPick={setSelectedShift} />
            </Card>

            <div className="space-y-6">
              {unfilled.length > 0 && (
                <Card>
                  <CardHeader title="Unfilled shifts" subtitle="Why the solver couldn't fill them" />
                  <ul className="divide-y divide-ink-100">
                    {unfilled.map((s) => (
                      <li key={s._id} className="px-5 py-3">
                        <button onClick={() => setSelectedShift(s)} className="text-left">
                          <p className="text-sm font-medium text-ink-900 hover:text-brand-600">{s.description}</p>
                          <p className="text-xs text-ink-500">{s.unfilledReason ?? "No one eligible was left."}</p>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}

              <Card>
                <CardHeader title="Hours this week" subtitle="Against each person's weekly cap" />
                <ul className="space-y-3 px-5 py-4">
                  {[...data.team].sort((a, b) => b.minutes - a.minutes).map((t) => (
                    <li key={t.id}>
                      <div className="mb-1 flex justify-between text-xs">
                        <span className="font-medium text-ink-700">{t.name}</span>
                        <span className="text-ink-500">{hours(t.minutes)} / {hours(t.maxWeeklyMinutes)}</span>
                      </div>
                      <div style={{ width: `${(t.maxWeeklyMinutes / maxMinutes) * 100}%` }}>
                        <ProgressBar value={t.minutes} max={t.maxWeeklyMinutes} tone={t.minutes > t.maxWeeklyMinutes ? "warn" : undefined} />
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>

              <Card>
                <CardHeader title="Recent activity" action={<Link href="/manager/activity" className="text-xs font-medium text-brand-600 hover:underline">All</Link>} />
                <ul className="divide-y divide-ink-100">
                  {data.recentActivity.map((a) => (
                    <li key={a._id} className="px-5 py-2.5">
                      <p className="text-sm text-ink-700">{a.summary}</p>
                      <p className="text-xs text-ink-500">{a.actorName} · {timeAgo(a.at)}</p>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </div>
        </>
      )}

      {selectedShift && <ReassignPanel shift={selectedShift} onClose={() => setSelectedShift(null)} onSaved={() => load()} />}
    </>
  );
}

function AddWorkerForm({ locationId, onClose, onAdded }: {
  locationId: string;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function addWorker(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError("");
    setSaving(true);
    try {
      const worker = await api.post<User>(`/locations/${encodeURIComponent(locationId)}/workers`, {
        name: String(fields.get("name")).trim(),
        email: String(fields.get("email")).trim(),
        password: String(fields.get("password")),
      });
      toast(`Added ${worker.name} to the team.`);
      onAdded();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader title="Add a worker" subtitle="The worker signs in with this email and password." />
      <form onSubmit={addWorker} className="space-y-4 px-5 py-4">
        <fieldset disabled={saving} className="grid gap-4 md:grid-cols-3">
          <label className="flex flex-col gap-1.5">
            Full name
            <input name="name" autoComplete="off" required maxLength={80} autoFocus />
          </label>
          <label className="flex flex-col gap-1.5">
            Email address
            <input name="email" type="email" autoComplete="off" required />
          </label>
          <label className="flex flex-col gap-1.5">
            Initial password
            <input name="password" type="password" autoComplete="new-password" required minLength={8} />
          </label>
        </fieldset>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex gap-2">
          <Button type="submit" busy={saving}>Create worker</Button>
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}
