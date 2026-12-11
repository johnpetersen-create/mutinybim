------------------------ MODULE ElectrifiedMortise ------------------------
(* An electrified mortise lock: a generic electrified mortise lock class, not
   a specific product. EU (electrically unlocked, fail-secure) unlocks the
   outside lever with power; EL (electrically locked, fail-safe) locks it with
   power. An inside exit switch (RX) senses inside lever use. Functions
   that control both levers electrically prevent ordinary egress.
   STATED: select a single-side electrically controlled, no-deadbolt function.
   INFERRED: logical settled lock state follows coil without modeled latency;
   lever is a held manual input, not an electrical latch-retraction actuator.
   TO MEASURE: lever release/return, settling time, friction and latch load.
   A mode change and the power cycle it needs are outside this
   fixed-configuration model; set the mode before the run. *)
CONSTANTS FailSecure, BothSidesControlled, RexFitted
VARIABLES coil, lever
OutsideUnlocked == IF FailSecure THEN coil ELSE ~coil
InsideUnlocked == IF BothSidesControlled THEN OutsideUnlocked ELSE TRUE
Rex == RexFitted /\ lever = "inside"
LatchRetracted == IF lever = "inside" THEN InsideUnlocked
                  ELSE IF lever = "outside" THEN OutsideUnlocked ELSE FALSE
Holds == ~LatchRetracted
Init == lever = "none"
PressInside == lever' = "inside"
PressOutside == lever' = "outside"
Release == lever' = "none"
=============================================================================
