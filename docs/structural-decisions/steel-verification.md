# Decisions: checking the cold-formed steel calculations

The choices behind [the steel verification](../review/cfs-verification/README.md). Every one is dated 2026-12-29 unless said, and the owner is the repository's owner. "Proposed" means the coding agent chose it and the owner has not approved it. None changes a strength.

**Reopened:** CFS-P1-05. The closed-form buckling stress stays in the program as the owner approved, but the difference it was approved on turned out to be larger for columns braced at short lengths. A caution was added on 2026-12-29. It does not close the decision.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P1-03 | Proposed | The CUFSM benchmark is the curves stored in its repository | MATLAB and Octave weren't available | One section only | Either is available | #144 |
| CFS-P1-04 | Proposed | Use pyCUFSM for signature curves only | Its modal split failed a check against beam theory | How much of the short-column difference is distortional stays unknown | A fixed release | #144 |
| CFS-P1-05, with CFS-V1 | **Reopened.** Approved provisionally: keep the equations | Keep S100's closed forms for distortional and whole-member buckling | S100 permits them. Added, as the owner asked: a caution on the check. Rejected for now: stored finite strip values | Distortional: up to 9.1% high in nominal strength. Whole-member, in compression, as an upper estimate: 9CS2.5x059 is 81% high with braces 4 ft apart, 44% at 5 ft, 13.5% at 8 ft; 800S162-54 is 18% and 1000S200-97 13% at 5 ft. The program now says so on single studs [where the difference was found to pass 10%](../review/cfs-verification/README.md#findings), and on others where it doesn't. Bending, distortional buckling and paired studs get no caution | **Reached:** the trigger was 10% in strength. The owner decides whether to keep them with the caution or use stored values | #144, #268 |
| CFS-P1-06, with CFS-V2 | Approved provisionally | Keep square corners for Cw and the shear center | Published tables do the same. Rejected: true corners | Cw 4.5 to 8.0% high; matters where twisting governs | General thin-wall properties are built | #144, #272 |
| CFS-P1-07 | Approved, done | Correct the reason given for the whole-member difference, and add lengths under 10 ft | The old reason was wrong for four of six sections in compression | The page only | - | #144 |
| CFS-P1-08 | Unresolved | Cover S240-20 and S400-20 before the Direct Strength Method | Projects under those editions get no strength checks now. The alternative improves numbers the program already gives | Changes the order of planned work | Most projects use older codes | #147, #270 |
| CFS-P1-09 | Proposed | Copy nothing from the two projects with no license | No license is no permission | Their results aren't used | A license is added | - |
| CFS-P1-10 | Proposed | Extend the existing verification folder | Rejected: a benchmark package, for four programs | Python and .NET stay out of the program and its tests | It outgrows a folder | #144 |
| CFS-P1-12 | Deferred | Keep section and buckling results between reads | Outside this work. [Measured counts](../review/cfs-verification/PERFORMANCE.md) are recorded | A first read stays as slow as measured | That work is approved | - |
| CFS-P1-14 | Proposed | Test against saved results from outside programs | Rejected: running them in CI | New inputs need the saved results made again | A program's method changes | #144 |
| CFS-P1-15 | Proposed | Use AISIS100.cs for buckling, web crippling and screw shear only | Its shear and pull-out follow Supplement 3; its pull-over factor differs from the standard's text | Those three have no outside number | It gains editions | #144 |
| CFS-P1-16 | Proposed | Leave S100-16 with S3-22 out | IBC 2024 references S2-20 | Newer tools will differ on shear and screws | A jurisdiction adopts it | #147 |
| CFS-P1-17 | Unresolved | S240-15's limits on track flange, track yield, screw size and slip track end distance are written down, not enforced | Rejected for now: refusing a detail that doesn't state them, which changes today's results | A detail outside the tested range can pass | The owner decides | #144, #271 |
| CFS-P1-18 | Proposed | Keep refusing S400-20 | Rejected: letting 2015 results stand in. S400-20 asks for at least 13 to 18% more force on a strap wall's chords and hold-downs where the strap governs | [Worked out here](../review/cfs-verification/EDITIONS.md) | S400-20 is built | #147, #270 |

