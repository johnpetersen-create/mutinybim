--------------------------- MODULE STR1Opening ---------------------------
(* STR-1: fail-secure frame strike, manual mechanical egress, panel REX.
   A synthetic generic opening: hardware classes only, no product is cited
   and no real door is described. All wiring and properties below are STATED
   design intent; logical instantaneous strike response is the inherited
   Strike abstraction (INFERRED). Tick = 0.5 s (STATED).
   forcedAlarm is an observer of an unannounced inside opening, not firmware. *)
EXTENDS Naturals
CONSTANTS StrikeTime, EntryWindow, ExitUnlock, StrikeFailSecure,
          WrongRexInput, OutsideToRex, ElectrifiedInside
ASSUME /\ StrikeTime \in Nat \ {0} /\ EntryWindow \in Nat \ {0}
       /\ ExitUnlock \in Nat \ {0}
       /\ \A b \in {StrikeFailSecure, WrongRexInput, OutsideToRex, ElectrifiedInside} : b \in BOOLEAN
VARIABLES power, strikeLeft, entryLeft, exitReq, cause,
          doorOpen, openedFrom, forcedAlarm, fire
panelVars == <<strikeLeft, entryLeft, exitReq, cause>>
worldVars == <<doorOpen, openedFrom, forcedAlarm, fire>>
vars == <<power, strikeLeft, entryLeft, exitReq, cause,
          doorOpen, openedFrom, forcedAlarm, fire>>
S == INSTANCE Supply WITH on <- power
P == INSTANCE Panel WITH powered <- power, DropRequests <- FALSE
K == INSTANCE Strike WITH FailSecure <- StrikeFailSecure, coil <- P!StrikeRelay
InsideFree == IF ElectrifiedInside THEN K!Released ELSE TRUE
Init == S!Init /\ P!Init /\ doorOpen = FALSE /\ openedFrom = "none"
        /\ forcedAlarm = FALSE /\ fire = FALSE
Card == P!Grant /\ UNCHANGED <<power, doorOpen, openedFrom, forcedAlarm, fire>>
InsideOpen ==
 /\ ~doorOpen /\ InsideFree
 /\ doorOpen' = TRUE /\ openedFrom' = "inside"
 /\ forcedAlarm' = (power /\ ~P!StrikeRelay /\ WrongRexInput)
 /\ IF WrongRexInput THEN UNCHANGED panelVars ELSE P!Request("inside")
 /\ UNCHANGED <<power, fire>>
OutsideOpen ==
 /\ ~doorOpen /\ K!Released /\ doorOpen' = TRUE /\ openedFrom' = "outside"
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, forcedAlarm, fire>>
OutsidePress ==
 /\ OutsideToRex /\ P!Request("outside")
 /\ UNCHANGED <<power, doorOpen, openedFrom, forcedAlarm, fire>>
Close ==
 /\ doorOpen /\ doorOpen' = FALSE /\ openedFrom' = "none" /\ forcedAlarm' = FALSE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, fire>>
HonourExit == P!Honour /\ UNCHANGED <<power, doorOpen, openedFrom, forcedAlarm, fire>>
DropExit == P!Drop /\ UNCHANGED <<power, doorOpen, openedFrom, forcedAlarm, fire>>
PowerLoss == S!Lose /\ P!PowerLost /\ UNCHANGED worldVars
PowerReturn == S!Restore /\ UNCHANGED panelVars /\ UNCHANGED worldVars
FireOn == ~fire /\ fire' = TRUE
          /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, doorOpen, openedFrom, forcedAlarm>>
FireOff == fire /\ fire' = FALSE
           /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, doorOpen, openedFrom, forcedAlarm>>
Tick == P!Tick /\ UNCHANGED <<power, doorOpen, openedFrom, forcedAlarm, fire>>
Next == Card \/ InsideOpen \/ OutsideOpen \/ OutsidePress \/ Close \/ HonourExit
        \/ DropExit \/ PowerLoss \/ PowerReturn \/ FireOn \/ FireOff \/ Tick
Spec == Init /\ [][Next]_vars
TypeOK == /\ power \in BOOLEAN /\ fire \in BOOLEAN /\ doorOpen \in BOOLEAN
          /\ forcedAlarm \in BOOLEAN /\ strikeLeft \in 0..(IF StrikeTime >= ExitUnlock THEN StrikeTime ELSE ExitUnlock)
          /\ entryLeft \in 0..EntryWindow /\ exitReq \in {"none","inside","outside"}
          /\ cause \in {"none","card","inside","outside"}
          /\ openedFrom \in {"none","inside","outside"}
FreeEgress == doorOpen \/ ENABLED InsideOpen
SecureAtRest == (~doorOpen /\ ~P!StrikeRelay) => K!Holds
AuthorizedRelease == K!Released => cause \in {"card","inside"}
NoFalseForcedDoorAlarm == ~forcedAlarm
FailSecureOnPowerLoss == ~power => K!Holds
FireEgress == fire => FreeEgress
FireDoesNotUnlock == [][(~fire /\ fire') => (K!Released' = K!Released)]_vars
=============================================================================
