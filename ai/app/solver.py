from __future__ import annotations

import time
from collections import defaultdict
from itertools import combinations

from ortools.sat.python import cp_model

from .eligibility import (
    rest_gap,
    absolute_end,
    absolute_start,
    describe_shift,
    has_cert,
    is_available,
    is_eligible,
    is_preferred,
    overlaps,
    part_of_day,
)
from .schemas import (
    Assignment,
    MaxConsecutiveRule,
    MaxShiftsPerDayRule,
    MinRestRule,
    NotTogetherRule,
    PreferRule,
    Shift,
    SolveRequest,
    SolveResult,
    SolveStats,
    UnfilledShift,
)

UNFILLED_PENALTY = 100_000
PREFERENCE_BONUS = 30


def solve(req: SolveRequest) -> SolveResult:
    started = time.perf_counter()
    model = cp_model.CpModel()
    workers = {w.id: w for w in req.workers}
    shifts = {s.id: s for s in req.shifts}

    assign_vars: dict[tuple[str, str], cp_model.IntVar] = {}
    for w in req.workers:
        for s in req.shifts:
            locked_to = req.lockedAssignments.get(s.id)
            if locked_to is not None and locked_to != w.id:
                continue
            if locked_to == w.id or is_eligible(w, s, req.rules):
                assign_vars[(w.id, s.id)] = model.NewBoolVar(f"x_{w.id}_{s.id}")

    by_worker: dict[str, list[str]] = defaultdict(list)
    by_shift: dict[str, list[str]] = defaultdict(list)
    for w_id, s_id in assign_vars:
        by_worker[w_id].append(s_id)
        by_shift[s_id].append(w_id)

    unfilled = {}
    for s in req.shifts:
        unfilled[s.id] = model.NewBoolVar(f"unfilled_{s.id}")
        model.Add(sum(assign_vars[(w, s.id)] for w in by_shift[s.id]) + unfilled[s.id] == 1)
        locked_to = req.lockedAssignments.get(s.id)
        if locked_to is not None and (locked_to, s.id) in assign_vars:
            model.Add(assign_vars[(locked_to, s.id)] == 1)

    loads = {}
    for w_id, s_ids in by_worker.items():
        load = sum(shifts[s].minutes * assign_vars[(w_id, s)] for s in s_ids)
        model.Add(load <= workers[w_id].maxWeeklyMinutes)
        loads[w_id] = load
        for first, second in combinations(s_ids, 2):
            if overlaps(shifts[first], shifts[second]):
                model.Add(assign_vars[(w_id, first)] + assign_vars[(w_id, second)] <= 1)

    neighbors: dict[str, list] = defaultdict(list)
    for n in req.neighborShifts:
        neighbors[n.userId].append(n)

    preference_terms = []
    for rule in req.rules:
        if isinstance(rule, MinRestRule):
            _add_min_rest(model, assign_vars, by_worker, shifts, rule.minutes)
            # Across the week boundary: can't take a shift too close to one already worked.
            for (w_id, s_id), var in assign_vars.items():
                s = shifts[s_id]
                for n in neighbors.get(w_id, []):
                    if rest_gap(s.day, s.startMin, s.endMin, n.day, n.startMin, n.endMin) < rule.minutes:
                        model.Add(var == 0)
        elif isinstance(rule, MaxShiftsPerDayRule):
            for w_id, s_ids in by_worker.items():
                for day in range(7):
                    daily_vars = [assign_vars[(w_id, s)] for s in s_ids if shifts[s].day == day]
                    if len(daily_vars) > rule.max:
                        model.Add(sum(daily_vars) <= rule.max)
        elif isinstance(rule, MaxConsecutiveRule):
            _add_max_consecutive(model, assign_vars, by_worker, shifts, rule, neighbors)
        elif isinstance(rule, NotTogetherRule):
            a_id, b_id = rule.userIds
            for sa in by_worker.get(a_id, []):
                for sb in by_worker.get(b_id, []):
                    if sa == sb or overlaps(shifts[sa], shifts[sb]):
                        model.Add(assign_vars[(a_id, sa)] + assign_vars[(b_id, sb)] <= 1)
        elif isinstance(rule, PreferRule):
            for s in by_worker.get(rule.userId, []):
                if part_of_day(shifts[s]) == rule.part:
                    preference_terms.append(assign_vars[(rule.userId, s)])

    for w_id, s_ids in by_worker.items():
        for s in s_ids:
            if is_preferred(workers[w_id], shifts[s]):
                preference_terms.append(assign_vars[(w_id, s)])

    # Compare hours only for workers who can take at least one shift.
    objective = UNFILLED_PENALTY * sum(unfilled.values())
    if loads:
        horizon = max(w.maxWeeklyMinutes for w in req.workers)
        h_max = model.NewIntVar(0, horizon, "h_max")
        h_min = model.NewIntVar(0, horizon, "h_min")
        for load in loads.values():
            model.Add(h_max >= load)
            model.Add(h_min <= load)
        objective += h_max - h_min
    if preference_terms:
        objective -= PREFERENCE_BONUS * sum(preference_terms)
    model.Minimize(objective)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = req.timeLimitSec
    solver.parameters.num_workers = 2
    status = solver.Solve(model)
    status_name = solver.StatusName(status)

    assignments: list[Assignment] = []
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        for (w_id, s_id), var in assign_vars.items():
            if solver.Value(var):
                assignments.append(Assignment(shiftId=s_id, userId=w_id))
        unfilled_ids = [s for s, var in unfilled.items() if solver.Value(var)]
    else:
        unfilled_ids = list(shifts)

    return _result(req, assignments, unfilled_ids, status_name, started)


