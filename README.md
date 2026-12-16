# DAO — Campus Day Planner

[![CI](https://github.com/davidrencse/DAO/actions/workflows/ci.yml/badge.svg)](https://github.com/davidrencse/DAO/actions/workflows/ci.yml)
![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776AB)
![TLA+ model checked](https://img.shields.io/badge/TLA%2B-model%20checked-5C2D91)
![Lean 4 verified](https://img.shields.io/badge/Lean%204-verified-0F172A)

DAO plans a student's day around NYU's live opening hours. It combines your
classes, tasks and goals (study, workouts, meals, events), and builds a
timetable you can actually walk. Then it shows the timetable on a 3D map of
the city and replans when something changes.

<p align="center">
  <img src="docs/images/day-planner.webp" alt="A planned day: a workout at Paulson, then two fixed classes at Bobst and Kimmel, with walking legs drawn on the 3D campus map" width="100%">
</p>

- **Grounded in live campus data.** Facility hours, closures and events come
  from NYU's public sources, with provenance on every record. Unknown hours
  are reported as unknown and never filled in with guesses.
- **Optimized, not guessed.** A CP-SAT model places flexible activities on a
  15-minute grid around fixed commitments, opening hours, deadlines and walking
  time. It returns ranked alternatives and explains every omission.
- **Safe by construction.** Reservations, paid model training and source sync
  are specified in **TLA+** and model-checked. The interval algebra behind
  every "is it open?" decision is **proved in Lean 4**, and differential tests
  hold the Python implementation to those proofs.
  See [Verification](docs/verification.md).

## Contents

- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Architecture](#architecture)
- [API](#api)
- [Verification](#verification)
- [Data sources and integration status](#data-sources-and-integration-status)
- [Project layout](#project-layout)
- [Contributing](#contributing)

## Screenshots

| | |
| --- | --- |
| ![City view with the live events list](docs/images/city-and-events.webp) | ![NYU buildings with simulated occupancy and walking times](docs/images/campus-buildings.webp) |
| **City and events.** Live NYU and community events, grouped by day and pinned on the map. | **Campus buildings.** NYU facilities by campus and type, labelled with simulated occupancy and walking time. |
| ![Plan A built around two classes](docs/images/day-planner.webp) | ![Interactive OpenAPI reference](docs/images/api-reference.webp) |
| **Day planner.** Alternatives A/B/C around fixed classes, with walking legs, `.ics` export, closure simulation and replanning. | **API reference.** Versioned OpenAPI 3.1 contract served at `/docs`. |

## Quick start

**Prerequisites:** [uv](https://docs.astral.sh/uv/), Node.js 20.19+ and
Python 3.11+ (uv can install it).

```bash
# 1. Backend dependencies (locked)
uv sync --frozen --extra learning --extra browser --extra pdf --extra test
PLAYWRIGHT_BROWSERS_PATH=.playwright .venv/bin/python -m playwright install chromium

# 2. Fetch live NYU hours and events, train the development model,
#    and generate a sample day (writes only the local database)
.venv/bin/python -m dao.cli demo

# 3. Run the API on http://127.0.0.1:8010 (docs at /docs)
./run.sh

# 4. In another terminal, run the planner on http://localhost:5317
cd web && npm ci && npm run dev
```

Open **Plan**, drop a class schedule (`.ics`, `.csv` or JSON) into **Uploads**,
and press **Build my day**.

The planner needs fresh campus hours to place flexible blocks. Run
`python -m dao.cli sync` again, or set `DAO_SYNC_ENABLED=true` to refresh
hourly (use a single application worker for the embedded scheduler). The
browser keeps its demo profile in session storage: reloading the tab keeps
it, closing the tab can lose it.

### Run the checks

```bash
.venv/bin/python -m pytest -q   # backend test suite
spec/tla/check.sh               # TLA+ model checking (Java 17+)
spec/lean/check.sh              # Lean 4 proofs (elan)
cd web && npm run typecheck     # frontend types
```

## Configuration

`run.sh` loads a private, git-ignored `.env`. Copy `.env.example` to start.
Every integration is optional, and the service is fully usable without
credentials.

| Variable | Purpose | Default |
| --- | --- | --- |
| `DAO_DATABASE_URL` | SQLAlchemy URL. SQLite for development; `postgresql+psycopg://…` with the `postgres` extra. | `sqlite:///./data/dao.db` |
| `DAO_API_KEY`, `DAO_ADMIN_KEY` | Service and administrator keys. **Set both before exposing the service.** | unset (loopback demo) |
| `DAO_SYNC_ENABLED` | Hourly background sync of public sources. | `false` |
| `DAO_GOOGLE_MAPS_KEY` | Places, geocoding, transit routing and photorealistic tiles. Bounded by `DAO_MAPS_DAILY_UNITS` and `DAO_MAPS_DAILY_BUDGET_USD`. | unset (estimated walking only) |
| `DEEPSEEK_API_KEY` | Natural-language plan interpretation. Every request needs explicit consent. | unset (deterministic parser) |
| `ADAPTION_API_KEY`, `DAO_EXTERNAL_TRAINING_ENABLED` | External preference training. Paid stages also require administrator cost approval. | unset / `false` |
| `DAO_TODOIST_TOKEN`, `DAO_TODOIST_PROJECT` | One server-wide Todoist project for task import and plan export. | unset |
| `DAO_LIBCAL_TOKEN` | Authorized LibCal API access. | unset (public pages) |

**Deployment.** Put the API behind a same-origin gateway that injects the
service key; never ship keys in the browser bundle. Student endpoints also
require the `X-Student-Token` returned once by `POST /api/v1/students`.

## Architecture

```mermaid
flowchart LR
  subgraph Sources["Public sources"]
    LC[NYU LibCal hours]
    RC[NYU recreation hours]
    EV[Library, Engage and Luma events]
  end
  subgraph Backend["FastAPI service (dao/)"]
    ING[ingestion<br/>robots, retries, provenance]
    DB[(SQLAlchemy store)]
    TMP[temporal<br/>hours, closures, recurrence]
    OPT[optimizer<br/>CP-SAT, 15-min grid]
    FC[forecast<br/>Bayesian occupancy]
    RES[reservations<br/>prepare and confirm handoff]
    LRN[learning<br/>preference training]
  end
  WEB[React + three.js planner<br/>web/]
  Sources --> ING --> DB
  DB --> TMP --> OPT
  FC --> OPT
  TMP --> RES
  WEB <-->|/api/v1| Backend
```

| Module | Responsibility |
| --- | --- |
| `ingestion.py` | Approved source registry, robots checks, crawl delays, bounded responses, retries, caching and idempotent upserts. A failed sync keeps the last good data and marks the source `degraded`. |
| `db.py`, `catalog.py` | University-scoped entities, aliases, operational records, commitments, profiles, feedback, reservations, schedules, models, jobs and provider budgets. |
| `temporal.py`, `imports.py` | Date-specific opening intervals, closures, overnight hours, time zones, daylight saving, and recurring classes with exceptions. Imports JSON, CSV, ICS, a line format (`course\|title\|start\|end\|location\|RRULE`) and PDF text. Ambiguous records go to review. |
| `optimizer.py` | Single-worker CP-SAT model with fixed commitments, opening intervals, eligibility, deadlines, walking limits and transition buffers. Returns alternatives with objective values, omissions and assumptions. Replanning penalizes disruption and returns a structured diff. |
| `forecast.py` | Reproducible seasonal beta baselines with decayed Bayesian updates. Uses LightGBM once 200 verified labels exist. Development forecasts are always labelled `simulated`. |
| `maps.py` | Google Places, geocoding and route matrices within database-enforced daily budgets. Without credentials, walking is estimated and cross-campus transit is unknown. |
| `events.py` | Normalized events, TF-IDF matching, categories, de-duplication, eligibility and deadline checks. |
| `planning.py`, `plan_chat.py`, `day_inputs.py` | Plain-language goals, chat replanning, tasks, daily plans and iCalendar export. |
| `reservations.py` | Bobst and Dibner room discovery, read-only availability, idempotent preparation, expiring one-time tokens and an explicit NetID handoff. Never claims a booking without provider verification. |
| `learning.py` | Consented feedback, offline evaluation and the staged Adaption pipeline with administrator cost approval. Ambiguous remote failures need reconciliation and are never resubmitted. |

## API

All routes are under `/api/v1`. The live, versioned contract is at
`/openapi.json` and `/docs`.

| Group | Routes |
| --- | --- |
| Campus knowledge | `/universities`, `/campuses`, `/facilities`, `/entities` |
| Operations | `/facilities/{id}/hours`, `/status`, `/closures` |
| Predictions | `/facilities/{id}/forecasts`, `/peak-hours`, `/observations` |
| Geography | `/travel-times`, `/travel-matrix`, `/places`, `/geocode` |
| Events | `/events`, `/events/import`, `/students/{id}/event-recommendations` |
| Commitments and tasks | `/students/{id}/commitments`, `/classes`, `/tasks`, `/tasks/import/todoist` |
| Planning | `/students/{id}/schedules/day`, `/quick-plan`, `/chat`, `/replan`, `/simulate-closure`, `/assistant/plan` |
| Daily plans | `/students/{id}/daily-plans/{day}`, `/calendar.ics` |
| Preferences | `/students`, `/students/{id}/preferences`, `/feedback` |
| Reservations | `/study-rooms/availability`, `/students/{id}/reservations/prepare`, `/{reservation_id}/confirm` |
| Administration | `/sources/health`, `/sources/sync`, `/models/*`, `/integrations/status` |

**Scheduling rules.** Flexible activities must name known facilities or a
supported facility kind. `required: true` makes an omission infeasible rather
than optional. Facilities with unknown hours, and unknown routes, are excluded.
Estimated walking needs `allow_estimated_travel: true`. Fixed commitments are
never moved, even if their facility closes later; the student resolves those
conflicts.

## Verification

| Check | Scope | Result |
| --- | --- | --- |
| `pytest` | 53 tests: API, planner, importers, time zones, ingestion, learning, reservations, refinement | all pass, with a fixed test clock |
| TLA+ / TLC | Reservation confirm, training pipeline and source sync, with concurrent actors, crashes and a moving clock | 6 models, up to 100k states each |
| Lean 4 | `merge`, `subtract`, containment check and day clipping | proved; standard axioms only |
| Refinement | Python against the Lean statements and the compiled Lean oracle | 6,000 differential queries agree |
| Smoke test | Live server, live NYU data, all API groups over HTTP | 24/24 steps |

Model checking found two real concurrency defects, both now fixed with
regression tests:

1. **Expired reservation tokens could authorize a booking.** `confirm()` checked
   expiry before awaiting the provider, and its claim didn't re-check it.
2. **Overlapping cost approvals could pay for training twice.**
   `authorize_cost()` used a read-check-write instead of a compare-and-swap.

Details, counterexamples and limits: [docs/verification.md](docs/verification.md).

## Data sources and integration status

**Live and exercised.** Synchronization runs against
[NYU LibCal hours](https://nyu.libcal.com/api_hours_grid.php?iid=1287&format=json&weeks=4),
[NYU recreation hours](https://gonyuathletics.com/sports/2026/8/13/nyu-athletics-facilities-hours-access-updated.aspx)
and [NYU library events](https://nyu.libcal.com/ical_subscribe.php?cid=1564).
Bobst general study uses the published **Floors Mezzanine–10 including
stacks** schedule; the unset parent schedule is never treated as all-day
access. Public LibCal room availability is read without signing in; no
reservation is ever submitted for you.

**Adapters with graceful degradation.** NYU Engage and Luma read public
JSON-LD and report `degraded` when validated data is unavailable. Authorized
feeds can be imported through `/events/import`.

**Not yet integrated.** Dining, transportation, MakerSpace equipment,
weather, academic calendars and authenticated portals. Their record types
exist, but live conditions are never fabricated. Autonomous booking is
disabled. Live Google routing and PostgreSQL/PostGIS have not been
integration-tested.

**External models.** The Adaption integration follows the
[Adaptive Data](https://docs.adaptionlabs.ai/adaptive-data-quickstart/) and
[AutoScientist](https://docs.adaptionlabs.ai/autoscientist-quickstart/) SDK
flows. No paid training run or student-data transfer has been performed.
DeepSeek interpretation requires per-request consent and returns a reviewable
draft before any deterministic import.

## Project layout

```
dao/                FastAPI service (see Architecture)
web/                React + three.js planner (Vite)
spec/tla/           TLA+ specifications, TLC configs and check.sh
spec/lean/          Lean 4 proofs, differential-testing oracle and check.sh
tests/              pytest suite, including refinement tests
scripts/            smoke_test.py: end-to-end HTTP check of a live server
docs/               API design proposal, verification guide, screenshots
data/               development database, models and evidence files
```

## Contributing

- Branch from `main` and open a pull request. CI must pass: backend tests,
  web build, TLC and Lean.
- Use [Conventional Commits](https://www.conventionalcommits.org/)
  (`feat(planner): …`, `fix(reservations): …`, `spec(tla): …`). Explain *why*
  in the body.
- If you change `reservations.py`, `learning.py` or `ingestion.py`, update the
  matching TLA+ model. If you change the interval helpers in `temporal.py`,
  keep `spec/lean` and the refinement tests in step.
- Never commit `.env` or other credentials.
