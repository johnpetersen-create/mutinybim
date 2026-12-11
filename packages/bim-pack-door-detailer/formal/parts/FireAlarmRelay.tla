--------------------------- MODULE FireAlarmRelay ---------------------------
(* A fire alarm interface relay: a generic latching relay class driven by the
   fire alarm signal, not a fire alarm panel and not a specific product.
   STATED: an external latching relay interrupts the lock system's DC; a
   maintained fire signal dominates reset; reset is a separate deliberate
   event after the signal clears. The opening decides what power the contact
   cuts. No listing or approval is claimed for any latching arrangement.
   INFERRED: contact response atomic, no welded contact or detection latency.
   This is an interface, not a fire panel. *)
VARIABLES fire, latched
Init == latched = FALSE
Trip == latched' = TRUE
Reset == ~fire /\ latched' = FALSE
Release == fire \/ latched
PowerPass == ~Release
=============================================================================
