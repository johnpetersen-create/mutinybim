# Decisions: frost depth, slopes and sill anchorage

The choices behind how footing depth, slopes, drainage height, sill bolts, hold-downs and sole plates are read. The rules are in `packages/bim-pack-structural/src/foundation-depth` and `wood-design/sole-plate.ts`. "Proposed" means the coding agent chose it and the owner has not approved it.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| FRD-1, 2026-12-26 | Informational frost depths check nothing | The owner's brief. Rejected: checking with a warning, which still reads as a pass | A review without a confirmed depth stays incomplete | Proposed | - |
| FRD-2, 2026-12-26 | Depth is from the lowest ground beside the footing | Cover is thinnest there. Rejected: average or center ground | Slopes cost depth | Proposed | A jurisdiction measures it otherwise |
| FRD-3, 2026-12-26 | The lower of undisturbed and finished ground | Fill can settle and cuts remove cover. One surface gives a note | Two surfaces are best | Proposed | - |
| FRD-4, 2026-12-26 | IRC numbers only under a confirmed IRC 2021 record | Rejected: IRC as a default | Without a record the engineer states the rule | Proposed | Another edition is added |
| FRD-5, 2026-12-26 | Fewest bolts, spaced evenly where studs allow | Rejected: a fixed spacing nudged off studs, which can break the limit or add bolts | Spacing varies within the limit | Proposed | A fixed module is preferred |
| FRD-6, 2026-12-26 | Slopes are read from the ground on both sides of each footing | Rejected: a typed slope, which goes stale when the ground moves | A slope more than 11 degrees off square is not judged | Superseded by FRD-10 | Skewed slopes matter |
| FRD-7, 2026-12-26 | Bolt strength needs stated loads; without them it reads not checked | Rejected: assuming a shear | One more input | Proposed | Loads can come from the lateral system |
| FRD-8, 2026-12-26 | Exceptions are checked against their own limits | A reason alone could excuse anything | An exception outside its limits is an error | Proposed | - |
| FRD-9, 2026-12-26 | One optional kernel hook lets a class draw in sections | Rejected: loose lines on the sheet | Other classes draw as before | Proposed | - |
| FRD-10, 2026-12-26 | Slopes are measured along their own fall line | Rejected: more fixed cuts, which still read a skewed slope flat | Distances shift slightly | Proposed | - |
| FRD-11, 2026-12-26 | The 2 percent of R403.1.7.3 is of plan distance to the far end of each foundation wall | The text doesn't say. Rejected: the near end, which asks for less | Can ask for more than a jurisdiction does | Proposed | A jurisdiction reads it otherwise |
| FRD-12, 2026-12-26 | A shallow footing excused by insulation must show the insulation | Depth alone isn't the rule. Rejected: a warning | Such reviews are incomplete until it is stated | Proposed | - |
| FRD-13, 2026-12-26 | Insulation values are typed, never looked up; designs by ASCE 32 are refused | The table belongs to its publisher, and ASCE 32 was not read | More typing | Proposed | ASCE 32 can be read |
| FRD-14, 2026-12-26 | A bolt placed by spacing alone reads "not checked" everywhere | Rejected: "ok" for a layout | Reviews with spacing only become incomplete | Proposed | - |
| FRD-15, 2026-12-26 | Use the anchor equations of the wood anchorage work unchanged, with the limits they lack beside them | Rejected: a second engine, or a changed copy | Its gaps need their own fix | Proposed | That file changes |
| FRD-16, 2026-12-26 | Anchor product values are typed from the report, with its number, last day and the day it was looked up | Rejected: a product catalog | The last day is compared with the day it was looked up, not today | Proposed | A catalog is added |
| FRD-17, 2026-12-26 | A hold-down is met only when every link is named and met | Rejected: skipping a link nobody stated | The footing link needs a stated strength | Proposed | The foundation check reads the uplift itself |
| FRD-18, 2026-12-26 | Factored and service loads are never turned into each other | Rejected: a fixed factor | Both may have to be typed | Proposed | - |
| FRD-19, 2026-12-26 | Bending of a plate across its grain is a detail to meet, never a strength | NDS 2018 gives no value | Uplift on a plate needs a stated detail or another path | Proposed | A standard gives one |
| FRD-20, 2026-12-26 | Anchors round a corner share the concrete at their true distance | Rejected: counting one wall's only, which overstates the concrete | Simplified, not an exact projected area | Proposed | A full group analysis is wanted |
| FRD-21, 2026-12-26 | Plate washers answer uplift from a wall's own shear, not wind uplift from the roof | SDPWS 2021 has 4.4.1 for that. Rejected: any uplift | The engineer says what lifts the plate | Proposed | - |

## Sources

IRC 2021 chapters 4 and 6, as published by the ICC; NDS 2018 3.8.2 and 3.10.4; SDPWS 2021 4.1.5.1.1, 4.3.6.4 and 4.4.1; ACI 318-19 17.2 to 17.7, 17.9 and parts of 17.10, from a reproduced copy and not the licensed one. Read 2026-12-26. **Not read:** ACI 318-19 17.8, 17.10.5.3 and 17.10.6.3 in full, ASCE 32, ACI 355.2 and ACI 355.4. No table is included.

## What was compared

Published numbers: the example of evaluation report ESR-4046, and one output of an anchor maker's design program. The rest is hand arithmetic written in the tests.

Engineering review status: none recorded.
