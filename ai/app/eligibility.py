from __future__ import annotations

from .schemas import RuleSpec, Shift, TimeSlot, UnavailableRule, Worker

DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def fmt_time(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def fmt_range(start: int, end: int) -> str:
    return f"{fmt_time(start)}–{fmt_time(end)}"


def describe_shift(shift: Shift) -> str:
    label = f" {shift.label}" if shift.label else ""
    return f"{DAY_NAMES[shift.day]} {fmt_range(shift.startMin, shift.endMin)}{label}"


def overlaps(a: Shift, b: Shift) -> bool:
    return a.day == b.day and a.startMin < b.endMin and b.startMin < a.endMin


def absolute_start(shift: Shift) -> int:
    return shift.day * 1440 + shift.startMin


def absolute_end(shift: Shift) -> int:
    return shift.day * 1440 + shift.endMin


def rest_gap(day_a: int, start_a: int, end_a: int, day_b: int, start_b: int, end_b: int) -> int:
    """Minutes between two shifts (days may be outside 0-6); negative if they overlap."""
    start_a, end_a = day_a * 1440 + start_a, day_a * 1440 + end_a
    start_b, end_b = day_b * 1440 + start_b, day_b * 1440 + end_b
    if start_b >= end_a:
        return start_b - end_a
    if start_a >= end_b:
        return start_a - end_b
    return -1


def has_cert(worker: Worker, shift: Shift) -> bool:
    return shift.requiredCert is None or shift.requiredCert in worker.certifications


def _covered_by(shift: Shift, slots: list[TimeSlot]) -> bool:
    return any(
        slot.day == shift.day and slot.startMin <= shift.startMin and shift.endMin <= slot.endMin
        for slot in slots
    )


def is_available(worker: Worker, shift: Shift) -> bool:
    return _covered_by(shift, worker.availability)


def blocked_by_rule(worker: Worker, shift: Shift, rules: list[RuleSpec]) -> bool:
    for rule in rules:
        if not isinstance(rule, UnavailableRule) or rule.userId != worker.id:
            continue
        if shift.day in rule.days and shift.startMin < rule.endMin and rule.startMin < shift.endMin:
            return True
    return False


def is_eligible(worker: Worker, shift: Shift, rules: list[RuleSpec]) -> bool:
    return has_cert(worker, shift) and is_available(worker, shift) and not blocked_by_rule(worker, shift, rules)


def is_preferred(worker: Worker, shift: Shift) -> bool:
    return _covered_by(shift, worker.preferred)


def part_of_day(shift: Shift) -> str:
    if shift.startMin < 11 * 60:
        return "morning"
    if shift.startMin < 16 * 60:
        return "afternoon"
    return "evening"
