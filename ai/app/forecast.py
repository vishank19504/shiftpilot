from __future__ import annotations

import math
import zlib
from collections import defaultdict
from functools import lru_cache
from typing import Literal, Optional

import numpy as np
import pandas as pd
from pydantic import BaseModel
from sklearn.ensemble import HistGradientBoostingRegressor

HOURS = list(range(6, 24))
CUSTOMERS_PER_STAFF_HOUR = 35
WEEK_TYPES = ["normal", "midterms", "finals", "break"]
MODEL_VERSION = "hgb-v1"

WeekType = Literal["normal", "midterms", "finals", "break"]


class TemplateIn(BaseModel):
    id: str
    label: str = ""
    days: list[int]
    startMin: int
    endMin: int
    staffNeeded: int
    staffByDay: dict[str, int] = {}


class ForecastRequest(BaseModel):
    locationId: str
    templates: list[TemplateIn] = []
    nextWeekType: WeekType = "normal"
    seed: int = 7


class Metrics(BaseModel):
    mape: float
    mae: float


class Suggestion(BaseModel):
    templateId: str
    label: str
    day: int
    current: int
    suggested: int
    peakPerHour: float


class HourPoint(BaseModel):
    day: int
    hour: int
    predicted: float
    lastWeek: float


class ForecastResponse(BaseModel):
    locationId: str
    modelVersion: str
    dataSource: str
    backtest: dict[str, Metrics]
    weeksBacktested: int
    nextWeek: list[HourPoint]
    suggestions: list[Suggestion]


def _week_type(week: int, n_weeks: int) -> str:
    if week == n_weeks - 2:
        return "finals"
    if week == n_weeks - 1:
        return "break"
    if week == n_weeks // 2:
        return "midterms"
    return "normal"


def _expected(hour: int, dow: int, week_type: str, week: int) -> float:
    meals = (
        55 * math.exp(-((hour - 8) ** 2) / 2.0)
        + 140 * math.exp(-((hour - 12.5) ** 2) / 2.2)
        + 120 * math.exp(-((hour - 18) ** 2) / 2.5)
        + 25 * math.exp(-((hour - 21.5) ** 2) / 1.5)
        + 8
    )
    day_factor = [1.0, 1.02, 1.0, 0.97, 0.85, 0.55, 0.65][dow]
    if week_type == "midterms":
        meals *= 1.06
    elif week_type == "finals":
        meals *= 1.15 if hour < 17 else 1.4
    elif week_type == "break":
        meals *= 0.3
    return meals * day_factor * (1 + 0.004 * week)


@lru_cache(maxsize=16)
def synthetic_history(location_id: str, seed: int, n_weeks: int = 16) -> pd.DataFrame:
    rng = np.random.default_rng(zlib.crc32(f"{location_id}:{seed}".encode()))
    rows = []
    for week in range(n_weeks):
        week_type = _week_type(week, n_weeks)
        for dow in range(7):
            for hour in HOURS:
                mean = _expected(hour, dow, week_type, week)
                rows.append((week, dow, hour, week_type, max(0.0, rng.normal(mean, mean * 0.08 + 2))))
    return pd.DataFrame(rows, columns=["week", "dow", "hour", "week_type", "count"])


def _features(df: pd.DataFrame, history: pd.DataFrame) -> pd.DataFrame:
    counts = history.set_index(["week", "dow", "hour"])["count"]
    features = df[["dow", "hour"]].copy()
    for week_type in WEEK_TYPES:
        features[f"is_{week_type}"] = (df["week_type"] == week_type).astype(int)

    slots = list(zip(df["week"], df["dow"], df["hour"]))
    features["lag_week"] = [counts.get((week - 1, day, hour), np.nan) for week, day, hour in slots]
    recent_means = []
    for week, day, hour in slots:
        if week >= 1:
            recent = [counts.get((week - offset, day, hour), np.nan) for offset in (1, 2, 3)]
            recent_means.append(np.nanmean(recent))
        else:
            recent_means.append(np.nan)
    features["mean_3_weeks"] = recent_means
    return features


def _mape(actual: np.ndarray, predicted: np.ndarray) -> float:
    mask = actual > 5  # ignore near-empty hours, where percentages explode
    return float(np.mean(np.abs(actual[mask] - predicted[mask]) / actual[mask]) * 100)


