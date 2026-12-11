------------------------------- MODULE Supply -------------------------------
(* A low-voltage DC supply feeding one side of an opening. It is on or off,
   and a loss and a return are separate events. Rating, standby and voltage
   drop are not modelled. An opening instantiates one Supply per independent
   feed. *)
VARIABLE on
Init    == on = TRUE
Lose    == on /\ on' = FALSE
Restore == ~on /\ on' = TRUE
=============================================================================
