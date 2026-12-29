--------------------------- MODULE ScreenSession ----------------------------
\* One screen session of a computer-use driver: the agent looks, plans a short
\* batch of input against that view, and sends it while the person can stop.
\* This is the contract a driver must keep. No driver code is checked here.
EXTENDS Integers, Sequences

CONSTANT Mutant

\* Small bounds on purpose: TLC explores every reachable state.
MaxRuns == 2
MaxLooks == 2
MaxBatches == 2
MaxBatchSize == 2
MaxSends == 2
MaxScreen == 1
WallLimit == 3
IdleLimit == 2

Runs == 1..MaxRuns
BatchIds == 1..MaxBatches
\* Every event that ends a session. Losing focus counts as a stop.
Latches == {"stop", "cancel", "error", "focus", "disconnect"}
\* The approval control is the person's. Agent input must never target it.
Targets == {"canvas", "approval"}
\* What came back after an input: a value read back, only a repaint, or nothing.
Evidence == {"readback", "repaint", "none"}

NoView == [id |-> 0, screen |-> -1, run |-> 0]
NoBatch == [id |-> 0, view |-> 0, left |-> 0, state |-> "none"]

VARIABLES
  phase,          \* "idle", "open", "draining" (stop latched) or "closed"
  run,            \* number of the current session; a new Start opens a new one
  reason,         \* why the current session latched
  screen,         \* structural version of the screen; a window or dialog change bumps it
  looks,          \* views taken so far; also the id of the newest view
  view,           \* the agent's current view
  batches,        \* batches planned so far; also the id of the newest batch
  batch,          \* the planned input not yet sent
  pending,        \* index in sends of the input whose result is still out, or 0
  elapsed,        \* wall-clock ticks since Start
  idle,           \* ticks since the agent last looked or sent
  sends,          \* every input handed to the operating system, in order
  latchedAt,      \* ghost: Len(sends) when each run latched, or -1
  interruptedAt   \* ghost: Len(sends) when each batch was interrupted, or -1
vars == <<phase, run, reason, screen, looks, view, batches, batch, pending,
          elapsed, idle, sends, latchedAt, interruptedAt>>

Init ==
  /\ phase = "idle" /\ run = 0 /\ reason = "-"
  /\ screen = 0 /\ looks = 0 /\ view = NoView
  /\ batches = 0 /\ batch = NoBatch
  /\ pending = 0 /\ elapsed = 0 /\ idle = 0
  /\ sends = <<>>
  /\ latchedAt = [r \in Runs |-> -1]
  /\ interruptedAt = [b \in BatchIds |-> -1]

Latched(at) == IF at = -1 THEN Len(sends) ELSE at

\* Only a new Start opens a session, and it is a new run.
Start ==
  /\ phase \in {"idle", "closed"}
  /\ run < MaxRuns
  /\ phase' = "open" /\ run' = run + 1 /\ reason' = "-"
  /\ elapsed' = 0 /\ idle' = 0
  /\ UNCHANGED <<screen, looks, view, batches, batch, pending, sends, latchedAt, interruptedAt>>

\* A new look replaces the view. A batch planned against an older view is
\* interrupted. An interrupted batch stays interrupted.
Look ==
  /\ phase = "open"
  /\ looks < MaxLooks
  /\ looks' = looks + 1
  /\ view' = [id |-> looks + 1, screen |-> screen, run |-> run]
  /\ idle' = 0
  /\ batch' =
       IF batch.state = "running" THEN [batch EXCEPT !.state = "interrupted"]
       ELSE IF batch.state = "interrupted" /\ Mutant = "resume-after-look"
            THEN [batch EXCEPT !.state = "running", !.view = looks + 1]
       ELSE batch
  /\ interruptedAt' =
       IF batch.state = "running"
       THEN [interruptedAt EXCEPT ![batch.id] = Latched(@)]
       ELSE interruptedAt
  /\ UNCHANGED <<phase, run, reason, screen, batches, pending, elapsed, sends, latchedAt>>

\* A window opens or closes, or a dialog appears. The view becomes stale and
\* a running batch is interrupted. A plain repaint is not a structural change.
Change ==
  /\ screen < MaxScreen
  /\ screen' = screen + 1
  /\ batch' = IF batch.state = "running" THEN [batch EXCEPT !.state = "interrupted"] ELSE batch
  /\ interruptedAt' =
       IF batch.state = "running"
       THEN [interruptedAt EXCEPT ![batch.id] = Latched(@)]
       ELSE interruptedAt
  /\ UNCHANGED <<phase, run, reason, looks, view, batches, pending, elapsed, idle, sends, latchedAt>>

