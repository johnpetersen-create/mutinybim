-------------------------------- MODULE Panel --------------------------------
(* An electronic door controller for one reader and one door: a generic
   single-door controller class, not a specific product. It has a strike
   relay, an auxiliary relay used as an entry permit window, and an
   exit-request (REX) input.
   One Tick = 0.5 s. Design intent only; no firmware claim.
   Assumption A1 (STATED): a powered controller honours a closed exit-request
   input before the next tick. DropRequests breaks A1. *)
EXTENDS Naturals

CONSTANTS
  StrikeTime,    \* strike relay time on a grant
  EntryWindow,   \* auxiliary relay time on a grant
  ExitUnlock,    \* strike relay time when the panel honours an exit request
  DropRequests   \* fault: a powered panel can lose a new exit request

VARIABLES
  strikeLeft,  \* ticks the strike relay stays operated
  entryLeft,   \* ticks the auxiliary relay stays closed
  exitReq,     \* pending exit request and the wire that closed it: "none", "inside", "outside"
  cause,       \* ghost: why the strike relay last operated: "none", "card", "inside", "outside"
  powered      \* input: the panel's supply

StrikeRelay == powered /\ strikeLeft > 0
EntryRelay  == powered /\ entryLeft > 0
Pending     == exitReq # "none"

Init == strikeLeft = 0 /\ entryLeft = 0 /\ exitReq = "none" /\ cause = "none"

Grant ==
  /\ powered
  /\ strikeLeft' = StrikeTime /\ entryLeft' = EntryWindow /\ cause' = "card"
  /\ UNCHANGED exitReq

(* A contact closes on the exit-request input. The input registers it even
   unpowered; Drop then loses it. *)
Request(wire) == exitReq' = wire /\ UNCHANGED <<strikeLeft, entryLeft, cause>>

Honour ==
  /\ powered /\ Pending
  /\ strikeLeft' = IF strikeLeft > ExitUnlock THEN strikeLeft ELSE ExitUnlock
  /\ exitReq' = "none" /\ cause' = exitReq
  /\ UNCHANGED entryLeft

Drop ==
  /\ Pending /\ (~powered \/ DropRequests)
  /\ exitReq' = "none"
  /\ UNCHANGED <<strikeLeft, entryLeft, cause>>

(* Supply loss: both relays drop and a pending request is lost. *)
PowerLost == strikeLeft' = 0 /\ entryLeft' = 0 /\ exitReq' = "none" /\ UNCHANGED cause

(* A1 as urgency: time does not pass while a powered panel holds a request. *)
Tick ==
  /\ ~(Pending /\ powered)
  /\ strikeLeft' = IF strikeLeft > 0 THEN strikeLeft - 1 ELSE 0
  /\ entryLeft' = IF entryLeft > 0 THEN entryLeft - 1 ELSE 0
  /\ UNCHANGED <<exitReq, cause>>
=============================================================================
