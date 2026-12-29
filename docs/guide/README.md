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
| [A tour of the editor](editor-tour.md) | The Building Model editor: views, levels, placing, routing and sizing, spaces, schedules, notes, sheets, branches and versions. |
| [Review a model pull request](review-a-pull-request.md) | Follow commits and comments, compare sheets and models, and check which revisions are ready for approval. |
| [Connect Claude or another assistant](connect-claude.md) | Connecting Claude, ChatGPT and other assistants to your models, approvals, running an example script, and tool families. |
| [When a door fire rating cannot be checked](rating-table-basis-diagnostics.md) | Find conflicting wall ratings, correct the table and rerun the door check. |
| [Editable open-shelf cabinet and panel receipt](open-shelf-cabinet.md) | Placing and resizing the parametric two-bay open-shelf cabinet in the Inspector or via script, and reading its geometry-backed panel receipt. |
| [Characterizing `PartBuilder.connectorAt`](connector-at-frames.md) | Placing outward, inward, and tangent connectors on a rectangular part, default `widthAxis` conventions, placement warnings, and reading placed frames with `parts.connectorAt`. |
| [Separating stair upper arrival evidence from lower support](stair-arrival-evidence.md) | Distinguishing verified upper stair arrival contact (`checks.stairArrival` / `architecture.stair_arrival`) from unrelated or missing lower support data. |
| [Reading a drain crossing beneath a beam in section](drain-crossing-section.md) | Reading flow direction, inside-bottom invert, and bare vs. insulated pipe outside top to measure the clear vertical gap to a beam underside from one datum. |
