from __future__ import annotations

import time

from .checker import find_violations
from .eligibility import absolute_start, is_eligible
from .schemas import Assignment, SolveRequest, SolveResult
from .solver import _result


def solve_greedy(req: SolveRequest) -> SolveResult:
    started = time.perf_counter()
    assignments: list[Assignment] = []
    minutes = {worker.id: 0 for worker in req.workers}

    for shift in sorted(req.shifts, key=absolute_start):
        locked = req.lockedAssignments.get(shift.id)
        if locked:
            assignments.append(Assignment(shiftId=shift.id, userId=locked))
            minutes[locked] += shift.minutes
            continue
        candidates = sorted(
            (worker for worker in req.workers if is_eligible(worker, shift, req.rules)),
            key=lambda worker: (minutes[worker.id], worker.id),
        )
        for worker in candidates:
            trial = assignments + [Assignment(shiftId=shift.id, userId=worker.id)]
            if find_violations(req, trial):
                continue
            assignments = trial
            minutes[worker.id] += shift.minutes
            break

    filled = {assignment.shiftId for assignment in assignments}
    unfilled = [shift.id for shift in req.shifts if shift.id not in filled]
    return _result(req, assignments, unfilled, "GREEDY", started)
