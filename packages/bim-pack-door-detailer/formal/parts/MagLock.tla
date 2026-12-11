------------------------------- MODULE MagLock -------------------------------
(* An electromagnetic lock on the frame: a generic mag lock class, not a
   specific product. STATED: removing coil power releases it; the bond
   indication and the leaf-closed signal are distinct contacts.
   INFERRED: zero pickup/dropout latency; no residual magnetism or preload.
   TO MEASURE: physical release, bond alignment and holding force.
   No claim of firmware equivalence. *)
VARIABLES coil, doorClosed
Released == ~coil
Holds == coil /\ doorClosed
Bonded == Holds
ClosedContact == doorClosed
=============================================================================
