# Decisions: residential foundation layout

The choices behind how strips, pads, stem walls and their junctions are laid out and checked. The rules are in `packages/bim-pack-structural/src/foundation-layout`; the tests are the `foundation-*`, `stem-wall-check` and `soil-plane` files in that package. "Proposed" means the coding agent chose it and the owner has not approved it.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| FND-1, 2026-12-26 | Only named walls and columns are carried (`foundation-plan.ts`) | The owner's brief says never infer bearing. Rejected: suggesting walls by length | More input | Proposed | - |
| FND-2, 2026-12-26 | The result is ordinary footings, not a live layout | They edit, tag and schedule like any other. Rejected: a layout that redraws itself | A moved wall gives a warning, not a moved footing | Proposed | Owners want footings to follow walls |
| FND-3, 2026-12-26 | One strip runs through and the others butt | Reuses the existing butt and counts concrete once. Rejected: merging into one outline | Some rings with two pads are refused | Proposed; superseded in part by FND-6 | Another shape is refused |
| FND-4, 2026-12-26 | Tops must match where strips meet | Rejected: averaging or picking one | Steps go in straight runs only | Superseded by FND-7 | - |
| FND-5, 2026-12-26 | Soil pressure is reported apart from the footing's concrete | It needs no bars. Rejected: one combined ratio | A plain strip shows its soil check and stays "not checked" | Proposed; plain concrete added | - |
| FND-6, 2026-12-26 | Strips are cut to each other at any angle, and pads may adjoin | FND-3's condition was met. Rejected: overlapping outlines, which count concrete twice | Some strips have shaped ends | Proposed | - |
| FND-7, 2026-12-26 | A higher strip steps down to a lower one on a leg and an infill | Rejected: averaging tops | The step is drawn and counted; its bars are the engineer's | Proposed; completed by FND-15 | Step reinforcement is wanted |
| FND-8, 2026-12-26 | Loads come from the gravity transfer; a missing wall weight stops the check | Rejected: taking it as zero | One more input | Proposed | - |
| FND-9, 2026-12-26 | A shared pad is stiff; a point load on a strip uses soil springs | Hand-checkable. Rejected: a plate model | Not for thin, long pads | Superseded by FND-16 | Flexible mats are wanted |
| FND-10, 2026-12-26 | A check keeps a fingerprint of its inputs | Rejected: rechecking silently | A changed footing reads out of date until checked again | Proposed; extended by FND-21 | - |
| FND-11, 2026-12-26 | Stem walls are checked as walls, in a list of their own (`stemChecks`) | Rejected: folding them into the strip's status, which changes what existing scripts read | Read both: a strip can be ok under a wall that is not. The model check reports either | Proposed | The owner wants one status |
| FND-12, 2026-12-26 | A soil value nobody stated is refused, and fill on the low side never helps | Rejected: default pressures | More inputs | Proposed | - |
| FND-13, 2026-12-26 | Earth pressure adds in full or resists in part; sliding and tipping use full dead load and the stated factor for earth alone | IBC 2021 1807.2.3. Rejected: 0.6 of dead load for earth alone | More load combinations. The 2016 text of ASCE 7 is used for both editions | Proposed | ASCE 7-22 is read and differs |
| FND-14, 2026-12-26 | Active pressure on a wall held at its top, and over 6 ft of fill in SDC D to F, are refused without what the code asks for | IBC 2021 1610.1 and 1803.5.12 | The report's pressures are stated | Proposed | - |
| FND-15, 2026-12-26 | Junction laps count from the crossing footing's face, and a step needs a concrete leg | Rejected: assuming bars. Completes FND-7 | A step in line with no leg fails | Proposed | A strut-and-tie check of the leg is wanted |
| FND-16, 2026-12-26 | A shared footing is rigid up to a lambda L of pi/4 at a quarter of its stiffness, and on soil springs past that | Hetenyi 1946; ACI 336.2R-88. Rejected: assuming it is rigid | A shared footing needs a subgrade modulus | Proposed | A plate analysis is wanted |
| FND-17, 2026-12-26 | A single pad that is not rigid has its pressure raised by the peak of a strip on springs | This work's own approximation. Rejected: ignoring it | Expected to be conservative; not proved for every shape | Proposed | A plate analysis is wanted |
| FND-18, 2026-12-26 | Pressure bent both ways, on any outline, comes from a plane that never pulls | Rejected: refusing a lifted corner | Some refused cases now have an answer | Proposed | - |
| FND-19, 2026-12-26 | A pad of any outline is checked at cut sections, and a short bar counts by the part that is developed | This work's own method. Rejected: a rectangle drawn round it | An inside corner stays open | Proposed | - |
| FND-20, 2026-12-26 | Settlement under uneven pressure is worked out only when asked for (`method: "elastic"`) | Rejected: averaging uneven pressure | An off-center pad needs that method | Proposed | - |
| FND-21, 2026-12-26 | A footing keeps its check's inputs, or a digest of them past 400 characters | The kernel limits these values. Rejected: a kernel change | A long input shows that it changed, not what it was | Proposed | The limit rises |
| FND-22, 2026-12-26 | Stored footing outlines with curved edges have their own check in the kernel, beside the shared one for plain corners | The shared check refuses a third number. Rejected: loosening it for every reader | Two checks, one limit on corners | Proposed | Every reader takes curved edges |

## Sources

ACI 318-19 chapters 6, 11, 13, 14, 16, 20, 22, 24 and 25, from a copy hosted by a university; ASCE 7-16 2.3.1, 2.4.1 and 11.8.3; IBC 2021 1610.1, 1803.5.12, 1807.2.2 and 1807.2.3; Hetenyi, *Beams on Elastic Foundation* (1946), section 17; ACI 336.2R-88. Read 2026-12-26. **Not read:** ASCE 7-22 on earth pressure. No table is included.

## What was compared

Published examples: a cantilever wall from an online engineering course (PDHonline C155), whose push and moment match and whose bearing pressures come within about 1 percent; and a concrete wall from StructurePoint, within about 1 percent. The rest is hand arithmetic and second methods written in the tests by the same agent.

Engineering review status: none recorded.
