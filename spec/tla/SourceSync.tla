--------------------------- MODULE SourceSync ---------------------------
(***************************************************************************)
(* Public-source synchronization (dao/ingestion.py, Ingestion.sync and     *)
(* upsert_records).                                                        *)
(*                                                                         *)
(* Each sync attempt collects a batch of items from the upstream source    *)
(* and upserts them inside one database transaction, one item at a time.   *)
(* Collection or any upsert may fail part-way; the transaction is then     *)
(* rolled back and the source is marked `degraded`. Schedulers, the CLI    *)
(* and the admin endpoint may start attempts concurrently (the asyncio     *)
(* lock serializes them only within one process).                          *)
(*                                                                         *)
(* Readers (the planner, `hours_for_day`) only ever observe committed      *)
(* rows, which is what `committed` models. `pending[s]` is the private,    *)
(* uncommitted write set of attempt s.                                     *)
(*                                                                         *)
(* Guarantees checked:                                                     *)
(*   - a failed attempt never leaves any trace in committed data;          *)
(*   - committed data only changes by publishing a COMPLETE batch;         *)
(*   - `degraded` never erases the last known-good data;                   *)
(*   - health reflects the most recently finished attempt.                 *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Attempts,   \* sync attempts (each tags the rows it writes)
    Items       \* upstream record identities

VARIABLES
    committed,  \* Items -> attempt that last wrote the row, or "none"
    pending,    \* Attempts -> uncommitted writes of that attempt
    batch,      \* Attempts -> the full batch the attempt collected
    phase,      \* Attempts -> lifecycle of the attempt
    health,     \* source health: "unknown" | "healthy" | "degraded"
    succeeded,  \* attempts that committed
    failed,     \* attempts that rolled back
    lastDone    \* attempt that finished most recently, or "none"

vars == <<committed, pending, batch, phase, health, succeeded, failed, lastDone>>

Phases == {"idle", "upserting", "committed", "rolled_back"}

TypeOK ==
    /\ committed \in [Items -> Attempts \cup {"none"}]
    /\ pending \in [Attempts -> SUBSET Items]
    /\ batch \in [Attempts -> SUBSET Items]
    /\ phase \in [Attempts -> Phases]
    /\ health \in {"unknown", "healthy", "degraded"}
    /\ succeeded \subseteq Attempts /\ failed \subseteq Attempts
    /\ lastDone \in Attempts \cup {"none"}

Init ==
    /\ committed = [i \in Items |-> "none"]
    /\ pending = [s \in Attempts |-> {}]
    /\ batch = [s \in Attempts |-> {}]
    /\ phase = [s \in Attempts |-> "idle"]
    /\ health = "unknown"
    /\ succeeded = {} /\ failed = {}
    /\ lastDone = "none"

(* provider.collect() returned a batch; upserts begin. *)
Collect(s) ==
    /\ phase[s] = "idle"
    /\ \E b \in SUBSET Items : b # {} /\ batch' = [batch EXCEPT ![s] = b]
    /\ phase' = [phase EXCEPT ![s] = "upserting"]
    /\ UNCHANGED <<committed, pending, health, succeeded, failed, lastDone>>

(* One upsert inside the open transaction (not visible to readers). *)
Upsert(s) ==
    /\ phase[s] = "upserting"
    /\ \E i \in batch[s] \ pending[s] : pending' = [pending EXCEPT ![s] = @ \cup {i}]
    /\ UNCHANGED <<committed, batch, phase, health, succeeded, failed, lastDone>>

(* All upserts done: commit atomically and mark healthy. *)
Commit(s) ==
    /\ phase[s] = "upserting"
    /\ pending[s] = batch[s]
    /\ committed' = [i \in Items |-> IF i \in pending[s] THEN s ELSE committed[i]]
    /\ phase' = [phase EXCEPT ![s] = "committed"]
    /\ health' = "healthy"
    /\ succeeded' = succeeded \cup {s}
    /\ lastDone' = s
    /\ UNCHANGED <<pending, batch, failed>>

(* Collection or an upsert failed (possibly after partial writes): roll  *)
(* back and record degraded health; authoritative data is unchanged.     *)
Fail(s) ==
    /\ phase[s] \in {"idle", "upserting"}
    /\ pending' = [pending EXCEPT ![s] = {}]
    /\ phase' = [phase EXCEPT ![s] = "rolled_back"]
    /\ health' = "degraded"
    /\ failed' = failed \cup {s}
    /\ lastDone' = s
    /\ UNCHANGED <<committed, batch, succeeded>>

Next == \E s \in Attempts : Collect(s) \/ Upsert(s) \/ Commit(s) \/ Fail(s)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Safety *)

(* Rows written by a failed attempt are never visible. *)
FailuresLeaveNoTrace == \A i \in Items : committed[i] \notin failed

(* Every visible row came from a fully committed batch. *)
OnlyCompleteBatchesVisible ==
    \A i \in Items : committed[i] # "none" =>
        /\ committed[i] \in succeeded
        /\ i \in batch[committed[i]]

(* Degraded health never erases known-good data. *)
DegradedKeepsLastGood ==
    succeeded # {} => \E i \in Items : committed[i] # "none"

(* Health describes the most recently finished attempt. *)
HealthIsCurrent ==
    /\ lastDone \in succeeded => health = "healthy"
    /\ lastDone \in failed => health = "degraded"
    /\ lastDone = "none" => health = "unknown"

(* A degraded source changes nothing between two transitions. *)
DegradeIsReadOnly == [][\A s \in Attempts : Fail(s) => committed' = committed]_vars
=============================================================================
