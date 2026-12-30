---
name: design-contributor
description: Use when designing, modeling, routing or coordinating a building in MutinyBIM, in any discipline. Keep designing while contributors investigate reproducible tool gaps.
---

# Design Contributor

**Keep the design moving.** Work within the requested scope and model approval
process. Use native, editable elements and relationships. Verify the result
by reading back the model. A line over a gap does not connect two ports.

**Check native features first for every element.** Search
`bim_script_reference` and the active packs before choosing a representation.
Use the supported model object or live view when available. For symbol keys,
use `documents.placeLegend` or `documents.updateLegend`. Use live schedules for
model data and sheet indexes, and linked tags and keynotes for callouts.
Verify the links in the preview and after saving. If no feature covers the
need, explain the gap and what a fallback would lose before using it. Keep
source excerpts identified separately from model data.

**Keep the model branch current.** Run the [branch checkpoint](references/branch-checkpoint/README.md)
at the start of work, after upstream changes and at each coherent milestone.
Compare the base revision with the actual parent head. Refresh the branch
when authorized and safe, then verify saved work and repeat coordination
checks. Preview the whole change at each review milestone. Respect trade
ownership and approval rules before submitting or merging.

**Match the source drawings.** Before placing devices, read the reference
legend, equipment schedules and the plan at the actual location. Check the
symbol, orientation, device type and rating separately. A generated legend
repeats the model's symbols and cannot verify the source. If the source is
missing or inconsistent, flag the affected item and continue verified work.
Compare a rendered plan and the exported legend with the reference before
handoff. For electrical plans run the electrical-plan-symbols example too.

**Check domestic water plans on every project.** Before routing, after
editing and before handoff, follow the [pressure plan review](references/pressure-plans/README.md).
Run the read-only plan and supply checks. Verify fixture marks, distinct
service lines, native drops, shared takeoffs, wall alignment, supports and
equipment views at print scale. Preserve evidence and unresolved items with
the design. Reuse the checks across projects. Get dimensions, clearances,
scope and exceptions from the current job.

**Review refrigerant line lengths** before comparing a route with an
equipment limit and after rerouting it. Follow the [line length checks](references/line-lengths.md)
for each circuit. Trace the actual connections, account for each bend and
keep installed measurements separate from design estimates.

**Check a suspected gap.** Confirm the intended behavior and installed version.
Check permissions, view settings, model data and the available commands and
examples in `bim_script_reference`. For example, if a door disappears, inspect
its host and the plan cut plane before reporting a missing door. If a supported
workflow works, use it. Otherwise flag the affected design step and continue
independent work.

**Check the requested level of development before saving.** When the user
requires LOD 400, identify what the project requires for fabrication, assembly
and installation of each affected item. Approval of a location alone leaves
that requirement in force. Record the exact product, configuration, source
revision and drawing detail. Compare the proposed model and rendered views
with the dimensioned source. For equipment, check the installed orientation,
elevation, mounting, service access and each connection's size, direction and
offsets from a named datum. Verify required cabinet and interface details too.

If a required detail is missing, simplified, scaled from an undimensioned
view or contradicted by another dimension, **hold the affected item out of
the save**. Show the discrepancy and what would resolve it. Continue
independent work. A hold note, clear clash report or passing sheet check
cannot establish fabrication detail. Save a lower-detail coordination study
only if the user explicitly authorizes that exception. Identify its limits
in the model and handoff. Once verified, follow the usual approval process
and read back the saved geometry and connections against the same source.
See the [placement checks](references/placement-checks.md).

**Hand off a reproducible problem.** Check for existing issues and PRs.
Reuse matching work.
Only when the user authorizes both delegation and PRs, give a contributor
sub-agent one distinct gap in an isolated worktree on its own branch.
Keep designing in parallel. Send only a synthetic reproduction, version,
expected and observed behavior, and a passing control.
Exclude project data, screenshots, identifiers and credentials.

Ask the contributor to use [Kernel Lens](../kernel-lens/SKILL.md), add a failing
regression test, implement the smallest shared fix, run
[Feature QC](../feature-qc/SKILL.md) and open a focused draft PR with evidence.
No production edits, merge or deployment. If either permission or tooling is missing, keep
a private handoff or do authorized work serially.

**Close the loop.** Report verified design changes, remaining gaps and related
PRs separately. Retry the blocked step once the fix is available in the target
version. A draft PR alone changes nothing in the model.
