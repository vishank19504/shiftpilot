from __future__ import annotations

from collections import defaultdict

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
    workers = {w.id: w for w in req.workers}
    shifts = {s.id: s for s in req.shifts}
    problems: list[str] = []

    seen_shifts = defaultdict(int)
    by_worker = defaultdict(list)
    for a in assignments:
        seen_shifts[a.shiftId] += 1
        by_worker[a.userId].append(shifts[a.shiftId])
        locked = req.lockedAssignments.get(a.shiftId)
        if locked != a.userId and not is_eligible(workers[a.userId], shifts[a.shiftId], req.rules):
            problems.append(f"{a.userId} is not eligible for {a.shiftId}")

    for shift_id, count in seen_shifts.items():
        if count > 1:
            problems.append(f"{shift_id} assigned {count} times")

    for worker_id, worker_shifts in by_worker.items():
        total = sum(s.minutes for s in worker_shifts)
        if total > workers[worker_id].maxWeeklyMinutes:
            problems.append(f"{worker_id} works {total} min, over the limit")
        for i, a in enumerate(worker_shifts):
            for b in worker_shifts[i + 1 :]:
                if overlaps(a, b):
                    problems.append(f"{worker_id} double-booked on {a.id} and {b.id}")

    neighbors = defaultdict(list)
    for n in req.neighborShifts:
        neighbors[n.userId].append(n)

    for rule in req.rules:
        if isinstance(rule, MinRestRule):
            for worker_id, worker_shifts in by_worker.items():
                ordered = sorted(worker_shifts, key=absolute_start)
                for a, b in zip(ordered, ordered[1:]):
                    if 0 <= absolute_start(b) - absolute_end(a) < rule.minutes:
                        problems.append(f"{worker_id} has less than {rule.minutes} min rest before {b.id}")
                for s in worker_shifts:
                    for n in neighbors.get(worker_id, []):
                        if 0 <= rest_gap(s.day, s.startMin, s.endMin, n.day, n.startMin, n.endMin) < rule.minutes:
                            problems.append(f"{worker_id} has less than {rule.minutes} min rest between {s.id} and a shift in the next/previous week")
        elif isinstance(rule, MaxShiftsPerDayRule):
            for worker_id, worker_shifts in by_worker.items():
                per_day = defaultdict(int)
                for s in worker_shifts:
                    per_day[s.day] += 1
                for day, n in per_day.items():
                    if n > rule.max:
                        problems.append(f"{worker_id} has {n} shifts on day {day}")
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
            a_id, b_id = rule.userIds
            for sa in by_worker.get(a_id, []):
                for sb in by_worker.get(b_id, []):
                    if sa.id == sb.id or overlaps(sa, sb):
                        problems.append(f"{a_id} and {b_id} both work {sa.id}/{sb.id}")
    return problems
