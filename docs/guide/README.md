# MutinyBIM user guide

This guide is for the people who use the app: contractors, designers and
engineers. It covers the hosted app at `https://app.mutinybim.com`. If you
run your own copy, use your own address wherever this guide says
`https://app.mutinybim.com`.

For building, running or extending MutinyBIM, see the developer docs in
[`docs/`](../) and the [project README](../../README.md).

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | Making an account, My models, opening and sharing a model, Settings and Ask AI. |
| [Use an organization library](organization-library.md) | Preview, publish and select private revisions of sheet layouts and part types. |
| [A tour of the editor](editor-tour.md) | The Building Model editor: views, levels, placing, routing and sizing, spaces, schedules, notes, sheets, branches and versions. |
| [Price the live model with a private book](local-price-book.md) | Link rates from a script, inspect labor and stages, or try a local file. |
| [Distinguishing a ceiling assembly from an assumed outline](ceiling-assembly-vs-outline.md) | Separating what a named ceiling assembly specifies from an unverified plan outline so assumed area is never presented as measured. |
| [Reconcile independent models](reconcile-models.md) | Compare a source revision, stage selected changes and review later updates. |
| [Review a model pull request](review-a-pull-request.md) | Follow commits and comments, compare sheets and models, and check which revisions are ready for approval. |
| [Connect Claude or another assistant](connect-claude.md) | Connecting Claude, ChatGPT and other assistants to your models, approvals, running an example script, and tool families. |
| [Topsoil stripping and subgrade excavation without double-counting](topsoil-stripping-subgrade.md) | Chaining a 10 m × 10 m topsoil strip (`20 bank m³`) and subgrade cut (`50 bank m³`) to `70 bank m³`, preserving surface IDs, bank volume semantics, and checking `overlap_area_m2`. |
| [When a door fire rating cannot be checked](rating-table-basis-diagnostics.md) | Find conflicting wall ratings, correct the table and rerun the door check. |
| [Editable open-shelf cabinet and panel receipt](open-shelf-cabinet.md) | Placing and resizing the parametric two-bay open-shelf cabinet in the Inspector or via script, and reading its geometry-backed panel receipt. |
| [Characterizing `PartBuilder.connectorAt`](connector-at-frames.md) | Placing outward, inward, and tangent connectors on a rectangular part, default `widthAxis` conventions, placement warnings, and reading placed frames with `parts.connectorAt`. |
| [Separating stair upper arrival evidence from lower support](stair-arrival-evidence.md) | Distinguishing verified upper stair arrival contact (`checks.stairArrival` / `architecture.stair_arrival`) from unrelated or missing lower support data. |
| [Reading a drain crossing beneath a beam in section](drain-crossing-section.md) | Reading flow direction, inside-bottom invert, and bare vs. insulated pipe outside top to measure the clear vertical gap to a beam underside from one datum. |
| [Reconciling a feeder total without double-counting a child panel](feeder-total-reconciliation.md) | Walking connected load (`1,500 VA` child + `1,000 VA` parent = `2,500 VA`) from child to parent once without double-counting the child panel's feeder. |
| [Reading outdoor air and exhaust separately for one ERV](erv-outdoor-and-exhaust-streams.md) | Reading an ERV's outdoor air (`1,000 CFM`) and exhaust (`1,200 CFM`) as two streams (`−200 CFM` difference) without treating the delta as measured pressure or whole-building balance. |
| [Checking a paper calibration bar at two scales](paper-calibration-bar-scales.md) | Expected paper and PDF vector lengths for a 100 mm bar at 1:1 (`100 mm`) and 1:2 (`50 mm`), contrasting scaled viewports against `SCALE: NONE` diagrams. |
| [What missing PDF labels mean before linking an underlay](missing-pdf-labels-underlay.md) | Distinguishing vector linework with missing text from a raster scan in Link CAD / Vector PDF before relying on tag counts. |
