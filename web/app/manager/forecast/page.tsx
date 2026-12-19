"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { DemandChart, type Point } from "@/components/DemandChart";
import { Badge, Button, Card, CardHeader, errorText, PageHeader, Spinner, StatCard, toast } from "@/components/ui";
import { useLocationId } from "@/components/useLocation";
import { api } from "@/lib/api";
import { DAYS } from "@/lib/time";

interface Suggestion { templateId: string; label: string; day: number; current: number; suggested: number; peakPerHour: number }
interface Forecast {
  modelVersion: string;
  dataSource: string;
  backtest: Record<"seasonal_naive" | "gradient_boosting", { mape: number; mae: number }>;
  weeksBacktested: number;
  nextWeek: Point[];
  suggestions: Suggestion[];
}

const WEEK_TYPES = [
  { id: "normal", label: "Normal week" },
  { id: "midterms", label: "Midterms" },
  { id: "finals", label: "Finals" },
  { id: "break", label: "Break" },
];

export default function ForecastPage() {
  return (
    <AppShell role="manager">
      <ForecastScreen />
    </AppShell>
  );
}

function ForecastScreen() {
  const locationId = useLocationId();
  const [weekType, setWeekType] = useState("normal");
  const [data, setData] = useState<Forecast | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [showTable, setShowTable] = useState(false);

  const load = useCallback(async () => {
    if (!locationId) return;
    setData(null);
    const f = await api.get<Forecast>(`/forecasts?locationId=${locationId}&weekType=${weekType}`);
    setData(f);
    setPicked(new Set(f.suggestions.filter((s) => s.suggested !== s.current).map((s) => `${s.templateId}:${s.day}`)));
  }, [locationId, weekType]);
  useEffect(() => {
    load();
  }, [load]);

  async function apply() {
    if (!data) return;
    const changes = data.suggestions.filter((s) => picked.has(`${s.templateId}:${s.day}`)).map((s) => ({ templateId: s.templateId, day: s.day, staff: s.suggested }));
    setBusy(true);
    try {
      await api.post("/forecasts/apply", { locationId, changes });
      toast(`Applied ${changes.length} staffing change${changes.length === 1 ? "" : "s"}. They take effect next time you generate a week.`);
      await load();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  const changed = data?.suggestions.filter((s) => s.suggested !== s.current) ?? [];
  const gb = data?.backtest.gradient_boosting;
  const naive = data?.backtest.seasonal_naive;

  return (
    <>
      <PageHeader title="Demand forecast" subtitle="Predicted customers per hour next week, and how many people each shift needs to keep up."
        actions={
          <div className="flex rounded-lg border border-ink-300 bg-white p-1">
            {WEEK_TYPES.map((w) => (
              <button key={w.id} onClick={() => setWeekType(w.id)}
                className={`rounded-md px-3 py-1 text-sm ${weekType === w.id ? "bg-brand-600 text-white" : "text-ink-700 hover:bg-ink-100"}`}>{w.label}</button>
            ))}
          </div>
        } />

      {!data && <Spinner label="Training and back-testing" />}
      {data && gb && naive && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard label="Model error (MAPE)" value={`${gb.mape.toFixed(1)}%`} hint={`Gradient boosting, last ${data.weeksBacktested} weeks`} />
            <StatCard label="Baseline error" value={`${naive.mape.toFixed(1)}%`} hint="Same hour last week (seasonal naive)" />
            <StatCard label="Improvement" value={`${(naive.mape - gb.mape).toFixed(1)} pts`} tone={gb.mape < naive.mape ? "good" : "warn"}
              hint={gb.mape < naive.mape ? "Model beats the baseline" : "Baseline is as good; use it"} />
            <StatCard label="Staffing changes" value={changed.length} hint="Shifts where the forecast disagrees with today's staffing" tone={changed.length ? "warn" : "default"} />
          </div>

          <Card className="mb-6">
            <CardHeader title="Customers per hour" subtitle={`${data.modelVersion} · data: ${data.dataSource}`}
              action={<button onClick={() => setShowTable(!showTable)} className="text-xs font-medium text-brand-600 hover:underline">{showTable ? "Show chart" : "Show as table"}</button>} />
            <div className="px-5 py-4">
              {showTable ? (
                <div className="max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="sticky top-0 bg-white text-xs text-ink-500"><tr><th className="py-1">Day</th><th>Hour</th><th>Forecast</th><th>Last week</th></tr></thead>
                    <tbody>
                      {data.nextWeek.map((p) => (
                        <tr key={`${p.day}-${p.hour}`} className="border-t border-ink-100"><td className="py-1">{DAYS[p.day]}</td><td>{p.hour}:00</td><td>{Math.round(p.predicted)}</td><td>{Math.round(p.lastWeek)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <DemandChart points={data.nextWeek} />}
            </div>
          </Card>

          <Card>
            <CardHeader title="Suggested staffing" subtitle="One person per 35 customers an hour at the busiest hour of the shift. Pick the ones to apply."
              action={<Button onClick={apply} busy={busy} disabled={picked.size === 0}>Apply {picked.size} change{picked.size === 1 ? "" : "s"}</Button>} />
            {changed.length === 0 && <p className="px-5 py-6 text-sm text-ink-500">Current staffing already matches the forecast for every shift.</p>}
            {changed.length > 0 && (
              <table className="w-full text-left text-sm">
                <thead className="border-b border-ink-100 text-xs uppercase tracking-wide text-ink-500">
                  <tr><th className="px-5 py-2"></th><th>Shift</th><th>Day</th><th>Peak / hour</th><th>Now</th><th>Suggested</th></tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {changed.map((s) => {
                    const key = `${s.templateId}:${s.day}`;
                    return (
                      <tr key={key} className="hover:bg-ink-50">
                        <td className="px-5 py-2.5">
                          <input type="checkbox" className="h-4 w-4 p-0" checked={picked.has(key)}
                            onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(key); else n.delete(key); return n; })} />
                        </td>
                        <td className="font-medium text-ink-900">{s.label}</td>
                        <td>{DAYS[s.day]}</td>
                        <td>{Math.round(s.peakPerHour)}</td>
                        <td>{s.current}</td>
                        <td><Badge color={s.suggested > s.current ? "amber" : "green"}>{s.suggested > s.current ? "▲" : "▼"} {s.suggested}</Badge></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Card>
        </>
      )}
    </>
  );
}
