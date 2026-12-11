# DAO Campus Planner

FastAPI campus intelligence service and a campus map in `web/`. See the [planner API design](docs/dao-planner-proposal.md).

Run `./run.sh`, then `cd web && npm run dev` and open the **Day planner** at `http://localhost:5317`. For a no-credential local demo, leave the service key unset and bind the backend to loopback. Deploy behind a same-origin gateway that injects the service key. The demo profile is stored in the browser tab's session storage; reloading the tab keeps it, and closing the tab can lose access to the profile.

The planner needs fresh campus hours to place flexible blocks. Run `python -m dao.cli sync` in the activated environment with your backend settings, or enable scheduled sync. Estimated walking is opt-in; missing hours or unavailable routes are not replaced with sample data.

Todoist uses one server-configured connection: set `DAO_TODOIST_TOKEN` and `DAO_TODOIST_PROJECT`, then restart the backend. Every device uses that same project. Refresh reads Todoist. Approving a plan with “Approve & send to Todoist” creates one plan summary in the configured project; retries reuse the same request ID.

## Run

```bash
uv sync --frozen --extra learning --extra browser --extra pdf --extra test
PLAYWRIGHT_BROWSERS_PATH=.playwright .venv/bin/python -m playwright install chromium
./run.sh
```

The server listens at `http://127.0.0.1:8010`; interactive API documentation is at `/docs` and the versioned contract is at `/openapi.json`. `run.sh` loads the private, ignored `.env`. Use `.env.example` when configuring another installation. Set both service and administrator keys before exposing the service through a network gateway. Student endpoints also require the `X-Student-Token` returned once by `POST /api/v1/students`.

```bash
set -a
source .env
set +a
.venv/bin/python -m dao.cli demo
.venv/bin/python -m pytest -q
```

`demo` synchronizes public NYU hours and events, trains a reproducible development congestion model, imports a clearly named example class, and generates three daily schedules. It opts into approximate walking estimates. It writes only the local development database and model files. `sync` and `train-development` are available as separate CLI commands.

## Pipeline

- `ingestion.py`: approved public source registry, robots checks, crawl delays, bounded responses, retries, caching, idempotent updates, provenance, expiry, and source health. A failed sync retains the last successful records. APScheduler can refresh hourly with `DAO_SYNC_ENABLED=true`; run one application worker for the embedded scheduler.
- `db.py`, `catalog.py`: SQLAlchemy storage for university-scoped entities, aliases, operational records, commitments, profiles, feedback, reservations, schedules, models, jobs, and provider budgets. SQLite is the development default. PostgreSQL uses the `postgres` dependency extra and a `postgresql+psycopg://` URL. Coordinates are portable numeric columns; native PostGIS geometry indexes and database migration tooling are not included yet.
- `temporal.py`, `imports.py`: date-specific opening intervals, closures, overnight hours, timezone and daylight-saving handling, recurring academic commitments and exceptions. Class imports accept JSON, CSV, ICS, a deterministic plain-text format, and PDF text extraction. Ambiguous records require review and imports are idempotent. The text format is `course|title|ISO start|ISO end|location|optional RRULE`. Detached ICS overrides are reported for review.
- `forecast.py`: reproducible synthetic data, seasonal beta baselines, decayed Bayesian observation updates, temporal holdout metrics, and optional LightGBM training/inference after 200 verified labels. Development forecasts remain labeled `simulated`, including when user observations update their prior. Wait-time and delay conversions are explicitly simulated assumptions. The boosted occupancy model uses hour and weekday; richer generated features are retained for later training.
- `maps.py`: Places New, place details including current/special hours, geocoding, and Routes matrices. Database-backed request-unit and conservative cost allowances bound requests. Google content caching is disabled. Seed coordinates and local walking times are approximate. Cross-campus routes and transit remain unknown without Google credentials. Official campus hours drive schedule feasibility.
- `events.py`: normalized public events, semantic TF-IDF matching, category classification, duplicate detection, eligibility and deadline checks, and commitment/travel compatibility.
- `optimizer.py`: single-worker CP-SAT optimization with a 15-minute grid, fixed classes and confirmed reservations, opening intervals, eligibility, deadlines, reservation requirements, walking limits, transition buffers, and route feasibility. A circuit connects consecutive activities. Alternatives include objective values, bounds, omissions, and input assumptions. Replanning penalizes disruption and returns structured changes while preserving fixed activities. Transit legs are revalidated at their proposed departure times.
- `learning.py`: online category preference updates, consent-filtered exports without student identifiers, offline evaluation, persistent training-job stages, and the Adaption SDK Adaptive Data → AutoScientist pipeline. Jobs first obtain a cost estimate and require an administrator to authorize that concrete estimate. Ambiguous remote failures require reconciliation rather than automatic resubmission. External training is disabled by default. New checkpoints are not promoted into recommendations without evaluation; local ranking remains available.
- `reservations.py`: public Bobst/Dibner room discovery, Playwright read-only availability fallback, booking-window/capacity checks, idempotent preparation, expiring authorization tokens, and an explicit authentication/submission handoff. No booking or cancellation is claimed complete without provider verification. NYU NetID credentials are never collected by this service.