def _add_min_rest(model, assign_vars, by_worker, shifts, minutes):
    for worker_id, shift_ids in by_worker.items():
        for first_id, second_id in combinations(shift_ids, 2):
            first, second = shifts[first_id], shifts[second_id]
            if overlaps(first, second):
                continue
            if absolute_start(first) > absolute_start(second):
                first, second = second, first
            gap = absolute_start(second) - absolute_end(first)
            if gap < minutes:
                model.Add(assign_vars[(worker_id, first_id)] + assign_vars[(worker_id, second_id)] <= 1)


def _add_max_consecutive(model, x, by_worker, shifts, rule: MaxConsecutiveRule, neighbors=None):
    neighbors = neighbors or {}
    for worker_id, shift_ids in by_worker.items():
        if rule.appliesTo not in ("everyone", worker_id):
            continue

        vars_by_day = defaultdict(list)
        for shift_id in shift_ids:
            shift = shifts[shift_id]
            if rule.tag is None or rule.tag in shift.tags:
                vars_by_day[shift.day].append(x[(worker_id, shift_id)])

        adjacent_days = {
            shift.day for shift in neighbors.get(worker_id, [])
            if rule.tag is None or rule.tag in shift.tags
        }
        works_day = [int(day in adjacent_days) for day in range(-rule.max, 0)]
        for day in range(7):
            day_vars = vars_by_day[day]
            flag = model.NewBoolVar(f"works_{worker_id}_{day}")
            if day_vars:
                model.AddMaxEquality(flag, day_vars)
            else:
                model.Add(flag == 0)
            works_day.append(flag)
        works_day.extend(int(day in adjacent_days) for day in range(7, 7 + rule.max))

        window = rule.max + 1
        for start in range(0, len(works_day) - window + 1):
            model.Add(sum(works_day[start : start + window]) <= rule.max)


def _result(
    req: SolveRequest,
    assignments: list[Assignment],
    unfilled_ids: list[str],
    status_name: str,
    started: float,
) -> SolveResult:
    shifts = {s.id: s for s in req.shifts}
    workers = {w.id: w for w in req.workers}
    minutes = {w.id: 0 for w in req.workers}
    preferred = 0
    for assignment in assignments:
        shift = shifts[assignment.shiftId]
        worker = workers[assignment.userId]
        minutes[worker.id] += shift.minutes
        preferred += int(is_preferred(worker, shift))

    could_work = {w.id for w in req.workers if any(is_eligible(w, s, req.rules) for s in req.shifts)}
    loads = [minutes[w] for w in could_work] or [0]

    return SolveResult(
        assignments=sorted(assignments, key=lambda a: a.shiftId),
        unfilled=[UnfilledShift(shiftId=s, reason=explain_unfilled(req, shifts[s])) for s in unfilled_ids],
        stats=SolveStats(
            status=status_name,
            runtimeMs=int((time.perf_counter() - started) * 1000),
            filled=len(assignments),
            unfilled=len(unfilled_ids),
            hoursSpreadMinutes=max(loads) - min(loads),
            preferredMatches=preferred,
            minutesByWorker=minutes,
        ),
    )


def explain_unfilled(req: SolveRequest, shift: Shift) -> str:
    certified = [w for w in req.workers if has_cert(w, shift)]
    if not certified:
        return f"Nobody has the {shift.requiredCert} certification for {describe_shift(shift)}."
    free = [w for w in certified if is_available(w, shift)]
    if not free:
        cert = f" with {shift.requiredCert}" if shift.requiredCert else ""
        return f"No one{cert} is available {describe_shift(shift)}."
    return (
        f"{len(free)} eligible worker(s) for {describe_shift(shift)}, but all are at their hour limit, "
        "already working then, or blocked by a rule."
    )
