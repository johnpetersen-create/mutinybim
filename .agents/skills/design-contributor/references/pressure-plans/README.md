# Pressure plan review

[Pressure plan BIMScript](pressure-plan-qa.bimscript.js) reviews one floor plan on a named project branch. It uses the active model's service classifications, visibility and plan text. It does not place, move, hide or resize anything. Findings point to inspection work. A clean report does not establish code compliance, service clearance or structural adequacy.

## Default review for domestic water

Use this sequence for each job. Read the current scope, owner comments, source revisions, markups, schedules and utility data first. Record which systems are required, modeled, excluded or unresolved. Compare actual connections with the fixture and equipment schedules, including items missing entirely from the model. Carry the rules forward without copying a previous job's selections, view IDs, sheet numbers, routing or unconfirmed dimensions.

1. **Check the network before drafting.** Run the [fixture supply trace](cold-water-feeds.md) and the plan report below. Trace each required port back through the correct service. Review adjacent fixtures on the same wet wall for redundant main taps. Prefer a common branch with individual accessible stops where the design permits. Check the actual tee and the first common upstream connection. Sharing a header alone does not prove a shared takeoff. Preserve required dedicated, isolated and protected supplies. Check demand, residual pressure and hot-water delivery after regrouping.
2. **Set out the pipes and drops.** Align routes parallel to verified wall faces with purposeful perpendicular offsets. Place drops along the correct wet wall at the actual connector. Check the wall ends, thickness, openings, access side, finish and insulation in section. A linked outline alone cannot prove a recess. Keep stops and controls accessible. Check physical coordination against structure and other disciplines before and after edits. Compare individual added and removed clash pairs. Keep fixture geometry under its assigned owner's control.
3. **Check the plant and supports.** Trace supplies and returns through the heater, pump, valves and expansion connection. Verify equipment size, service and removal space, controls, drainage and access. Check hanger links, horizontal spans, end distances, changes of direction, valves, riser restraints and attachment to real structure against documented project criteria. Pipe-side symbols alone cannot verify the supports.
4. **Check the printed plan.** Use one line per service on a single-line distribution plan. Keep cold, hot and return paths distinct, including stacked runs. Use native rise and drop symbols at real vertical transitions. Inspect the direction against the legend. Resolve merged symbols and linework crossing text. Use the current sheet template, consistent text and line weights, legible masked size and service leaders and hosted fixture and equipment marks. Check for missing, duplicate and clipped text at the actual plotted scale.
5. **Separate crowded views.** First correct unnecessary routing. Where several elevations project together, use keyed plan enlargements and sections on the existing sheets when practical. Keep through services legible and cross-reference the detailed piping. Confirm each transition is shown in a referenced view. Check view range, cut plane, crop, viewport titles and sheet boundaries. Avoid concealing unresolved physical conflicts with visibility settings.
6. **Read back the saved design.** Repeat both checks on the same branch and verify the model revision, port links, service paths, relevant calculations, access, clashes, schedules and printed views. Log exceptions with the affected elements, evidence and decision needed. An untested or unresolved item stays open. Keep project evidence private. Carry only general instructions and synthetic regression cases into shared code.

## Run a report

1. Select the intended branch and identify a floor plan by exact name or ID. A sheet number alone is insufficient. Use the relevant branch-qualified model target and unrestricted scope.
2. Pass the complete script source and `reads: {"all":true}` to `bim_check_output`. If clean, submit the same script and reads with the values below to `bim_run_script`. Provide the plan and expected branch ID. All other inputs are optional.
3. Confirm the returned branch, revision and plan. Expect a report with no edits. A **Stopped** report indicates invalid inputs, a branch mismatch or ambiguous selection. There is no apply step.
4. Review the actual printed plan, enlarged equipment views and sections. Repeat for each affected plan. Preserve the report with its branch and revision. Rerun after changing geometry, scope or graphics.

### Synthetic input example

Replace the example IDs, spacing criteria and signed offsets with verified inputs for the current job. Omit unsupported criteria to receive manual review findings.

