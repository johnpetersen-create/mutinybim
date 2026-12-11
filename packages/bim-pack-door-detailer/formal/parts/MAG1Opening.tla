----------------------------- MODULE MAG1Opening -----------------------------
(* MAG-1: fail-safe magnetic lock; a PIR exit sensor and an independent
   timed push button break the lock's final DC; a maintained/latching fire
   release cuts main AND standby. A synthetic generic opening: hardware
   classes only, no product is cited and no real door is described.
   STATED wiring and properties. No powered operator. Manual leaf motion is
   abstract; forces unmodeled. *)
EXTENDS Naturals
CONSTANTS GrantTicks, RexTicks, PushTicks, RexWrongInput, ButtonBypassed,
          FireWrongSide, RexFailSafe
VARIABLES mainPower, batteryPower, sensorFeed, fire, fireLatch, doorClosed,
          strikeLeft, entryLeft, exitReq, cause, rexLeft, buttonDown, buttonLeft
vars == <<mainPower,batteryPower,sensorFeed,fire,fireLatch,doorClosed,
          strikeLeft,entryLeft,exitReq,cause,rexLeft,buttonDown,buttonLeft>>
panelVars == <<strikeLeft,entryLeft,exitReq,cause>>
buttonVars == <<buttonDown,buttonLeft>>
worldVars == <<mainPower,batteryPower,sensorFeed,fire,fireLatch,doorClosed>>
Main == INSTANCE Supply WITH on <- mainPower
Battery == INSTANCE Supply WITH on <- batteryPower
SensorFeed == INSTANCE Supply WITH on <- sensorFeed
Bus == mainPower \/ batteryPower
Pnl == INSTANCE Panel WITH powered <- Bus, StrikeTime <- GrantTicks,
       EntryWindow <- 1, ExitUnlock <- 1, DropRequests <- FALSE
Rex == INSTANCE RexSensor WITH powered <- (Bus /\ sensorFeed), activeLeft <- rexLeft,
       HoldTicks <- RexTicks, Retrigger <- TRUE, FailSafe <- RexFailSafe
Button == INSTANCE TimedExitButton WITH powered <- Bus, pressed <- buttonDown,
          left <- buttonLeft, HoldTicks <- PushTicks
Fire == INSTANCE FireAlarmRelay WITH latched <- fireLatch
FinalFeed == IF FireWrongSide
             THEN (mainPower /\ Fire!PowerPass) \/ batteryPower
             ELSE Bus /\ Fire!PowerPass
Coil == FinalFeed /\ ~Pnl!StrikeRelay
        /\ (IF RexWrongInput THEN TRUE ELSE ~Rex!Release)
        /\ (IF ButtonBypassed THEN TRUE ELSE ~Button!Release)
Lock == INSTANCE MagLock WITH coil <- Coil
Init == /\ Main!Init /\ Battery!Init /\ SensorFeed!Init /\ Pnl!Init
        /\ Rex!Init /\ Button!Init /\ Fire!Init /\ fire = FALSE /\ doorClosed = TRUE
Card == Pnl!Grant /\ UNCHANGED <<worldVars,rexLeft,buttonVars>>
Motion == Rex!Detect /\ UNCHANGED <<worldVars,panelVars,buttonVars>>
PressExit == Button!Press /\ UNCHANGED <<worldVars,panelVars,rexLeft>>
ReleaseExit == Button!LetGo /\ UNCHANGED <<worldVars,panelVars,rexLeft>>
(* STATED manual action: depress physical NC contact and use released leaf.
   INFERRED atomic electrical release, not zero-time physical travel. *)
ExitByButton ==
  /\ doorClosed /\ Button!Press
  /\ UNCHANGED <<mainPower,batteryPower,sensorFeed,fire,fireLatch,panelVars,rexLeft>>
  /\ ~Coil' /\ doorClosed' = FALSE
ManualOpen == /\ doorClosed /\ Lock!Released /\ doorClosed' = FALSE
              /\ UNCHANGED <<mainPower,batteryPower,sensorFeed,fire,fireLatch,panelVars,rexLeft,buttonVars>>
