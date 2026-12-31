# Reviewed room heat exchange

An agent can request a study with `thermal.planRoomExchange` in a complete read. The `room-exchange` example illustrates the request. Its label is illustrative. The host must already have a trusted single-zone export for the chosen space. Use the [EnergyPlus contract](energyplus-exchange.md) and the [OpenFOAM worker](thermal-foam.md). See [the window protocol](coupled-window.md) for timing and signs.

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

## Per-face evidence

After approval and qualification, read result.ledger through the same authorized job read. Group by stepId and inspect review first. Match each entry to its interval and patch. The EnergyPlus surface ID and its full-face centre in model metres identify which boundary to revisit. Times are seconds from the start of the coupled window. A face average cannot locate a jet or a sensor.

Positive toAirJ enters air. The measured toSolidJ is its opposite. Their sum is the interface discrepancy. For the air control volume compute gainsJ plus wallInJ minus wallOutJ minus storedJ. This unexplainedJ is the negative of the worker's storage residual. Do not add both sides of an internal transfer to the zone.

The mesh and time fields compare each signed transfer with the previous resolution. Divide the absolute difference by the larger of the current magnitude or 0.05 W times duration. Flag local changes above the corresponding room threshold. A local warning remains visible even if the aggregate study passes. The engineer should refine the case before relying on the affected surface. The host withholds this ledger on fallback, refusal or lost access.

## Occupied-zone air samples

A reviewed room study automatically samples a three-by-three horizontal grid
at 0.1, 0.6, 1.1 and 1.7 m above the floor. Each plan location is the centre
of an equal subdivision of the room. Heights at or above the ceiling are
omitted. If none fit, the grid uses half the room height. Check these
illustrative locations against actual occupancy, furniture and wall clearances.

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
