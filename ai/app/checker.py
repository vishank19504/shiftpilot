from __future__ import annotations

from collections import Counter, defaultdict
from itertools import combinations

from .eligibility import absolute_end, absolute_start, is_eligible, overlaps, rest_gap
from .schemas import (
    Assignment,
    MaxConsecutiveRule,
    MaxShiftsPerDayRule,
    MinRestRule,
    NotTogetherRule,
    SolveRequest,
)


def find_violations(req: SolveRequest, assignments: list[Assignment]) -> list[str]:
    workers = {worker.id: worker for worker in req.workers}
    shifts = {shift.id: shift for shift in req.shifts}
    problems: list[str] = []

    seen_shifts = Counter()
    by_worker = defaultdict(list)
    for assignment in assignments:
        worker_id = assignment.userId
        shift = shifts[assignment.shiftId]
        seen_shifts[shift.id] += 1
        by_worker[worker_id].append(shift)
        locked = req.lockedAssignments.get(shift.id)
        if locked != worker_id and not is_eligible(workers[worker_id], shift, req.rules):
            problems.append(f"{worker_id} is not eligible for {shift.id}")

    for shift_id, count in seen_shifts.items():
        if count > 1:
            problems.append(f"{shift_id} assigned {count} times")

    for worker_id, worker_shifts in by_worker.items():
        total = sum(shift.minutes for shift in worker_shifts)
        if total > workers[worker_id].maxWeeklyMinutes:
            problems.append(f"{worker_id} works {total} min, over the limit")
        for first, second in combinations(worker_shifts, 2):
            if overlaps(first, second):
                problems.append(f"{worker_id} double-booked on {first.id} and {second.id}")

    neighbors = defaultdict(list)
    for shift in req.neighborShifts:
        neighbors[shift.userId].append(shift)

    for rule in req.rules:
        if isinstance(rule, MinRestRule):
            for worker_id, worker_shifts in by_worker.items():
                ordered = sorted(worker_shifts, key=absolute_start)
                for first, second in zip(ordered, ordered[1:]):
                    gap = absolute_start(second) - absolute_end(first)
                    if 0 <= gap < rule.minutes:
                        problems.append(f"{worker_id} has less than {rule.minutes} min rest before {second.id}")
                for shift in worker_shifts:
                    for neighbor in neighbors.get(worker_id, []):
                        gap = rest_gap(
                            shift.day, shift.startMin, shift.endMin,
                            neighbor.day, neighbor.startMin, neighbor.endMin,
                        )
                        if 0 <= gap < rule.minutes:
                            problems.append(
                                f"{worker_id} has less than {rule.minutes} min rest between "
                                f"{shift.id} and a shift in the next/previous week"
                            )
        elif isinstance(rule, MaxShiftsPerDayRule):
            for worker_id, worker_shifts in by_worker.items():
                per_day = Counter(shift.day for shift in worker_shifts)
                for day, count in per_day.items():
                    if count > rule.max:
                        problems.append(f"{worker_id} has {count} shifts on day {day}")
        elif isinstance(rule, MaxConsecutiveRule):
            for worker_id, worker_shifts in by_worker.items():
                if rule.appliesTo not in ("everyone", worker_id):
                    continue
                days = {s.day for s in worker_shifts if rule.tag is None or rule.tag in s.tags}
                days |= {n.day for n in neighbors.get(worker_id, []) if rule.tag is None or rule.tag in n.tags}
                run = best = 0
                for day in range(-7, 14):
                    run = run + 1 if day in days else 0
                    best = max(best, run)
                if best > rule.max:
                    problems.append(f"{worker_id} works {best} days in a row ({rule.tag or 'any'})")
        elif isinstance(rule, NotTogetherRule):
            first_id, second_id = rule.userIds
            for first in by_worker.get(first_id, []):
                for second in by_worker.get(second_id, []):
                    if first.id == second.id or overlaps(first, second):
                        problems.append(f"{first_id} and {second_id} both work {first.id}/{second.id}")
    return problems
