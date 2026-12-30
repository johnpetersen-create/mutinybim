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
