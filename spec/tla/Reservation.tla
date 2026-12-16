--------------------------- MODULE Reservation ---------------------------
(***************************************************************************)
(* Study-room reservation handoff protocol (dao/reservations.py).          *)
(*                                                                         *)
(* A student first PREPARES a reservation. Preparation is keyed by an      *)
(* idempotency key that is UNIQUE in the database, re-checks facility      *)
(* hours and live availability, and returns a one-time authorization token *)
(* that expires TTL ticks later. The student then CONFIRMS with that token *)
(* and an explicit authorization flag. Confirm is an HTTP request that     *)
(* awaits the provider between its checks, so any number of confirm calls  *)
(* for the same reservation may interleave, and the clock keeps moving.    *)
(*                                                                         *)
(* A confirm request runs these steps; each is one atomic action below:    *)
(*                                                                         *)
(*   Begin     token + explicit flag verified, `expires_at < now` rejected,*)
(*             non-`prepared` rows answered with their current state.      *)
(*   Recheck   facility hours and room availability re-verified (await).   *)
(*   Claim     compare-and-swap `prepared -> authorized` in SQL.           *)
(*   Submit    exactly one provider submission by the claim winner.        *)
(*                                                                         *)
(* The constant ClaimChecksExpiry selects the claim predicate:             *)
(*                                                                         *)
(*   FALSE  the original code: the CAS matched on state only. Because      *)
(*          Recheck awaits the provider, a token that was valid at Begin   *)
(*          could expire before Claim and still authorize a submission.    *)
(*          TLC reports a NoClaimAfterExpiry counterexample (see           *)
(*          ReservationPreFix.cfg).                                        *)
(*   TRUE   the shipped fix: the CAS also requires `expires_at >= now`.    *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS
    Requests,           \* concurrent confirm requests for one reservation
    TTL,                \* preparation lifetime, in clock ticks (10 min)
    MaxTime,            \* clock bound that keeps the state space finite
    ClaimChecksExpiry   \* TRUE = fixed claim predicate, FALSE = pre-fix

ASSUME TTL \in Nat /\ MaxTime \in Nat /\ ClaimChecksExpiry \in BOOLEAN

VARIABLES
    now,           \* wall clock
    rstate,        \* reservation row state ("absent" = no row yet)
    expiresAt,     \* preparation expiry instant
    tokens,        \* how many times a valid token was handed out
    pc,            \* program counter of every confirm request
    submits,       \* provider submissions performed
    claimedAt      \* clock value at the winning claim, -1 if none

vars == <<now, rstate, expiresAt, tokens, pc, submits, claimedAt>>

RowStates == {"absent", "prepared", "authorized",
              "authentication_required", "submission_unknown", "confirmed"}
Steps     == {"idle", "checked", "claiming", "submitting", "done"}

(* Python rejects when `expires_at < now`; the token is valid otherwise. *)
Unexpired == now <= expiresAt

TypeOK ==
    /\ now \in 0..MaxTime
    /\ rstate \in RowStates
    /\ expiresAt \in 0..(MaxTime + TTL)
    /\ tokens \in Nat
    /\ pc \in [Requests -> Steps]
    /\ submits \in Nat
    /\ claimedAt \in {-1} \cup (0..MaxTime)

Init ==
    /\ now = 0
    /\ rstate = "absent"
    /\ expiresAt = 0
    /\ tokens = 0
    /\ pc = [r \in Requests |-> "idle"]
    /\ submits = 0
    /\ claimedAt = -1

(* Time advances independently of every request. *)
Tick ==
    /\ now < MaxTime
    /\ now' = now + 1
    /\ UNCHANGED <<rstate, expiresAt, tokens, pc, submits, claimedAt>>

(* prepare(): the UNIQUE idempotency key makes row creation atomic. A    *)
(* repeated prepare finds the existing row and returns no token.         *)
Prepare ==
    /\ rstate = "absent"
    /\ rstate' = "prepared"
    /\ expiresAt' = now + TTL
    /\ tokens' = tokens + 1
    /\ UNCHANGED <<now, pc, submits, claimedAt>>

(* confirm(), up to the first await. *)
Begin(r) ==
    /\ pc[r] = "idle"
    /\ rstate # "absent"
    /\ Unexpired
    /\ pc' = [pc EXCEPT ![r] = IF rstate = "prepared" THEN "checked" ELSE "done"]
    /\ UNCHANGED <<now, rstate, expiresAt, tokens, submits, claimedAt>>

(* Hours and availability are re-verified; either may now say no. *)
Recheck(r) ==
    /\ pc[r] = "checked"
    /\ \E stillAvailable \in BOOLEAN :
         pc' = [pc EXCEPT ![r] = IF stillAvailable THEN "claiming" ELSE "done"]
    /\ UNCHANGED <<now, rstate, expiresAt, tokens, submits, claimedAt>>

(* UPDATE reservations SET state='authorized'                            *)
(*  WHERE id=:id AND state='prepared' [AND expires_at >= :now]           *)
Claim(r) ==
    /\ pc[r] = "claiming"
    /\ IF rstate = "prepared" /\ (Unexpired \/ ~ClaimChecksExpiry)
         THEN /\ rstate' = "authorized"
              /\ claimedAt' = now
              /\ pc' = [pc EXCEPT ![r] = "submitting"]
         ELSE /\ pc' = [pc EXCEPT ![r] = "done"]
              /\ UNCHANGED <<rstate, claimedAt>>
    /\ UNCHANGED <<now, expiresAt, tokens, submits>>

(* The LibCal adapter hands off to NetID authentication; an exception     *)
(* leaves the outcome unknown and is never retried automatically.        *)
Submit(r) ==
    /\ pc[r] = "submitting"
    /\ submits' = submits + 1
    /\ rstate' \in {"authentication_required", "submission_unknown"}
    /\ pc' = [pc EXCEPT ![r] = "done"]
    /\ UNCHANGED <<now, expiresAt, tokens, claimedAt>>

RequestStep(r) == Begin(r) \/ Recheck(r) \/ Claim(r) \/ Submit(r)

Next == Tick \/ Prepare \/ \E r \in Requests : RequestStep(r)

(* Requests that have started are served; nobody is forced to start. *)
Fairness == \A r \in Requests : WF_vars(Recheck(r) \/ Claim(r) \/ Submit(r))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Safety *)

(* The provider is contacted at most once, however many confirms race.   *)
AtMostOneSubmission == submits <= 1

(* The one-time authorization token is handed out at most once.          *)
TokenIssuedOnce == tokens <= 1

(* A submission is only ever authorized by an unexpired preparation.     *)
NoClaimAfterExpiry == claimedAt # -1 => claimedAt <= expiresAt

(* Every submission is backed by a winning claim.                        *)
SubmissionRequiresClaim == submits > 0 => claimedAt # -1

(* Nothing is marked confirmed without a verified provider receipt.      *)
NeverSelfConfirmed == rstate # "confirmed"

(* Liveness: every confirm request that started eventually answers.     *)
RequestsTerminate == \A r \in Requests : (pc[r] # "idle") ~> (pc[r] = "done")
=============================================================================
