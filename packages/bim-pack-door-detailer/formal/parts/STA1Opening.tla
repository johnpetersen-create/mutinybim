--------------------------- MODULE STA1Opening ---------------------------
(* STA-1: EL stair-side outside lever, free inside egress, hardwired fire cut.
   A synthetic generic opening: hardware classes only, no product is cited
   and no real door or stair is described. Fire power path, modes and
   requirements are STATED design intent; no controller firmware claim.
   fire is the electrical alarm signal, NOT thermal exposure/fuse operation.
   power is the final DC bus (including any standby); FireWrongSide leaves
   that bus connected on fire. Lock settling time is INFERRED as immediate.
   Tick = 0.5 s. No mechanical latch retraction from electrical unlocking. *)
EXTENDS Naturals
CONSTANTS StrikeTime, EntryWindow, ExitUnlock, FireWrongSide,
          WrongFailSecure, BothLevers, AllowEPTBreak
ASSUME /\ StrikeTime \in Nat \ {0} /\ EntryWindow \in Nat \ {0}
       /\ ExitUnlock \in Nat \ {0}
       /\ \A b \in {FireWrongSide, WrongFailSecure, BothLevers, AllowEPTBreak} : b \in BOOLEAN
VARIABLES power, strikeLeft, entryLeft, exitReq, cause,
          broken, lever, doorOpen, fire
panelVars == <<strikeLeft, entryLeft, exitReq, cause>>
worldVars == <<broken, lever, doorOpen, fire>>
vars == <<power, strikeLeft, entryLeft, exitReq, cause, broken, lever, doorOpen, fire>>
S == INSTANCE Supply WITH on <- power
P == INSTANCE Panel WITH powered <- power, DropRequests <- FALSE
LockFeed == power /\ ~P!StrikeRelay /\ (IF FireWrongSide THEN TRUE ELSE ~fire)
EPT == INSTANCE PowerTransfer WITH feed <- LockFeed
K == INSTANCE ElectrifiedMortise WITH FailSecure <- WrongFailSecure,
     BothSidesControlled <- BothLevers, RexFitted <- TRUE, coil <- EPT!Available
Init == S!Init /\ P!Init /\ K!Init /\ broken = FALSE /\ doorOpen = FALSE /\ fire = FALSE
Card == P!Grant /\ UNCHANGED <<power, broken, lever, doorOpen, fire>>
InsideOpen ==
 /\ ~doorOpen /\ K!InsideUnlocked /\ K!PressInside /\ P!Request("inside")
 /\ doorOpen' = TRUE /\ UNCHANGED <<power, broken, fire>>
StairSideOpen ==
 /\ ~doorOpen /\ K!OutsideUnlocked /\ K!PressOutside /\ doorOpen' = TRUE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, fire>>
Close ==
 /\ doorOpen /\ K!Release /\ doorOpen' = FALSE
 /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, fire>>
HonourExit == P!Honour /\ UNCHANGED <<power, broken, lever, doorOpen, fire>>
DropExit == P!Drop /\ UNCHANGED <<power, broken, lever, doorOpen, fire>>
PowerLoss == S!Lose /\ P!PowerLost /\ UNCHANGED worldVars
PowerReturn == S!Restore /\ UNCHANGED panelVars /\ UNCHANGED worldVars
EPTBreak == AllowEPTBreak /\ ~broken /\ broken' = TRUE
            /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, lever, doorOpen, fire>>
EPTRepair == broken /\ broken' = FALSE
             /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, lever, doorOpen, fire>>
FireOn == ~fire /\ fire' = TRUE
          /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, lever, doorOpen>>
FireOff == fire /\ fire' = FALSE
           /\ UNCHANGED <<power, strikeLeft, entryLeft, exitReq, cause, broken, lever, doorOpen>>
Tick == P!Tick /\ UNCHANGED <<power, broken, lever, doorOpen, fire>>
Next == Card \/ InsideOpen \/ StairSideOpen \/ Close \/ HonourExit \/ DropExit
        \/ PowerLoss \/ PowerReturn \/ EPTBreak \/ EPTRepair \/ FireOn \/ FireOff \/ Tick
Spec == Init /\ [][Next]_vars
TypeOK == /\ power \in BOOLEAN /\ fire \in BOOLEAN /\ doorOpen \in BOOLEAN
          /\ broken \in BOOLEAN /\ strikeLeft \in 0..(IF StrikeTime >= ExitUnlock THEN StrikeTime ELSE ExitUnlock)
          /\ entryLeft \in 0..EntryWindow /\ exitReq \in {"none","inside","outside"}
          /\ cause \in {"none","card","inside","outside"}
          /\ lever \in {"none","inside","outside"}
FreeEgress == doorOpen \/ ENABLED InsideOpen
FireReentry == fire => K!OutsideUnlocked
PowerLossReentry == ~power => K!OutsideUnlocked
SecureAtRest == (~doorOpen /\ power /\ ~fire /\ ~P!StrikeRelay) => ~K!OutsideUnlocked
NoFireLatchRetraction == (fire /\ lever = "none") => K!Holds
=============================================================================
