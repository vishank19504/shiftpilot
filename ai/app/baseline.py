from __future__ import annotations

import time

from .checker import find_violations
from .eligibility import absolute_start, is_eligible
from .schemas import Assignment, SolveRequest, SolveResult
from .solver import _result


def solve_greedy(req: SolveRequest) -> SolveResult:
    started = time.perf_counter()
    assignments: list[Assignment] = []
    minutes = {w.id: 0 for w in req.workers}

    for shift in sorted(req.shifts, key=absolute_start):
        locked = req.lockedAssignments.get(shift.id)
        if locked:
            assignments.append(Assignment(shiftId=shift.id, userId=locked))
            minutes[locked] += shift.minutes
            continue
        candidates = sorted(
            (w for w in req.workers if is_eligible(w, shift, req.rules)),
            key=lambda w: (minutes[w.id], w.id),
        )
        for worker in candidates:
            trial = assignments + [Assignment(shiftId=shift.id, userId=worker.id)]
            if not find_violations(req, trial):
                assignments = trial
                minutes[worker.id] += shift.minutes
                break

    filled = {a.shiftId for a in assignments}
    unfilled = [s.id for s in req.shifts if s.id not in filled]
    return _result(req, assignments, unfilled, "GREEDY", started)
