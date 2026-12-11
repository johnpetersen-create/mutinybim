------------------------------- MODULE Strike -------------------------------
(* An electric strike in the frame: a generic low-voltage DC strike class, not
   a specific product. Stateless here: the keeper is released exactly while
   its unlock condition holds. Keeper release and relatch times are not
   modelled (TO MEASURE); once a bench measures them, they belong in this part
   as state and timers. *)
CONSTANT FailSecure   \* TRUE: released while the coil is energized; FALSE: fail-safe
VARIABLE coil         \* input: the coil is energized (relay operated and supply on)

Released == IF FailSecure THEN coil ELSE ~coil
Holds    == ~Released \* the keeper holds a latched leaf
=============================================================================
