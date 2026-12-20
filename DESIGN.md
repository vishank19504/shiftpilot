# ShiftPilot design notes

## Scheduling a week

The Express API expands shift templates into individual shifts and sends the week, workers, availability, and rules to the Python service. A day is an index from Monday (`0`) to Sunday (`6`). Shift times are minutes after midnight. The app uses `America/Los_Angeles` for calendar dates.

[The CP-SAT model](ai/app/solver.py) creates a Boolean for each eligible worker and shift pair. A locked assignment fixes its pair. For each shift, the model requires one assignment or sets an unfilled flag. If a shift has zero eligible workers, its unfilled flag is forced on.

The objective weights each unfilled shift at `100_000`, adds the gap in minutes between the highest and lowest weekly loads, and subtracts `30` for each preference match. Weekly limits, overlap, and supported hard rules are constraints. The default solve limit is 10 seconds.

[The API eligibility check](api/src/domain/rules.ts) validates manual changes, claims, swaps, and copilot approvals. The solver and API both use assignments from adjacent weeks to enforce rest and consecutive-day limits. For example, a Sunday shift ending at 11 p.m. blocks a Monday 7 a.m. start under a 10-hour rest rule. Sunday hours count toward the previous week's cap. [The Python checker](ai/app/checker.py) independently validates assignments in the benchmark and tests.

## Approving a swap

[The transition table](api/src/domain/swapMachine.ts) controls the request lifecycle. A worker accepts an open request, submits it for approval, and the manager approves or denies it. A request can also go to approval as a manager-proposed trade.

A status update filters on both the request ID and its expected status. With two simultaneous accepts, one update matches the open request and the other receives a conflict. Open-shift claims use a filter on an empty assignee. Manual edits also compare the shift version.

[Approval](api/src/routes/swaps.ts) checks the current schedule, including each expected owner and shift start time. It claims the request before writing assignments and moves each shift directly between owners. On a MongoDB replica set, both operations use one transaction. The in-memory path uses conditional updates and rolls back moves if an update fails.

## Finding a trade

[The trade search](api/src/domain/chains.ts) tries direct covers first. With a trade, someone can take a new shift after handing off one of their own. A chain can end with a worker who has capacity, or close when the requester can take the last worker's shift. The depth-first search defaults to at most three people and rechecks the proposed assignments together against the rules.

## Parsing and forecasts

The swap parser matches a request to one of the worker's upcoming shifts. The rule parser converts supported phrasing into a typed rule and shows the rule back before saving. The copilot proposes changes within the manager's location. Approval checks the current schedule again before applying them. Handbook answers cite retrieved sections.

[Forecasting](ai/app/forecast.py) uses synthetic hourly traffic. The backtest compares gradient boosting with the same hour from the previous week. For staffing suggestions, overlapping shifts split an hour's demand based on their current staffing.

`python -m evals.run` checks parser output, handbook answers, and copilot proposals. It reports scores for the main and held-out sets. API integration tests cover concurrent swaps and open-shift claims.

## Accounts and data

Next.js forwards API requests on the same origin. The Express API uses an HttpOnly session cookie and loads the user's current role and location membership for authorization. A manager can create workers in a location they manage. The local Docker setup runs MongoDB as a single-node replica set and keeps the database in a named volume.
