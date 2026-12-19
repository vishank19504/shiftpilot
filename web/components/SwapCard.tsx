"use client";

import type { ReactNode } from "react";
import { timeAgo } from "@/lib/time";
import type { Swap } from "@/lib/types";
import { Badge } from "./ui";

export const STATUS: Record<Swap["status"], { label: string; color: "green" | "amber" | "red" | "blue" | "gray" | "purple" }> = {
  open: { label: "Looking for someone", color: "blue" },
  accepted: { label: "Accepted", color: "purple" },
  pending_approval: { label: "Needs approval", color: "amber" },
  approved: { label: "Approved", color: "green" },
  denied: { label: "Denied", color: "red" },
  cancelled: { label: "Cancelled", color: "gray" },
  expired: { label: "Expired", color: "gray" },
};

export function SwapSteps({ swap }: { swap: Swap }) {
  if (!swap.steps.length) return null;
  return (
    <ol className="mt-3 space-y-1.5 rounded-lg bg-ink-50 px-3 py-2.5">
      {swap.steps.map((s, i) => (
        <li key={i} className="text-sm text-ink-700">
          <span className="font-medium">{s.toName}</span> takes {s.shiftDescription}
          {s.fromName && <span className="text-ink-500"> (from {s.fromName})</span>}
        </li>
      ))}
    </ol>
  );
}

export function SwapCard({ swap, children, perspective = "manager" }: { swap: Swap; children?: ReactNode; perspective?: "manager" | "worker" }) {
  const status = STATUS[swap.status];
  return (
    <div className="rounded-xl border border-ink-100 bg-white p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-ink-900">{swap.shift?.description ?? "Shift removed"}</p>
            <span className="text-sm text-ink-500">{swap.shift?.date}</span>
            {swap.kind === "chain" && <Badge color="purple">{new Set(swap.steps.flatMap((s) => [s.fromName, s.toName])).size}-person trade</Badge>}
          </div>
          <p className="mt-1 text-sm text-ink-700">
            {perspective === "manager" || swap.requesterName !== "you" ? <>Posted by <span className="font-medium">{swap.requesterName}</span></> : null}
            {swap.takerName && <> · taken by <span className="font-medium">{swap.takerName}</span></>}
            <span className="text-ink-500"> · {timeAgo(swap.createdAt)}</span>
          </p>
          {swap.rawMessage && <p className="mt-2 border-l-2 border-ink-300 pl-3 text-sm italic text-ink-500">&ldquo;{swap.rawMessage}&rdquo;</p>}
        </div>
        <Badge color={status.color}>{status.label}</Badge>
      </div>
      <SwapSteps swap={swap} />
      {children && <div className="mt-4 flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
