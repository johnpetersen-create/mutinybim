--------------------------- MODULE TimedExitButton ---------------------------
(* A timed exit push button: a generic class with a normally closed contact
   and a timer in the lock power path, not a specific product.
   STATED: a press releases for at least the hold time, renewed on another
   press; HoldTicks = 60 chooses a 30 s hold at 0.5 s per tick.
   INFERRED: atomic contact response; DC loss clears the timer, no retained
   time. TO MEASURE: minimum hold at temperature, reset and recovery. The
   physical normally closed contact still breaks the circuit while held. *)
EXTENDS Naturals
CONSTANT HoldTicks
VARIABLES powered, pressed, left
Init == pressed = FALSE /\ left = 0
Release == pressed \/ (powered /\ left > 0)
Press == pressed' = TRUE /\ left' = IF powered THEN HoldTicks ELSE 0
LetGo == pressed /\ pressed' = FALSE /\ UNCHANGED left
PowerLost == left' = 0 /\ UNCHANGED pressed
Tick == /\ left' = (IF powered /\ left > 0 THEN left - 1 ELSE 0)
        /\ UNCHANGED pressed
=============================================================================
