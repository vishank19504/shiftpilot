from __future__ import annotations

import random

from .schemas import Shift, TimeSlot, Worker

SHIFT_PATTERNS = [
    ("Breakfast", 7 * 60, 11 * 60, "Food Handler", []),
    ("Lunch", 11 * 60, 15 * 60, "Food Handler", []),
    ("Cashier", 11 * 60, 14 * 60, None, []),
    ("Dinner", 16 * 60, 20 * 60, "Food Handler", []),
    ("Close", 19 * 60, 23 * 60, None, ["closing"]),
]


def random_week(n_workers: int, seed: int, staff_per_shift: int = 2) -> tuple[list[Worker], list[Shift]]:
    rng = random.Random(seed)
    workers = []
    for i in range(n_workers):
        certs = ["Food Handler"] if rng.random() < 0.7 else []
        if rng.random() < 0.3:
            certs.append("Allergen")
        availability = []
        for day in range(7):
            if rng.random() < 0.65:
                start = rng.choice([7, 9, 11, 13, 16]) * 60
                end = min(24 * 60, start + rng.choice([4, 6, 8, 10]) * 60)
                availability.append(TimeSlot(day=day, startMin=start, endMin=end))
        preferred = [slot for slot in availability if rng.random() < 0.3]
        workers.append(
            Worker(
                id=f"w{i:02d}",
                name=f"Worker {i}",
                certifications=certs,
                maxWeeklyMinutes=rng.choice([12, 16, 20]) * 60,
                availability=availability,
                preferred=preferred,
            )
        )

    shifts = []
    for day in range(7):
        for label, start, end, cert, tags in SHIFT_PATTERNS:
            for seat in range(staff_per_shift):
                shifts.append(
                    Shift(
                        id=f"d{day}-{label.lower()}-{seat}",
                        day=day,
                        startMin=start,
                        endMin=end,
                        requiredCert=cert,
                        tags=tags,
                        label=label,
                    )
                )
    return workers, shifts