Close == /\ ~doorClosed /\ doorClosed' = TRUE
         /\ UNCHANGED <<mainPower,batteryPower,sensorFeed,fire,fireLatch,panelVars,rexLeft,buttonVars>>
MainLoss ==
  /\ Main!Lose
  /\ IF batteryPower THEN UNCHANGED <<panelVars,rexLeft,buttonVars>>
     ELSE Pnl!PowerLost /\ Rex!PowerLost /\ Button!PowerLost
  /\ UNCHANGED <<batteryPower,sensorFeed,fire,fireLatch,doorClosed>>
MainReturn == Main!Restore /\ UNCHANGED <<batteryPower,sensorFeed,fire,fireLatch,doorClosed,panelVars,rexLeft,buttonVars>>
BatteryLoss ==
  /\ Battery!Lose
  /\ IF mainPower THEN UNCHANGED <<panelVars,rexLeft,buttonVars>>
     ELSE Pnl!PowerLost /\ Rex!PowerLost /\ Button!PowerLost
  /\ UNCHANGED <<mainPower,sensorFeed,fire,fireLatch,doorClosed>>
BatteryReturn == Battery!Restore /\ UNCHANGED <<mainPower,sensorFeed,fire,fireLatch,doorClosed,panelVars,rexLeft,buttonVars>>
SensorLoss == SensorFeed!Lose /\ Rex!PowerLost
              /\ UNCHANGED <<mainPower,batteryPower,fire,fireLatch,doorClosed,panelVars,buttonVars>>
SensorReturn == SensorFeed!Restore
                /\ UNCHANGED <<mainPower,batteryPower,fire,fireLatch,doorClosed,panelVars,rexLeft,buttonVars>>
FireOn == /\ ~fire /\ fire' = TRUE /\ Fire!Trip
          /\ UNCHANGED <<mainPower,batteryPower,sensorFeed,doorClosed,panelVars,rexLeft,buttonVars>>
FireOff == /\ fire /\ fire' = FALSE
           /\ UNCHANGED <<mainPower,batteryPower,sensorFeed,fireLatch,doorClosed,panelVars,rexLeft,buttonVars>>
FireReset == /\ fireLatch /\ Fire!Reset
             /\ UNCHANGED <<mainPower,batteryPower,sensorFeed,fire,doorClosed,panelVars,rexLeft,buttonVars>>
Tick == Pnl!Tick /\ Rex!Tick /\ Button!Tick /\ UNCHANGED worldVars
Next == \/ Card \/ Motion \/ PressExit \/ ReleaseExit \/ ExitByButton \/ ManualOpen \/ Close
        \/ MainLoss \/ MainReturn \/ BatteryLoss \/ BatteryReturn \/ SensorLoss \/ SensorReturn
        \/ FireOn \/ FireOff \/ FireReset \/ Tick
Spec == Init /\ [][Next]_vars
TypeOK == /\ mainPower \in BOOLEAN /\ batteryPower \in BOOLEAN /\ sensorFeed \in BOOLEAN
          /\ fire \in BOOLEAN /\ fireLatch \in BOOLEAN /\ doorClosed \in BOOLEAN
          /\ buttonDown \in BOOLEAN /\ buttonLeft \in 0..PushTicks /\ rexLeft \in 0..RexTicks
          /\ strikeLeft \in 0..GrantTicks /\ entryLeft \in 0..1
          /\ exitReq = "none" /\ cause \in {"none","card"}
FreeEgress == doorClosed => ENABLED ExitByButton
FireRelease == Fire!Release => Lock!Released
AllPowerLossRelease == ~Bus => Lock!Released
SensorLossRelease == ~(Bus /\ sensorFeed) => Lock!Released
PIRRelease == Rex!Release => Lock!Released
ButtonRelease == Button!Release => Lock!Released
SecureAtRest == (doorClosed /\ Bus /\ sensorFeed /\ ~Fire!Release /\ strikeLeft = 0
                /\ rexLeft = 0 /\ ~buttonDown /\ buttonLeft = 0) => Lock!Holds
=============================================================================