## Phase 2, step 1: editions tracked, no 2020 strength

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P2-01 | Approved, done | A result says its edition. A change of edition makes an acceptance stale, and a kept design is worked out again | A stand-in would show as checked. Rejected: adding 2015 to every fingerprint, which would make every acceptance stale for no change in the design | An acceptance under 2015 stands. Nothing from before editions were tracked is marked | A third edition is built | #147, #270 |
| CFS-P2-02 | Approved, done | Refuse S240 and S400 of different years, naming both | Each refers to the other's same edition | Stops seismic panels only. A wall without them needs no S400 record. One acceptance does go stale: a wall with a seismic panel accepted under S240-20 with S400-15, where no strength had been checked | A code adopts a mixed pair | #270 |
| CFS-P2-03 | Approved, done as an input | An S400-20 strap wall must state its finish's strength, or that there is none | Rejected: using the clause's least value, or its 1.8 cap, where nothing is said. Either hides what is on the wall | Refused on 2015, where nothing counts it. Panels in a model take it too | - | #270 |
| CFS-P2-04 | Proposed | The same for sheathed walls of wood and steel sheet | S400-20 counts the finish there too | Gypsum and fiberboard don't ask | - | #270 |
| CFS-P2-05 | **Open** | The force on a strap's end connections under S400-20 | The clause lists them with parts that hold the wall's expected strength, finish included. By the load path they carry the strap's own force. [Part by part](../review/cfs-verification/S400-20-WALLS.md). Rejected: assuming the finish's share on every connection, or on none | Not built. The plan shows both and leaves a strength between them as not checked. The moment from a strap on one face is open the same way | An answer from AISI, a published example, or the owner's decision | #270 |
| CFS-P2-06 | Proposed | Build S400-20 only for sheathed walls its rule plainly fits | The rest have less strength than the number the factor divides by, or the text names no strength for them. [The list](../review/cfs-verification/S400-20-WALLS.md#sheathed-walls) | Walls over 2:1, unblocked, Type II, sheathed on both faces, or of steel sheet stay refused under 2020. Their 2015 results are unchanged | The text is clarified | #270 |
| CFS-P2-07 | Caution approved, done. Limits proposed | Limits for the caution: braced within 12 web depths, web over 55 thicknesses deep | Fitted to 2,112 columns. Rejected: no limit on the web (more cautions, no large difference caught), and only the lengths compared by hand | It is on 492 columns that read less than 10% high. CFS-P1-05 stays open | More sections are compared, or P1-05 is decided | #268 |
| CFS-P2-08 | Deferred by the owner | The Direct Strength Method | After the edition work and the short-column decision | As CFS-P1-08 | Both are done | #268 |
| CFS-P2-09 | Proposed | Work three S400-20 walls by hand before any code is written, and keep those numbers out of this repository until someone else has worked the same walls | Numbers seen first aren't independent. Rejected: committing them beside the code | They show a difference, not who is right | Both sets are in | #144, #270 |

## What each later step has to run

A step is not done until these pass on it. Steel walls, floors and roofs share the
framing record, openings, sheets, calculations and model checks with other trades.

| What | Why | Tests |
| --- | --- | --- |
| Saved 2015 results, before and after | No number, status, clause or digest may move | Compare walls, floors, roofs and calculations on both versions |
| Steel, wood, masonry, concrete and gravity loads | Shared records, bearing and load transfer | `packages/bim-pack-structural` |
| Kernel | Elements, records and wall layers | `packages/bim-kernel` |
| IFC | Framing as exported parts | `packages/bim-ifc` |
| Openings | Doors and windows cut studs and headers | the openings suites |
| Architecture, civil, mechanical, electrical, plumbing | Walls, sleeves and passages through studs | their packs |
| Sheets, calculations, model checks | S-631 and S-635 print these results | `bim-sheets`, `bim-calc`, `bim-lint` |
| Showcase | The steel sheets as built | the steel suites in `bim-first-party` |

CFS-P1-01, 02, 11 and 13 were about how the work was run. They are closed.
