--------------------------- MODULE TrainingJob ---------------------------
(***************************************************************************)
(* External preference-training pipeline (dao/learning.py,                 *)
(* PreferenceTrainer).                                                     *)
(*                                                                         *)
(* One job is driven through provider stages by any number of concurrent   *)
(* `tick()` workers (APScheduler, CLI, a second app worker) and by         *)
(* administrators calling `authorize_cost()`:                              *)
(*                                                                         *)
(*   upload -> import -> awaiting_cost_authorization                       *)
(*          --(admin)--> adapt -> adapting -> train -> training -> complete*)
(*                                                                         *)
(* upload, adapt and train each have a REMOTE side effect; adapt and train *)
(* consume paid credits. A worker claims the job with a compare-and-swap   *)
(* `queued|waiting -> processing`, performs the stage, and commits the     *)
(* next state. An ambiguous provider failure in a side-effecting stage     *)
(* parks the job in `needs_reconciliation`; it is never resubmitted.       *)
(*                                                                         *)
(* Workers may crash at any point. A crash after a remote call but before  *)
(* the commit leaves the job in `processing`: safe (nothing is redone) at  *)
(* the cost of liveness, which is why reconciliation is a human step.      *)
(*                                                                         *)
(* The constant AuthorizeIsAtomic selects how `authorize_cost` writes:     *)
(*                                                                         *)
(*   FALSE  the original code: ORM read, check, then unconditional write.  *)
(*          Two overlapping admin calls can both pass the check; if a      *)
(*          worker runs the paid `adapt` stage in between, the late write  *)
(*          resets the stage to `adapt` and the paid run happens twice.    *)
(*          TLC reports a PaidStagesRunOnce counterexample                 *)
(*          (TrainingJobPreFix.cfg).                                       *)
(*   TRUE   the shipped fix: `UPDATE ... WHERE state =                     *)
(*          'awaiting_authorization'` with a rowcount check.               *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    Workers,            \* concurrent tick() callers
    Admins,             \* concurrent authorize_cost() callers
    ExternalEnabled,    \* settings.external_training_enabled
    AuthorizeIsAtomic   \* TRUE = fixed, FALSE = pre-fix

ASSUME ExternalEnabled \in BOOLEAN /\ AuthorizeIsAtomic \in BOOLEAN

VARIABLES
    jstate,          \* artifacts.state
    stage,           \* artifacts.payload['stage']
    wpc,             \* worker program counter
    apc,             \* admin program counter
    costAuthorized,  \* payload['cost_authorized_at'] is set
    calls            \* remote side effects performed, per stage

vars == <<jstate, stage, wpc, apc, costAuthorized, calls>>

SideEffects == {"upload", "adapt", "train"}
Polling     == {"import", "adapting", "training"}
Stages      == SideEffects \cup Polling \cup {"awaiting_cost_authorization", "complete"}
Runnable    == {"queued", "waiting"}
Terminal    == {"succeeded", "failed", "needs_reconciliation",
                "disabled", "consent_or_data_changed"}
JobStates   == Runnable \cup Terminal \cup {"processing", "awaiting_authorization"}

(* Stage that follows a successful step. *)
After(s) == CASE s = "upload"   -> "import"
              [] s = "import"   -> "awaiting_cost_authorization"
              [] s = "adapt"    -> "adapting"
              [] s = "adapting" -> "train"
              [] s = "train"    -> "training"
              [] s = "training" -> "complete"

(* Job state committed together with a stage. *)
StateFor(s) == CASE s = "complete"                    -> "succeeded"
                 [] s = "awaiting_cost_authorization" -> "awaiting_authorization"
                 [] OTHER                             -> "waiting"

TypeOK ==
    /\ jstate \in JobStates
    /\ stage \in Stages
    /\ wpc \in [Workers -> {"idle", "working", "crashed"}]
    /\ apc \in [Admins -> {"idle", "checked", "done"}]
    /\ costAuthorized \in BOOLEAN
    /\ calls \in [SideEffects -> Nat]

(* enqueue(authorize_external=True) *)
Init ==
    /\ jstate = "queued"
    /\ stage = "upload"
    /\ wpc = [w \in Workers |-> "idle"]
    /\ apc = [a \in Admins |-> "idle"]
    /\ costAuthorized = FALSE
    /\ calls = [s \in SideEffects |-> 0]

(* UPDATE artifacts SET state='processing'                               *)
(*  WHERE id=:id AND state IN ('queued','waiting')                       *)
Claim(w) ==
    /\ wpc[w] = "idle"
    /\ jstate \in Runnable
    /\ jstate' = "processing"
    /\ wpc' = [wpc EXCEPT ![w] = "working"]
    /\ UNCHANGED <<stage, apc, costAuthorized, calls>>

Release(w) == wpc' = [wpc EXCEPT ![w] = "idle"]

(* The upload guard: training disabled, or consent/data changed. *)
Guarded(w) ==
    /\ wpc[w] = "working"
    /\ stage = "upload"
    /\ \/ ~ExternalEnabled /\ jstate' = "disabled"
       \/ ExternalEnabled /\ jstate' = "consent_or_data_changed"
    /\ Release(w)
    /\ UNCHANGED <<stage, apc, costAuthorized, calls>>

(* Stage executed and committed. Polling stages may report "still running". *)
Succeed(w) ==
    /\ wpc[w] = "working"
    /\ stage \in SideEffects \cup Polling
    /\ stage = "upload" => ExternalEnabled
    /\ calls' = IF stage \in SideEffects
                  THEN [calls EXCEPT ![stage] = @ + 1] ELSE calls
    /\ \E progressed \in IF stage \in Polling THEN BOOLEAN ELSE {TRUE} :
         LET next == IF progressed THEN After(stage) ELSE stage
         IN /\ stage' = next
            /\ jstate' = StateFor(next)
    /\ Release(w)
    /\ UNCHANGED <<apc, costAuthorized>>

(* Provider error: side-effecting stages may or may not have happened     *)
(* remotely, so they need reconciliation; polling failures are final.     *)
Fail(w) ==
    /\ wpc[w] = "working"
    /\ stage \in SideEffects \cup Polling
    /\ stage = "upload" => ExternalEnabled
    /\ \E remoteHappened \in IF stage \in SideEffects THEN BOOLEAN ELSE {FALSE} :
         calls' = IF remoteHappened THEN [calls EXCEPT ![stage] = @ + 1] ELSE calls
    /\ jstate' = IF stage \in SideEffects THEN "needs_reconciliation" ELSE "failed"
    /\ Release(w)
    /\ UNCHANGED <<stage, apc, costAuthorized>>

(* Process dies mid-stage, possibly after the remote call. The job stays  *)
(* `processing`; no other worker can claim it.                            *)
Crash(w) ==
    /\ wpc[w] = "working"
    /\ \E remoteHappened \in IF stage \in SideEffects /\ (stage = "upload" => ExternalEnabled)
                               THEN BOOLEAN ELSE {FALSE} :
         calls' = IF remoteHappened THEN [calls EXCEPT ![stage] = @ + 1] ELSE calls
    /\ wpc' = [wpc EXCEPT ![w] = "crashed"]
    /\ UNCHANGED <<jstate, stage, apc, costAuthorized>>

(* authorize_cost(): read and check ...                                   *)
AdminCheck(a) ==
    /\ apc[a] = "idle"
    /\ jstate = "awaiting_authorization"
    /\ ExternalEnabled
    /\ apc' = [apc EXCEPT ![a] = "checked"]
    /\ UNCHANGED <<jstate, stage, wpc, costAuthorized, calls>>

(* ... then write. The fixed code writes only if the row is still         *)
(* awaiting authorization; the pre-fix code wrote unconditionally.        *)
AdminWrite(a) ==
    /\ apc[a] = "checked"
    /\ apc' = [apc EXCEPT ![a] = "done"]
    /\ IF jstate = "awaiting_authorization" \/ ~AuthorizeIsAtomic
         THEN /\ stage' = "adapt"
              /\ jstate' = "waiting"
              /\ costAuthorized' = TRUE
         ELSE UNCHANGED <<stage, jstate, costAuthorized>>
    /\ UNCHANGED <<wpc, calls>>

Next ==
    \/ \E w \in Workers : Claim(w) \/ Guarded(w) \/ Succeed(w) \/ Fail(w) \/ Crash(w)
    \/ \E a \in Admins : AdminCheck(a) \/ AdminWrite(a)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Safety *)

(* Paid provider stages never run before an administrator authorized the *)
(* concrete cost estimate.                                               *)
PaidWorkRequiresAuthorization ==
    calls["adapt"] + calls["train"] > 0 => costAuthorized

(* No remote side effect is ever performed twice: not by racing workers, *)
(* not after an ambiguous failure, not after a crash.                    *)
UploadOnce        == calls["upload"] <= 1
PaidStagesRunOnce == calls["adapt"] <= 1 /\ calls["train"] <= 1

(* At most one worker holds the job at a time. *)
ExclusiveProcessing ==
    \A v, w \in Workers : (wpc[v] = "working" /\ wpc[w] = "working") => v = w

(* With external training disabled nothing ever leaves the service. *)
DisabledMeansLocal == ~ExternalEnabled => calls["upload"] = 0

(* A succeeded job really went through the paid, authorized stages. *)
SuccessIsAuthorized == jstate = "succeeded" => costAuthorized /\ calls["train"] = 1
=============================================================================
