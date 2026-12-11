# DAO Campus Day Planner — API proposal

**Status:** V1 implemented for local use. The route table labels the baseline before implementation; see `/docs` on the running backend for the live contract.

**Pitch:** Bring your calendar, tasks, and campus plans into DAO. It builds a day you can actually follow, shows it on the map, and explains what changed when you replan.

## What the first version does

1. **Review your inputs.** Add classes and personal commitments manually or preview an `.ics` import. Add tasks in DAO or pull open tasks from one Todoist project. Correct missing locations and confirm time estimates before planning.
2. **Plan a date.** Pick tasks and activities such as studying, lunch, or a workout. DAO places them around fixed commitments using campus hours, travel, and deadlines. The timeline shows what fits, what doesn't, and why.
3. **Use a plan.** Preview alternatives on the map, then explicitly choose one. Export its suggested blocks as `.ics` if wanted. Your source calendar and Todoist are unchanged.
4. **Replan when something changes.** If a facility closes or a task changes, start from the chosen alternative, show the proposed changes, and ask before replacing it.

## Data model

| Object | Minimal fields and rules |
| --- | --- |
| **Commitment** | `id`, `title`, `kind` (`class`, `meeting`, `personal`), `start`, `end`, `timezone`, optional `facility_id` and `location`, optional `rrule` and exceptions, `status`, source reference. Fixed when planning; editable only in the timetable. Reuse the existing commitment store and class recurrence logic. |
| **Task** | `id`, `title`, `status`, optional `due_on` **or** `due_at`, `estimated_minutes`, `priority`, source reference. A due date is not a scheduled time. DAO owns the effort estimate; imported tasks with no estimate stay visible but need one before scheduling. |
| **Activity goal** | Existing `ActivityRequest`: `id`, `title`, `kind`, `duration_minutes`, optional facility choices or time window, and `required`. A goal belongs to a day-planning request; it doesn't need its own table. A work block generated from a task carries a `task_id`. |
| **Schedule result** | An immutable solver result: `id`, `date`, `status`, `alternatives`, `explanations`. Each alternative has `activities`, `travel`, and its own omissions. Reuse the existing schedule artifact. |
| **Chosen day** | One per student and date: `schedule_id` and zero-based `alternative_index`. Selecting another plan replaces the pointer, not the inputs. Reloading the day restores the chosen plan. If its inputs changed, flag it for review rather than silently overwriting it. |

Use ISO dates for campus dates, offset-aware timestamps for timed events, and `America/New_York` for NYU display and recurrence. An imported record's identity is scoped to the student, source, and external record ID; importing it twice updates rather than duplicates it. Preserve original location text if a campus match is missing. The timetable remains visible even when travel can't be verified or the optimizer can't build a plan. Keep the existing `/classes` endpoints working as a class-only view over the same records.

## Proposed API

Prefix: `/api/v1`. Student-scoped requests use `X-Student-Token`. In deployment, a same-origin gateway supplies the service credential; never put it or provider tokens in the browser bundle.

| Method and path | Purpose | State today |
| --- | --- | --- |
| `POST /students` | Create a student; returns the student ID and access token. | Exists |
| `GET /facilities` | Populate the building picker and map lookup with canonical facility IDs. | Exists |
| `GET /students/{id}/commitments?day=YYYY-MM-DD` | Get the expanded fixed timeline for a date. Omit `day` to edit the source records. | New; reuse `/classes` internals |
| `POST /students/{id}/commitments/import` | Preview pasted/uploaded `.ics` or structured rows; commit reviewed structured rows. Also accepts a manually created row or explicit cancellation. | New; reuse `/classes/import` internals |
| `GET /students/{id}/tasks` | List the student's inbox, including task source and missing estimates. | New |
| `POST /students/{id}/tasks` · `PATCH /students/{id}/tasks/{task_id}` | Create a manual task, update an effort estimate, or complete a local task. Todoist completion stays in Todoist. | New |
| `POST /students/{id}/tasks/import/todoist` | Refresh open tasks from the connected project without changing Todoist. | New |
| `POST /students/{id}/schedules/day` | Generate day alternatives from fixed commitments, selected tasks, and activity goals. | Exists; add `task_ids` |
| `POST /students/{id}/schedules/replan` | Generate alternatives against a specific prior alternative and return a diff; never auto-accept. | Exists; add `previous_alternative_index` and stop restoring removed commitments |
| `GET` · `PUT /students/{id}/daily-plans/{date}` | Load the chosen day, or choose a feasible alternative from that student's schedule for that date. | New |
| `GET /students/{id}/daily-plans/{date}/calendar.ics` | Export the chosen suggested blocks, not duplicate copies of imported events. | New |

