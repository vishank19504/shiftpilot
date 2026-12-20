# ShiftPilot

ShiftPilot is a weekly scheduling app for campus teams. Managers build and publish a schedule around worker availability, certifications, and hour limits. Workers can pick up open shifts or request trades.

The demo uses a fictional dining hall, sample workers, and synthetic demand data.

## Run locally

Start the app from the project folder and open [localhost:3000](http://localhost:3000).

```bash
docker compose up --build
```

The first startup creates the Hillside Dining team, publishes a sample week, and seeds two swap requests. These accounts use the local demo password `shiftpilot`.

| Account | Email |
| --- | --- |
| Manager | `manager@shiftpilot.dev` |
| Worker | `vishank@shiftpilot.dev` |
| Worker | `maya@shiftpilot.dev` |

To try a shift change, sign in as the manager, open **Schedule**, and select a shift. The reassignment panel lists eligible workers and explains why other workers are unavailable. Use **Swaps** to review a pending request, or **Add worker** to create an account that can submit its own availability.

For a hosted demo, follow the [deployment guide](deploy/README.md).

### Run without Docker

Use Node.js 22 and Python 3.12. Run each block in a separate terminal from the project root. The API uses an in-memory store when `MONGODB_URI` is empty.

```bash
cd ai
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --port 8000
```

```bash
cd api
npm ci
npm run dev
```

```bash
cd web
npm ci
npm run dev
```

## Code layout

| Folder | Responsibilities |
| --- | --- |
| `web/` | Next.js pages for scheduling, swaps, availability, forecasting, and handbook Q&A |
| `api/` | Express routes, account permissions, eligibility checks, swap transactions, and WebSocket updates |
| `ai/` | FastAPI service for OR-Tools scheduling, demand forecasts, request parsing, and handbook retrieval |

The default setup uses local parsers and handbook retrieval. Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in a local `.env` to try model-backed parsing and the copilot. The service can export traces to Langfuse when its keys are configured.

See the [design notes](DESIGN.md) for the scheduling objective, cross-week rules, and swap approval flow.

## Tests

Run from the project root after installing dependencies. Use the Python environment from the setup above for the first command.

```bash
(cd ai && python -m pytest -q && python -m evals.run)
(cd api && npm run typecheck && npm test)
(cd web && npm run typecheck && npm run build)
```

Run `python benchmark.py` inside `ai/` to compare CP-SAT with the greedy scheduler. In `api/`, `npm run bench:chains` measures swap coverage. The `bench:load` and `bench:live` scripts use a running API.

## Repository setup

Run `git config core.hooksPath .githooks` after cloning to enable the local credential check. Put local settings in `.env` and keep the server's `.env.deploy` on the server. Use `.env.example` as a template.
