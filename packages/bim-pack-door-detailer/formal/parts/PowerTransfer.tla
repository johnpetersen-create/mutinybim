--------------------------- MODULE PowerTransfer ---------------------------
(* A power transfer between frame and leaf: a generic electric power transfer
   class (EPT), not a specific product. It is a wiring path between frame and
   door, and the lock power to the leaf runs through it.
   INFERRED: an open power conductor interrupts this selected circuit.
   STATED: feed and broken are input contacts; the opening owns fault events.
   TO MEASURE: an unbroken path throughout travel, resistance, load voltage, and
   conductor/connector ratings. No reserve energy or contact bounce modeled.
   Instantiate separately for independent power and monitoring conductors;
   broken here does NOT claim that every wire in a multiwire EPT fails. *)
VARIABLES feed, broken
Available == feed /\ ~broken
=============================================================================
