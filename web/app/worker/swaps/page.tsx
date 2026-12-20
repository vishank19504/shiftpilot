"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { SwapCard } from "@/components/SwapCard";
import { Badge, Button, Card, CardHeader, EmptyState, errorText, PageHeader, Spinner, toast } from "@/components/ui";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { useSession } from "@/lib/session";
import { addDays, DAYS_LONG, todayIso, weekStartOf } from "@/lib/time";
import type { Swap } from "@/lib/types";

interface Parsed {
  intent: "give_away" | "trade" | "unclear";
  matchedShiftId: string | null;
  confidence: number;
  followUp: string | null;
  summary: string;
  mode: string;
  shift: { _id: string; description: string } | null;
}


export default function WorkerSwaps() {
  return (
    <AppShell role="worker">
      <Swaps />
    </AppShell>
  );
}

function Swaps() {
  const { user } = useSession();
  const [message, setMessage] = useState("");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [available, setAvailable] = useState<Swap[] | null>(null);
  const [mine, setMine] = useState<Swap[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [examples, setExamples] = useState<string[]>([]);

  useEffect(() => {
    const week = weekStartOf(todayIso());
    type Mine = { shifts: { day: number; label: string; started: boolean }[] };
    Promise.all([
      api.get<Mine>(`/me/shifts?week=${week}`),
      api.get<Mine>(`/me/shifts?week=${addDays(week, 7)}`),
    ]).then(([thisWeek, nextWeek]) => {
      const upcoming = [...thisWeek.shifts, ...nextWeek.shifts].filter((shift) => !shift.started);
      const [first, second] = upcoming;
      const examples = [];
      if (first) {
        examples.push(`Can someone take my ${DAYS_LONG[first.day]} ${first.label.toLowerCase()}? I have exam prep`);
      }
      if (second) examples.push(`I need ${DAYS_LONG[second.day]} off`);
      examples.push("give away my shift");
      setExamples(examples);
    });
  }, []);

  const load = useCallback(async () => {
    const [openSwaps, mySwaps] = await Promise.all([
      api.get<Swap[]>("/swaps?scope=available"),
      api.get<Swap[]>("/swaps?scope=mine"),
    ]);
    setAvailable(openSwaps);
    setMine(mySwaps);
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useLive(["swap:updated", "schedule:updated"], () => load());

  async function parse(e?: FormEvent, text?: string) {
    e?.preventDefault();
    const draft = (text ?? message).trim();
    if (!draft) return;
    setMessage(draft);
    setBusy("parse");
    try {
      setParsed(await api.post<Parsed>("/swaps/parse", { message: draft }));
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  async function post() {
    if (!parsed?.shift) return;
    setBusy("post");
    try {
      await api.post("/swaps", { shiftId: parsed.shift._id, message });
      toast("Posted. Coworkers who can take it have been notified.");
      setParsed(null);
      setMessage("");
      await load();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  async function act(key: string, fn: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await fn();
      toast(done);
      await load();
    } catch (err) {
      toast(errorText(err), "error");
      await load();
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Swaps" subtitle="Say what you need in plain English. ShiftPilot finds the shift, and only coworkers who can legally take it are asked." />

      <Card className="mb-8">
        <CardHeader title="Give away a shift" />
        <div className="px-5 py-4">
          <form onSubmit={parse} className="flex flex-col gap-3 sm:flex-row">
            <input value={message} onChange={(e) => { setMessage(e.target.value); setParsed(null); }} placeholder="e.g. Can someone take my Saturday brunch?" className="flex-1" maxLength={500} />
            <Button type="submit" variant="secondary" busy={busy === "parse"} disabled={!message.trim()}>Find my shift</Button>
          </form>
          <div className="mt-3 flex flex-wrap gap-2">
            {examples.map((ex) => (
              <button key={ex} onClick={() => parse(undefined, ex)} className="rounded-full border border-ink-300 px-3 py-1 text-xs text-ink-700 hover:border-brand-500 hover:text-brand-700">{ex}</button>
            ))}
          </div>
          {parsed && (
            <div className={`mt-4 rounded-lg border px-4 py-3 ${parsed.shift ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
              {parsed.shift ? (
                <>
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Is this the one?</p>
                  <p className="mt-1 text-base font-medium text-ink-900">{parsed.summary}</p>
                  <p className="text-sm text-ink-700">{parsed.shift.description}</p>
                  <p className="mt-1 text-xs text-ink-500">Confidence {Math.round(parsed.confidence * 100)}% · parser: {parsed.mode}</p>
                  <div className="mt-3 flex gap-2">
                    <Button onClick={post} busy={busy === "post"}>Yes, post it</Button>
                    <Button variant="ghost" onClick={() => setParsed(null)}>Not this one</Button>
                  </div>
                </>
              ) : (
                <p className="text-sm text-ink-900">{parsed.followUp ?? "I couldn't match that to one of your upcoming shifts. Try naming the day or the shift."}</p>
              )}
            </div>
          )}
        </div>
      </Card>

      <section className="mb-8">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-900">Up for grabs {available && <Badge color="blue">{available.length}</Badge>}</h2>
        {!available && <Spinner />}
        {available?.length === 0 && <Card><EmptyState title="Nobody's giving away a shift right now" /></Card>}
        <div className="space-y-3">
          {available?.map((s) => (
            <SwapCard key={s._id} swap={s} perspective="worker">
              {s.eligibleForMe?.ok ? (
                <Button busy={busy === `accept:${s._id}`} onClick={() => act(`accept:${s._id}`, () => api.post(`/swaps/${s._id}/accept`), "You took it. Waiting for your manager to approve.")}>Take this shift</Button>
              ) : (
                <p className="text-sm text-ink-500">You can&apos;t take this one: {s.eligibleForMe?.reason ?? "not eligible"}.</p>
              )}
            </SwapCard>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold text-ink-900">My swaps</h2>
        {!mine && <Spinner />}
        {mine?.length === 0 && <p className="text-sm text-ink-500">You haven&apos;t posted or taken any swaps yet.</p>}
        <div className="space-y-3">
          {mine?.map((s) => (
            <SwapCard key={s._id} swap={s} perspective="worker">
              {s.requesterId === user?._id && ["open", "pending_approval"].includes(s.status) && (
                <Button variant="danger" busy={busy === `cancel:${s._id}`} onClick={() => act(`cancel:${s._id}`, () => api.post(`/swaps/${s._id}/cancel`), "Swap cancelled. The shift is still yours.")}>Cancel swap</Button>
              )}
            </SwapCard>
          ))}
        </div>
      </section>
    </>
  );
}
