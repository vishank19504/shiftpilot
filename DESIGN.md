# Design notes

Why ShiftPilot is built the way it is, and what it deliberately doesn't do.

## 1. One set of rules, checked everywhere

Every way a shift can change goes through the same eligibility check
(`api/src/domain/rules.ts → checkEligibility`): manual reassign, open-shift claim,
swap accept, trade-chain approval and copilot approval. It returns a code and a
human reason ("would exceed weekly limit by 60 minutes"), and the UI shows that
reason.

Built-in rules: certification, availability, no overlaps, weekly hour cap.

**Rules hold across the week boundary.** Rest and "max N in a row" also look at each person's shifts in the
weeks just before and after (`nearbyShifts`), compared by calendar date. So Sunday's 11pm close rules out
Monday's 7am open under a 10-hour rest rule, and Fri–Sun closes count toward "max 3 in a row" on Monday. The
solver gets the same shifts as `neighborShifts`. Last week's hours never count toward this week's cap.
Custom rules (typed, from a fixed menu): max N in a row (optionally by tag such as
`closing`), minimum rest between shifts, unavailable day/time, max shifts per day,
two people never together, preferred part of the day (soft).

The Python service has its own **independent checker** (`ai/app/checker.py`). It is
written separately from the solver's constraints on purpose, so a bug in the model
can't also hide itself. Every benchmark schedule and every copilot eval case is run
through it.

## 2. The solver (OR-Tools CP-SAT)

- One boolean `x[w,s]` per *eligible* worker/shift pair. Ineligible pairs never become variables, which keeps the model small.
- Each shift is filled exactly once **or** marked unfilled (a slack boolean), so the model is always feasible and can say *which* shifts it couldn't fill.
- Hard constraints: weekly minutes ≤ cap, no overlaps, plus the custom rules above.
- Objective, in priority order through weights:
  1. `100,000 × unfilled shifts`: one empty shift outweighs any fairness gain.
  2. `h_max − h_min`: the gap between the busiest and least busy worker (minutes).
  3. `−30 × preferred matches`: a preferred window is worth about 30 minutes of spread.
- 10-second limit, 2 search workers. The result says `OPTIMAL` or `FEASIBLE`.
- For each unfilled shift, `explain_unfilled` counts how many people were eligible
  at all and why the rest were blocked, so the manager sees a reason rather than just an empty cell.
- A **greedy baseline** (`baseline.py`) exists so the solver has something to be compared against.

## 3. Swaps as a state machine

```
open ──accept──▶ accepted ──submit──▶ pending_approval ──approve──▶ approved
  │                  │                      │  └──deny──▶ denied
  │                  └──cancel──▶ cancelled ◀┘
  ├──propose_chain (manager) ──▶ pending_approval
  └──expire (shift started) ──▶ expired
```

`api/src/domain/swapMachine.ts` holds the transition table. Every transition is a
conditional update, `findOneAndUpdate({ _id, status: <expected> })`, so two people
racing to accept the same swap can't both win. `api/test/race.test.ts` fires
50 parallel accepts, 20 times, and asserts exactly one winner each time. Open-shift
claims use the same pattern (`assignedUserId: null` in the filter). Manual edits use
an optimistic `version` field.

Applying a swap (`applySteps`) moves each shift **directly from its old owner to its new one** with a
conditional update, so a shift is never briefly unassigned (an earlier version freed shifts first, which let
an open-shift claim sneak in mid-swap and then be overwritten). If a move finds the shift changed, the earlier
moves are undone.