def backtest(history: pd.DataFrame, folds: int = 4) -> dict[str, Metrics]:
    # Score on the last `folds` normal weeks: finals and break each happen once,
    # so no model could have learned them from earlier weeks.
    normal_weeks = sorted(history.loc[history["week_type"] == "normal", "week"].unique())
    scores = {"seasonal_naive": [], "gradient_boosting": []}
    for week in normal_weeks[-folds:]:
        train = history[(history["week"] >= 1) & (history["week"] < week)]
        test = history[history["week"] == week]
        model = HistGradientBoostingRegressor(max_iter=300, learning_rate=0.08, random_state=0)
        model.fit(_features(train, history), train["count"])
        actual = test["count"].to_numpy()
        features = _features(test, history)
        naive = features["lag_week"].to_numpy()
        boosted = model.predict(features)
        scores["seasonal_naive"].append((_mape(actual, naive), float(np.mean(np.abs(actual - naive)))))
        scores["gradient_boosting"].append((_mape(actual, boosted), float(np.mean(np.abs(actual - boosted)))))
    return {
        name: Metrics(mape=round(float(np.mean([s[0] for s in vals])), 2), mae=round(float(np.mean([s[1] for s in vals])), 2))
        for name, vals in scores.items()
    }


def forecast(req: ForecastRequest) -> ForecastResponse:
    history = synthetic_history(req.locationId, req.seed)
    n_weeks = int(history["week"].max()) + 1
    train = history[(history["week"] >= 1) & (history["week_type"] != "break")]
    model = HistGradientBoostingRegressor(max_iter=300, learning_rate=0.08, random_state=0)
    model.fit(_features(train, history), train["count"])

    last_normal = int(history[history["week_type"] == "normal"]["week"].max())
    future = pd.DataFrame(
        [(n_weeks, day, hour, req.nextWeekType) for day in range(7) for hour in HOURS],
        columns=["week", "dow", "hour", "week_type"],
    )
    features = _features(future.assign(week=last_normal + 1), history)
    predicted = np.clip(model.predict(features), 0, None)
    last_week = features["lag_week"].to_numpy()

    points = [
        HourPoint(day=int(day), hour=int(hour), predicted=round(float(count), 1), lastWeek=round(float(previous), 1))
        for day, hour, count, previous in zip(future["dow"], future["hour"], predicted, last_week)
    ]
    by_slot = {(p.day, p.hour): p.predicted for p in points}

    suggestions = _staffing(req.templates, by_slot)

    return ForecastResponse(
        locationId=req.locationId,
        modelVersion=MODEL_VERSION,
        dataSource="synthetic (seeded generator modeled on a campus dining week)",
        backtest=backtest(history),
        weeksBacktested=4,
        nextWeek=points,
        suggestions=suggestions,
    )


def _current(t: TemplateIn, day: int) -> int:
    return t.staffByDay.get(str(day), t.staffNeeded)


def _staffing(templates: list[TemplateIn], by_slot: dict[tuple[int, int], float]) -> list[Suggestion]:
    """Size each shift so that, hour by hour, the whole team on the floor can serve the forecast.

    Shifts that overlap (lunch, cashier and allergen station all at noon) share the
    same customers, so an hour's demand is split between them in proportion to how
    many people each one has today. A shift is then sized for its busiest hour.
    """
    hours_by_template = [
        [hour for hour in HOURS if template.startMin <= hour * 60 < template.endMin]
        for template in templates
    ]
    staff_by_hour: dict[tuple[int, int], int] = defaultdict(int)
    for template, hours in zip(templates, hours_by_template):
        for day in set(template.days):
            staff = _current(template, day)
            for hour in hours:
                staff_by_hour[day, hour] += staff

    suggestions = []
    for template, hours in zip(templates, hours_by_template):
        for day in template.days:
            current = _current(template, day)
            best, peak = 0.0, 0.0
            for hour in hours:
                on_floor = staff_by_hour[day, hour]
                demand = by_slot.get((day, hour), 0.0)
                needed_total = demand / CUSTOMERS_PER_STAFF_HOUR
                share = needed_total * current / on_floor if on_floor else needed_total
                if share > best:
                    best, peak = share, demand
            suggested = int(min(current + 2, max(1, current - 2, math.ceil(best - 0.15))))
            suggestions.append(Suggestion(
                templateId=template.id, label=template.label, day=day, current=current,
                suggested=suggested, peakPerHour=round(peak, 1),
            ))
    return suggestions


def warm(location_id: Optional[str] = None) -> None:
    synthetic_history(location_id or "default", 7)
