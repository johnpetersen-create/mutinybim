# Decisions: checking the cold-formed steel calculations

The choices behind [the steel verification](../review/cfs-verification/README.md). Every one is dated 2026-12-29 unless said, and the owner is the repository's owner. "Proposed" means the coding agent chose it and the owner has not approved it. None changes a calculation.

**Reopened:** CFS-P1-05. The closed-form buckling stress stays in the program as the owner approved, but the difference it was approved on turned out to be larger for columns braced at short lengths.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P1-03 | Proposed | The CUFSM benchmark is the curves stored in its repository | MATLAB and Octave weren't available | One section only | Either is available | #144 |
| CFS-P1-04 | Proposed | Use pyCUFSM for signature curves only | Its modal split failed a check against beam theory | How much of the short-column difference is distortional stays unknown | A fixed release | #144 |
| CFS-P1-05, with CFS-V1 | **Reopened.** Approved provisionally: keep the equations | Keep S100's closed forms for distortional and whole-member buckling | S100 permits them. Rejected for now: a caution on the result; stored finite strip values | Distortional: up to 9.1% high in nominal strength. Whole-member, in compression, as an upper estimate: 9CS2.5x059 is 81% high with braces 4 ft apart, 44% at 5 ft, 13.5% at 8 ft; 800S162-54 is 18% and 1000S200-97 13% at 5 ft. The program says nothing about it | **Reached:** the trigger was 10% in strength. The owner decides whether to keep them, add a caution or use stored values | #144, #268 |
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

CFS-P1-01, 02, 11 and 13 were about how the work was run. They are closed.
