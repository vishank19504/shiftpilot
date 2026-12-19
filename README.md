# ShiftPilot

Shift scheduling for hourly campus teams (dining halls, libraries, rec centers).
A constraint solver builds a fair, rule-safe week. Workers swap shifts in plain
English. Managers approve with one click. Every change, whether it comes from a
person, a swap or the AI copilot, goes through the same rules engine.

> Demo data only. "Hillside Dining" is a sample team; the handbook in `ai/data/` is
> written for the demo and is not any real employer's policy.

## What's in it

**Manager**
- **Add workers** from the Schedule dashboard with a name, email and initial password. Workers can sign in and set their availability.
- **Week board**: generate a week with OR-Tools CP-SAT, publish it, click any shift to reassign (shows who can take it and *why* everyone else can't).
- **Coverage, hours spread and per-person hours** against each person's weekly cap; unfilled shifts come with a reason.
- **Swap queue**: approve or deny accepted swaps; for open posts, find a direct cover or a **multi-way trade** (a bounded search over a who-can-take-whose-shift graph: hand-off chains and 2- or 3-way cycles).
- **Copilot**: "Emma is out Saturday, cover her shifts and keep Vishank under 20 hours". It calls tools scoped to your location, proposes changes, and nothing changes until you approve. Approval re-checks every rule.
- **Plain-English rules**: "Don't schedule Leo and Sam together" → typed rule → read back to you → saved. Unsupported requests are refused, not guessed.
- **Demand forecast**: gradient boosting vs. a seasonal-naive baseline, backtested; suggests staffing per shift and applies it to templates.
- **Shift templates**, **audit log**, and an **AI calls** view (model, prompt version, latency, tokens, cost per call), with optional export to **Langfuse**.

**Worker**
- My week, hours vs cap, whole-team board, open shifts to pick up (atomic claim).
- Swaps: "Can someone take my Sunday brunch?" → finds the shift → posts it → only eligible coworkers are notified.
- Weekly availability with preferred windows.

**Everyone**: handbook Q&A with citations (and "not in the handbook" when it isn't), live updates over WebSockets, notifications, installable as a PWA.

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>Next.js 15 + React 19] -- /api/v1 (cookie) --> A[API<br/>Node + Express + TS]
  B -- socket.io --> A
  A -- rules engine, swaps FSM,<br/>trade chains, auth --> M[(MongoDB<br/>or in-memory store)]
  A -- internal token --> P[AI service<br/>Python + FastAPI]
  P --> S[OR-Tools CP-SAT solver]
  P --> L[LLM: Anthropic / OpenAI<br/>or offline fallback]
  P --> F[Forecast: scikit-learn]
  P --> R[Policy RAG: keyword + vector retrieval]
  P -. optional .-> LF[Langfuse]
```

- The browser never talks to the AI service. The API checks permissions, sends only what's needed, and **re-validates anything the AI proposes** before saving.
- Times are minutes since midnight, days are 0 = Monday … 6 = Sunday, weeks start on Monday, time zone `America/Los_Angeles`.

| Folder | What it is |
| --- | --- |
| `web/` | Next.js app: manager and worker screens, PWA manifest |
| `api/` | Express API: auth (JWT in httpOnly cookie), rules engine, swap state machine, trade chains, realtime, audit, seed |
| `ai/` | FastAPI: solver, greedy baseline, independent checker, swap/rule parsers, copilot agent, forecast, policy RAG, tracing, evals |

## Run it

For a free public demo, see the [Ubuntu VM deployment guide](deploy/README.md).

### Option A: Docker (everything, with MongoDB)

```bash
cp .env.example .env        # optional
docker compose up --build
```

Open http://localhost:3000.

### Option B: three terminals (no database needed)

```bash
# 1. AI service
cd ai && python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --port 8000

# 2. API (uses an in-memory store when MONGODB_URI is unset, and seeds demo data)
cd api && npm install && npm run dev

# 3. Web
cd web && npm install && npm run dev
```

Open http://localhost:3000.

### Demo accounts (password `shiftpilot`)

| Who | Email |
| --- | --- |
| Manager (Morgan Reyes) | `manager@shiftpilot.dev` |
| Worker (Vishank) | `vishank@shiftpilot.dev` |
| Worker (Maya Patel) | `maya@shiftpilot.dev` |
| Other workers | `leo@`, `ana@`, `sam@`, `priya@`, `jordan@`, `emma@`, `diego@`, `nora@`, `tariq@`, `grace@`, `kai@`, `zoe@` … `shiftpilot.dev` |

On start the API seeds 14 workers, 7 shift templates (57 shifts a week), 2 rules,
generates and publishes the current week, and creates one open swap and one swap
waiting for approval.

### AI keys are optional

With no `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, every AI feature runs in **offline
mode**: deterministic parsers, a rule-based copilot planner and extractive policy
answers. The UI shows which mode answered. Set a key to use a live model; the
same validation and evals apply. Set `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`
to send every AI trace to Langfuse.

## Tests

Run these commands from the project root after installing the relevant dependencies.

```bash
(cd ai  && python -m pytest -q && python -m evals.run)   # Unit tests and the AI evaluation gate
(cd api && npm run typecheck && npm test)                 # TypeScript and API tests
(cd web && npm run typecheck && npm run build)
(cd ai  && python benchmark.py)                           # solver vs greedy, 50 weeks x 3 sizes
(cd api && npm run bench:chains)                          # trade-chain coverage
(cd api && npm run bench:load && npm run bench:live)      # read latency, live-update delay (API running)
```

## Publish the source

Keep SSH keys outside the project folder. Store real deployment values in the private
`.env.deploy` file on the server and local values in `.env`. The tracked
`.env.example` contains placeholders for local setup.

For the first commit, start from a fresh copy of the project and enable its commit
hook. Review the staged file list before committing.

```bash
git init -b main
git config core.hooksPath .githooks
git add .
git status --short
git commit -m "Initial ShiftPilot project"
```

Create an empty GitHub repository and use its remote URL to push the commit.
Keep [GitHub push protection](https://docs.github.com/en/code-security/concepts/secret-security/push-protection)
enabled. If credentials already appear in a repository's history, revoke or rotate
them and follow [GitHub's removal guide](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository).

See [DESIGN.md](DESIGN.md) for design and maintenance notes and
[AI-USAGE.md](AI-USAGE.md) for project attribution.
