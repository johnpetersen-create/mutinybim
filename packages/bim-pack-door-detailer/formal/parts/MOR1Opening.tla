--------------------------- MODULE MOR1Opening ---------------------------
(* MOR-1: EU outside lever, inside lever RX, power through EPT.
   A synthetic generic opening: hardware classes only, no product is cited
   and no real door is described. Wiring/timing and properties are STATED
   design intent. Instant settled coil response is INFERRED.
   Tick = 0.5 s. Panel urgency is inherited A1, not measured firmware.
   EPTBreak opens the selected lock-power path; RX conductors are separate. *)
EXTENDS Naturals
CONSTANTS StrikeTime, EntryWindow, ExitUnlock, WrongRexInput,
          BothLevers, AllowEPTBreak
ASSUME /\ StrikeTime \in Nat \ {0} /\ EntryWindow \in Nat \ {0}
       /\ ExitUnlock \in Nat \ {0}
       /\ \A b \in {WrongRexInput, BothLevers, AllowEPTBreak} : b \in BOOLEAN
VARIABLES power, strikeLeft, entryLeft, exitReq, cause,
          broken, lever, doorOpen, forcedAlarm, fire
panelVars == <<strikeLeft, entryLeft, exitReq, cause>>
worldVars == <<broken, lever, doorOpen, forcedAlarm, fire>>
vars == <<power, strikeLeft, entryLeft, exitReq, cause,
          broken, lever, doorOpen, forcedAlarm, fire>>
S == INSTANCE Supply WITH on <- power
P == INSTANCE Panel WITH powered <- power, DropRequests <- FALSE
EPT == INSTANCE PowerTransfer WITH feed <- P!StrikeRelay
K == INSTANCE ElectrifiedMortise WITH FailSecure <- TRUE,
     BothSidesControlled <- BothLevers, RexFitted <- TRUE, coil <- EPT!Available
Init == S!Init /\ P!Init /\ K!Init /\ broken = FALSE /\ doorOpen = FALSE
        /\ forcedAlarm = FALSE /\ fire = FALSE
Card == P!Grant /\ UNCHANGED <<power, broken, lever, doorOpen, forcedAlarm, fire>>
InsideOpen ==
 /\ ~doorOpen /\ K!InsideUnlocked /\ K!PressInside /\ doorOpen' = TRUE
 /\ forcedAlarm' = (power /\ ~P!StrikeRelay /\ ~(K!Rex' /\ ~WrongRexInput))
 /\ IF K!Rex' /\ ~WrongRexInput THEN P!Request("inside") ELSE UNCHANGED panelVars
 /\ UNCHANGED <<power, broken, fire>>
OutsideOpen ==
 /\ ~doorOpen /\ K!OutsideUnlocked /\ K!PressOutside /\ doorOpen' = TRUE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, forcedAlarm, fire>>
Close ==
 /\ doorOpen /\ K!Release /\ doorOpen' = FALSE /\ forcedAlarm' = FALSE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, fire>>
HonourExit == P!Honour /\ UNCHANGED <<power, broken, lever, doorOpen, forcedAlarm, fire>>
DropExit == P!Drop /\ UNCHANGED <<power, broken, lever, doorOpen, forcedAlarm, fire>>
PowerLoss == S!Lose /\ P!PowerLost /\ UNCHANGED worldVars
PowerReturn == S!Restore /\ UNCHANGED panelVars /\ UNCHANGED worldVars
EPTBreak == AllowEPTBreak /\ ~broken /\ broken' = TRUE
            /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, lever, doorOpen, forcedAlarm, fire>>
EPTRepair == broken /\ broken' = FALSE
             /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, lever, doorOpen, forcedAlarm, fire>>
FireOn == ~fire /\ fire' = TRUE
          /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, lever, doorOpen, forcedAlarm>>
FireOff == fire /\ fire' = FALSE
           /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, lever, doorOpen, forcedAlarm>>
Tick == P!Tick /\ UNCHANGED <<power, broken, lever, doorOpen, forcedAlarm, fire>>
Next == Card \/ InsideOpen \/ OutsideOpen \/ Close \/ HonourExit \/ DropExit
        \/ PowerLoss \/ PowerReturn \/ EPTBreak \/ EPTRepair \/ FireOn \/ FireOff \/ Tick
Spec == Init /\ [][Next]_vars
TypeOK == /\ power \in BOOLEAN /\ fire \in BOOLEAN /\ doorOpen \in BOOLEAN
          /\ broken \in BOOLEAN /\ forcedAlarm \in BOOLEAN
          /\ strikeLeft \in 0..(IF StrikeTime >= ExitUnlock THEN StrikeTime ELSE ExitUnlock) /\ entryLeft \in 0..EntryWindow
          /\ exitReq \in {"none","inside","outside"}
          /\ cause \in {"none","card","inside","outside"}
          /\ lever \in {"none","inside","outside"}
FreeEgress == doorOpen \/ ENABLED InsideOpen
SecureAtRest == (~doorOpen /\ ~P!StrikeRelay) => ~K!OutsideUnlocked
EntryCommandDelivered == P!StrikeRelay => K!OutsideUnlocked
NoFalseForcedDoorAlarm == ~forcedAlarm
FailSecureOnPowerLoss == ~power => ~K!OutsideUnlocked
FireEgress == fire => FreeEgress
FireDoesNotUnlock == [][(~fire /\ fire') => (K!OutsideUnlocked' = K!OutsideUnlocked)]_vars
=============================================================================