## API groups

All routes below use `/api/v1`; see `/docs` for request and response schemas.

| Group | Routes |
| --- | --- |
| Campus knowledge | `/universities`, `/campuses`, `/facilities`, `/entities` |
| Operations | `/facilities/{id}/hours`, `/status`, `/closures` |
| Predictions | `/facilities/{id}/forecasts`, `/peak-hours`, `/observations` |
| Geography | `/travel-times`, `/travel-matrix`, `/places`, `/geocode` |
| Events | `/events`, `/events/import`, `/students/{id}/event-recommendations` |
| Academics | `/students/{id}/classes`, `/classes/import`, `/classes/interpret` |
| Preferences | `/students`, `/students/{id}/preferences`, `/feedback` |
| Scheduling | `/students/{id}/schedules/day`, `/schedules/replan` |
| Reservations | `/study-rooms/availability`, `/students/{id}/reservations/prepare`, `/{reservation_id}/confirm`, `/{reservation_id}` |
| Administration | `/sources/health`, `/sources/sync`, `/sources/authorized-sensor/observations`, `/models/evaluation`, `/models/congestion/train-development`, `/models/congestion/{id}/train`, `/models/preferences/train`, `/models/preferences/jobs/{id}`, `/integrations/status` |

Flexible activities must name known facilities or use a supported facility kind. Set `required=true` when omission should make a request infeasible. Unknown hours and routes are excluded. Estimated walking times require `allow_estimated_travel=true`. Registration-gated events require a confirmed integration before scheduling. Fixed commitments are preserved even when a facility subsequently closes; the user must resolve changes to those commitments.

## Verified sources and remaining integrations

Live synchronization has been exercised against [NYU LibCal hours](https://nyu.libcal.com/api_hours_grid.php?iid=1287&format=json&weeks=4), [NYU recreation hours](https://gonyuathletics.com/sports/2026/8/13/nyu-athletics-facilities-hours-access-updated.aspx), and [NYU library events](https://nyu.libcal.com/ical_subscribe.php?cid=1564). Bobst general study uses the published **Floors Mezzanine–10 including stacks** schedule; the unset parent schedule is not treated as all-day access. Scope is included in provenance.

NYU Engage and Luma have public JSON-LD adapters and report degraded status when validated public data is inaccessible; authorized feeds can be imported through the event import endpoint. Dining, transportation, MakerSpace equipment availability, weather enrichment, university academic calendars, and authenticated portal adapters still need source-specific integrations. Their entity/record types are supported, but live conditions are not fabricated. LibCal browser mode verified 27 Bobst individual rooms available for December 12, 2026, 12:00–13:00 America/New_York; this is a timestamped observation, not a continuing guarantee. The plain HTTP availability endpoint returned 403. No reservation was submitted. Evidence is stored in `data/room-availability-evidence.json`. Autonomous booking submission remains disabled. Google credentials were not supplied, so live Google routing has not been exercised. PostgreSQL/PostGIS has not been integration-tested.

The Adaption integration follows its [Adaptive Data](https://docs.adaptionlabs.ai/adaptive-data-quickstart/) and [AutoScientist](https://docs.adaptionlabs.ai/autoscientist-quickstart/) SDK flows. Credential connectivity was verified for Adaption and DeepSeek; no paid training run or student-data transfer was performed. DeepSeek schedule interpretation requires explicit per-request consent and always returns a reviewable draft before deterministic import.

Verification: 22 tests passed, installed dependency compatibility passed, PostgreSQL DDL compiled for all nine tables, and a real HTTP smoke run generated three schedules. `data/vertical-slice-evidence.json` and `data/test-results.txt` contain local verification results. PostgreSQL service behavior and paid external model training remain unverified.
