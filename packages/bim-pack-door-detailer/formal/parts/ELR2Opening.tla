----------------------------- MODULE ELR2Opening -----------------------------
(* STATED: a manual access opening with an ELR exit device through a power
   transfer, a controller's strike relay for momentary retraction, and a
   maintained electrical dogging schedule. The device's stated behaviour and
   INFERRED instantaneous spring return: ExitDeviceELR.
   No automatic operator. Supply loss never removes the mechanical exit path.
   Fire removes retraction power and cancels the electrical dogging schedule;
   mechanical dogging is a distinct injected installation error. *)
EXTENDS Integers
CONSTANTS StrikeTime, EntryWindow, ExitUnlock, RetractionTicks, ServiceBound,
          InitialEPTBroken, FireBypass, MechanicalDogAllowed, WrongRexInput,
          ExtraDeadbolt
ASSUME /\ ServiceBound \in Nat \ {0}
       /\ \A b \in {InitialEPTBroken,FireBypass,MechanicalDogAllowed,
                      WrongRexInput,ExtraDeadbolt} : b \in BOOLEAN
VARIABLES power, fire, broken, manual, scheduled,
          strikeLeft, entryLeft, exitReq, cause, age, dogged, awaiting, elapsed
vars == <<power,fire,broken,manual,scheduled,strikeLeft,entryLeft,exitReq,cause,
          age,dogged,awaiting,elapsed>>
panelVars == <<strikeLeft,entryLeft,exitReq,cause>>
elrVars == <<age,dogged>>
Src == INSTANCE Supply WITH on <- power
Pnl == INSTANCE Panel WITH powered <- power, DropRequests <- FALSE
EPT == INSTANCE PowerTransfer WITH feed <- power, broken <- broken
Command == (Pnl!StrikeRelay \/ scheduled) /\ (IF FireBypass THEN TRUE ELSE ~fire)
Elr == INSTANCE ExitDeviceELR WITH powered <- EPT!Available, retract <- Command,
          bar <- manual, earlyMonitor <- FALSE
Init == /\ Src!Init /\ Pnl!Init /\ Elr!Init
        /\ fire = FALSE /\ broken = InitialEPTBroken /\ manual = FALSE
        /\ scheduled = FALSE /\ awaiting = FALSE /\ elapsed = 0
Card == /\ ~fire /\ Pnl!Grant /\ awaiting' = TRUE /\ elapsed' = 0
        /\ UNCHANGED <<power,fire,broken,manual,scheduled>>
        /\ Elr!InputChanged
StartSchedule == /\ power /\ ~fire /\ scheduled' = TRUE
                 /\ UNCHANGED <<power,fire,broken,manual,panelVars,awaiting,elapsed>>
                 /\ Elr!InputChanged
EndSchedule == /\ scheduled /\ scheduled' = FALSE
               /\ UNCHANGED <<power,fire,broken,manual,panelVars,awaiting,elapsed>>
               /\ Elr!InputChanged
Egress == /\ ~ExtraDeadbolt /\ manual' = TRUE /\ awaiting' = FALSE /\ elapsed' = 0
          /\ UNCHANGED <<power,fire,broken,scheduled,panelVars,elrVars>>
ReleaseBar == /\ manual /\ manual' = FALSE
              /\ UNCHANGED <<power,fire,broken,scheduled,panelVars,elrVars,awaiting,elapsed>>
OutsideRequest == /\ WrongRexInput /\ Pnl!Request("outside")
                  /\ UNCHANGED <<power,fire,broken,manual,scheduled,elrVars,awaiting,elapsed>>
Honour == /\ Pnl!Honour
          /\ UNCHANGED <<power,fire,broken,manual,scheduled,awaiting,elapsed>>
          /\ Elr!InputChanged
Drop == /\ Pnl!Drop
        /\ UNCHANGED <<power,fire,broken,manual,scheduled,elrVars,awaiting,elapsed>>
Dog == /\ Elr!Dog
       /\ UNCHANGED <<power,fire,broken,manual,scheduled,panelVars,awaiting,elapsed>>
Undog == /\ Elr!Undog
         /\ UNCHANGED <<power,fire,broken,manual,scheduled,panelVars,awaiting,elapsed>>
PowerLoss == /\ Src!Lose /\ Pnl!PowerLost /\ Elr!PowerLost
             /\ awaiting' = FALSE /\ elapsed' = 0 /\ scheduled' = FALSE
             /\ UNCHANGED <<fire,broken,manual>>
PowerReturn == /\ Src!Restore
               /\ UNCHANGED <<fire,broken,manual,scheduled,panelVars,awaiting,elapsed>>
               /\ Elr!InputChanged
FireOn == /\ ~fire /\ fire' = TRUE /\ awaiting' = FALSE /\ elapsed' = 0
          /\ IF FireBypass THEN UNCHANGED <<scheduled,elrVars>>
             ELSE scheduled' = FALSE /\ Elr!PowerLost
          /\ UNCHANGED <<power,broken,manual,panelVars>>
FireOff == /\ fire /\ fire' = FALSE
           /\ UNCHANGED <<power,broken,manual,scheduled,panelVars,awaiting,elapsed>>
           /\ Elr!InputChanged
Tick == /\ UNCHANGED <<power,fire,broken,manual,scheduled>>
        /\ Pnl!Tick /\ Elr!Tick
        /\ awaiting' = IF Elr!Released THEN FALSE ELSE awaiting
        /\ elapsed' = IF awaiting /\ ~Elr!Released
                      THEN (IF elapsed < ServiceBound THEN elapsed + 1 ELSE elapsed) ELSE 0
        /\ UNCHANGED <<power,fire,broken,manual,scheduled>>
Next == \/ Card \/ StartSchedule \/ EndSchedule \/ Egress \/ ReleaseBar
        \/ OutsideRequest \/ Honour \/ Drop \/ Dog \/ Undog
        \/ PowerLoss \/ PowerReturn \/ FireOn \/ FireOff \/ Tick
Spec == Init /\ [][Next]_vars
TypeOK == /\ power \in BOOLEAN /\ fire \in BOOLEAN /\ broken \in BOOLEAN
          /\ manual \in BOOLEAN /\ scheduled \in BOOLEAN /\ dogged \in BOOLEAN
          /\ age \in 0..RetractionTicks /\ elapsed \in 0..ServiceBound /\ awaiting \in BOOLEAN
FreeEgress == ENABLED Egress
FireRelatches == (fire /\ ~manual) => Elr!Holds
NoUnauthorizedRetraction == (Elr!ElectricallyRetracted /\ ~scheduled) => cause = "card"
SecureAtRest == (~scheduled /\ ~Pnl!StrikeRelay /\ ~manual) => Elr!Holds
PowerLossRelatches == (~power /\ ~manual) => Elr!Holds
RequestServedByBound == (awaiting /\ elapsed = ServiceBound /\ power /\ ~fire) => Elr!Released
NewStrokeStartsAtZero == [][(~Elr!Coil /\ Elr!Coil') => age' = 0]_vars
=============================================================================
