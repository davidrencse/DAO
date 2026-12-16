---- MODULE Reservation_TTrace_1797431186 ----
EXTENDS Sequences, Reservation, TLCExt, Toolbox, Naturals, TLC, Reservation_TEConstants

_expression ==
    LET Reservation_TEExpression == INSTANCE Reservation_TEExpression
    IN Reservation_TEExpression!expression
----

_trace ==
    LET Reservation_TETrace == INSTANCE Reservation_TETrace
    IN Reservation_TETrace!trace
----

_inv ==
    ~(
        TLCGet("level") = Len(_TETrace)
        /\
        claimedAt = (3)
        /\
        submits = (0)
        /\
        pc = ((r1 :> "submitting" @@ r2 :> "idle"))
        /\
        now = (3)
        /\
        tokens = (1)
        /\
        rstate = ("authorized")
        /\
        expiresAt = (2)
    )
----

_init ==
    /\ now = _TETrace[1].now
    /\ rstate = _TETrace[1].rstate
    /\ claimedAt = _TETrace[1].claimedAt
    /\ tokens = _TETrace[1].tokens
    /\ submits = _TETrace[1].submits
    /\ pc = _TETrace[1].pc
    /\ expiresAt = _TETrace[1].expiresAt
----

_next ==
    /\ \E i,j \in DOMAIN _TETrace:
        /\ \/ /\ j = i + 1
              /\ i = TLCGet("level")
        /\ now  = _TETrace[i].now
        /\ now' = _TETrace[j].now
        /\ rstate  = _TETrace[i].rstate
        /\ rstate' = _TETrace[j].rstate
        /\ claimedAt  = _TETrace[i].claimedAt
        /\ claimedAt' = _TETrace[j].claimedAt
        /\ tokens  = _TETrace[i].tokens
        /\ tokens' = _TETrace[j].tokens
        /\ submits  = _TETrace[i].submits
        /\ submits' = _TETrace[j].submits
        /\ pc  = _TETrace[i].pc
        /\ pc' = _TETrace[j].pc
        /\ expiresAt  = _TETrace[i].expiresAt
        /\ expiresAt' = _TETrace[j].expiresAt

\* Uncomment the ASSUME below to write the states of the error trace
\* to the given file in Json format. Note that you can pass any tuple
\* to `JsonSerialize`. For example, a sub-sequence of _TETrace.
    \* ASSUME
    \*     LET J == INSTANCE Json
    \*         IN J!JsonSerialize("Reservation_TTrace_1797431186.json", _TETrace)

=============================================================================

 Note that you can extract this module `Reservation_TEExpression`
  to a dedicated file to reuse `expression` (the module in the 
  dedicated `Reservation_TEExpression.tla` file takes precedence 
  over the module `Reservation_TEExpression` below).

---- MODULE Reservation_TEExpression ----
EXTENDS Sequences, Reservation, TLCExt, Toolbox, Naturals, TLC, Reservation_TEConstants

expression == 
    [
        \* To hide variables of the `Reservation` spec from the error trace,
        \* remove the variables below.  The trace will be written in the order
        \* of the fields of this record.
        now |-> now
        ,rstate |-> rstate
        ,claimedAt |-> claimedAt
        ,tokens |-> tokens
        ,submits |-> submits
        ,pc |-> pc
        ,expiresAt |-> expiresAt
        
        \* Put additional constant-, state-, and action-level expressions here:
        \* ,_stateNumber |-> _TEPosition
        \* ,_nowUnchanged |-> now = now'
        
        \* Format the `now` variable as Json value.
        \* ,_nowJson |->
        \*     LET J == INSTANCE Json
        \*     IN J!ToJson(now)
        
        \* Lastly, you may build expressions over arbitrary sets of states by
        \* leveraging the _TETrace operator.  For example, this is how to
        \* count the number of times a spec variable changed up to the current
        \* state in the trace.
        \* ,_nowModCount |->
        \*     LET F[s \in DOMAIN _TETrace] ==
        \*         IF s = 1 THEN 0
        \*         ELSE IF _TETrace[s].now # _TETrace[s-1].now
        \*             THEN 1 + F[s-1] ELSE F[s-1]
        \*     IN F[_TEPosition - 1]
    ]

=============================================================================



Parsing and semantic processing can take forever if the trace below is long.
 In this case, it is advised to uncomment the module below to deserialize the
 trace from a generated binary file.

\*
\*---- MODULE Reservation_TETrace ----
\*EXTENDS IOUtils, Reservation, TLC, Reservation_TEConstants
\*
\*trace == IODeserialize("Reservation_TTrace_1797431186.bin", TRUE)
\*
\*=============================================================================
\*

---- MODULE Reservation_TETrace ----
EXTENDS Reservation, TLC, Reservation_TEConstants

trace == 
    <<
    ([claimedAt |-> -1,submits |-> 0,pc |-> (r1 :> "idle" @@ r2 :> "idle"),now |-> 0,tokens |-> 0,rstate |-> "absent",expiresAt |-> 0]),
    ([claimedAt |-> -1,submits |-> 0,pc |-> (r1 :> "idle" @@ r2 :> "idle"),now |-> 1,tokens |-> 0,rstate |-> "absent",expiresAt |-> 0]),
    ([claimedAt |-> -1,submits |-> 0,pc |-> (r1 :> "idle" @@ r2 :> "idle"),now |-> 1,tokens |-> 1,rstate |-> "prepared",expiresAt |-> 2]),
    ([claimedAt |-> -1,submits |-> 0,pc |-> (r1 :> "idle" @@ r2 :> "idle"),now |-> 2,tokens |-> 1,rstate |-> "prepared",expiresAt |-> 2]),
    ([claimedAt |-> -1,submits |-> 0,pc |-> (r1 :> "checked" @@ r2 :> "idle"),now |-> 2,tokens |-> 1,rstate |-> "prepared",expiresAt |-> 2]),
    ([claimedAt |-> -1,submits |-> 0,pc |-> (r1 :> "checked" @@ r2 :> "idle"),now |-> 3,tokens |-> 1,rstate |-> "prepared",expiresAt |-> 2]),
    ([claimedAt |-> -1,submits |-> 0,pc |-> (r1 :> "claiming" @@ r2 :> "idle"),now |-> 3,tokens |-> 1,rstate |-> "prepared",expiresAt |-> 2]),
    ([claimedAt |-> 3,submits |-> 0,pc |-> (r1 :> "submitting" @@ r2 :> "idle"),now |-> 3,tokens |-> 1,rstate |-> "authorized",expiresAt |-> 2])
    >>
----


=============================================================================

---- MODULE Reservation_TEConstants ----
EXTENDS Reservation

CONSTANTS r1, r2

=============================================================================

---- CONFIG Reservation_TTrace_1797431186 ----
CONSTANTS
    Requests = { r1 , r2 }
    TTL = 1
    MaxTime = 3
    ClaimChecksExpiry = FALSE
    r2 = r2
    r1 = r1

INVARIANT
    _inv

CHECK_DEADLOCK
    \* CHECK_DEADLOCK off because of PROPERTY or INVARIANT above.
    FALSE

INIT
    _init

NEXT
    _next

CONSTANT
    _TETrace <- _trace

ALIAS
    _expression
=============================================================================
\* Generated on Wed Dec 16 09:26:26 EST 2026