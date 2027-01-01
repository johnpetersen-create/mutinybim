# Review a closed interzone air loop

Use `thermal.planInterzoneExchange` to study sensible heat carried between two to four isolated rooms. Each return feeds the next room's supply, and the last return feeds the first supply. The flow is prescribed. Supply temperatures and room wall heat depend on the other rooms in the same interval.

## Prepare and approve

1. Run the `interzone-exchange` example against a complete read of the current project. Give the rooms and thermal case IDs in duct order. Check the report for refusals. Save the report value as `plan.json`. The value has `status: "review"` and a `plans` array of room plans. It carries no solver data, credentials or approval.
2. On the trusted operator host, resolve one [current case](room-review.md) per plan from the same authorized project, branch and revision. Verify the export belongs to that space, with matching dimensions and axes. Use passive single-zone epJSONs with the same site, weather, clock, run period and design days. Select separate opaque boxes with a gap between them. A shared partition would need its own thermal model.
3. In each protected case file supply one [supply and one return](terminal-ports.md) at the same positive flow throughout the loop. Both must align with the mesh on both refinements. The nominal supply temperature is required by the terminal schema and is replaced in every trial. Omit live HVAC, jet models and exhausts. The host can also specify occupied probes.
4. Source OpenFOAM Foundation 14, put EnergyPlus 26.1 on PYTHONPATH and use an isolated worker. Run the command below in a private operator terminal, with case files in plan order. The plan limit is 64 KiB. The [single-room file and export limits](room-review.md) apply to each case.

```sh
node --import tsx tools/room-cfd/interzone-review.mjs plan.json west.json east.json
```

Check all spaces, source exports, schedules, loads, directions and limits. Read the displayed route from each return ID to the following supply ID. Enter the group fingerprint to approve that exact group once. Any other response declines. The host polls the protected files every five seconds and rechecks before dispatch and release. Update or remove a file atomically when its data or authorization changes. The offline operator can detect only published changes. Keep stdout private. A saved copy cannot be revoked.

For a service integration, use the same [trusted review callbacks](reviewed-exchange.md) with the whole set. Resolve every binding afresh for this viewer on every call. Show the complete route, approved exports, assumptions, budget and group fingerprint to the operator. Never use a per-room decision to grant the group. Poll `job.read()` during a long run and abort on disconnect.

```js
import { reviewedInterzone } from "./reviewed-interzone.mjs";

const job = reviewedInterzone(plan, {
  current: () => plan.plans.map(({spec}) =>
    registry.requireCurrentRoom(session, spec.spaceId, spec.caseId)),
  review: (receipt, signal) => approvals.requestHumanReview(session, receipt, signal),
}, disconnectSignal);
await job.done;
return job.read();
```

## How to read an interval

Every room starts a trial at its last accepted OpenFOAM checkpoint. The initial inlet guess is the preceding room's starting air temperature or its last accepted return temperature. Every room uses the previous trial's readings, even though the worker runs them serially.

Each terminal integrates measured mass and sensible energy relative to 293.15 K. Energy includes advection and diffusion. Positive energy enters the room. A negative `sentJ` means the air is cooler than the reference. For each directed duct, `residualJ` is received minus sent. Subtract the residual divided by transported mass and 1005 J/(kg K) from the inlet temperature for the next trial. This accounts for diffusion across the CFD patch. The applied supply and measured return temperatures can differ slightly even at energy closure. Check individual links before summing them because opposing errors can cancel.

Each EnergyPlus replay verifies its full accepted history, replaces inside convection on six faces and meters net terminal heat once. The worker iterates all walls and all transfers together. Every link must close to 0.00001 W and 0.00000001 kg/s with inlet correction at most 0.005 K. Terminal heat must settle within 0.05 W in every room. The [wall, timestep, storage and Courant checks](coupled-window.md) still apply. Acceptance advances the entire group once. Failure discards all coupled fields and returns only the native passive parents when available.

Qualification additionally requires the reference cavity and three complete loop runs. Compare four and six wall layers, then halve the timestep on the finer grid. Apply [room sensitivity limits](reviewed-exchange.md) to each space and require each supply and return temperature to change by at most 0.1 K. Inspect `intervals[].links`, `linkHistory`, per-room `ledgers` and the group `balance`. One problematic room withholds the group. A room's aggregate pass can still have local mesh warnings.

This dry, laminar research model assumes insulated ducts with zero storage, no delay and no fan heat. It conserves interval energy and mass. It does not solve a pressure network, duct momentum, contaminants, humidity, openings, shared walls or interacting HVAC systems. Each EnergyPlus domain has its own thermal history. The transfer begins at the requested window, so allow startup time before interpretation.

## Reproduce

From this directory run the focused tests with both engines installed. The first command exercises two consecutive one-minute intervals with different internal loads. The second adds the reference and mesh and timestep study. Both use synthetic rooms. Approval in the automated refinement test is simulated.

```sh
RUN_ENERGYPLUS=1 node --import tsx --test interzone.test.mjs
RUN_INTERZONE_REFINEMENT=1 node --import tsx --test --test-name-pattern="full cavity" interzone.test.mjs
```

## Agent request

Use `thermal.planInterzoneExchange(ctx, {rooms, start, intervals, substeps, maxCellM})`
as in `interzone-exchange`. The order of the two to four space and case ID pairs
defines the loop. Review it against actual duct routing before submitting the plan.
The example uses illustrative case labels. Keep controls, variable jets and
radiant estimates in separate single-room studies.