Approval **claims the swap first, then moves the shifts**, and puts the swap back if the moves fail. That way a
cancel racing an approval can never leave shifts moved on a cancelled swap. On MongoDB the claim and the moves run
in one multi-document transaction (`db.transaction()`, using an `AsyncLocalStorage` session so collection code
doesn't change). That needs a replica set, so docker-compose runs MongoDB as a single-node replica set. Without
one, the compare-and-set checks and undo steps still keep it correct.

## 4. Trade chains: bounded cycle search on a directed graph

When nobody can take a shift directly, it's usually because everyone who could is at their hour cap or
already working then. Workers are nodes; an edge `u --s--> v` means "v could take u's shift s". From the
requester R, a depth-first search (never revisiting a worker, at most 3 people) finds:

- **paths**: R → X → Y, where X takes R's shift and hands one of theirs to Y, who has room for it;
- **cycles**: R → X → R (a straight trade) or R → X → Y → R (a 3-way trade, everyone gives one and gets one).

Each candidate is checked as a whole sequence against the week as it would look after the moves. Moves are
pruned early if the receiver could never hold that shift (cert, availability, a rule). Shifts that have
already started are never moved. Options are ranked: direct covers first, then fewest people, then fewest
minutes moved. Finding the best set of trades in general is NP-hard, which is why the depth is bounded. In
50 simulated weeks, trades resolved 26.4% of requests with no direct cover at a 3-person bound (31.9% at 4).

## 5. The AI layer: propose, never act

| Feature | What the model may do | What stops it going wrong |
| --- | --- | --- |
| Swap parser | Pick an intent and one of *your* upcoming shifts | Output is a typed schema; the shift must be one of the IDs it was given; you confirm before anything is posted |
| Rules parser | Choose one rule type from a fixed menu and fill its fields | The readback sentence is generated **by code** from the typed rule, not by the model; unsupported requests are refused; the API re-parses on save and rejects a mismatch |
| Copilot | Call read-only tools plus `propose_reassign` | **Permission-scoped:** the API only gives it the schedule of a location the manager manages, and every tool refuses IDs outside that snapshot. Shifts that have started are locked. Max 8 model turns and 30 tool calls per request. Proposals are stored, not applied; approval claims the proposal once, re-runs the rules engine on every change, and refuses stale or started shifts |
| Policy Q&A | Answer only from retrieved handbook sections | Hybrid retrieval: keyword evidence (word + character n-gram TF-IDF) decides *whether* the handbook covers the question; semantic similarity (spaCy word vectors) helps decide *which* section. The quoted sentences must share at least two distinctive words with the question, or the keyword evidence must be strong. Otherwise the answer is "not in the handbook" |
| Forecast | — (classical ML, no LLM) | Backtested against a baseline; suggestions change staffing by at most ±2 |

**Offline mode.** With no API key, every feature has a deterministic implementation.
The app works end to end without a key, the tests don't depend on a network, and
the evals can compare live and offline modes.

**Tracing.** Every model call (or offline fallback) records feature, provider, model, **prompt version**,
latency, tokens and estimated cost. It is shown on the *Activity & AI* page and, when `LANGFUSE_PUBLIC_KEY`
and `LANGFUSE_SECRET_KEY` are set, sent to Langfuse as a trace plus a generation through its ingestion
API (batched, in the background, never blocking a request). A prompt's version is a hash of the code that
builds it, so any prompt edit produces a new version. The eval scorecard records the versions it ran against,
which ties every prompt change to an eval result in CI.

**Held-out sets.** Each parser has a main eval set (gated in CI, and tuned on) and a held-out set written
after tuning. The evaluation command reports both sets of scores.

**Evals as a CI gate.** `ai/evals/run.py` scores the swap parser, rules parser
(including refusals), policy answers, "not found" answers and copilot task success
against thresholds, and fails CI if any score drops below its threshold. The copilot eval uses an oracle: if
anyone could legally cover a shift, the copilot must cover it; if nobody can, it
must say so. Any proposal that breaks a hard rule counts as unsafe, and the
allowed number of unsafe proposals is zero.

## 6. Forecast

- Data is **synthetic**: a seeded generator shaped like a campus dining week (meal peaks, weekday/weekend, midterms/finals/break). This is stated in the UI.
- Model: `HistGradientBoostingRegressor` on day, hour, week type, last week's count at that hour, and the mean of the last 3 weeks at that hour. Baseline: same hour last week.
- Rolling-origin backtest over the last 4 normal weeks; MAPE and MAE for both.
- Staffing: one person per 35 customers an hour. Shifts that overlap share an hour's demand in proportion to their current staff. Without this, Lunch, Cashier and Allergen station would each claim the whole noon rush.

## 7. Auth and security

- JWT in an `httpOnly`, `SameSite=Lax` cookie. The cookie proves who you are, but your **role and teams are
  loaded from the database on every request**, so a demoted manager or a removed worker loses access at once,
  not when the 7-day session ends. A deleted account is signed out.
- Everything is scoped to a location: audit history, templates, rules, schedules and swaps. The shared handbook
  can only be replaced by an admin. Next.js forwards `/api/v1/*` to the API so the cookie stays first-party.
- Role checks on the server for every route (`requireRole`, `assertCanManage`, `assertMember`). The UI hides buttons, but that isn't relied on for security.
- Failed-login limiter per IP and email (10 a minute). Passwords use bcrypt.
- The AI service accepts calls only with a shared internal token when one is set. User text sent to the model is treated as data, and the system prompts say so.
- Zod validates every request body.

## 8. Things it doesn't do (yet)

- Multi-location scheduling in one solve (the data model supports several locations, but the demo uses one).
- Payroll, overtime pay or labor-law compliance. The rules parser refuses those requests.
- Real demand data. The forecast pipeline expects a table of hourly counts; the demo generates one.
- Mobile push notifications (in-app and optional email only).
