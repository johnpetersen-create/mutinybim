# Reviewed room heat exchange

An agent can request a study with `thermal.planRoomExchange` in a complete read. The `room-exchange` example illustrates the request. In model HVAC mode the host compiles the case from the current BIM. [Detailed air loops](live-hvac.md#detailed-air-loops-from-the-bim-model) keep other native EnergyPlus zones while exchanging heat with one CFD room. Manual bindings need a trusted single-zone export. Use the [EnergyPlus contract](energyplus-exchange.md) and the [OpenFOAM worker](thermal-foam.md). See [the window protocol](coupled-window.md) for timing and signs.

Run this module with Node and tsx on an isolated host with no write access to a BIM model. Use one worker per job and restrict CPU, disk, process count and network access. Never run a script-supplied export. The trusted service owns both callbacks below.

```js
import { reviewedExchange } from "./reviewed-exchange.mjs";

const job = reviewedExchange(plan, {
  current: () => registry.requireCurrentRoom(session, plan.spec.spaceId, plan.spec.caseId),
  review: (receipt, signal) => approvals.requestHumanReview(session, receipt, signal),
}, disconnectSignal);
await job.done;
return job.read();
```

Here registry and approvals stand for host integrations. This adapter does not register a network route. On every call, current must check access and resolve the live model, spaceId, caseId, epJSON object and optional epw text from the same authorized branch. Reject stale exports and ambiguous mappings, including similarly sized rooms. The geometry and engine checks cannot validate the provenance of a case. Coordinates may be room-local with the same axes. EpJSON is limited to 2 MB and weather to 8 MB. A weather path is never a plan parameter.

Show the reviewer the case, mapping, engineering assumptions, window, numerical checks, budget and fingerprint from the receipt, including the weather selection. Treat labels as data. Resolve review with that exact fingerprint only after affirmative human approval. Decline otherwise. Revalidate before dispatch and every read. Poll read while running to catch revocation early. Abort on disconnect. Fetch a fresh read for each authorized viewer. Keep the full receipt private. Retain the approved fingerprint and results together on the host. The agent can summarize evidence for a human. Nothing edits a project or makes an equipment selection.

The cavity must pass first. For every room, compare four against six graded layers and repeat six layers at half the timestep. Compare every interval. Review faceDeltaJ for each wall, floor and ceiling. It is the refined transfer into air minus the previous one, in joules. A passing total can still mask local sensitivity. The absolute per-face energy differences are summed and divided by the sum of absolute refined transfers, with a 0.05 W noise floor over the interval. Refuse changes over 15% for the wall mesh or 5% for time. Limit changes in face, mean and zone temperatures to 0.1 K and disagreement between the two air temperatures to 0.2 K. These are engineering screens for the chosen window. Core grid, physical model and startup sensitivity still need independent review. Qualification applies only to this numerical protocol. It does not establish design accuracy, ventilation, comfort, controls, turbulence or placement.

If a room run fails its numerical checks, use the original EnergyPlus parent and report the reason. Failure of the reference, the authorization, or the parent prevents any paired result. Never treat stale or partial output as a study.

Run `node --import tsx --test tools/room-cfd/reviewed-exchange.test.mjs` for the host checks. With both engines available, set RUN_ROOM_REFINEMENT=1 for the slower synthetic occupied-room regression. Its approval stub is only for tests.

## Irregular rooms and fixed obstructions

For a supported polygonal footprint or a room with solid obstructions,
inspect the derived `domain` and `domainReview` in the approval receipt.
Check element IDs, footprint, solid extents, thermal surface IDs and
exposed areas in m². The reported `cells` bounds storage. The number of
air cells in the final mesh is `domainReview.fluidCells`. Check the net
air volume in m³ and the count of omitted grid probes. Changing geometry
invalidates approval even when the outer dimensions stay the same.

For detailed air loops, verify `domainReview.zone` against the selected
space and its serving equipment. The worker requires matching world
coordinates on the fitted room, even when another zone has the same shape.
Check the other zones' controls and sizing assumptions before approval.

The fitted worker defaults to one dry room with laminar air, a flat
floor and ceiling, and fixed insulated no-slip obstructions. Review
passive or terminal-driven cases. [Scheduled openings](dynamic-openings.md#fitted-openings)
require detailed modeled air loops in a fitted room. See the
[study options](editor-study.md#request-other-operating-conditions) for
turbulent flow, zone humidity and solar gains with live air loops. Keep radiant probes,
turbulent jet calibration and multi-room loops separate. See the
[grid and heat accounting](thermal-foam.md#fitted-room-grid).

## Per-face evidence

After approval and qualification, read result.ledger through the same authorized job read. Group by stepId and inspect review first. Match each entry to its interval and patch. The EnergyPlus surface ID and its full-face centre in model metres identify which boundary to revisit. Times are seconds from the start of the coupled window. A face average cannot locate a jet or a sensor.

Positive toAirJ enters air. The measured toSolidJ is its opposite. Their sum is the interface discrepancy. For the air control volume add gainsJ, wallInJ and signed terminalJ and windowJ when present, then subtract wallOutJ and storedJ. This unexplainedJ is the negative of the worker's storage residual. Do not add both sides of an internal transfer to the zone.

The mesh and time fields compare each signed transfer with the previous resolution. Divide the absolute difference by the larger of the current magnitude or 0.05 W times duration. Flag local changes above the corresponding room threshold. A local warning remains visible even if the aggregate study passes. The engineer should refine the case before relying on the affected surface. The host withholds this ledger on fallback, refusal or lost access.

## Occupied-zone air samples

A reviewed room study automatically samples a three-by-three horizontal grid
at 0.1, 0.6, 1.1 and 1.7 m above the floor. Each plan location is the centre
of an equal subdivision of the room. Heights at or above the ceiling are
omitted. If none fit, the grid uses half the room height. Check these
illustrative locations against actual occupancy, furniture and wall clearances.
A fitted room omits generated points outside the air or touching a solid.
Explicit seat positions in those locations fail the review. Every grid
must retain at least one point.

To change them, the trusted host may supply one of these `occupied` values
on the record returned by `current()` or in the operator's `current.json`.
The script plan cannot choose or override probes.

```json
{"columns":4,"rows":2,"heightsM":[0.1,0.6,1.1]}
```

```json
{"seats":[{"id":"A1","localM":[1.2,0.9,1.1]},{"id":"A2","localM":[2.1,0.9,1.1]}]}
```

Use 1–16 columns and rows and 1–8 heights, or distinct seat IDs (up to 64
characters) with XYZ offsets in metres from the room's minimum corner.
All 1–128 resulting points must be distinct and strictly inside the room.
The review receipt shows the exact locations and IDs. A change to these
locations or IDs invalidates the approval.

After a qualified run, read `result.steps[i].air.occupied` alongside
`stepId` and `air.end` (seconds from window start). Each entry reports
the requested `positionM` and sampled `centreM` in model metres, the
zero-based XYZ `cell`, its air temperature `airK`, velocity vector
`velocityMps` and magnitude `speedMps`. The values come from the final
accepted OpenFOAM T and U fields of that interval. They are instantaneous
cell values. The containing cell follows the actual graded mesh with X
varying fastest. At an internal face within 1e-12 m the upper cell wins.
Nearby locations can share a coarse cell. Compare the centres with the
requested positions before using the observations.

Room heat qualification does not establish local velocity convergence.
These samples cannot establish operative temperature, comfort or compliance.
Never supply air temperature as the operative input to layout ranking.
A missing or malformed checkpoint prevents paired output. The existing
fallback and access checks also withhold samples.

Run `node --import tsx --test tools/room-cfd/occupied-sampling.test.mjs`.
Source Foundation 14 for the hot and cold wall test. The full refinement
test above checks 36 automatic locations on each accepted interval.

## Mean radiant and operative temperatures

Set `withRadiation: true` in `thermal.planRoomExchange` to request the
additional calculation. The operator must independently set `radiation` on
the protected record returned by `current()`. The following value is an
illustration. Supply a defensible clothing **surface temperature** in kelvin
for the window, distinct from clothing insulation in clo.

```json
{"radiation":{"clothingSurfaceK":306}}
```

The host accepts 260–340 K, the same numerical envelope as the thermal
worker. That range does not establish physiological plausibility. No
temperature is assumed by default. The request and binding must agree.
The review shows the method, assumptions, clothing temperature and occupied
locations. Decline if these are inappropriate. The fingerprint covers all
of them. Changing them invalidates the decision.

### Read a result

Read `result.radiation` only from the authorized job after qualification.
It retains the reviewed assumptions. Each `locations` entry includes the
probe ID, model position in metres and six dimensionless `viewFactors`
keyed by the same patch names as the heat ledger. For each `intervals` row,
match `stepId` and `endS` to the ledger and `samples[].id` to that step's
`air.occupied`. Check the CFD cell centre and local mesh resolution.
The estimate uses the requested position for radiation and the containing
cell for air temperature and speed. The report carries `meanRadiantK`,
`operativeC`, `airK`, `speedMps` and both transfer coefficients. It never
changes the raw air samples, surfaces or solver control. Fallback and stale
jobs release no estimates.

### Method and limits

Use the six accepted EnergyPlus inside face temperatures in kelvin for
the same interval as the OpenFOAM air samples. Treat each face as black
and isothermal, including any terminal grilles at their host face
temperature. The point sees an unobstructed rectangular enclosure.
The calculation omits reflected longwave radiation, occupant orientation,
furniture, direct shortwave gains and any grille temperature difference.
Avoid this approximation where these effects matter.

For an infinitesimal sphere, a face's view factor is its solid angle divided
by 4π. Split the face about the point's perpendicular projection. Each
quadrant with sides a and b and normal distance d, all in metres, subtends
`atan2(a b, d sqrt(a² + b² + d²))` steradians. Check that the six factors
sum to one. The Stefan–Boltzmann relation gives the mean radiant temperature
Tr as the fourth root of the sum of each factor times its face temperature
to the fourth power.

Use the dry heat transfer terms of Fanger's thermal comfort model
(P. O. Fanger, *Thermal Comfort*, 1970). Take local speed v in m/s relative
to a stationary occupant, air temperature Ta, clothing surface temperature
Tcl and Tr in K. The larger free or forced convection coefficient is
`hc = max(2.38 |Tcl − Ta|^0.25, 12.1 sqrt(v))`. Factor the difference of
fourth powers for `hr = 3.96e−8 (Tcl + Tr) (Tcl² + Tr²)`. Both coefficients
are in W/(m² K). Weight the air and radiant temperatures by these coefficients
to estimate `operativeC = (hc Ta + hr Tr)/(hc + hr) − 273.15`. This
linearized estimate does not predict clothing temperature, vote, comfort
or compliance. Heat qualification alone cannot validate local air speeds.

For a cube centre with one wall at 320 K and the other five faces at 290 K,
each factor is 1/6 and Tr is 295.663 K. With Ta at 292 K and Tcl at 306 K,
the estimate falls from 20.622 °C in still air to 20.375 °C at 0.25 m/s.

Run `node --import tsx --test tools/room-cfd/occupied-radiation.test.mjs`.
Source Foundation 14 and set `RUN_ENERGYPLUS=1` with EnergyPlus 26.1 on the
Python path for the coupled interval test. The slower reviewed refinement
test above exercises the full release and revocation path.
