# Verification

DAO makes decisions that are expensive to get wrong: whether a facility is
open, whether a room can be booked, whether a paid training run may start.
This document describes how those decisions are checked, what each check
covers, and what it does **not** cover.

| Layer | Tool | What it establishes | Run |
| --- | --- | --- | --- |
| Protocol design | TLA+ / TLC | Concurrency and failure safety of reservations, training jobs and source sync | `spec/tla/check.sh` |
| Core algorithms | Lean 4 | Correctness of the interval algebra behind hours and availability | `spec/lean/check.sh` |
| Refinement | pytest + Lean oracle | The Python implementation computes what the proofs are about | `pytest tests/test_interval_refinement.py` |
| Behaviour | pytest | API, planner, importers, ingestion, learning and reservation flows | `pytest -q` |
| Integration | `scripts/smoke_test.py` | A live server with live NYU data, end to end over HTTP | see [Smoke test](#smoke-test) |

All of these run in CI on every pull request, except the smoke test, which
needs network access to NYU sources.

## TLA+ models

Each model is a direct transcription of one module's state machine. Every
`await`, database transaction and compare-and-swap is a separate atomic step,
so TLC explores every interleaving of concurrent requests, workers, crashes
and clock ticks within the configured bounds.

### `Reservation.tla` — study-room handoff (`dao/reservations.py`)

| Property | Meaning |
| --- | --- |
| `AtMostOneSubmission` | However many confirm requests race, the provider is contacted at most once. |
| `TokenIssuedOnce` | The one-time authorization token is returned exactly once per idempotency key. |
| `NoClaimAfterExpiry` | Only an unexpired preparation can authorize a submission. |
| `SubmissionRequiresClaim` | Every submission is backed by a winning compare-and-swap. |
| `NeverSelfConfirmed` | Nothing is marked confirmed without a verified provider receipt. |
| `RequestsTerminate` | Liveness: every confirm request that starts eventually answers. |

**Defect found.** `confirm()` checked expiry, awaited the provider to re-check
availability, then claimed the row with a CAS on `state` only. TLC produced
this counterexample (`ReservationPreFix.cfg`):

```
t=1  prepare            expires_at = 2
t=2  confirm begins     token valid (2 <= 2)
t=3  availability re-check returns (clock moved)
t=3  claim succeeds     claimed_at = 3 > expires_at = 2
```

The fix adds `expires_at >= now` to the claim, making expiry and claim one
atomic database decision. `test_reservation_claim_rejects_a_token_that_expires_during_recheck`
reproduces the interleaving and fails without the fix.

### `TrainingJob.tla` — external preference training (`dao/learning.py`)

| Property | Meaning |
| --- | --- |
| `PaidWorkRequiresAuthorization` | No paid stage runs before an administrator approved the concrete estimate. |
| `UploadOnce`, `PaidStagesRunOnce` | No remote side effect is ever repeated: not by racing workers, not after an ambiguous failure, not after a crash. |
| `ExclusiveProcessing` | At most one worker holds a job. |
| `DisabledMeansLocal` | With external training disabled, nothing leaves the service. |
| `SuccessIsAuthorized` | A succeeded job went through exactly one approved, paid training run. |

**Defect found.** `authorize_cost()` read the job, checked its state, then
wrote unconditionally. TLC produced a 12-step counterexample
(`TrainingJobPreFix.cfg`): two administrators approve at once, a worker runs
the paid `adapt` stage between the two writes, and the late write resets the
stage so the paid run happens twice. The fix writes with
`UPDATE … WHERE state = 'awaiting_authorization'`.
`test_overlapping_cost_approvals_never_run_the_paid_stage_twice` forces the
interleaving deterministically and fails without the fix.

A worker that crashes after a remote call but before committing leaves the job
in `processing`. The model shows this is safe (nothing is redone) but not live;
such jobs need human reconciliation by design.

### `SourceSync.tla` — public-source synchronization (`dao/ingestion.py`)

| Property | Meaning |
| --- | --- |
| `FailuresLeaveNoTrace` | Rows written by a failed attempt are never visible to readers. |
| `OnlyCompleteBatchesVisible` | Committed data changes only by publishing a complete batch. |
| `DegradedKeepsLastGood` | A degraded source never erases known-good data. |
| `HealthIsCurrent` | Source health reflects the most recently finished attempt. |
| `DegradeIsReadOnly` | A failing attempt never changes committed data. |

No defects were found.

### Reading `check.sh` output

```
TLA+ model checking (TLC)
  ok    Reservation            6962 distinct states
  ok    ReservationPreFix      reproduces NoClaimAfterExpiry violation
  ok    TrainingJob            230 distinct states
  ok    TrainingJobDisabled    6 distinct states
  ok    TrainingJobPreFix      reproduces PaidStagesRunOnce violation
  ok    SourceSync             100347 distinct states
```

`*PreFix` models describe the code *before* a fix and are required to keep
failing, so each documented counterexample stays reproducible.

## Lean 4 proofs

`spec/lean/DaoVerify/Intervals.lean` restates the interval helpers of
`dao/temporal.py` in Lean and proves them correct. Instants are integers and
intervals are half-open `[lo, hi)`.

| Theorem | Statement |
| --- | --- |
| `covers_merge` | `merge` preserves exactly the covered instants, for any input. |
| `separated_merge` | For well-formed input, merged intervals are well formed and strictly separated. |
| `containedIn_iff` | `any(a <= s and e <= b for a, b in merge(xs))` is true **iff** every instant of `[s, e)` is covered. Used by `is_open` and room availability. |
| `covers_subtract` | After subtracting closures, an instant is open iff it was open and is not closed. |
| `covers_clipAll`, `clipAll_within` | Clipping overnight hours to a day keeps exactly that day's instants. |

`containedIn_iff` is the important one. It is *sound* (a booking is never
approved across a gap in opening hours) and *complete* (back-to-back blocks
such as 13:00–14:00 and 14:00–15:00 correctly allow a 13:30–14:30 booking).
Completeness depends on `merge` coalescing touching intervals, which
`separated_merge` guarantees.

The project depends on Lean core only. `check.sh` builds every proof, rejects
`sorry`, `admit` and custom axioms, and prints the axioms each theorem uses:

```
'Dao.containedIn_iff' depends on axioms: [propext, Classical.choice, Quot.sound]
```

## Refinement: connecting the proofs to the Python

Proofs are about Lean definitions, so `tests/test_interval_refinement.py`
checks that the Python matches them:

1. **Property tests** check each theorem's statement directly against
   `dao.temporal` on 2,000 seeded random cases per property. A small grid makes
   touching endpoints, nesting and duplicates common.
2. **Differential tests** send 6,000 queries to `spec/lean/.lake/build/bin/oracle`,
   an executable built from the verified definitions, and require byte-identical
   answers from Python.

Mutation check: replacing `start <= result[-1][1]` with `<` in `temporal.merge`
fails four of the five refinement tests.

## Smoke test

`scripts/smoke_test.py` drives a running backend over HTTP through every API
group and re-checks the scheduler's guarantees on each alternative: the
15-minute grid, no overlaps, travel time plus buffer between activities, and
the fixed class present exactly once.

```bash
DAO_DATABASE_URL=sqlite:///./data/smoke.db .venv/bin/python -m dao.cli sync
DAO_DATABASE_URL=sqlite:///./data/smoke.db ./run.sh &
.venv/bin/python scripts/smoke_test.py --base-url http://127.0.0.1:8010
```

The script never authorizes paid training, never submits a reservation and
never calls external language models.

## Scope and limits

- The TLA+ models are bounded (three concurrent actors, small clocks). They
  rule out every bug within those bounds; they are not proofs for unbounded
  parameters.
- Each model is a hand transcription of the code. The regression tests pin the
  two places where the model and the code disagreed. Future code changes must
  keep the models in sync.
- The Lean proofs cover the interval algebra. The CP-SAT optimizer, the
  importers and the external integrations are checked by tests, not proofs.
- Python `datetime` arithmetic is modelled as integers. The refinement tests
  use whole minutes from a fixed UTC epoch, where the correspondence is exact;
  time zones and daylight saving are covered by `tests/test_temporal_imports.py`.
