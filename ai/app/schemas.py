from __future__ import annotations

from typing import Annotated, Literal, Optional, Union

from pydantic import BaseModel, Field


class TimeSlot(BaseModel):
    day: int = Field(ge=0, le=6)
    startMin: int = Field(ge=0, le=1440)
    endMin: int = Field(ge=0, le=1440)


class Worker(BaseModel):
    id: str
    name: str
    certifications: list[str] = []
    maxWeeklyMinutes: int = 1200
    availability: list[TimeSlot] = []
    preferred: list[TimeSlot] = []


class Shift(BaseModel):
    id: str
    day: int = Field(ge=0, le=6)
    date: str = ""
    startMin: int
    endMin: int
    requiredCert: Optional[str] = None
    tags: list[str] = []
    label: str = ""
    assignedUserId: Optional[str] = None

    @property
    def minutes(self) -> int:
        return self.endMin - self.startMin


class MaxConsecutiveRule(BaseModel):
    type: Literal["max_consecutive"] = "max_consecutive"
    tag: Optional[str] = None
    max: int = Field(ge=1, le=6)
    appliesTo: str = "everyone"


class MinRestRule(BaseModel):
    type: Literal["min_rest"] = "min_rest"
    minutes: int = Field(ge=60, le=24 * 60)


class UnavailableRule(BaseModel):
    type: Literal["unavailable"] = "unavailable"
    userId: str
    days: list[int]
    startMin: int = 0
    endMin: int = 1440


class MaxShiftsPerDayRule(BaseModel):
    type: Literal["max_shifts_per_day"] = "max_shifts_per_day"
    max: int = Field(ge=1, le=4)


class NotTogetherRule(BaseModel):
    type: Literal["not_together"] = "not_together"
    userIds: list[str] = Field(min_length=2, max_length=2)


class PreferRule(BaseModel):
    type: Literal["prefer"] = "prefer"
    userId: str
    part: Literal["morning", "afternoon", "evening"]


RuleSpec = Annotated[
    Union[
        MaxConsecutiveRule,
        MinRestRule,
        UnavailableRule,
        MaxShiftsPerDayRule,
        NotTogetherRule,
        PreferRule,
    ],
    Field(discriminator="type"),
]


class NeighborShift(BaseModel):
    """A shift someone already has in the week before or after this one.
    `day` is relative to this week's Monday: -1 is the Sunday before, 7 the Monday after.
    Rest and "in a row" rules must hold across the week boundary too."""
    userId: str
    day: int = Field(ge=-7, le=13)
    startMin: int
    endMin: int
    tags: list[str] = []


class SolveRequest(BaseModel):
    workers: list[Worker]
    shifts: list[Shift]
    rules: list[RuleSpec] = []
    lockedAssignments: dict[str, str] = {}  # shiftId -> userId that must stay
    neighborShifts: list[NeighborShift] = []
    timeLimitSec: float = 10.0


class Assignment(BaseModel):
    shiftId: str
    userId: str


class UnfilledShift(BaseModel):
    shiftId: str
    reason: str


class SolveStats(BaseModel):
    status: str
    runtimeMs: int
    filled: int
    unfilled: int
    hoursSpreadMinutes: int
    preferredMatches: int
    minutesByWorker: dict[str, int]


class SolveResult(BaseModel):
    assignments: list[Assignment]
    unfilled: list[UnfilledShift]
    stats: SolveStats
