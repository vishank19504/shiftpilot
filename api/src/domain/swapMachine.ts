import type { SwapStatus } from "../types.js";

export type SwapEvent = "accept" | "submit" | "approve" | "deny" | "cancel" | "expire" | "propose_chain";

const TRANSITIONS: Record<SwapStatus, Partial<Record<SwapEvent, SwapStatus>>> = {
  open: { accept: "accepted", propose_chain: "pending_approval", cancel: "cancelled", expire: "expired" },
  accepted: { submit: "pending_approval", cancel: "cancelled" },
  pending_approval: { approve: "approved", deny: "denied", cancel: "cancelled", expire: "expired" },
  approved: {},
  denied: {},
  cancelled: {},
  expired: {},
};

export const FINAL_STATES: SwapStatus[] = ["approved", "denied", "cancelled", "expired"];

export function nextState(from: SwapStatus, event: SwapEvent): SwapStatus {
  const to = TRANSITIONS[from][event];
  if (!to) throw new InvalidTransition(from, event);
  return to;
}

export function canTransition(from: SwapStatus, event: SwapEvent): boolean {
  return TRANSITIONS[from][event] !== undefined;
}

export class InvalidTransition extends Error {
  constructor(public from: SwapStatus, public event: SwapEvent) {
    super(`A swap that is ${from.replace("_", " ")} can't be ${event === "accept" ? "accepted" : event + "d"}.`);
  }
}

export const TRANSITION_TABLE = TRANSITIONS;