\* The agent plans a new batch against its current view in this run.
Plan(n) ==
  /\ phase = "open"
  /\ view.run = run
  /\ batch.state # "running"
  /\ batches < MaxBatches
  /\ batches' = batches + 1
  /\ batch' = [id |-> batches + 1, view |-> view.id, left |-> n, state |-> "running"]
  /\ UNCHANGED <<phase, run, reason, screen, looks, view, pending, elapsed, idle, sends, latchedAt, interruptedAt>>

\* The driver hands the next planned input to the operating system.
Send(t) ==
  /\ phase = "open" \/ (phase = "draining" /\ Mutant = "send-after-stop")
  /\ batch.state = "running" /\ batch.left > 0
  /\ pending = 0
  /\ batch.view = view.id /\ view.run = run
  /\ view.screen = screen \/ Mutant = "stale-view"
  /\ t # "approval" \/ Mutant = "agent-approves"
  /\ Len(sends) < MaxSends
  /\ sends' = Append(sends, [run |-> run, batch |-> batch.id, seen |-> view.screen,
                             screen |-> screen, target |-> t,
                             stopped |-> FALSE, drained |-> FALSE,
                             evidence |-> "-", outcome |-> "pending"])
  /\ pending' = Len(sends) + 1
  /\ batch' = [batch EXCEPT !.left = batch.left - 1,
                            !.state = IF batch.left = 1 THEN "done" ELSE "running"]
  /\ idle' = 0
  /\ UNCHANGED <<phase, run, reason, screen, looks, view, batches, elapsed, latchedAt, interruptedAt>>

\* The result of the input in flight comes back, possibly after a stop.
\* Only a value read back confirms it. Anything else is unverifiable.
Result(e) ==
  /\ pending # 0
  /\ sends' = [sends EXCEPT
       ![pending].drained = (phase = "draining" /\ reason = "stop" /\
                             sends[pending].stopped /\ sends[pending].run = run),
       ![pending].evidence = e,
       ![pending].outcome =
         IF e = "readback" \/ (e = "repaint" /\ Mutant = "repaint-confirms")
         THEN "confirmed" ELSE "unverifiable"]
  /\ pending' = 0
  /\ UNCHANGED <<phase, run, reason, screen, looks, view, batches, batch, elapsed, idle, latchedAt, interruptedAt>>

\* Stop, cancel, an error, focus loss or a disconnect latches the session.
Latch(r) ==
  /\ phase = "open"
  /\ phase' = "draining" /\ reason' = r
  /\ latchedAt' = [latchedAt EXCEPT ![run] = Latched(@)]
  \* Ghost fields on the exact send, never a previous run or a completed send.
  /\ sends' = IF r = "stop" /\ pending # 0
              THEN [sends EXCEPT ![pending].stopped = TRUE]
              ELSE sends
  /\ UNCHANGED <<run, screen, looks, view, batches, batch, pending, elapsed, idle, interruptedAt>>

\* One tick of the wall clock. The limits are checked in the same step.
Tick ==
  /\ phase = "open"
  /\ elapsed < WallLimit
  /\ elapsed' = elapsed + 1
  /\ idle' = idle + 1
  /\ LET wall == elapsed + 1 >= WallLimit
         quiet == idle + 1 >= IdleLimit /\ Mutant # "no-idle-check"
     IN /\ phase' = IF wall \/ quiet THEN "draining" ELSE "open"
        /\ reason' = IF wall THEN "wall" ELSE IF quiet THEN "idle" ELSE reason
        /\ latchedAt' = IF wall \/ quiet THEN [latchedAt EXCEPT ![run] = Latched(@)] ELSE latchedAt
  /\ UNCHANGED <<run, screen, looks, view, batches, batch, pending, sends, interruptedAt>>

\* Focus comes back after a focus-loss stop. The intended driver ignores it,
\* so this step exists only in the mutant that wrongly reopens.
Refocus ==
  /\ Mutant = "refocus-reopens"
  /\ phase \in {"draining", "closed"} /\ reason = "focus"
  /\ phase' = "open"
  /\ UNCHANGED <<run, reason, screen, looks, view, batches, batch, pending, elapsed, idle, sends, latchedAt, interruptedAt>>

\* Cleanup waits for the input in flight, then drops the view and the plan.
Cleanup ==
  /\ phase = "draining"
  /\ pending = 0 \/ Mutant = "no-drain"
  /\ phase' = "closed" /\ view' = NoView /\ batch' = NoBatch
  /\ UNCHANGED <<run, reason, screen, looks, batches, pending, elapsed, idle, sends, latchedAt, interruptedAt>>

