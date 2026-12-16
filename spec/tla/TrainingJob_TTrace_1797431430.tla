---- MODULE TrainingJob_TTrace_1797431430 ----
EXTENDS Sequences, TLCExt, TrainingJob, Toolbox, TrainingJob_TEConstants, Naturals, TLC

_expression ==
    LET TrainingJob_TEExpression == INSTANCE TrainingJob_TEExpression
    IN TrainingJob_TEExpression!expression
----

_trace ==
    LET TrainingJob_TETrace == INSTANCE TrainingJob_TETrace
    IN TrainingJob_TETrace!trace
----

_inv ==
    ~(
        TLCGet("level") = Len(_TETrace)
        /\
        stage = ("adapting")
        /\
        calls = ([upload |-> 1, adapt |-> 2, train |-> 0])
        /\
        apc = ((a1 :> "done" @@ a2 :> "done"))
        /\
        costAuthorized = (TRUE)
        /\
        wpc = ((w1 :> "idle"))
        /\
        jstate = ("waiting")
    )
----

_init ==
    /\ wpc = _TETrace[1].wpc
    /\ jstate = _TETrace[1].jstate
    /\ calls = _TETrace[1].calls
    /\ costAuthorized = _TETrace[1].costAuthorized
    /\ apc = _TETrace[1].apc
    /\ stage = _TETrace[1].stage
----

_next ==
    /\ \E i,j \in DOMAIN _TETrace:
        /\ \/ /\ j = i + 1
              /\ i = TLCGet("level")
        /\ wpc  = _TETrace[i].wpc
        /\ wpc' = _TETrace[j].wpc
        /\ jstate  = _TETrace[i].jstate
        /\ jstate' = _TETrace[j].jstate
        /\ calls  = _TETrace[i].calls
        /\ calls' = _TETrace[j].calls
        /\ costAuthorized  = _TETrace[i].costAuthorized
        /\ costAuthorized' = _TETrace[j].costAuthorized
        /\ apc  = _TETrace[i].apc
        /\ apc' = _TETrace[j].apc
        /\ stage  = _TETrace[i].stage
        /\ stage' = _TETrace[j].stage

\* Uncomment the ASSUME below to write the states of the error trace
\* to the given file in Json format. Note that you can pass any tuple
\* to `JsonSerialize`. For example, a sub-sequence of _TETrace.
    \* ASSUME
    \*     LET J == INSTANCE Json
    \*         IN J!JsonSerialize("TrainingJob_TTrace_1797431430.json", _TETrace)

=============================================================================

 Note that you can extract this module `TrainingJob_TEExpression`
  to a dedicated file to reuse `expression` (the module in the 
  dedicated `TrainingJob_TEExpression.tla` file takes precedence 
  over the module `TrainingJob_TEExpression` below).

---- MODULE TrainingJob_TEExpression ----
EXTENDS Sequences, TLCExt, TrainingJob, Toolbox, TrainingJob_TEConstants, Naturals, TLC

expression == 
    [
        \* To hide variables of the `TrainingJob` spec from the error trace,
        \* remove the variables below.  The trace will be written in the order
        \* of the fields of this record.
        wpc |-> wpc
        ,jstate |-> jstate
        ,calls |-> calls
        ,costAuthorized |-> costAuthorized
        ,apc |-> apc
        ,stage |-> stage
        
        \* Put additional constant-, state-, and action-level expressions here:
        \* ,_stateNumber |-> _TEPosition
        \* ,_wpcUnchanged |-> wpc = wpc'
        
        \* Format the `wpc` variable as Json value.
        \* ,_wpcJson |->
        \*     LET J == INSTANCE Json
        \*     IN J!ToJson(wpc)
        
        \* Lastly, you may build expressions over arbitrary sets of states by
        \* leveraging the _TETrace operator.  For example, this is how to
        \* count the number of times a spec variable changed up to the current
        \* state in the trace.
        \* ,_wpcModCount |->
        \*     LET F[s \in DOMAIN _TETrace] ==
        \*         IF s = 1 THEN 0
        \*         ELSE IF _TETrace[s].wpc # _TETrace[s-1].wpc
        \*             THEN 1 + F[s-1] ELSE F[s-1]
        \*     IN F[_TEPosition - 1]
    ]

=============================================================================



Parsing and semantic processing can take forever if the trace below is long.
 In this case, it is advised to uncomment the module below to deserialize the
 trace from a generated binary file.

\*
\*---- MODULE TrainingJob_TETrace ----
\*EXTENDS IOUtils, TrainingJob, TrainingJob_TEConstants, TLC
\*
\*trace == IODeserialize("TrainingJob_TTrace_1797431430.bin", TRUE)
\*
\*=============================================================================
\*

