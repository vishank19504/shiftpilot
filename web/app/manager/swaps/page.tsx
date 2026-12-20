"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { SwapCard } from "@/components/SwapCard";
import { Badge, Button, Card, EmptyState, errorText, PageHeader, Spinner, toast } from "@/components/ui";
import { useLocationId } from "@/components/useLocation";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import type { Swap } from "@/lib/types";

interface Option {
  index: number;
  kind: "direct" | "chain";
  shape: "path" | "cycle" | null;
  people: number;
  moves: { shiftId: string; fromName: string | null; toName: string; shiftDescription: string }[];
}

export default function ManagerSwaps() {
  return (
    <AppShell role="manager">
      <SwapQueue />
    </AppShell>
  );
}

function SwapQueue() {
  const locationId = useLocationId();
  const [swaps, setSwaps] = useState<Swap[] | null>(null);
  const [options, setOptions] = useState<Record<string, Option[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [denyFor, setDenyFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    if (locationId) setSwaps(await api.get<Swap[]>(`/swaps?scope=manage&locationId=${locationId}`));
  }, [locationId]);
  useEffect(() => {
    load();
  }, [load]);
  useLive(["swap:updated", "schedule:updated"], () => load());

  async function act(key: string, fn: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await fn();
      toast(done);
      await load();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(null);
    }
  }

  async function findOptions(id: string) {
    setBusy(`opts:${id}`);
    try {
      const list = await api.get<Option[]>(`/swaps/${id}/options`);
      setOptions((o) => ({ ...o, [id]: list }));
    } finally {
      setBusy(null);
    }
  }

  async function deny(swapId: string) {
    await act(
      `deny:${swapId}`,
      () => api.post(`/swaps/${swapId}/deny`, { reason: reason || undefined }),
      "Swap denied",
    );
    setDenyFor(null);
    setReason("");
  }

  if (!swaps) return <Spinner />;
  const pending: Swap[] = [];
  const open: Swap[] = [];
  const done: Swap[] = [];
  for (const swap of swaps) {
    if (swap.status === "pending_approval") pending.push(swap);
    else if (swap.status === "open" || swap.status === "accepted") open.push(swap);
    else done.push(swap);
  }

  return (
    <>
      <PageHeader title="Swaps" subtitle="Approve trades your team agreed on, or find coverage for posts nobody has picked up." />

      <section className="mb-10">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-900">Needs your approval <Badge color="amber">{pending.length}</Badge></h2>
        {pending.length === 0 && <Card><EmptyState title="All caught up" body="Accepted swaps land here. Approving one re-checks every rule before anything changes." /></Card>}
        <div className="space-y-3">
          {pending.map((s) => (
            <SwapCard key={s._id} swap={s}>
              <Button busy={busy === `approve:${s._id}`} onClick={() => act(`approve:${s._id}`, () => api.post(`/swaps/${s._id}/approve`), "Swap approved and schedule updated")}>Approve</Button>
              {denyFor === s._id ? (
                <>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional, shown to the worker)" className="min-w-64 flex-1" />
                  <Button variant="danger" busy={busy === `deny:${s._id}`}
                    onClick={() => deny(s._id)}>Confirm deny</Button>
                  <Button variant="ghost" onClick={() => setDenyFor(null)}>Cancel</Button>
                </>
              ) : (
                <Button variant="danger" onClick={() => setDenyFor(s._id)}>Deny</Button>
              )}
            </SwapCard>
          ))}
        </div>
      </section>

      <section className="mb-10">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-900">Open posts <Badge color="blue">{open.length}</Badge></h2>
        {open.length === 0 && <Card><EmptyState title="No open posts" /></Card>}
        <div className="space-y-3">
          {open.map((s) => (
            <SwapCard key={s._id} swap={s}>
              {!options[s._id] && <Button variant="secondary" busy={busy === `opts:${s._id}`} onClick={() => findOptions(s._id)}>Find coverage options</Button>}
              {options[s._id] && (
                <div className="w-full">
                  {options[s._id].length === 0 && <p className="text-sm text-ink-500">No direct taker or trade chain works under the current rules.</p>}
                  <ul className="space-y-2">
                    {options[s._id].map((o) => (
                      <li key={o.index} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-100 px-3 py-2.5">
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">
                            {o.kind === "direct" ? "Direct cover" : o.shape === "cycle" ? `${o.people}-way trade` : `Hand-off chain · ${o.people} people`}
                          </p>
                          {o.moves.map((m, i) => (
                            <p key={i} className="text-sm text-ink-700">
                              <span className="font-medium">{m.toName}</span> takes {m.shiftDescription}
                              {m.fromName && <span className="text-ink-500"> from {m.fromName}</span>}
                            </p>
                          ))}
                        </div>
                        <Button variant="secondary" busy={busy === `chain:${s._id}:${o.index}`}
                          onClick={() => act(`chain:${s._id}:${o.index}`, () => api.post(`/swaps/${s._id}/propose-chain`, { optionIndex: o.index }), "Option chosen. It's now waiting for your approval above.")}>
                          Use this
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </SwapCard>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold text-ink-900">History</h2>
        {done.length === 0 && <p className="text-sm text-ink-500">No finished swaps yet.</p>}
        <div className="space-y-3">{done.map((s) => <SwapCard key={s._id} swap={s} />)}</div>
      </section>
    </>
  );
}
