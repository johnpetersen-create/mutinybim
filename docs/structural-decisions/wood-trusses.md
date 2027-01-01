# Decisions: wood trusses

The choices behind `struct.wood_truss_analysis` that go past plain statics, and behind what `struct.wood_truss_fabrication` sends to the shop. The code is in `packages/bim-pack-structural/src/wood-engineering/truss-analysis.ts` and `truss-fabrication.ts`. Issues: vibhanshu-mishra/mutinybim#170 and vibhanshu-mishra/mutinybim#175.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| WT-1, 2026-12-31 | The force on a plate is the whole force it hands a member, across it as well as along it | Only the change along a chord was read, so the webs' push across a bottom chord showed as nothing and its plate was never asked for. Rejected: a second capacity for the force across, which plate makers don't all publish alike | A stated capacity has to be for the resultant. Forces at chords go up, and more plates have to be stated | Proposed | A maker's method that rates the two directions apart is licensed for use here |
| WT-2, 2026-12-31 | A load or reaction at a joint goes into the chord that runs through it. Where every member stops, it may go into any of them, and the larger force is taken | A heel hands the top chord's whole force to the bottom chord, more than that chord's own pull | Heel plates see more | Proposed | - |
| WT-3, 2026-12-31 | Load cases are combined with their signs, and only then read as a size | Two cases that push opposite ways were added | Lower sideways forces where cases oppose. Never lower than the largest combination | Proposed | - |
| WT-4, 2026-12-31 | Bracing the lumber's check counts on is listed. Its force needs a stated percent | A stated 41 in. unbraced length on an 80 in. web is a brace somebody has to build. Rejected: a default of 2 percent | A warning on each such member. It doesn't change the status, since the bracing is designed apart | Proposed | The truss bracing standard is licensed for use here |
| WT-5, 2026-12-31 | Sag is compared only with a stated limit, for the joints, with no slip or creep | The frame gives it. Bending between joints and slip add to it, which the result says | A truss that states no limit reads as before | Proposed | A stated slip or creep factor is asked for |
| WT-6, 2026-12-31 | The shop gets a bracing schedule and marks on the drawing, with the rows at equal spaces | The cuts went out without the bracing the lumber's check counts on. Rejected: refusing the export until a bracing force is stated, since the outside record already names the bracing design | Where the rows go is a layout. The limit is the greatest space, which the schedule gives | Proposed | The truss designer states where each row goes |
| WT-7, 2026-12-31 | A cut longer than the stated stock stops the export | A splice is part of the truss design. Rejected: splitting the piece here | The designer has to give the pieces and the splice | Proposed | Splices are designed here |
| WT-8, 2026-12-31 | The stock length is in the input digest where it is stated | It decides what may be cut. A handoff that states none keeps its digest | An outside record made before the stock was stated has to be matched again | Proposed | - |

## Sources

Statics. No plate standard, plate maker's value or bracing standard was read, and none is included.

## What was compared

| Behavior | Test | Compared with | Tolerance | Not covered |
| --- | --- | --- | --- | --- |
| Force across a chord | `wood-truss-analysis`, "a chord that runs through" | Balance of the joint, and the middle reaction of a beam on three supports | 1e-6, 13% | Chords spliced at a joint |
| Heel | Same, "at a heel" | 3,354 lb by hand | 2% | Heel blocks, overhangs |
| Signs | Same, "adds cases" | Each combination by hand | 1e-6 | - |
| Bracing rows and force | Same, "lists the bracing" | Length over spacing, 2% by hand | exact | What holds the bracing |
| Sag | Same, "compares the joints' sag" | Ratios only | 5% | A published deflection |
| Bracing marks | `wood-truss-fabrication`, "sends the bracing" | Half of each web's length by hand | 1e-5 in. | Members with joints between their ends |
| Stock | Same, "asks for a splice" | A 288 in. chord with 288 and 287 in. stock | exact | - |

The expected numbers are a second calculation by the same agent. That is an arithmetic cross-check, not an independent one. No published worked example was used.

Engineering review status: none recorded.
