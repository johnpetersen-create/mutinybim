------------------------------ MODULE RexSensor ------------------------------
(* A passive infrared (PIR) exit sensor: a generic class with a detection
   relay, not a specific product. STATED: the relay holds for a selectable
   time after a detection, in a resettable or non-resettable mode, and is
   selectable fail-safe or fail-secure on loss of the sensor's own power.
   An accepted detection is an event; HoldTicks selects the hold time.
   INFERRED: no warmup, detection miss, relay latency or coverage geometry.
   TO MEASURE: startup, coverage and contact release. One Tick = 0.5 s. *)
EXTENDS Naturals
CONSTANTS HoldTicks, Retrigger, FailSafe
VARIABLES powered, activeLeft
ASSUME /\ HoldTicks \in Nat \ {0} /\ Retrigger \in BOOLEAN /\ FailSafe \in BOOLEAN
Init == activeLeft = 0
Release == IF powered THEN activeLeft > 0 ELSE FailSafe
Detect == /\ powered
          /\ activeLeft' = IF Retrigger THEN HoldTicks
                            ELSE IF activeLeft = 0 THEN HoldTicks ELSE activeLeft
PowerLost == activeLeft' = 0
Tick == activeLeft' = IF powered /\ activeLeft > 0 THEN activeLeft - 1 ELSE 0
=============================================================================
