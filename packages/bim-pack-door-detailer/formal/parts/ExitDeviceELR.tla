---------------------------- MODULE ExitDeviceELR ----------------------------
(* An exit device (push bar) with electric latch retraction (ELR): a generic
   ELR exit device class, not a specific product, and not an electrified trim.
   STATED: the bar always retracts the latch mechanically; electrical
   retraction is momentary or maintained; mechanical (key) dogging is a
   separate option of the device.
   STATED: the latch monitor is a signalling switch that can actuate during
   retraction travel; on its own it is not proof of full latch clearance.
   STATED: RetractionTicks is a finite model bound, NOT a coil rating.
   INFERRED: zero-time extension on power removal; worst-case for collision.
   INFERRED: ideal monitor aligns with full retraction, subject to bench test.
   TO MEASURE: release/return travel, loading, monitor offset and faults. *)
EXTENDS Naturals
CONSTANTS RetractionTicks, MechanicalDogAllowed
VARIABLES age, dogged, powered, retract, bar, earlyMonitor
ASSUME RetractionTicks \in Nat \ {0} /\ MechanicalDogAllowed \in BOOLEAN
Coil == powered /\ retract
ElectricallyRetracted == Coil /\ age = RetractionTicks
Released == bar \/ dogged \/ ElectricallyRetracted
Holds == ~Released
Monitor == IF earlyMonitor THEN Coil ELSE Released
MechanicalEgress == TRUE \* STATED: the bar's mechanical path; an added external lock is excluded.
Init == age = 0 /\ dogged = FALSE
(* INFERRED event abstraction: contacts can change between ticks. A falling
   delivered-power edge immediately resets the stroke; a new rising edge
   starts at zero, even when no Tick separated the two commands.
   Wiring must assign next input contacts before these actions are evaluated. *)
InputChanged == /\ age' = IF Coil /\ Coil' THEN age ELSE 0
                /\ UNCHANGED dogged
Tick == /\ age' = IF Coil /\ Coil' THEN (IF age < RetractionTicks THEN age + 1 ELSE age) ELSE 0
        /\ UNCHANGED dogged
PowerLost == age' = 0 /\ UNCHANGED dogged
Dog == MechanicalDogAllowed /\ dogged' = TRUE /\ UNCHANGED age
Undog == dogged' = FALSE /\ UNCHANGED age
=============================================================================
