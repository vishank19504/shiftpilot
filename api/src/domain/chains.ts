// Follow trades depth-first, then check each set of moves against the resulting schedule.

import type { Shift, User } from "../types.js";
import { checkEligibility, type Context, overlaps, shiftMinutes, withChanges } from "./rules.js";
import { hasStarted } from "./time.js";

export const MAX_PEOPLE = 3;

export interface Move {
  shiftId: string;
  fromUserId: string | null;
  toUserId: string;
}

export interface SwapOption {
  kind: "direct" | "chain";
  shape?: "path" | "cycle";
  moves: Move[];
}

export interface ChainInput {
  shift: Shift;
  requesterId: string;
  workers: User[];
  week: Shift[];
  contextFor: (worker: User, week: Shift[]) => Context;
  maxOptions?: number;
  maxPeople?: number;
  canMove?: (shift: Shift) => boolean;
}

export function findOptions(input: ChainInput): SwapOption[] {
  const { shift, requesterId, workers, week, contextFor } = input;
  const maxOptions = input.maxOptions ?? 6;
  const maxPeople = input.maxPeople ?? MAX_PEOPLE;
  const now = new Date();
  const movable = new Set(week.filter(input.canMove ?? ((s: Shift) => !hasStarted(s, now))).map((s) => s._id));
  const canMove = (s: Shift) => movable.has(s._id);
  const byId = new Map(workers.map((w) => [w._id, w]));
  const others = workers.filter((w) => w._id !== requesterId && w.role === "worker");
  const requester = byId.get(requesterId);

  const direct: SwapOption[] = [];
  const freed = withChanges(week, [{ shiftId: shift._id, toUserId: null }]);
  for (const worker of others) {
    if (checkEligibility(shift, worker, contextFor(worker, freed)).ok) {
      direct.push({ kind: "direct", moves: [{ shiftId: shift._id, fromUserId: requesterId, toUserId: worker._id }] });
    }
  }

  const directIds = new Set(direct.map((d) => d.moves[0].toUserId));
  const chains: SwapOption[] = [];
  const seen = new Set<string>();
  const valid = (moves: Move[]) => isValidSequence(moves, workers, week, contextFor);

  // Rule checks that depend on other assignments run after the full trade is assembled.
  const takeable = new Map<string, boolean>();
  const canTakeAlone = (s: Shift, worker: User) => {
    const key = `${s._id}:${worker._id}`;
    if (!takeable.has(key)) {
      const weekWithoutOwnShifts = withChanges(week, week.filter((w) => w.assignedUserId === worker._id).map((w) => ({ shiftId: w._id, toUserId: null })));
      takeable.set(key, checkEligibility(s, worker, contextFor(worker, weekWithoutOwnShifts)).ok);
    }
    return takeable.get(key)!;
  };

  function record(moves: Move[], shape: "path" | "cycle") {
    const key = moves.map((m) => `${m.shiftId}>${m.toUserId}`).join("|");
    if (seen.has(key)) return;
    seen.add(key);
    chains.push({ kind: "chain", shape, moves: [...moves] });
  }

  function extend(moves: Move[], people: string[]) {
    if (chains.length >= maxOptions * 3) return;
    const lastWorkerId = people[people.length - 1];
    const moved = new Set(moves.map((m) => m.shiftId));
    for (const s of week.filter((w) => w.assignedUserId === lastWorkerId && !moved.has(w._id) && canMove(w))) {
      // Close the cycle: the requester takes one of the last person's shifts,
      // unless it's at the time they wanted off.
      if (requester && people.length >= 2 && !overlaps(s, shift) && canTakeAlone(s, requester)) {
        const cycle = [...moves, { shiftId: s._id, fromUserId: lastWorkerId, toUserId: requesterId }];
        if (valid(cycle)) record(cycle, "cycle");
      }
      if (people.length >= maxPeople) continue;
      for (const worker of others) {
        if (people.includes(worker._id) || !canTakeAlone(s, worker)) continue;
        const next = [...moves, { shiftId: s._id, fromUserId: lastWorkerId, toUserId: worker._id }];
        if (valid(next)) record(next, "path");
        else extend(next, [...people, worker._id]);
      }
    }
  }

  for (const worker of others) {
    if (directIds.has(worker._id) || !canTakeAlone(shift, worker)) continue;
    extend([{ shiftId: shift._id, fromUserId: requesterId, toUserId: worker._id }], [requesterId, worker._id]);
  }

  const people = (o: SwapOption) => new Set(o.moves.flatMap((m) => [m.fromUserId, m.toUserId])).size;
  const minutesMoved = (o: SwapOption) => o.moves.reduce((sum, m) => sum + shiftMinutes(week.find((s) => s._id === m.shiftId)!), 0);
  chains.sort((a, b) => people(a) - people(b) || minutesMoved(a) - minutesMoved(b));
  return [...direct, ...chains.slice(0, maxOptions)];
}

export function isValidSequence(moves: Move[], workers: User[], week: Shift[], contextFor: ChainInput["contextFor"]): boolean {
  const byId = new Map(workers.map((w) => [w._id, w]));
  // Free every shift that moves first, so a worker can give one shift and take another.
  let current = withChanges(week, moves.map((m) => ({ shiftId: m.shiftId, toUserId: null })));
  for (const move of moves) {
    const shift = current.find((s) => s._id === move.shiftId);
    const worker = byId.get(move.toUserId);
    if (!shift || !worker) return false;
    if (!checkEligibility(shift, worker, contextFor(worker, current)).ok) return false;
    current = withChanges(current, [{ shiftId: move.shiftId, toUserId: move.toUserId }]);
  }
  return true;
}