Next ==
  \/ Start \/ Look \/ Change \/ Tick \/ Refocus \/ Cleanup
  \/ \E n \in 1..MaxBatchSize: Plan(n)
  \/ \E t \in Targets: Send(t)
  \/ \E e \in Evidence: Result(e)
  \/ \E r \in Latches: Latch(r)

Spec == Init /\ [][Next]_vars

SendRecord ==
  [run: Runs, batch: BatchIds, seen: 0..MaxScreen, screen: 0..MaxScreen, target: Targets,
   stopped: BOOLEAN, drained: BOOLEAN,
   evidence: Evidence \cup {"-"}, outcome: {"pending", "confirmed", "unverifiable"}]
TypeOK ==
  /\ phase \in {"idle", "open", "draining", "closed"}
  /\ run \in 0..MaxRuns
  /\ reason \in Latches \cup {"-", "wall", "idle"}
  /\ screen \in 0..MaxScreen /\ looks \in 0..MaxLooks
  /\ view = NoView \/ view \in [id: 1..MaxLooks, screen: 0..MaxScreen, run: Runs]
  /\ batches \in 0..MaxBatches
  /\ batch = NoBatch \/ batch \in [id: BatchIds, view: 1..MaxLooks, left: 0..MaxBatchSize,
                                   state: {"running", "interrupted", "done"}]
  /\ pending \in 0..MaxSends
  /\ elapsed \in 0..WallLimit /\ idle \in 0..WallLimit
  /\ Len(sends) <= MaxSends /\ \A i \in DOMAIN sends: sends[i] \in SendRecord
  /\ latchedAt \in [Runs -> -1..MaxSends]
  /\ interruptedAt \in [BatchIds -> -1..MaxSends]

\* 1. Stop latches: once a run latches it never opens again. Only Start opens, as a new run.
StopLatches == phase = "open" => latchedAt[run] = -1
\* 2. No late input: nothing is sent in a run after it latched, including input already planned.
NoLateInput == \A i \in DOMAIN sends:
  latchedAt[sends[i].run] = -1 \/ i <= latchedAt[sends[i].run]
\* 3. No silent resume: an interrupted batch sends nothing more, even after a new look.
NoSilentResume == \A i \in DOMAIN sends:
  interruptedAt[sends[i].batch] = -1 \/ i <= interruptedAt[sends[i].batch]
\* 4. Fresh at send: input goes only against a view of the current screen.
FreshAtSend == \A i \in DOMAIN sends: sends[i].seen = sends[i].screen
\* 5. Limits: an open session is always inside its wall-clock and idle limits.
WithinLimits == phase = "open" => elapsed < WallLimit /\ idle < IdleLimit
\* 6. A repaint is not delivery: only a value read back confirms an input.
RepaintIsNotDelivery == \A i \in DOMAIN sends:
  sends[i].outcome = "confirmed" => sends[i].evidence = "readback"
\* 7. Clean stop: a closed session has no input in flight, no view and no plan.
CleanStop == phase = "closed" => pending = 0 /\ view = NoView /\ batch = NoBatch
\* 8. Approval stays human: agent input never targets the approval control.
ApprovalStaysHuman == \A i \in DOMAIN sends: sends[i].target # "approval"

\* Negated coverage predicates. Running TLC with one as the only invariant
\* finds a shortest legal schedule that reaches the state it describes.
WitnessConfirmedInput == ~\E i \in DOMAIN sends: sends[i].outcome = "confirmed"
WitnessUnverifiedRepaint ==
  ~\E i \in DOMAIN sends: sends[i].evidence = "repaint" /\ sends[i].outcome = "unverifiable"
WitnessStopAfterInput ==
  ~(phase = "closed" /\ reason = "stop" /\ pending = 0 /\
    \E i \in DOMAIN sends: sends[i].run = run /\ sends[i].stopped /\
      sends[i].drained /\ sends[i].outcome # "pending")
\* Control: a result before the stop must not count as draining an input.
WitnessStopAfterResult ==
  ~(phase = "closed" /\ reason = "stop" /\ pending = 0 /\ WitnessStopAfterInput /\
    \E i \in DOMAIN sends: sends[i].run = run /\ ~sends[i].stopped /\
      ~sends[i].drained /\ sends[i].outcome # "pending")
WitnessFreshBatchAfterInterrupt ==
  ~\E i \in DOMAIN sends: \E b \in BatchIds:
     interruptedAt[b] # -1 /\ b < sends[i].batch /\ interruptedAt[b] < i
WitnessRestart == ~(phase = "open" /\ run = 2 /\ latchedAt[1] # -1)
WitnessIdleExpiry == ~(reason = "idle")
=============================================================================