```json
{
  "expectedBranch": "example-branch",
  "plan": "example-floor-plan",
  "heaterIds": "example-heater",
  "projectionGapMm": 1.5,
  "supportRules": "[{\"service\":\"CW\",\"material\":\"copper\",\"maxNominalMm\":25,\"maxSpanMm\":1200,\"maxEndMm\":600,\"toleranceMm\":5,\"source\":\"Synthetic spacing example\"}]",
  "wallChecks": "[{\"runId\":\"example-drop\",\"wallId\":\"example-wall\",\"offsetMm\":100,\"toleranceMm\":5,\"source\":\"Synthetic wall assignment\"}]"
}
```

## What to check

- **Fixture marks.** The report checks visible, placed plumbing fixtures against instance marks or a type mark, drawn hosted tags and matching printed text. Hidden or ambiguous automatic marks need visual verification. Check type-only marks and repeated or composite labels manually. Use `equipmentTypes` for comma-separated type IDs incorrectly classed as fixtures. Port reciprocity is checked on the whole branch, including equipment outside this view.
- **Piping and tags.** CW, HW and HWR come from native system kinds. Counts distinguish all segments, visible segments and estimated single-line segments. A width strictly below the applicable threshold qualifies. Without a threshold, coarse and medium pipe graphics are single-line. Specific class and service overrides take precedence over the pipe category. Inherited class rules, flexible runs, stacked offsets and drafting overrides need print verification. The checks include hosted size and service fields, leader position, mask, tag height, text collisions and sheet layout. Optional `referenceSheet` selects an independent title block control by ID or number on this branch. `minimumSize` defaults to the string `"3.5"` in paper mm.
- **Projections.** Paired rise and drop symbols, uncertain vertical symbols and nearby verticals are flagged. Parallel X- or Y-aligned runs with overlapping station ranges are screened at the viewport scale before graphic offsets. Numeric `projectionGapMm` defaults to a review distance of 1.5 paper mm. Zero looks for coincident centerlines only. Compare the actual plotted offsets, diagonal routes and crop boundaries before changing a model. A projection warning does not imply a physical clash.
- **Heater clipping.** Supply `heaterIds` as comma-separated instance IDs to include hidden units. Otherwise the check uses visible equipment declaring `heater_kind`. Each direct CW or HW leg is followed through simple connections to its first horizontal segment, up to 12 pieces. An unresolved path requires review. Effective view bounds are compared to absolute centerline elevations after adding the level datum. Check the rectangular model crop, fitting and insulation extents, complex crops, risers, pump connections and working clearances visually.
- **Pipe-side supports.** `supportRules` is a JSON array passed as text. Rules apply in listed order to all straight, horizontal domestic water segments across the branch, including hidden ones. The first matching service (`CW`, `HW`, `HWR` or `all`), optional material and optional inclusive maximum nominal diameter wins. Put specific bands first. Supply a source plus internal span, maximum end overhang and insertion tolerance in mm. Optional `minLengthMm` routes shorter segments to manual review. Only placed supports linked by `supportedRunId` on the same level and within the specified 3D insertion tolerance count. End overhang is checked separately at each segment's limits. Review short pipes, shared supports, trapezes, fittings, offsets, vertical and sloped runs independently. The structural verification flag always stays open. Check loads, rods, inserts, structure and seismic restraint separately.
- **Walls.** `wallChecks` is a JSON array passed as text. Only a specific run-to-wall assignment with cited evidence can yield an offset comparison. Verify the evidence first. Positive offset is to the left looking from native wall start to end. Both endpoints must lie within its finite length, with offsets within tolerance. Missing, linked-only, curved, noncentered or other-level wall evidence needs manual review. The script checks only plan alignment. Confirm actual wall heights, finish faces, penetrations and openings in section. `wallScope` defaults to `drops` for visible vertical runs. `all` also requests review of other visible pipes. Explicit assignments are reviewed even outside the selected plan.
- **Output limits.** Text inputs are limited to 400 characters or the smaller limit declared on the field. Split wall assignments across previews as needed. Findings keep totals and up to three examples per key with a shared example budget. Use `offset` as a string, e.g. `"3"`, to page through examples. Recheck the actual element whenever an ID is truncated.

## Local regression tests

Use Node 22 or newer and run in this directory.

```sh
node --check pressure-plan-qa.bimscript.js
node --test --test-reporter=spec *.test.mjs
```

The [tests](pressure-plan.test.mjs) execute the same local script body with a synthetic, read-only adapter. They need no external modules, credentials or production model. They do not exercise the hosted script parser, live renderer, access controls, IFC geometry or actual structural design. Verify those separately before adopting any project standard.