### Import and generate

Commitment import preview accepts `{ "mode": "preview", "format": "ics", "content": "…" }` and returns `{ "status": "needs_review", "items": [...], "issues": [...] }`. The UI sends corrected rows as `{ "mode": "commit", "format": "json", "items": [...] }`. Commit validates again and returns the saved records or row-specific issues without partial writes. Unsupported calendar entries, such as detached recurrence overrides, are surfaced for review rather than guessed. Events marked free don't block time; date-only entries aren't silently turned into timed commitments.

Example day request:

```json
{
  "date": "2026-12-14",
  "timezone": "America/New_York",
  "task_ids": ["task-problem-set"],
  "activities": [
    {"id": "gym", "title": "Workout", "kind": "gym", "duration_minutes": 45, "required": false}
  ],
  "alternatives": 3,
  "travel_mode": "WALK",
  "allow_estimated_travel": true,
  "allow_simulated_forecasts": false,
  "use_default_activities": false
}
```

The server loads commitments; the browser doesn't resubmit them. Selected tasks become work blocks using their estimates and the campus study-location choices. Prefer work due sooner; interpret date-only due dates as the end of the local day and flag late work rather than hiding it. In v1, a task is placed as one block or listed as not placed, with a reason; DAO doesn't split it across days or invent extra time. Required activities that cannot fit make the result infeasible. Optional work that cannot fit is called out, not silently dropped.

### Read the result, choose, replan

- **Envelope:** `status` is `feasible`, `infeasible`, or `unknown`. A valid planning request with no solution returns a result with no alternatives and structured explanations (e.g. `fixed_overlap`, `unknown_fixed_location`, `no_known_open_slot`). Invalid or unauthorized requests are HTTP errors, not sample plans.
- **Timeline:** Activities expose `id`, `title`, `kind`, `start`, `end`, `facility_id`, `fixed`, and `task_id` when applicable. Travel legs expose `from_activity_id`, `to_activity_id`, `duration_seconds`, `distance_meters`, `mode`, `status`, and `buffer_minutes`. Use these for the timeline; a locally drawn path is illustrative, not a second travel estimate.
- **Choose:** `PUT /daily-plans/{date}` with `{ "schedule_id": "…", "alternative_index": 1 }`. Selecting a plan never completes a task, changes a commitment, or books a place.
- **Replan:** Send `day` (the updated day request), `previous_schedule_id`, `previous_alternative_index`, and `reasons`. Re-read current commitments, keep elapsed/in-progress blocks out of the rescheduling pass, and return `differences` for the proposed alternative. Keep the previous selection until the user accepts a replacement.

## Integrations and delivery order

1. **Real frontend wiring.** Point the dev proxy at FastAPI (`8010` by default), send `/api/v1` requests with the student session, and connect the existing schedule panel. Keep `/openapi.json` separate from the versioned paths. The sample day is an explicit demo, never a fallback for a failed personal plan.
2. **Planner loop.** Generalize commitments, add manual tasks, generate a day with the existing optimizer, and wire selection plus the replan diff. Start with study/work, gym, meals, and breaks; offer them only where the underlying data supports scheduling.
3. **Calendar and Todoist.** Start with `.ics` preview/import/export. Use [Todoist API v1](https://developer.todoist.com/api/v1/) for one-project, read-only import. A personal API token is for a single-account local demo only; use per-user read-only OAuth for shared deployment. A failed or partial refresh must not make tasks disappear.

**Two-click demo:** Set up a class and Todoist project, and pick a date with known campus hours. Click **Plan my day** (`POST /schedules/quick-plan`) to refresh Todoist and plan up to four soonest-due tasks plus a workout. Tasks without saved effort use a labeled 45-minute assumption. Click **Simulate closure** (`POST /schedules/simulate-closure`) to temporarily close the site of an upcoming flexible block and see what the solver moves. The simulation is a preview: it doesn't write a real closure, change Todoist, or replace the saved plan. **Restore original** returns to the first plan.

**Day edits:** `PATCH /preferences/buildings` saves validated, soft library/gym preferences. `POST /schedules/chat` revises a chosen draft alternative from plain language, e.g. “Skip Physics and work out after 5pm.” An explicit skip omits only that class occurrence from the revised draft; it never edits the imported calendar. Ambiguous class requests ask for clarification. This path uses the local parser and solver, not an external model.

**Not in v1:** Two-way calendar/task sync, background replanning, automatic bookings, or week-wide optimization. Todoist supplies tasks; import calendar commitments separately from `.ics`.
