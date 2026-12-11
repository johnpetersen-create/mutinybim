--------------------------- MODULE CLS1Opening ---------------------------
(* CLS-1: EU mortise classroom lockdown, inside lever RX for monitoring only.
   A synthetic generic opening: hardware classes only, no product is cited
   and no real door or school is described. Retained lockdown and priority
   over ordinary card grants are STATED controller requirements, not claims
   about any controller's firmware. The explicit AuthReset is a trusted input.
   Tick = 0.5 s. Door closure/force and response time are TO MEASURE.
   commandOutstanding is an observer: only an authenticated reset clears it. *)
EXTENDS Naturals
CONSTANTS StrikeTime, EntryWindow, ExitUnlock, BothLevers,
          RexUnlocks, IgnoreLockdown, RestartClearsLockdown
ASSUME /\ StrikeTime \in Nat \ {0} /\ EntryWindow \in Nat \ {0}
       /\ ExitUnlock \in Nat \ {0}
       /\ \A b \in {BothLevers, RexUnlocks, IgnoreLockdown, RestartClearsLockdown} : b \in BOOLEAN
VARIABLES power, strikeLeft, entryLeft, exitReq, cause,
          lever, doorOpen, fire, lockdown, commandOutstanding, exitObserved
panelVars == <<strikeLeft, entryLeft, exitReq, cause>>
worldVars == <<lever, doorOpen, fire, lockdown, commandOutstanding, exitObserved>>
vars == <<power, strikeLeft, entryLeft, exitReq, cause,
          lever, doorOpen, fire, lockdown, commandOutstanding, exitObserved>>
S == INSTANCE Supply WITH on <- power
P == INSTANCE Panel WITH powered <- power, DropRequests <- FALSE
EPT == INSTANCE PowerTransfer WITH feed <- P!StrikeRelay, broken <- FALSE
K == INSTANCE ElectrifiedMortise WITH FailSecure <- TRUE,
     BothSidesControlled <- BothLevers, RexFitted <- TRUE, coil <- EPT!Available
Init == S!Init /\ P!Init /\ K!Init /\ doorOpen = FALSE /\ fire = FALSE
        /\ lockdown = FALSE /\ commandOutstanding = FALSE /\ exitObserved = FALSE
Card ==
 /\ (IF IgnoreLockdown THEN TRUE ELSE ~lockdown) /\ P!Grant
 /\ UNCHANGED <<power, lever, doorOpen, fire, lockdown, commandOutstanding, exitObserved>>
InsideLock ==
 /\ ~lockdown /\ lockdown' = TRUE /\ commandOutstanding' = TRUE /\ P!PowerLost
 /\ UNCHANGED <<power, lever, doorOpen, fire, exitObserved>>
AuthReset ==
 /\ lockdown /\ lockdown' = FALSE /\ commandOutstanding' = FALSE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, lever, doorOpen, fire, exitObserved>>
InsideOpen ==
 /\ ~doorOpen /\ K!InsideUnlocked /\ K!PressInside /\ doorOpen' = TRUE
 /\ exitObserved' = power
 /\ IF RexUnlocks THEN P!Request("inside") ELSE UNCHANGED panelVars
 /\ UNCHANGED <<power, fire, lockdown, commandOutstanding>>
OutsideOpen ==
 /\ ~doorOpen /\ K!OutsideUnlocked /\ K!PressOutside /\ doorOpen' = TRUE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, fire, lockdown, commandOutstanding, exitObserved>>
Close ==
 /\ doorOpen /\ K!Release /\ doorOpen' = FALSE /\ exitObserved' = FALSE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, fire, lockdown, commandOutstanding>>
HonourExit == P!Honour
             /\ UNCHANGED <<power, lever, doorOpen, fire, lockdown, commandOutstanding, exitObserved>>
DropExit == P!Drop
           /\ UNCHANGED <<power, lever, doorOpen, fire, lockdown, commandOutstanding, exitObserved>>
PowerLoss == S!Lose /\ P!PowerLost /\ UNCHANGED worldVars
PowerReturn ==
 /\ S!Restore /\ lockdown' = (IF RestartClearsLockdown THEN FALSE ELSE lockdown)
 /\ UNCHANGED panelVars /\ UNCHANGED <<lever, doorOpen, fire, commandOutstanding, exitObserved>>
FireOn == ~fire /\ fire' = TRUE
          /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, lever, doorOpen, lockdown, commandOutstanding, exitObserved>>
FireOff == fire /\ fire' = FALSE
           /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, lever, doorOpen, lockdown, commandOutstanding, exitObserved>>
Tick == P!Tick /\ UNCHANGED <<power, lever, doorOpen, fire, lockdown, commandOutstanding, exitObserved>>
Next == Card \/ InsideLock \/ AuthReset \/ InsideOpen \/ OutsideOpen \/ Close
        \/ HonourExit \/ DropExit \/ PowerLoss \/ PowerReturn \/ FireOn \/ FireOff \/ Tick
Spec == Init /\ [][Next]_vars
TypeOK == /\ power \in BOOLEAN /\ fire \in BOOLEAN /\ doorOpen \in BOOLEAN
          /\ lockdown \in BOOLEAN /\ commandOutstanding \in BOOLEAN /\ exitObserved \in BOOLEAN
          /\ strikeLeft \in 0..(IF StrikeTime >= ExitUnlock THEN StrikeTime ELSE ExitUnlock) /\ entryLeft \in 0..EntryWindow
          /\ exitReq \in {"none","inside","outside"}
          /\ cause \in {"none","card","inside","outside"}
          /\ lever \in {"none","inside","outside"}
FreeEgress == doorOpen \/ ENABLED InsideOpen
LockdownBlocksElectricalEntry == lockdown => ~K!OutsideUnlocked
LockCommandRetained == commandOutstanding => lockdown
SecureAtRest == (~doorOpen /\ ~P!StrikeRelay) => ~K!OutsideUnlocked
PowerLossSecure == ~power => ~K!OutsideUnlocked
FireEgress == fire => FreeEgress
FireDoesNotUnlock == [][(~fire /\ fire') => (K!OutsideUnlocked' = K!OutsideUnlocked)]_vars
=============================================================================
