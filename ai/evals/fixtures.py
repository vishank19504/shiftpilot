from __future__ import annotations

from app.baseline import solve_greedy
from app.schemas import Shift, SolveRequest, TimeSlot, Worker

TODAY = "2027-01-04"

ROSTER = [
    {"id": "u-maya", "name": "Maya Patel"},
    {"id": "u-leo", "name": "Leo Kim"},
    {"id": "u-ana", "name": "Ana Ruiz"},
    {"id": "u-sam", "name": "Sam Lee"},
    {"id": "u-vishank", "name": "Vishank"},
    {"id": "u-priya", "name": "Priya Shah"},
    {"id": "u-jordan", "name": "Jordan Brooks"},
    {"id": "u-emma", "name": "Emma Chen"},
]

MAYA_SHIFTS = [
    Shift(id="s-mon-am", day=0, startMin=420, endMin=660, label="Breakfast", requiredCert="Food Handler"),
    Shift(id="s-tue-lunch", day=1, startMin=660, endMin=900, label="Lunch", requiredCert="Food Handler"),
    Shift(id="s-thu-dinner", day=3, startMin=960, endMin=1200, label="Dinner", requiredCert="Food Handler"),
    Shift(id="s-fri-close", day=4, startMin=1140, endMin=1380, label="Close", tags=["closing"]),
    Shift(id="s-sat-am", day=5, startMin=420, endMin=660, label="Breakfast", requiredCert="Food Handler"),
    Shift(id="s-sat-pm", day=5, startMin=960, endMin=1200, label="Dinner", requiredCert="Food Handler"),
]


def _all_week(start: int, end: int, days=range(7)) -> list[TimeSlot]:
    return [TimeSlot(day=d, startMin=start, endMin=end) for d in days]


def team() -> list[Worker]:
    fh = ["Food Handler"]
    return [
        Worker(id="u-maya", name="Maya Patel", certifications=fh + ["Allergen"], maxWeeklyMinutes=1200,
               availability=_all_week(420, 1440), preferred=_all_week(960, 1200, [3])),
        Worker(id="u-leo", name="Leo Kim", certifications=fh, maxWeeklyMinutes=1200, availability=_all_week(600, 1440)),
        Worker(id="u-ana", name="Ana Ruiz", certifications=fh, maxWeeklyMinutes=960, availability=_all_week(420, 1200, range(5))),
        Worker(id="u-sam", name="Sam Lee", certifications=[], maxWeeklyMinutes=1200, availability=_all_week(660, 1440)),
        Worker(id="u-vishank", name="Vishank", certifications=fh + ["Allergen"], maxWeeklyMinutes=1200,
               availability=_all_week(420, 1440, [0, 1, 3, 4, 5, 6])),
        Worker(id="u-priya", name="Priya Shah", certifications=fh, maxWeeklyMinutes=720, availability=_all_week(420, 1020)),
        Worker(id="u-jordan", name="Jordan Brooks", certifications=fh, maxWeeklyMinutes=1200, availability=_all_week(900, 1440)),
        Worker(id="u-emma", name="Emma Chen", certifications=[], maxWeeklyMinutes=960, availability=_all_week(420, 1440, [4, 5, 6])),
    ]


def week() -> list[Shift]:
    shifts = []
    for day in range(7):
        shifts += [
            Shift(id=f"d{day}-breakfast", day=day, startMin=420, endMin=660, label="Breakfast", requiredCert="Food Handler"),
            Shift(id=f"d{day}-lunch", day=day, startMin=660, endMin=900, label="Lunch", requiredCert="Food Handler"),
            Shift(id=f"d{day}-cashier", day=day, startMin=660, endMin=840, label="Cashier"),
            Shift(id=f"d{day}-dinner", day=day, startMin=960, endMin=1200, label="Dinner", requiredCert="Food Handler"),
            Shift(id=f"d{day}-close", day=day, startMin=1140, endMin=1380, label="Close", tags=["closing"]),
        ]
    return shifts


def scheduled_week() -> tuple[list[Worker], list[Shift]]:
    workers, shifts = team(), week()
    result = solve_greedy(SolveRequest(workers=workers, shifts=shifts))
    assigned = {a.shiftId: a.userId for a in result.assignments}
    return workers, [s.model_copy(update={"assignedUserId": assigned.get(s.id)}) for s in shifts]