---- MODULE TrainingJob_TETrace ----
EXTENDS TrainingJob, TrainingJob_TEConstants, TLC

trace == 
    <<
    ([stage |-> "upload",calls |-> [upload |-> 0, adapt |-> 0, train |-> 0],apc |-> (a1 :> "idle" @@ a2 :> "idle"),costAuthorized |-> FALSE,wpc |-> (w1 :> "idle"),jstate |-> "queued"]),
    ([stage |-> "upload",calls |-> [upload |-> 0, adapt |-> 0, train |-> 0],apc |-> (a1 :> "idle" @@ a2 :> "idle"),costAuthorized |-> FALSE,wpc |-> (w1 :> "working"),jstate |-> "processing"]),
    ([stage |-> "import",calls |-> [upload |-> 1, adapt |-> 0, train |-> 0],apc |-> (a1 :> "idle" @@ a2 :> "idle"),costAuthorized |-> FALSE,wpc |-> (w1 :> "idle"),jstate |-> "waiting"]),
    ([stage |-> "import",calls |-> [upload |-> 1, adapt |-> 0, train |-> 0],apc |-> (a1 :> "idle" @@ a2 :> "idle"),costAuthorized |-> FALSE,wpc |-> (w1 :> "working"),jstate |-> "processing"]),
    ([stage |-> "awaiting_cost_authorization",calls |-> [upload |-> 1, adapt |-> 0, train |-> 0],apc |-> (a1 :> "idle" @@ a2 :> "idle"),costAuthorized |-> FALSE,wpc |-> (w1 :> "idle"),jstate |-> "awaiting_authorization"]),
    ([stage |-> "awaiting_cost_authorization",calls |-> [upload |-> 1, adapt |-> 0, train |-> 0],apc |-> (a1 :> "idle" @@ a2 :> "checked"),costAuthorized |-> FALSE,wpc |-> (w1 :> "idle"),jstate |-> "awaiting_authorization"]),
    ([stage |-> "awaiting_cost_authorization",calls |-> [upload |-> 1, adapt |-> 0, train |-> 0],apc |-> (a1 :> "checked" @@ a2 :> "checked"),costAuthorized |-> FALSE,wpc |-> (w1 :> "idle"),jstate |-> "awaiting_authorization"]),
    ([stage |-> "adapt",calls |-> [upload |-> 1, adapt |-> 0, train |-> 0],apc |-> (a1 :> "done" @@ a2 :> "checked"),costAuthorized |-> TRUE,wpc |-> (w1 :> "idle"),jstate |-> "waiting"]),
    ([stage |-> "adapt",calls |-> [upload |-> 1, adapt |-> 0, train |-> 0],apc |-> (a1 :> "done" @@ a2 :> "checked"),costAuthorized |-> TRUE,wpc |-> (w1 :> "working"),jstate |-> "processing"]),
    ([stage |-> "adapting",calls |-> [upload |-> 1, adapt |-> 1, train |-> 0],apc |-> (a1 :> "done" @@ a2 :> "checked"),costAuthorized |-> TRUE,wpc |-> (w1 :> "idle"),jstate |-> "waiting"]),
    ([stage |-> "adapt",calls |-> [upload |-> 1, adapt |-> 1, train |-> 0],apc |-> (a1 :> "done" @@ a2 :> "done"),costAuthorized |-> TRUE,wpc |-> (w1 :> "idle"),jstate |-> "waiting"]),
    ([stage |-> "adapt",calls |-> [upload |-> 1, adapt |-> 1, train |-> 0],apc |-> (a1 :> "done" @@ a2 :> "done"),costAuthorized |-> TRUE,wpc |-> (w1 :> "working"),jstate |-> "processing"]),
    ([stage |-> "adapting",calls |-> [upload |-> 1, adapt |-> 2, train |-> 0],apc |-> (a1 :> "done" @@ a2 :> "done"),costAuthorized |-> TRUE,wpc |-> (w1 :> "idle"),jstate |-> "waiting"])
    >>
----


=============================================================================

---- MODULE TrainingJob_TEConstants ----
EXTENDS TrainingJob

CONSTANTS w1, a1, a2

=============================================================================

---- CONFIG TrainingJob_TTrace_1797431430 ----
CONSTANTS
    Workers = { w1 }
    Admins = { a1 , a2 }
    ExternalEnabled = TRUE
    AuthorizeIsAtomic = FALSE
    w1 = w1
    a2 = a2
    a1 = a1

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
\* Generated on Wed Dec 16 09:30:31 EST 2026