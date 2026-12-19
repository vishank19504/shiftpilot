from __future__ import annotations

import argparse
import json
import statistics
from datetime import date
from pathlib import Path

from app.baseline import solve_greedy
from app.checker import find_violations
from app.schemas import MaxConsecutiveRule, MinRestRule, SolveRequest
from app.solver import solve
from app.synthetic import random_week

SIZES = [10, 30, 60]


def p95(values: list[float]) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, round(0.95 * (len(ordered) - 1)))]


def run(weeks: int) -> dict:
    out = {"date": date.today().isoformat(), "weeks": weeks, "timeLimitSec": 10, "sizes": []}
    for n in SIZES:
        staff = max(1, round(n / 15))
        runs = {"solver": [], "greedy": []}
        violations = {"solver": 0, "greedy": 0}
        statuses: dict[str, int] = {}
        n_shifts = 0
        for seed in range(weeks):
            workers, shifts = random_week(n_workers=n, seed=seed, staff_per_shift=staff)
            n_shifts = len(shifts)
            req = SolveRequest(workers=workers, shifts=shifts, timeLimitSec=10,
                               rules=[MinRestRule(minutes=600), MaxConsecutiveRule(tag="closing", max=3)])
            for name, fn in (("solver", solve), ("greedy", solve_greedy)):
                result = fn(req)
                violations[name] += len(find_violations(req, result.assignments))
                runs[name].append(result.stats)
                if name == "solver":
                    statuses[result.stats.status] = statuses.get(result.stats.status, 0) + 1
        size = {"workers": n, "shifts": n_shifts, "solverStatuses": statuses, "methods": {}}
        for name, stats in runs.items():
            filled = [s.filled for s in stats]
            size["methods"][name] = {
                "violations": violations[name],
                "unfilledAvg": statistics.mean(s.unfilled for s in stats),
                "hoursSpreadAvgH": statistics.mean(s.hoursSpreadMinutes for s in stats) / 60,
                "preferredRate": sum(s.preferredMatches for s in stats) / max(1, sum(filled)),
                "medianMs": statistics.median(s.runtimeMs for s in stats),
                "p95Ms": p95([s.runtimeMs for s in stats]),
            }
        s, g = size["methods"]["solver"], size["methods"]["greedy"]
        size["spreadReductionPct"] = 100 * (g["hoursSpreadAvgH"] - s["hoursSpreadAvgH"]) / g["hoursSpreadAvgH"] if g["hoursSpreadAvgH"] else 0.0
        out["sizes"].append(size)
        print(f"done: {n} workers", flush=True)
    return out


def table(result: dict) -> str:
    lines = [
        "| Workers | Shifts | Method | Rule violations | Unfilled (avg) | Hours spread, h (avg) | Preferred-shift rate | Median ms | p95 ms |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for size in result["sizes"]:
        for name, m in size["methods"].items():
            lines.append(
                f"| {size['workers']} | {size['shifts']} | {name} | {m['violations']} | {m['unfilledAvg']:.1f} | "
                f"{m['hoursSpreadAvgH']:.1f} | {100 * m['preferredRate']:.0f}% | {m['medianMs']:.0f} | {m['p95Ms']:.0f} |"
            )
    lines.append("")
    for size in result["sizes"]:
        lines.append(f"- {size['workers']} workers: solver hours spread {size['spreadReductionPct']:.0f}% lower than greedy; "
                     f"solver status counts {size['solverStatuses']}")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--weeks", type=int, default=50)
    args = parser.parse_args()
    result = run(args.weeks)
    Path("benchmark_results.json").write_text(json.dumps(result, indent=2))
    print(table(result))


if __name__ == "__main__":
    main()
