import random

import pytest

from app.baseline import solve_greedy
from app.checker import find_violations
from app.schemas import (
    MaxConsecutiveRule,
    MaxShiftsPerDayRule,
    MinRestRule,
    NotTogetherRule,
    Shift,
    SolveRequest,
    TimeSlot,
    UnavailableRule,
    Worker,
)
from app.solver import solve
from app.synthetic import random_week


def _worker(wid, certs=("Food Handler",), max_minutes=1200, days=range(7), start=0, end=1440):
    return Worker(
        id=wid,
        name=wid.title(),
        certifications=list(certs),
        maxWeeklyMinutes=max_minutes,
        availability=[TimeSlot(day=d, startMin=start, endMin=end) for d in days],
    )


def test_fills_a_simple_week():
    workers = [_worker("a"), _worker("b")]
    shifts = [Shift(id=f"s{d}", day=d, startMin=420, endMin=660) for d in range(5)]
    result = solve(SolveRequest(workers=workers, shifts=shifts, timeLimitSec=5))
    assert result.stats.unfilled == 0
    assert sorted(result.stats.minutesByWorker.values()) == [480, 720]


def test_respects_certification_and_availability():
    workers = [_worker("cook"), _worker("cashier", certs=()), _worker("morning", days=[0], start=420, end=720)]
    shifts = [
        Shift(id="grill", day=1, startMin=960, endMin=1200, requiredCert="Food Handler"),
        Shift(id="early", day=0, startMin=420, endMin=660),
    ]
    result = solve(SolveRequest(workers=workers, shifts=shifts, timeLimitSec=5))
    assigned = {a.shiftId: a.userId for a in result.assignments}
    assert assigned["grill"] == "cook"
    assert result.stats.unfilled == 0


def test_reports_unfillable_shift_with_a_reason():
    workers = [_worker("a", certs=())]
    shifts = [Shift(id="grill", day=0, startMin=420, endMin=660, requiredCert="Food Handler")]
    result = solve(SolveRequest(workers=workers, shifts=shifts, timeLimitSec=5))
    assert result.stats.unfilled == 1
    assert "certification" in result.unfilled[0].reason


def test_locked_assignment_is_kept():
    workers = [_worker("a"), _worker("b")]
    shifts = [Shift(id="s0", day=0, startMin=420, endMin=660)]
    result = solve(SolveRequest(workers=workers, shifts=shifts, lockedAssignments={"s0": "b"}, timeLimitSec=5))
    assert result.assignments[0].userId == "b"


def test_max_consecutive_closing_rule():
    workers = [_worker("a"), _worker("b")]
    shifts = [Shift(id=f"c{d}", day=d, startMin=1140, endMin=1380, tags=["closing"]) for d in range(7)]
    rule = MaxConsecutiveRule(tag="closing", max=2)
    result = solve(SolveRequest(workers=workers, shifts=shifts, rules=[rule], timeLimitSec=5))
    req = SolveRequest(workers=workers, shifts=shifts, rules=[rule])
    assert find_violations(req, result.assignments) == []


def test_not_together_and_unavailable_rules():
    workers = [_worker("a"), _worker("b"), _worker("c")]
    shifts = [Shift(id=f"s{i}", day=0, startMin=420, endMin=660) for i in range(2)]
    rules = [NotTogetherRule(userIds=["a", "b"]), UnavailableRule(userId="c", days=[0], startMin=0, endMin=600)]
    result = solve(SolveRequest(workers=workers, shifts=shifts, rules=rules, timeLimitSec=5))
    users = {a.userId for a in result.assignments}
    assert "c" not in users
    assert not {"a", "b"} <= users


@pytest.mark.parametrize("seed", range(6))
def test_random_weeks_never_break_a_hard_rule(seed):
    rng = random.Random(seed)
    workers, shifts = random_week(n_workers=rng.randint(6, 12), seed=seed, staff_per_shift=1)
    rules = [MinRestRule(minutes=600), MaxShiftsPerDayRule(max=1), MaxConsecutiveRule(tag="closing", max=3)]
    req = SolveRequest(workers=workers, shifts=shifts, rules=rules, timeLimitSec=4)
    for result in (solve(req), solve_greedy(req)):
        assert find_violations(req, result.assignments) == []
        assert result.stats.filled + result.stats.unfilled == len(shifts)


def test_solver_fills_at_least_as_many_shifts_as_greedy():
    workers, shifts = random_week(n_workers=10, seed=3, staff_per_shift=1)
    req = SolveRequest(workers=workers, shifts=shifts, timeLimitSec=5)
    assert solve(req).stats.unfilled <= solve_greedy(req).stats.unfilled


def test_rest_and_in_a_row_rules_hold_across_the_week_boundary():
    from app.schemas import MaxConsecutiveRule, MinRestRule, NeighborShift, Shift, SolveRequest, TimeSlot, Worker
    from app.schemas import Assignment

    allweek = [TimeSlot(day=d, startMin=0, endMin=1440) for d in range(7)]
    workers = [Worker(id=i, name=i, certifications=[], maxWeeklyMinutes=2400, availability=allweek) for i in ("a", "b")]
    mon_open = Shift(id="mon-open", day=0, startMin=420, endMin=660, label="Breakfast")
    mon_close = Shift(id="mon-close", day=0, startMin=1140, endMin=1380, label="Close", tags=["closing"])
    close = dict(startMin=1140, endMin=1380, tags=["closing"])
    req = SolveRequest(
        workers=workers, shifts=[mon_open, mon_close],
        rules=[MinRestRule(minutes=600), MaxConsecutiveRule(tag="closing", max=3)],
        neighborShifts=[NeighborShift(userId="a", day=-1, **close)] + [NeighborShift(userId="b", day=d, **close) for d in (-3, -2, -1)],
    )
    result = solve(req)
    assigned = {a.shiftId: a.userId for a in result.assignments}
    assert assigned == {"mon-close": "a"}
    assert find_violations(req, result.assignments) == []
    bad = [Assignment(shiftId="mon-open", userId="a"), Assignment(shiftId="mon-close", userId="b")]
    assert len(find_violations(req, bad)) == 2
