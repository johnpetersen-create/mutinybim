# Decisions: shear and chords across a diaphragm

Where a wood diaphragm's shear and chord force are read. The code is in `packages/bim-pack-structural/src/lateral`. Issue: vibhanshu-mishra/mutinybim#174.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| DS-1, 2026-12-31 | Check shear over depth at every section, not only at the wall lines | A neck in the plan, two lines on one gridline or a heavy load from above can need more between the lines. A 20 ft neck in a 60 ft floor read 279 plf and needs 512 | Some floors that passed no longer do | Proposed | - |
| DS-2, 2026-12-31 | Keep the check at the lines too, and take the greater | At an inner line the nails into the collector carry the shear from both sides, though no one section does. Rejected: the section alone, which would lower inner lines | Plain rectangles keep their numbers | Proposed | Collector nailing gets its own check |
| DS-3, 2026-12-31 | A section through an opening stays with the opening's own check | Rejected: counting it in both, which would show one problem twice | The two checks together cover the whole floor | Proposed | - |
| DS-4, 2026-12-31 | In a rigid diaphragm, count the lines across the load in the chord force. Their force comes in evenly along the diaphragm | Without them the moment doesn't return to zero at the far edge. One open front read 10,000 lb at its free edge, and the answer is 2,500 lb at mid-depth. The even spread is what collectors already assume | Chord forces in rigid diaphragms go up or down | Proposed | Walls without a full-length collector are modelled |
| DS-5, 2026-12-31 | Accidental torsion is the story force moved off centre: a load that grows from one edge to the other | Rejected: a moment at one point, which puts a false step in the chord force | Shear and moment both close | Proposed | - |
| DS-6, 2027-01-01 | Keep `struct.diaphragm_shear` as the calculation for one rectangle on two lines, and hold this engine to it in a test | That calculation takes one even load on two supports, and says it leaves out openings, more lines and torsion. Rejected: calling it from the engine, which would leave two methods in one result as soon as a floor had a third line, a neck or a hole | The two can't drift apart: the test fails if reactions, shear or chord force differ | Proposed | It takes more than two lines, or a changing depth |

A rigid floor loaded along x also needs a check across y, and conversely. Both the wall reactions and the applied pressure act along that cut. For each side, integrate the pressure over the clipped floor area, including its eccentric part, about the centre of the cut. Any unbalanced axial force is shared by the two chords. In the 60 × 40 ft test with 20,000 lb at 2 ft eccentricity, considering only the wall reactions left a 40,000 lb-ft moment at a free edge and a fictitious 11,000 lb chord. Including the pressure gives zero for both. The tests cover both signs of eccentricity, both axes and an offset opening.

## What was compared

Each was worked by hand from statics first. All are in `lateral-sections.test.ts`.

| Case | Expected | Before | Now |
| --- | --- | --- | --- |
| 60 ft square floor, 20 ft deep from 5 to 20 ft, 30,000 lb | 10,250 lb / 20 ft = 512 plf | 279 plf | 512 plf |
| Rigid 30 x 50 ft floor, four equal lines, 20,000 lb from above at the middle | 10,000 lb / 30 ft = 333 plf | 167 plf | 333 plf |
| Two lines on one gridline, 12,000 lb over 40 ft | 150 plf | 75 plf | 150 plf |
| Rigid 60 x 40 ft roof, lines of unlike stiffness, 20,000 lb | wL²/8 over 60 ft = 1,667 lb chord | 1,163 lb | 1,667 lb |
| Open front, 20 ft wide and 40 ft out, 10,000 lb | 2,500 lb chord at 20 ft | 10,000 lb at the free edge | 2,500 lb |

A rectangle on two lines, with 0, 10 and 5, and 30 ft past them, gives the same reactions, shear and chord force as `struct.diaphragm_shear`.

These are checks of the arithmetic by the same author, not a second opinion. No published SDPWS example was compared.

Engineering review status: none recorded.
