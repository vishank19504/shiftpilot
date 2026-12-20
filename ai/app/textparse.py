from __future__ import annotations

import re
from datetime import date, timedelta
from typing import Optional

DAY_WORDS = {
    "mon": 0, "monday": 0, "mondays": 0,
    "tue": 1, "tues": 1, "tuesday": 1, "tuesdays": 1, "tuseday": 1,
    "wed": 2, "weds": 2, "wednesday": 2, "wednesdays": 2, "wensday": 2, "wednsday": 2,
    "thu": 3, "thur": 3, "thurs": 3, "thursday": 3, "thursdays": 3, "thrusday": 3, "thurday": 3,
    "fri": 4, "friday": 4, "fridays": 4,
    "sat": 5, "saturday": 5, "saturdays": 5, "saterday": 5,
    "sun": 6, "sunday": 6, "sundays": 6,
}
NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
                "ten": 10, "eleven": 11, "twelve": 12}

TIME = r"(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?"
RANGE_RE = re.compile(TIME + r"\s*(?:-|–|—|to|until|till|thru|through)\s*" + TIME)
SINGLE_RE = re.compile(r"\b(?:at|from|before|after|around|by)\s+" + TIME)


def words(text: str) -> list[str]:
    return re.findall(r"[a-z']+", text.lower())


def find_days(text: str, today: Optional[date] = None) -> list[int]:
    lowered = text.lower()
    hits: list[tuple[int, int]] = []
    if today is not None:
        for m in re.finditer(r"\b(today|tonight)\b", lowered):
            hits.append((m.start(), today.weekday()))
        for m in re.finditer(r"\b(tomorrow|tmrw|tmr|tomorow|tommorow|2morrow)\b", lowered):
            hits.append((m.start(), (today + timedelta(days=1)).weekday()))
    for m in re.finditer(r"\bweekdays?\b", lowered):
        hits.extend((m.start(), d) for d in (0, 1, 2, 3, 4))
    for m in re.finditer(r"\bweekends?\b", lowered):
        hits.extend((m.start(), d) for d in (5, 6))
    for m in re.finditer(r"[a-z']+", lowered):
        word = m.group().removesuffix("'s")
        if word in DAY_WORDS:
            hits.append((m.start(), DAY_WORDS[word]))
    # In a trade, put "my Thursday shift" ahead of the shift the worker wants.
    owned_positions = {pos for pos, _ in hits if re.search(r"\bmy\s+$", lowered[max(0, pos - 4):pos])}
    hits.sort(key=lambda hit: (hit[0] not in owned_positions, hit[0]))
    ordered: list[int] = []
    for _, day in hits:
        if day not in ordered:
            ordered.append(day)
    return ordered


def to_number(token: str) -> Optional[int]:
    token = token.lower()
    if token.isdigit():
        return int(token)
    return NUMBER_WORDS.get(token)


def _clock(hour: str, minute: Optional[str], suffix: Optional[str]) -> tuple[int, Optional[str]]:
    hours = int(hour) % 24
    minutes = int(minute) if minute else 0
    suffix = suffix.replace(".", "") if suffix else None
    if suffix == "pm" and hours < 12:
        hours += 12
    elif suffix == "am" and hours == 12:
        hours = 0
    return hours * 60 + minutes, suffix


def find_time_range(text: str, evening_hint: bool = False) -> Optional[tuple[int, int]]:
    """'4-8', '4pm to 8', '16:00–20:00' -> minutes. Unmarked small hours are
    read the way people talk about shifts: 1-6 means afternoon."""
    match = RANGE_RE.search(text.lower())
    if not match:
        return None
    start_hour, start_minute, start_marker, end_hour, end_minute, end_marker = match.groups()
    start, start_suffix = _clock(start_hour, start_minute, start_marker)
    end, end_suffix = _clock(end_hour, end_minute, end_marker)
    if start_suffix is None and end_suffix == "pm" and start < 12 * 60 and start + 12 * 60 <= end:
        start += 12 * 60
    if start_suffix is None and end_suffix is None:
        if start < 7 * 60 or (evening_hint and start < 12 * 60):
            start += 12 * 60
            end += 12 * 60 if end < 12 * 60 else 0
    if end <= start and end < 12 * 60:
        end += 12 * 60
    if end <= start or end > 24 * 60:
        return None
    return start, end


def find_single_time(text: str) -> Optional[int]:
    text = text.lower()
    named = re.search(r"\b(noon|midday|midnight)\b", text)
    if named:
        return 720 if named.group(1) in ("noon", "midday") else 1440
    match = SINGLE_RE.search(text)
    if not match:
        bare = re.search(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", text)
        if not bare:
            return None
        minutes, _ = _clock(bare.group(1), bare.group(2), bare.group(3))
        return minutes
    minutes, suffix = _clock(match.group(1), match.group(2), match.group(3))
    if suffix is None and minutes < 6 * 60:
        minutes += 12 * 60
    return minutes


def match_name(token: str, roster: list[dict]) -> Optional[dict]:
    token = re.sub(r"'s$", "", token.lower().strip(" ,."))
    for person in roster:
        name = person["name"].lower()
        if token == name or token in name.split():
            return person
    return None
