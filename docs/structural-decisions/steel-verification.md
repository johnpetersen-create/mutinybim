# Decisions: checking the cold-formed steel calculations

The choices behind [the steel verification](../review/cfs-verification/README.md). Every one is dated 2026-12-29 unless said, and the owner is the repository's owner. "Proposed" means the coding agent chose it and the owner has not approved it. None changes a 2015 strength. "Built" with "Proposed" means it is in the program and still the owner's to approve.

**Reopened:** CFS-P1-05. The closed-form buckling stress stays in the program as the owner approved, but the difference it was approved on turned out to be larger for columns braced at short lengths. A caution was added on 2026-12-29. It does not close the decision.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P1-03 | Proposed | The CUFSM benchmark is the curves stored in its repository | MATLAB and Octave weren't available | One section only | Either is available | #144 |
| CFS-P1-04 | Proposed | Use pyCUFSM for signature curves only | Its modal split failed a check against beam theory | How much of the short-column difference is distortional stays unknown | A fixed release | #144 |
| CFS-P1-05, with CFS-V1 | **Reopened.** Approved provisionally: keep the equations | Keep S100's closed forms for distortional and whole-member buckling | S100 permits them. Added, as the owner asked: a caution on the check. Rejected for now: stored finite strip values | Distortional: up to 9.1% high in nominal strength. Whole-member, in compression, as an upper estimate: 9CS2.5x059 is 81% high with braces 4 ft apart, 44% at 5 ft, 13.5% at 8 ft; 800S162-54 is 18% and 1000S200-97 13% at 5 ft. The program now says so on single studs [where the difference was found to pass 10%](../review/cfs-verification/README.md#findings), and on others where it doesn't. Bending, distortional buckling and paired studs get no caution | **Reached:** the trigger was 10% in strength. The owner decides whether to keep them with the caution or use stored values | #144, #268 |
| CFS-P1-06, with CFS-V2 | Approved provisionally | Keep square corners for Cw and the shear center | Published tables do the same. Rejected: true corners | Cw 4.5 to 8.0% high; matters where twisting governs | They are built: see CFS-SEC-02 | #144, #272 |
| CFS-P1-07 | Approved, done | Correct the reason given for the whole-member difference, and add lengths under 10 ft | The old reason was wrong for four of six sections in compression | The page only | - | #144 |
| CFS-P1-08 | Approved, done (CFS-P2-16) | Cover S240-20 and S400-20 before the Direct Strength Method | Projects under those editions got no strength checks. The alternative improves numbers the program already gives | Changes the order of planned work | Most projects use older codes | #147, #270 |
| CFS-P1-09 | Proposed | Copy nothing from the two projects with no license | No license is no permission | Their results aren't used | A license is added | - |
| CFS-P1-10 | Proposed | Extend the existing verification folder | Rejected: a benchmark package, for four programs | Python and .NET stay out of the program and its tests | It outgrows a folder | #144 |
| CFS-P1-12 | Replaced by [CFS-PERF-01 to -09](#speed-and-what-is-kept-between-reads), 2026-12-30 | Keep section and buckling results between reads | It was outside this work. [Measured counts](../review/cfs-verification/PERFORMANCE.md) were recorded | - | - | - |
| CFS-P1-14 | Proposed | Test against saved results from outside programs | Rejected: running them in CI | New inputs need the saved results made again | A program's method changes | #144 |
| CFS-P1-15 | Proposed | Use AISIS100.cs for buckling, web crippling and screw shear only | Its shear and pull-out follow Supplement 3; its pull-over factor differs from the standard's text | Those three have no outside number | It gains editions | #144 |
| CFS-P1-16 | Proposed | Leave S100-16 with S3-22 out | IBC 2024 references S2-20 | Newer tools will differ on shear and screws | A jurisdiction adopts it | #147 |
| CFS-P1-17 | Replaced by CFS-P4-08, 2026-12-30 | S240's limits on track flange, track yield, screw size and slip track end distance | They were written down and not enforced | A stated detail outside the range is now refused. One that isn't stated is named in the note | - | #144, #271 |
| CFS-P1-18 | Replaced by CFS-P2-16, 2026-12-29 | Keep refusing S400-20 | Rejected: letting 2015 results stand in. S400-20 asks for at least 13 to 18% more force on a strap wall's chords and hold-downs where the strap governs | [Worked out here](../review/cfs-verification/EDITIONS.md) | S400-20 is built | #147, #270 |

## Phase 2, step 1: editions tracked, no 2020 strength

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P2-01 | Approved, done | A result says its edition. A change of edition makes an acceptance stale, and a kept design is worked out again | A stand-in would show as checked. Rejected: adding 2015 to every fingerprint, which would make every acceptance stale for no change in the design | An acceptance under 2015 stands. Nothing from before editions were tracked is marked | A third edition is built | #147, #270 |
| CFS-P2-02 | Approved, done | Refuse S240 and S400 of different years, naming both | Each refers to the other's same edition | Stops seismic panels only. A wall without them needs no S400 record. One acceptance does go stale: a wall with a seismic panel accepted under S240-20 with S400-15, where no strength had been checked | A code adopts a mixed pair | #270 |
| CFS-P2-03 | Approved, done as an input | An S400-20 strap wall must state its finish's strength, or that there is none | Rejected: using the clause's least value, or its 1.8 cap, where nothing is said. Either hides what is on the wall | Refused on 2015, where nothing counts it. Panels in a model take it too, and are refused under 2020. A wall by itself uses it | - | #270 |
| CFS-P2-04 | Proposed, built | The same for sheathed walls of wood and steel sheet | S400-20 counts the finish there too | Gypsum and fiberboard don't ask | - | #270 |
| CFS-P2-05 | Approved, done | A strap's end connections hold the strap's own expected yield under S400-20, without the finish | The clause lists them with parts that hold the wall's expected strength, finish included. By the load path only the strap pulls on them, and S400-20's commentary on the same clauses speaks of the strap. S400-26 clarifies it the same way in its foreword and E3.3.3: supporting evidence, not the governing standard. [In full](../review/cfs-verification/S400-20-WALLS.md#the-straps-own-ends). Rejected: the finish's share on every connection, and reporting a strength between the two as not checked | A stated strength between the two readings passes with a caution that gives both numbers. At most 64% apart, 18% on a bare Grade 50 strap | AISI answers, or a published S400-20 example differs | #270 |
| CFS-P2-06 | Replaced by CFS-P2-17 and -18 | Build S400-20 only for sheathed walls its rule plainly fits | The rest have less strength than the number the factor divides by, or the text names no strength for them. [The list](../review/cfs-verification/S400-20-WALLS.md#sheathed-walls) | Reading the commentary and the Type II clauses in full settled steel sheet, and gave a safe reading for the rest | - | #270 |
| CFS-P2-07 | Caution approved, done. Limits proposed | Limits for the caution: braced within 12 web depths, web over 55 thicknesses deep | Fitted to 2,112 columns. Rejected: no limit on the web (more cautions, no large difference caught), and only the lengths compared by hand | It is on 492 columns that read less than 10% high. CFS-P1-05 stays open | More sections are compared, or P1-05 is decided | #268 |
| CFS-P2-08 | Replaced by CFS-DSM-01, 2026-12-29 | Defer the Direct Strength Method | After the edition work and the short-column decision | As CFS-P1-08 | - | #268 |
| CFS-P2-09 | Proposed | Work three S400-20 walls by hand before any code is written, and keep those numbers out of this repository until someone else has worked the same walls | Numbers seen first aren't independent. Rejected: committing them beside the code | They show a difference, not who is right | Both sets are in | #144, #270 |

## Phase 2, step 2: strap walls under S400-20

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P2-10 | Approved, done | Work out S400-20 for a seismic strap wall calculated by itself | Panels in a model also need S240-20 for the studs around them. Rejected: S240-20's strap wall for wind, and the end of a chord seated in track, whose rule changed | Under 2020 a chord's end had to be a connector until CFS-P2-21. A Ry over 1.6 is refused: the 1.8 limit would be under the strap with its least finish. The rest came with CFS-P2-16 | - | #147, #270 |
| CFS-P2-11 | Approved, done | Straps on one face bend the chord by the whole wall's vertical force, half the stud's depth off center | S400-20 asks for the eccentricity and names no force. Which face the finish is on isn't an input. [Why nothing exceeds it](../review/cfs-verification/S400-20-WALLS.md#straps-on-one-face). Rejected: the strap's force alone, which is low where the finish is on the same face | Up to 64% over the strap's own moment, and further over the real one where the finish is on the other face. The 2015 moment is the strap's own, unchanged | The finish's face becomes an input, or a published example names the force | #270 |
| CFS-P2-12 | Tracking approved, done. CFS-P2-13 replaces its row | Report a chord's moments as not checked where the wall leaning would grow them (S100 C1.2.1.1, B2), in both editions | The program grows them for the member's bow only. Rejected: leaving 2015 as complete, since the same effect is missing there, and assuming B2 is 1 | Every wall with straps on one face or a frame is now incomplete, S-631's panel too. No number, ratio or digest moved, and no acceptance went stale; an accepted one says it has an item open. CFS-P2-13 now closes it. [What changed, and what the row got wrong](../review/cfs-verification/SWAY.md): it said the ratio was higher even where the stated shear already has the lean, and 36 of 208 sampled walls passed with the same gap | The owner chooses how B2 is stated or worked out | #270 |
| CFS-P2-13 | Approved, built | Every seismic strap wall says how the building's lean gets into its shear: it is in there, a B2 with its source multiplies it once, or the building code lets it be left out (that last one no longer closes it, CFS-P2-20) | Everything the lean adds is proportional to the shear, so one factor there covers the strap, chord, hold-down and track. Rejected: multiplying the chord's moment alone, and working B2 out from a story the program doesn't have. [The rules](../review/cfs-verification/SWAY.md#what-a-wall-says) | A seismic strap wall that says nothing is incomplete, both faces included. No number moved. Wind walls keep the earlier rule under 2015. CFS-P2-19 covers them under 2020 | CFS-P2-19 is decided | #270 |
| CFS-P2-14 | Built to work under either answer. The reading is open | B2 doesn't raise a force already set by the strap or wall yielding | A strap that yields can't pull harder. AISI's 2020 commentary multiplies the moment and doesn't mention the limit | The chords' moments are tried both ways. Where the answers differ the wall stays open. [How](../review/cfs-verification/SWAY.md#at-yield) | A published example or AISI says which | #270 |
| CFS-P2-15 | Replaced by CFS-P2-19 | Sheathed walls don't say that the lean adds to their shear | The 2020 commentaries cover their chords and hold-downs separately from strap walls. The strap rule isn't applied to them. [Why](../review/cfs-verification/SWAY.md#sheathed-and-wind-walls) | A sheathed wall could pass on a first-order shear with nothing said | - | #270 |

## Phase 2, finished: S240-20 and S400-20 for all that 2015 covered

The owner approved the scope as one change on 2026-12-29. The readings inside it are the coding agent's and are marked proposed.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P2-16 | Approved, done | Work out both 2020 editions wherever 2015 was, alone and in a model by its Code of Record | A project under IBC 2021 or 2024 had no strengths. Rejected: any section, wall or method 2015 didn't have | A seismic panel moved from 2015 to 2020 stops until its finish and its lean are stated. Every accepted wall, floor or roof goes stale when its S240 record changes | A third edition is needed | #147, #270 |
| CFS-P2-17 | Proposed, built | On a sheathed wall the finish is divided by one face's strength after every reduction | S400-20 doesn't say which strength where the wall has less than its table, or two faces. This is the least candidate, so the largest force. [Why it holds](../review/cfs-verification/S400-20-WALLS.md#sheathed-walls). Rejected: the equation as printed, which counts less of the finish on those walls, and refusing them | The result prints both factors where they differ. At most 1.8 times nominal, as under 2015 | AISI clarifies, or a published example differs | #127, #270 |
| CFS-P2-18 | Proposed, built | Read E2.3.3's table number for steel sheet as the steel sheet table | The clause names the wood panels' table. Its commentary names the steel sheet's. No other reading gives a steel sheet wall a strength | None on a typed strength beyond which row the engineer reads | An erratum is found. None was | #127, #270 |
| CFS-P2-19 | Proposed, built | The building's lean: every wall has to say under 2020. Under 2015 a sheathed or two-face wind wall gets a line and keeps its status | The 2020 commentaries raise it for these walls' chords, hold-downs and anchors. The 2015 ones don't. [The two load paths](../review/cfs-verification/SWAY.md#sheathed-and-wind-walls). Rejected: a check under 2015, which would leave every such wall incomplete at once, and saying nothing | A 2015 one can still pass on a first-order shear, with the line in its result | The owner wants the 2015 walls held to it as well | #270 |
| CFS-P2-20 | Proposed, built. Changes CFS-P2-13 | A small stability coefficient doesn't close the lean check. It is recorded and the row stays open | The NEHRP commentary on ASCE 7 12.8.7 says that rule doesn't set aside a material standard's own. S100 has no small-effect exemption. [What was read](../review/cfs-verification/SWAY.md#the-building-codes-threshold). Rejected: passing with a caution, as first built, and dropping the input | A wall that relied on it is incomplete and says how large B2 is likely to be. ASCE 7-16's own page wasn't read | ASCE 7 or S100 is found to say otherwise | #270 |
| CFS-P2-21 | Approved 2026-12-29, done. The 2020 half is proposed, built | A stud's end in track, S240 B3.2.5.1. Under 2020 the track's leg counts up to 2-3/8 in for one stud away from openings. **Under both editions two studs take 1.90 (0.85 LRFD)**, and one stud away from openings keeps 1.70 (0.90) | Both editions give the lower factor to a single interior stud and 1.90 to every other arrangement in Table B3.2.5.1-1. S240-15's two errata don't touch it. Rejected: refusing where the leg isn't stated, since 1-1/4 in is always allowed | **A 2015 correction.** The program used 1.70 for two studs, so their end read 12% high in ASD and 6% in LRFD. Two 600S162-54 go from 1,938 to 1,734 lb. [What moves](../review/cfs-verification/EDITIONS.md#the-2015-correction-for-two-studs-in-track). An acceptance made before this stays current, because its inputs are the same. A wall now over its strength says so | A published example differs | #271 |
| CFS-P2-22 | Proposed | Leave out S240-20 B1.6 (slender webs) and B2.2.1 (15% more joist bending) | S100 still limits a plain web in bending to h/t of 200, so B1.6 alone would pass nothing. B2.2.1 is optional and rests on conditions the model doesn't record | Slender webs are refused. Joists read the same or lower than the standard allows | A user needs either | #270 |
| CFS-P2-23 | Proposed, built | A strap wall outside S400 needs its frame at exactly 2 to 1 under S240-20, and past it under S240-15 | The clause's words changed from past 2 to 2 or more. S400 keeps 1.9 | One wall shape changes: exactly 2 to 1 | - | #127 |
| CFS-P2-24 | Proposed, built | A check that cites an S240-15 clause nobody compared with S240-20 is left open under 2020 | Rejected: relabelling every clause, which would show an unread rule as checked | The compared clauses are a list in `cfs-edition.ts`. A new check has to be added to it | - | #270 |
| CFS-P2-25 | Unresolved. Follows CFS-P1-05 | What the short-column difference means for the chords of a braced wall | Chords are short between braces and carry the wall's overturning, which is where the closed form reads high: up to 81% on the worst section at 4 ft. The caution is on single studs only, and **a chord is usually a pair, so it gets none**. Rejected here: a caution fitted to pairs, or stored buckling values, which are later work | A chord braced at 5 ft or less and near its limit should be compared with a finite strip value. S400-20 raises a strap wall's chord force, and lowers a sheathed one's, against the same strength | CFS-P1-05 is decided, or pairs are compared | #144, #268 |
| CFS-P2-26 | Approved 2026-12-29, done | Two studs with their end in track say how they are put together (`pair`). Back to back beside an opening, they are also held to the track punching through, S240 B3.2.5.1(c), in both editions: the lesser of Eq. -1 and Eq. -3, over 2.10 or times 0.75 whichever governs | Both editions have the same item and the same table of limits. It covers curtain wall jambs back to back, screwed to both legs of track as thick as the studs with a 1-1/4 in leg. Anything else back to back beside an opening is refused. Two studs that don't say are not checked, unless S100 G5 is lower however they are put together. Two studs in thinner track are refused under 2015 too: no item covers them. Rejected: taking every pair as a jamb, which would lower results the clause doesn't reach, and assuming it isn't one | Two 600S162-54 in 65 ksi track go from 1,734 to 1,507 lb. **In 45 ksi track they go to 1,043, 40% lower.** Saved results of two studs in track that don't say `pair` turn from a number to not checked. [What moves](../review/cfs-verification/EDITIONS.md#two-studs-back-to-back-at-a-jamb) | A published example differs | #271 |
| CFS-P2-27 | Approved 2026-12-29, done | One stud's end takes the lower of two rules by the available strength of the method in use, ASD or LRFD, in both editions: S240 B3.2.5.1 against S100 G5 past 200 lb, and a slip track's leg against the stud's web, B3.2.5.2 | The program picked by ASD for both. The rules' ASD and LRFD factors aren't in the same proportion, so the lower one can differ. Rejected: taking the lower nominal strength, which is neither method's answer | **LRFD only, and only down.** In track, by up to 7.5%: 68 mil studs over 200 lb beside an opening, a model's king studs among them, and by 0.5% in 33 mil track away from one. In a slip track, by up to 3.6%, 43 and 54 mil studs. [What moves](../review/cfs-verification/EDITIONS.md#lrfd-ends-of-one-stud). An acceptance made before this stays current, because its inputs are the same. A wall now over its strength says so | A published example differs | #271 |
| CFS-P2-28 | Fixed upstream, [permitzip/mutinybim#4038](https://github.com/permitzip/mutinybim/pull/4038) | A member in tension picks between gross yielding and net rupture, S100 D2 and D3, in the method used | It used to pick by ASD for LRFD too | LRFD had read at most 0.2% high, only where net rupture is 1.198 to 1.2 times gross yield. ASD never changed. [matrix.csv](../review/cfs-verification/matrix.csv) holds a case in that range by both | - | #271 |

## The Direct Strength Method

The first plan had seven phases: 1 verification, 2 a general thin-wall section and product engine, 3 the Direct Strength Method and a buckling catalog, 4 complete member and connection checks, 5 framing optimization, 6 whole-building systems, 7 specialized uses. The owner asked for the Direct Strength Method next and called it phase 2. In the plan's own numbers it is phase 3, done before phase 2. [Phase 2](#sections-and-products) came after it.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-DSM-01 | Approved 2026-12-29, built | Add the method beside effective widths, for lipped C-sections in members, spans, walls and floors | The owner asked for it. Rejected: replacing effective widths, or taking the better of the two by itself | Off unless the input asks. 1,109 saved results didn't move. Changing the method makes an acceptance stale | - | #269 |
| CFS-DSM-02 | Built. Proposed | Read local buckling from a stored table, worked out offline by the finite strip program already here | Rejected: a solver in the program (heavy, and one more thing to verify), and the plate formulas (they ignore how web and flange hold each other) | 225 sections with the usual lip and bends, plain and with one hole size. A maker's own radius or lip needs its own stated run | A section people use is missing | #268 |
| CFS-DSM-03 | Built. Proposed | A stress is used only for the exact section and hole it names. Without one the check is open | Rejected: the nearest section, or falling back to effective widths without saying so | More open checks, no borrowed numbers. A stated stress over what clamped plates could take is refused as a wrong unit | - | #268 |
| CFS-DSM-04 | Built. Proposed | The table's value is the first low point of the finite strip curve | Rejected: the least within a fixed length, which misnamed real local points | In 21 sections in compression and 20 in bending it has some distortional buckling in it and reads low | A modal split can be trusted (CFS-P1-04) | #268 |
| CFS-DSM-05 | Built. Proposed | Distortional and whole-member buckling stay S100's closed forms. A stated distortional stress replaces the first | They are the same for both methods and follow the member's own length and stiffness. Rejected: strip values in one method and closed forms in the other | CFS-P1-05 applies here too: 357 of 2,112 closely braced columns read over 10% high, against 392 by effective widths | CFS-P1-05 is decided | #144, #268 |
| CFS-DSM-06 | Built. Proposed | With web holes, whole-member buckling uses averaged properties, as S100 E2.5 asks of this method | Local buckling is the lower of the plain section and the strip beside the hole. Rejected: Appendix 2's closed form for that strip, about half the finite strip's value | **Punched columns read a median 15% and at most 41% over effective widths.** The rule is the standard's. No test or published example was compared | A published punched example is found | #269 |
| CFS-DSM-07 | Built. Proposed | Leave tracks, paired studs, assembled headers, braced walls' chords and weak-axis bending on effective widths, and refuse twist with an axial load | Each needs its own buckling analysis or its own rule | A wall can hold both methods. Each check names its clause | Pairs or tracks are analyzed | #269 |
| CFS-DSM-08 | Built. Proposed | Don't count cold work or inelastic reserve | S100 A3.3.2 gives cold work to sections local buckling doesn't reduce. The reserve needs more from the section than the program holds | Reads low for stocky sections. The check says so when cold work was asked for | The owner wants either | #269 |
| CFS-DSM-09 | Built. Proposed | Extend the short-column caution to 20 flange widths where the flange is over 60 thicknesses wide | Eight such columns read 10 to 29% high untold. Only this method takes flanges that slender | No effective width result changes | More sections are compared | #268 |
| CFS-DSM-10 | Approved 2026-12-29 | Differences up to 0.2% between the program and a second one are acceptable | The owner's limit. The largest is 0.19%, on a net section beside a hole | It is for comparing programs. It doesn't loosen a strength check or any other test's limit | - | #268 |

## Sections and products

Phase 2 of the plan. It adds properties for any section bent from one sheet, and a comparison of what a maker prints with what its sizes give. One strength changed, by CFS-SEC-05.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-SEC-01 | Built. Proposed | One method for every shape: straight pieces at mid-thickness with bends as arcs, and warping summed along them | Two outside programs give the same answers. Rejected: a formula for each shape (more to verify), and a mesh in the program (heavy) | Properties are gross, for one thickness, with no holes. One closed cell at most. Under ten thicknesses of flat width it refuses | A branched shape is needed | #272 |
| CFS-SEC-02 | Built. Proposed. **For the owner** | The member checks keep square corners for Cw and the shear center. True-bend values stand beside them in `struct.cfs_section` | This answers CFS-P1-06, which was to be looked at again once these existed. Changing it changes every strength that twisting governs, which needs the owner's approval | No strength moved. For the sections in the trade list the checks' Cw is 0.9 to 13.6% over the true shape's | The owner wants true bends in the checks | #144, #272 |
| CFS-SEC-03 | Built. Proposed | A Z, hat, angle, strip or path has properties and an outline to draw, and no strength | S100 has further rules for each, and Z-purlins with laps are their own work. Rejected: running the C-section's checks on them | The result says no check takes it | #203 is done | #203, #272 |
| CFS-SEC-04 | Built. Proposed | Two sections toe to toe get no Cw, and J as two open sections. Back to back, the webs are joined along their middle | Flanges fastened at points don't make a tube. Webs fused over their height would warp about 10% more in the one case tried | Reads low where the parts are welded all along | A stated weld is taken | #272 |
| CFS-SEC-05 | Approved 2026-12-30, done | In `struct.cfs_built_up_column` the pair's Cw uses the shear center's distance to the line where the webs touch: m less half a thickness. It was m plus half a thickness | Found by comparing CFS-SEC-01 with it. The shear center is behind the web, on the other stud's side of that line. CUTWP, a solid model and finite strips agree, [worked out apart](../review/cfs-verification/README.md#two-studs-back-to-back). Rejected: true bends at the same time, which is CFS-SEC-02 | **Only down.** Compression falls by up to 9.9%, only where twist bracing is farther apart than weak-axis bracing. Strong-axis bending of the pair falls by up to 7.0% **however it is braced**, which this row first missed. ASD and LRFD fall alike. A pair counted as two studs doesn't move, nor do headers, walls, floors, roofs or strap walls. The calculation is now version 1.2.0. [What to check again](../review/cfs-verification/README.md#what-to-check-again) | - | #272, #144 |
| CFS-SEC-06 | Built. Proposed | A product can carry what its maker prints, with the source and the S100 edition it was worked to. Each figure is compared with what the product's sizes give | It catches a thickness or size read from the wrong row. Rejected: using printed figures in the checks, which would mix two methods in one member | None enters a check. An effective modulus is compared only for S100-16. A printed Cw or xo may match either round or square bends | - | #129 |
| CFS-SEC-07 | Built. Proposed | Agree within 3%; Iy, Cw and effective Sx 5%; weight 7%; J 9% | Two or three printed digits, different bends, zinc in a weight, and J goes with the cube of the thickness. These are this program's own judgment, not a standard's | One step in thickness is 19% or more, so it shows. A small lip difference may not | A real table trips one wrongly | #129 |
| CFS-SEC-08 | Built. Proposed | A difference leaves the wall, floor or roof open, even for a product marked verified. It can be accepted only with a reason | Both can't be right. Rejected: an error that stops framing, or a warning nobody has to answer | The record is part of what an acceptance covers, so a changed figure makes it stale. Guests get none of it | - | #129 |
| CFS-SEC-09 | Built. Proposed | Agreeing never marks a product verified | A record copied twice from one wrong page agrees with itself. Only a person who read the document or measured the steel can say so | Every shipped roll-former row stays unverified, and no maker's product ships | A maker permits redistribution | #129 |
| CFS-SEC-10 | Built. Proposed | `struct.cfs_select` takes a maker's product as a candidate, and a roll former that has to make it | Before this, a product's own sizes couldn't be compared. It ranks only what is listed | One the machine can't roll is rejected. One nobody can say of is kept, and says so | - | #129 |

## Speed, and what is kept between reads

What the verification left for later. The owner asked for it on 2026-12-30 as phase 4. In the plan's own numbers phase 4 is complete member and connection checks, which has not started. **No equation and no result changed.** [What was measured](../review/cfs-verification/PERFORMANCE.md).

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-PERF-01 | Asked for 2026-12-30, built. How is proposed | A set of framing keeps every question it put to the model, with the answer. After an edit it asks again, and is laid out again only if an answer differs | Most of what an edit cost was laying out sets it couldn't reach. Rejected: a list of element ids to watch, which misses an element that is added; and the kernel's own notes of what was read, which would make one new wall reach every roof | A question left out would leave a stale result. The layout can reach the model only by asking, so there is no other way in. Tests change and delete every element in turn and compare with a read from nothing | A layout reads something in another way | #267 |
| CFS-PERF-02 | Asked for, built | Section properties, effective sections, distortional stress and service stiffness are kept by the section with its steel stress, length, restraint and hole | Method, edition, loads and products are not inputs of these, so they can't be served to a check that has others. Verdicts are never kept by section. Rejected: a key that names the edition anyway, which would suggest these depend on it | Up to 512 answers a section and 1,000 sections, then they start over. A section made by hand, which could change, is worked out each time | One of these comes to depend on an edition | #267 |
| CFS-PERF-03 | Built. Proposed | A beam's whole check and its reactions are kept by every input, exactly as given | They are over half of a first read, and joists alike repeat them. Rejected: rounding the inputs in the key, as the check inside one floor has always done, since results would then depend on which floor was read first | Up to 2,000 of each. The key holds method, design method, steel, holes, braces and loads. Where every bay's loads differ it saves much less: see the varied bays | - | #267 |
| CFS-PERF-04 | Rejected | Solve a beam's five or six load cases together | Each case has its own points along the beam. Together they would share points, and the last digits would move | No number moved. A faster solver stays possible with a tolerance the owner sets | The owner accepts changes in the last digits | #267 |
| CFS-PERF-05 | Asked for, built | One layout in every unit system. A second one differs only in its words | A layout is in millimeters. Where a finding has a length in its words the layout runs again for the words alone, and its members are not used. Rejected: rewriting the layout to give its findings without units, since wood framing shares that code | A set with findings costs a second layout the first time it is read in other units, never a second design | Wood framing wants the same | #267 |
| CFS-PERF-06 | Built. Proposed | A design is kept by comparing what it was worked out from, not a short digest of it | The digest has 32 bits, so two layouts could share one. Nothing of the kind was seen | What an acceptance is tied to is the same digest as before, so no accepted wall, floor or roof changes state | - | #267 |
| CFS-PERF-07 | Built. Proposed | Reusing a set asks its questions through the reader that wants it | A guest's copy and the quantities note what a reader looks at. A kept answer handed over in silence would hide what it rests on | This is most of what an unrelated edit still costs, and it grows with the number of sets | It is found too slow | #267 |
| CFS-PERF-08 | Built. Proposed | Everything is in the steel framing's own folder. The kernel, wood, masonry and concrete are as they were | Rejected: a store in the kernel for every trade, before a second trade has asked | Wood framing still lays out every set after an edit | Wood or masonry wants it: `cfs-kept.ts` has no steel in its asking | #267 |
| CFS-PERF-09 | Built. Proposed | No time limit is tested, and no budget was raised or added | A shared machine's times vary by a third. The tests count what is worked out again, which doesn't vary | A slower layout wouldn't fail a test. The benchmark would show it | A steady machine is available | #267 |

## Member and connection checks

2026-12-30. Owner: the repository's owner. The owner asked for the work; how each
item was settled is proposed. [What there is and isn't](../review/cfs-verification/CAPABILITIES.md)
lists every check with its clause, factors and tests. The numbers were worked out a
second time by the same agent in `connections.py`; web crippling of pairs was also
run in AISIS100.cs.

**CFS-P4-02 is approved, by the owner, on 2026-12-30.** It lowers the strength of a
header where a cripple stud stands beside a jack. CFS-P4-11 is settled for those
headers as the owner asked. CFS-P4-03 is approved provisionally. The rest are proposed.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P4-01 | Built. Proposed | A brace counts from its stated strength, connection, anchorage and, for a column, stiffness. S100 C2.2.1 and C2.3, S240 B2.6, B3.4.1 and B4.5 give what each has to hold | A drawn strap had been enough to shorten an unbraced length. Rejected: closing every floor and roof that has no brace strengths, which would reopen every accepted one | `struct.cfs_bracing` leaves anything not stated open. A floor or roof lists the force its braces must hold as a finding, and checks it once `bracing.holds` is given. Pairs get no force from C2.2.1, which is for a single C off its shear center | The owner wants floors and roofs left open until it is stated | #144 |
| CFS-P4-02 | **Approved 2026-12-30, done. Changes results** | A bearing with a load on the other flange less than 1.5 webs from it is S100 G5's case of loads on both flanges. In a wall's header, that is a cripple stud beside a jack. The lower strength stays where the bearings and the loads meet that, and nowhere else | G5 defines the case by the clear distance between bearings on opposite flanges, with nothing about headers. S240's box header rule sends web crippling to S100 for a single web, and its own increase is for a load away from the ends. Rejected: keeping the one-flange case, which S100 doesn't allow at that distance, and moving the cripples, which is the engineer's | [Where it applies](#where-cfs-p4-02-applies), with its limits. The end of two 800S162-54 on one jack, by ASD: box 1,337 to 894 lb, back to back 3,279 to 894 lb where CFS-P4-03 lets it be worked out. In a survey of 300 made-up walls with box headers, 150 of 600 header rows go from ok to over, and 72 walls from open to over. How often a real wall would isn't known. S-631's went from 0.72 to 1.07 over its wider opening, so that sheet's headers are now 800S162-68, and so are two of the script examples', for the same reason | A test of headers beside a jack, or a reading by the committee | #144 |
| CFS-P4-03 | **Approved provisionally 2026-12-30, done. Changes results** | A back-to-back header with fastened flanges, pressed from both sides beside a jack, is checked as two single webs by S100 Table G5-2. Only where someone states what shows that each web takes half of the load and of the reaction, and that both flanges of both sections are fastened (`webShare`). Otherwise the web and its bending with crippling stay open | S100 Table G5-1 gives a pair in this case only for loose flanges. **Rejected: using that row for fastened ones**, which gave 1,682 lb. The reason once written here, that fastening never weakens a web, isn't so: in Table G5-2 the fastened end of a single 800S162-54 on 1-5/8 in holds 0.78 kip, and the loose one 0.86. Also rejected: taking half to each web unasked, since the model can't show it | [The example](#a-back-to-back-header-pressed-from-both-sides). Bending with crippling there is by H3(a), the single web's rule. A load 1.5 webs away or more is unchanged, by the pair's own rows. Hole over the jack: refused, S100 G6. **Provisional until there is independent evidence**: no test or published example of this header was found | A test, a published example, or S100 gives the case | #144 |
| CFS-P4-04 | Built. Proposed | Bearing stiffeners by S100 F5.1 and F5.2 and S240 B2.5.1. The best rule that covers it counts, never less than the bare web | Rejected: F5.3, which takes tests. H3's bending with web crippling is left off where a stiffener counts, since it is for a bare web | Outside a rule's range the stiffener isn't counted and the result says why | A stiffener outside the range is wanted | #144 |
| CFS-P4-05 | Built. Proposed | A load at one place on a span has its web checked under it, and with bending there | Only the supports were. How it bears is stated as `bearingIn`; left out, the check stays open. Rejected: assuming a width | A floor's girders get it for stated points. Loads a deck spreads aren't checked for it | - | #144 |
| CFS-P4-06 | Built. Proposed | Tension with bending both ways, S100 H1.1 | The clause covers it and both strengths were there | Was reported as unsupported | - | #144 |
| CFS-P4-07 | Built. Proposed | Light framing's screw spacing, S240 B1.5.1.3, only when asked for (`spacingRule`). A strap's own yielding and rupture beside its screws, S100 D2 and J6.2 | S100's 3 diameters stay the rule. Rejected: 80% on every close joint, which is not for connections outside light framing | The screw, the sheets and the strap are three answers. Block shear isn't covered | - | #148 |
| CFS-P4-08 | Built. Proposed. Replaces CFS-P1-17 | A stud end in track is refused outside the range S240's tables were tested in: track leg, track yield and screw size, and slip track's screws and end distance | The limits are the same in 2015 and 2020. What isn't stated is named in the note. Rejected: refusing what isn't stated, which would reopen every wall | A 2-1/2 in track leg passed under 2015 and doesn't now. No wall of the 300 in the survey changed for it. Items (d) and (e), a stud not screwed to both legs, are in | The owner wants unstated details left open | #144, #271 |
| CFS-P4-09 | Proposed | Leave out L-shaped headers, welds, bolts, shear stiffeners, F5.3 and sheathing on one face of a curtain wall | Each has its own test range, and nothing in the model draws one. They take a stated strength where one applies, and are refused elsewhere | Named in [the list](../review/cfs-verification/CAPABILITIES.md#missing-and-why) | Someone needs one | #127, #148 |
| CFS-P4-10 | Built. Proposed | What a connector stands on names the calculation this program has for that concrete, masonry or wood, and takes its ratio, combination and source | Rejected: running it unasked. Edge distances, reinforcement and grouping aren't in the framing | Open until given. A ratio over 1 fails the connector | An anchor in the model carries enough to run it | #148 |
| CFS-P4-11 | **Settled 2026-12-30 for CFS-P4-02, as the owner asked.** Otherwise unresolved | An accepted wall whose header reads lower by CFS-P4-02 goes out of date, and says why: `choice-corrected`. [Which walls, and how to find them](#accepted-walls-that-cfs-p4-02-reaches) | An acceptance is tied to the design's inputs, not to the program's version. For these headers the inputs now include the case they fall in, so no other acceptance moves. Rejected: marking every wall at each release, which would teach people to click through it | Accepting the wall again clears it. Checked with acceptances recorded by the version before this one: 12 of 12 affected walls went out of date, and 12 of 12 others didn't. Any other correction still leaves an acceptance "current": the drawing prints the new result beside it, and one that fails reads OVER STRENGTH | The owner chooses to tie acceptances to a calculation version | #144 |

### Where CFS-P4-02 applies

| Condition | What the program does |
| --- | --- |
| Distance | Clear, along the header, from the near edge of the closest cripple to the inside edge of the jacks. Less than 1.5 flat webs is both flanges. At 1.5 or more it is one flange, as before. For an 800S162-54 the flat web is 7.72 in, so the line is 11.58 in |
| Where they bear | The jacks from the header's end to the opening's edge, on the bottom flange. Each cripple on the top flange, as wide as the stud's flange. Both are read from the wall, so moving the opening works it out again. The spread of load through the track isn't counted, which leaves the distance as long as it can be |
| Direction | Load down through the cripples and up from the jacks. A header with no load along it isn't in this case, and nor is uplift, which pulls it off its jacks |
| Header | Two lipped C-sections, as a box, back to back or checked one by one, with flanges fastened above and below and no hole over the jack. For a box from 43 mil and 5-1/2 in deep, fastened is also the lower of the table's two answers. Where the flanges aren't fastened, a 33 mil box up to 6 in deep, or one 3-1/2 or 3-5/8 in deep, can hold up to 14% less than shown |
| Not told | `struct.cfs_header` and `struct.cfs_member` by themselves know no wall. With no `clearIn` they take the load as farther, and say so |
| Not looked at | A header with no cripples takes its load as even along it. Joists that land on the track right over such a header, near a jack, aren't put in this case. State them with `struct.cfs_header` and `clearIn` |

### A back-to-back header pressed from both sides

Two 800S162-54, 50 ksi, on one jack (1-5/8 in), with a cripple under 11.58 in clear of it:

| | ASD, lb | LRFD, lb |
| --- | --- | --- |
| One web by Table G5-2, end, both flanges, fastened: 0.7825 kip nominal | 0.7825 / 1.75 = 447 | 0.7825 x 0.85 = 665 |
| **Two of them, each taking half. What the program gives** | **894** | **1,330** |
| Rejected: Table G5-1's row for loose flanges, two webs | 1,682 | 2,523 |
| For comparison, the cripple 11.58 in or more away: Table G5-1, one flange | 3,279 | 4,919 |

What the program can't settle:

- How the load divides. It has to come from the detail: the jacks and the cripples centered
  on the two webs, and track that bears on both. The program records what is stated and
  its source, and doesn't check it.
- Whether two webs joined back to back hold more than two apart. 894 lb leaves out any
  help they give each other, so it may be low by a wide margin. That isn't known.
- The evidence that would settle it is somebody else's: a test of such a header, or a
  published example. The numbers here were worked out twice by the same agent, which
  checks the arithmetic and not the choice.

**In the Showcase (2026-12-30).** S-631's north and east walls have the same back-to-back
header, two 800S162-68, with a cripple 2 to 3 in clear of each jack. The north wall states
the split and its source: the end holds 1,555 lb by ASD and 2,313 lb by LRFD against 961 lb.
The east wall states nothing, and its header stays open with the reason printed. Any steel
wall's schedule now prints this for its assembled headers, or for the headers alone with
the block's option `part: headers`.

Tried through the local model server, each time read back from a fresh connection: the
north wall was accepted. Taking `webShare` out made the acceptance out of date and opened
the header, and so did a change to LRFD. Putting the same words back made it current again.
Stating the split on the east wall closed its header at 1,555 lb. A test adds that another
source alone makes the acceptance out of date. The inputs are synthetic, so this shows how
the program behaves and is no evidence for the strength.

### Accepted walls that CFS-P4-02 reaches

A steel wall is reached if it was accepted before 2026-12-30, has a load along a
header, and has a cripple less than 1.5 webs clear of a jack at that opening. Its
new number may still pass.

- The wall reads as accepted for something out of date, its sheet prints ACCEPTED
  BEFORE A CHECK WAS CORRECTED: CHECK IT AGAIN, and the finding names
  the openings. The model checks show it as a warning.
- Check those headers again with the new strength. A back-to-back one stays open until
  `webShare` is stated (CFS-P4-03). Change what fails, then accept the
  wall again. Nothing accepts it by itself.
- To list them in a model, run a script that reads `structural.steelWalls(ctx)` and
  keeps those with a `choice-corrected` finding.
- No wall in the Showcase or the seeds was accepted. The examples accept theirs as they
  run. Models kept elsewhere were not looked at: each says so when it is next opened
  in this version.
- A sheet already issued, a PDF or a saved copy does not change. Look at those
  separately.
- An acceptance recorded as "despite" something open goes out of date the same way.

## Lighter framing

2026-12-30. Owner: the repository's owner. The owner has approved every
item, and CFS-P5-11 as deferred work. Each row gives its date. [What it does, what was there before and
what was checked](../review/cfs-verification/FRAMING-OPTIONS.md). No strength equation
changed. The checks use AISI S100-16 (2020) w/S2-20 and S240 as each set records them.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P5-01 | **Approved 2026-12-30, done** | Every choice is laid out and checked by the engine that frames the set (`cfs-optimize.ts`) | Rejected: a faster, simpler check for the search, which could pass what the engine fails | A choice framed from the start gives the same weight, result and ratio. A comparison costs as much as framing the set that many times | It is too slow for a real set | #267 |
| CFS-P5-02 | **Approved 2026-12-30, done** | The least total steel weight, everything laid out counted. Pieces, cuts, sections, screws and waste are listed beside it | The owner's brief asks for weight and for no invented costs. Rejected: a combined score, whose weights nobody has stated | Approved as the first measure to rank by. The lightest can take more labor. The schedule shows its pieces | Reliable prices are available, with their source. Ranking by cost waits for them | - |
| CFS-P5-03 | **Approved 2026-12-30, done** | Weigh all, check from the lightest, stop 5% past the first that passes. 500 made and 60 checked unless stated | Weight costs little and checks cost most. Rejected: a solver, and leaving out choices by a rule of thumb | It is exact among what is listed, and says so when a limit cut it short. Checking everything found the same answers | Someone needs more than 2,000 combinations | #267 |
| CFS-P5-04 | **Approved 2026-12-30, done** | Feasible, failed, incomplete or unsupported. Only a feasible one is recommended or applied | Rejected: recommending one with open items and a warning | Framing with one item open gets no recommendation, however light the others are | The owner wants open ones ranked too | #144 |
| CFS-P5-05 | **Approved 2026-12-30, done. Changes results** | Loads that depend on the framing's geometry are worked out again for each choice, and the building's stay as stated. A connection's strength, a product's, bracing, a share of load or a calculation done elsewhere holds for another choice only where a claim names it, says for which choices and why (`carries.evidence`). Where nothing says so, the choice is incomplete | Each was stated for the steel and spacing there was. Rejected: assuming it carries; taking it as safe for heavier steel, which is still another section; one statement for everything, which let a hanger stated for one joist pass with any | One claim has to cover every part of the change it depends on. No capacity is reused in silence, and no load is dropped. A choice put on by a claim keeps the claim with the framing. Older searches with `strengths` or `separately` no longer read | Someone has a rule that shows a kind of evidence carries by itself | #144 |
| CFS-P5-06 | **Approved 2026-12-30, done. Changes results** | A generic section thinner than 54 mil (33 and 43 mil among them) in steel over 33 ksi stays incomplete until `carries.steel` confirms that section, its thickness included, in that grade, with a source. A verified product goes by its document, and an unverified one is asked about like a generic section | It is about what can be bought, not a limit in AISI's strength rules: those thicknesses are usually stocked at 33 ksi. Rejected: checking them at 50 ksi in silence, which picks steel nobody may sell; and one sentence for every section, which this had at first | A confirmation names one section, its yield and its tensile strength, and carries to no other. It covers tracks and headers too, and sections the framing already had. The checks themselves come out the same. Bridging isn't asked about, since only a stated strength is counted for it. The program doesn't check the source. `structural.steelWallOptions` reads such options as open | A supplier's stock is recorded in the project | #129 |
| CFS-P5-07 | **Approved 2026-12-30, done** | A load, stiffener or carrier strength given to a numbered member isn't moved to another spacing or direction | The number names another place once members move | Those choices are incomplete. Other sizes at the same spacing can still pass | Point loads are stated by position | - |
| CFS-P5-08 | **Approved 2026-12-30, done** | Putting one on is a separate step. It takes the comparison's id and basis, and is refused if anything it read has changed | Rejected: changing the model from the comparison | It is one edit, so one undo. An acceptance goes stale and is never renewed by it | - | - |
| CFS-P5-09 | **Approved 2026-12-30, done. Changes results** | `structural.steelWallOptions` works out the load on each stud again for each spacing, keeps the wall's uplift, header and other stated inputs, and leaves an option open where anything isn't shown to hold for it. `structural.optimizeSteelFraming` takes the evidence and chooses | It had used the old load at a new spacing, dropped uplift and header details, and read as fitting with items nobody had settled. Rejected: a second set of rules for the older list, which had drifted from the search's already. Both now run the same code | Options that read as fitting can read open or rejected, the wall as it is among them where it leaves something unsettled. It takes no claims. `cfs-wall-options.test.ts` keeps the old false fits beside the new answers. Nothing it returned was stored | - | #144 |
| CFS-P5-10 | **Approved 2026-12-30, done** | One set at a time. Reactions before and after are listed, and what is under them isn't checked | Rejected: calling it a lighter building. A lighter floor can load a wall otherwise | Approved as the scope for now. The preview says it | Phase 6, which takes up whole buildings | #267 |
| CFS-P5-11 | **Approved 2026-12-30: all five deferred.** Not built | (a) Ranking by cost. (b) Several sets chosen together. (c) The same stud sizes through a building. (d) Cutting to stock over a whole job. (e) Other bearing arrangements, with joists turned to suit | Each needs data or rules nobody has given: prices, which sets go together, where sizes have to match, a saw's cut, which walls may bear | Phase 6 evaluates (b) and (c). That isn't a decision to build them. (a), (d) and (e) are each scoped separately, outside it | (b) and (c): Phase 6 is planned. (a): reliable prices. (d) and (e): the owner scopes one | - |

## Framing chosen together

2026-12-30, proposed by the coding agent that built it. **All thirteen were approved by the owner on 2026-12-31**, some
with conditions, which are in the rows. Approval is the owner's choice of how the program works. It is not a check of the
numbers. Owner: the repository's owner.
[What it does, what was there before and what was checked](../review/cfs-verification/BUILDING-FRAMING.md).
No strength equation changed. CFS-P6-12 and -13 change what one check is made for. The checks use AISI S100-16 (2020) w/S2-20 and S240 as each set records them,
and the load combinations of ASCE 7-16 or -22 as each wall states.

| ID | Status | Decision | Why, and what was rejected | Consequence and limits | Reopen when | Issue |
| --- | --- | --- | --- | --- | --- | --- |
| CFS-P6-01 | **Approved 2026-12-31**, for the load paths and stated strengths described | A steel wall can take each member's load from the gravity path, where it lands (`cfs-takedown.ts`). It goes to the stud in line, or to the two either side as a lever along the track, which is checked for bending | Rejected: spreading a floor's or roof's load along the wall. Joists or rafters that miss the studs would read as fine | Many walls whose joists don't line up with studs will fail at the top track, which is what S240 B1.2.3 is about. Two pieces of track or a load beam aren't modeled | A distribution member is added over the studs | #144 |
| CFS-P6-02 | **Approved 2026-12-31.** Conditions of transfer it doesn't cover stay open | An upper wall's studs and jacks come down on the wall below where each stands, through the floor only against a stated strength (`takedown.throughFloor`) | Rejected: taking the rim or blocking to be enough | A stacked wall stays open until that is stated | Blocking and stiffeners in the floor's depth are designed here | #144 |
| CFS-P6-03 | **Approved 2026-12-31**, on condition that the self-weight counted is named, isn't counted twice, and that uplift has a justified least dead load. All three are done | [What dead load is and where it counts](#what-dead-load-is-and-where-it-counts). A wall's own weight is stated in psf on the wall. Floor and roof dead loads are taken to have their framing's weight in them. Against uplift, only the share of the dead load stated as surely there counts (`takedown.leastDead`) | Rejected: adding the framing's weight to a load that most engineers have already allowed for it in; taking the whole dead load to hold a wall down, since one stated high is safe for a stud pressed down and unsafe for one lifted; and a default share, which nobody has justified | With no share stated none counts, and a lifted wall stays open. A dead line load along a wall that states its own weight is an error until it is taken out or said to be something else (`notOwnWeight`). None of it follows the sizes chosen, so a lighter choice is checked for no less. The program can't tell whether a stated load does have the framing in it | The owner wants dead loads by layers | #144 |
| CFS-P6-04 | **Approved 2026-12-31**, for the loads listed | Combinations are ASCE 7-16's or -22's, as the wall states, by the wall's method. They take dead, floor live, roof live, snow, and wind down and up. Live load is also placed on some spans of a continuous member | The combinations are the ones wood framing already uses. Rejected: a default edition | **Not included: seismic, rain, flood, soil and ice.** Live load isn't reduced for area, and isn't placed on some rooms and not others beyond one continuous member. Every comparison and its schedule say so | A load case is added to the path | #144 |
| CFS-P6-05 | **Approved 2026-12-31** | Sets are chosen together by the least total steel weight, each checked by its own engine under what is over it (`cfs-building.ts`) | Follows CFS-P5-01 and -02. Rejected: a solver, and choosing each set alone and then checking | It is exact among what is listed, and held to every combination tried one by one. It finds nothing that isn't listed | The owner wants another objective | #144 |
| CFS-P6-06 | **Approved 2026-12-31**, with sizes the engineer defines | A group of walls the engineer names has to take the same size. What that adds is given in pounds | Rejected: a penalty in the weight for each other size, whose amount nobody has stated, and grouping walls unasked | Where no size passes in every wall, none is recommended. Kings, jacks and headers may still differ, and are counted apart | The owner states what another size costs | #144 |
| CFS-P6-07 | **Approved 2026-12-31** | A set whose loads are stated by hand, or a floor or roof stated for less than the path puts on it, leaves the whole open | Rejected: passing it with a warning. What is chosen over it would not reach its checks | Every steel wall on the way down has to take its loads from the path | - | #144 |
| CFS-P6-08 | **Approved 2026-12-31**, saying where it was cut short | 600 checks and 20,000 combinations unless stated. Past either, the result says it stopped | About 30 ms a check. Four stories took 191 | A result cut short is never called the lightest | Taller or more varied buildings are met | - |
| CFS-P6-09 | **Approved 2026-12-31** | Putting one on is a separate step, one edit over every set, refused if the path, a set, a support or the choices have changed | Follows CFS-P5-08 | Acceptances go stale and are never renewed. One undo takes it all back | - | #144 |
| CFS-P6-10 | **Approved 2026-12-31. Adds a warning** | A new model check, `struct.cfs_wall_path_loads`, finds a steel wall with loads stated by hand that are over 2% (and over 1 lb, or 1 plf on a header) less than a path brings it | A wall can still pass for what it was told after a floor is put over it. Loads are rounded when typed, which is all the 2% is for | **The 2% is when the warning speaks, and no strength tolerance.** No check allows a member any load over its strength, and nothing here changes one. A wall 1% short of its load isn't warned about, so a wall at a ratio of 1.00 for what is stated could be at 1.01 for the path's load. Taking the loads from the path removes that. The lesser of the two editions counts | It proves noisy on real models | - |
| CFS-P6-11 | **Approved 2026-12-31**, for the ties and the assumptions stated here | On a tied gable each rafter's load goes to its low wall, with a warning that the ties have to take the thrust | The roof's own checks give the tie's force. It is how wood roofs are carried already | A ridge beam's half goes to its posts | - | #144 |
| CFS-P6-12 | **Approved 2026-12-31, done. Changes results** | Where loads are stated by hand, what stands on the bottom track (`systems.anchors.bearingLb`) is checked for an opening's jacks as well as for the full-height studs. The heaviest is what counts, and the check names it | The jacks' own strength was already checked for that load, and they stand on the same track. Rejected: leaving it, which passes a bearing that a wide opening's jacks overload | [What it changes, and which acceptances](#what-cfs-p6-12-changes). A wall with no load stated over an opening has this left open. The strength is the engineer's stated one: nothing here works out a track, a slab or a plate | - | #144 |
| CFS-P6-13 | **Approved 2026-12-31, done. Changes results** | A full-height stud or a sill cripple with loads of its own (`design.members`) bears on the bottom track with what its own row is checked for: in place of its share of the wall where loads are by hand, and on top of it from a path | Found while doing CFS-P6-12. Rejected: adding it to the share by hand, which its own row doesn't do | [What it changes](#what-cfs-p6-13-changes). One that is lifted counts as nothing pressing down | - | #144 |

### What dead load is, and where it counts

| Weight | Where it is stated | Pressing down | Against uplift |
| --- | --- | --- | --- |
| Floor and roof: finishes, deck and their framing | The path's `floorLoads.dead` and `roofLoads.dead`, one psf each | All of it, once | `leastDead.fraction` of it, at the wall it bears on |
| A wall's own: studs, track, board | `takedown.ownWeight`, psf of its face less its openings | All of it, once, at that wall and everything under it | None at that wall, since it hangs below the tops of its own studs. At the walls under it, `leastDead.fraction` |
| Brick, a rim, a chimney | The path's `addedLoads`, each with its source | All of it | `leastDead.fraction` |
| The weight of the sizes a search chooses | Nowhere. The pounds reported are steel to buy, not load | Not added | Not added |

Two things are left to the engineer. One is whether a floor's or a roof's psf does include its framing. The other is
the share that is surely there: a dead load is usually rounded up, and what was allowed for a future finish or for
equipment isn't holding anything down yet. The 0.6 and 0.9 of ASCE 7 are applied on top of that share, not in place of it.
Dead load that lifts by itself, at the back end of a cantilever, is never reduced.

By hand, for 30 psf up and 12 psf dead on the 108 sq ft of roof over one wall, ASD: with all of the dead load
0.6 x 30 - 0.6 x 12 = 10.8 psf, 1,166 lb. With three quarters of it 12.6 psf, 1,361 lb. With none 18 psf, 1,944 lb.

### What CFS-P6-12 changes

A jack carries half of the load along its header, shared with the other jacks on its side. For the same load along the
whole wall, one 48 in window's jack against a stud at 16 in:

| Loads, plf | Stud, lb | Jack, lb | Bearing was checked for | Now |
| --- | --- | --- | --- | --- |
| 450 by ASD | 450 x 1.333 = 600 | 450 x 51.25 / 12 / 2 = 961 | 600 | 961 |
| 675 by LRFD | 900 | 1,441 | 900 | 1,441 |

In 80 made-up walls (openings of 36 to 120 in, one or two jacks a side, studs at 16 or 24 in, S240-15 and -20, ASD and
LRFD), the load this check is made for went up in 56 of them, the same 14 of 20 for each edition and method. The most was 3.85 times, at a
120 in opening with one jack a side. The ratio is the same for both editions, whose rule here is the same, and for both
methods where both loads are factored alike. No strength moved, and no other check. How many real walls go over isn't
known: it depends on the bearing strength stated for each.

| Where | Was | Now |
| --- | --- | --- |
| S-631, south wall, 4,000 lb stated | 629 lb, 0.16 | 961 lb, 0.24. Passes |
| Example `steel-stud-systems`, 4,000 lb stated | 600 lb, 0.15 | 961 lb, 0.24. Passes |
| S-631's other walls, S-661, the other examples | No bearing strength stated, or loads from a path | As they were |

**Accepted walls it reaches.** One accepted before 2026-12-31 that has its loads stated by hand and
`systems.anchors.bearingLb` stated, where an opening's jack presses harder than every full-height stud or has no load stated. It reads as
accepted for something out of date, its sheet prints ACCEPTED BEFORE A CHECK WAS CORRECTED: CHECK IT AGAIN, and a
`choice-corrected` finding names the openings. That includes walls whose bearing still passes, since its ratio is not the
one that was accepted. No other acceptance moves.

1. List them with a script that reads `structural.steelWalls(ctx)` and keeps those with a `choice-corrected` finding.
2. Compare the bearing under the jacks named with what the detail holds. Add jacks, a bearing plate or a better detail where it fails.
3. Accept the wall again. Nothing does that by itself, and a sheet already issued doesn't change.

The same finding covers CFS-P4-02, and says which of the two corrections an acceptance missed. No wall in the Showcase
was accepted. Models kept elsewhere were not looked at.

### What CFS-P6-13 changes

Only walls that state a load on a single stud, by hand or on a path, and `systems.anchors.bearingLb`. On the test wall,
4,000 lb stated, with 2,500 lb on one stud by ASD:

| | Before | Now |
| --- | --- | --- |
| Bearing checked for | 854 lb, a jack's, 0.21 | 2,500 lb, that stud's, 0.63 |

It can also go down: a stud stated for less than its share of the wall counts for less. No wall in the Showcase or
the examples states a load on one stud, so none of their results move.

An acceptance goes out of date the same way as for CFS-P6-12, and the finding names the members, only where the load the
check is made for changes. A stud's own 700 lb beside a jack's 854 lb changes nothing, and its acceptance stays current.
A path's walls are included here.

**Still by hand:** a pull or a side load stated on one stud isn't added to the anchors' tension or shear, and a load stated on
one stud goes no further down than its own wall. State it on the path (`addedLoads`) for the walls below to take it.

## What is left for someone other than the author

Issue #144 stays open. Nothing above has been compared with a number made by anyone else, except where [the results](../review/cfs-verification/README.md#results) say so. What would settle each, with the clause read, the inputs, the working and the reader's own number:

| Case | Decision |
| --- | --- |
| An S400-20 strap wall with a stated finish: strap end, chord, hold-down | CFS-P2-05, -11 |
| An S400-20 wood wall at 2 to 1 or less, and one past it | CFS-P2-04, -17 |
| A Type II wall's hold-down from its expected strength | CFS-P2-17 |
| A steel sheet wall: which table E2.3.3 means | CFS-P2-18 |
| A chord's force and moment with B2 where the wall yields | CFS-P2-14 |
| A stud end in track, one stud and two, and two back to back at a jamb, by ASD and by LRFD | CFS-P2-21, -26, -27 |
| A punched stud braced at 4 and 8 ft, by the Direct Strength Method, against a test or a published example | CFS-DSM-06 |
| A pair of chord studs braced at 4 to 5 ft, by finite strip | CFS-P2-25 |
| Two studs back to back: J, Cw and a column braced against twist only at its ends | CFS-SEC-05 |
| A product's printed table, from its maker's own document, against its sizes | CFS-SEC-07 |
| Which web crippling case a box header is beside a jack, and its number | CFS-P4-02 |
| A back-to-back header there, with fastened flanges: what it holds, and how its two webs share the load | CFS-P4-03 |
| The force on a joist's braces from an uneven load, and a braced column's stiffness | CFS-P4-01 |
| A girder's web with a thin and a thick stiffener, by ASD and by LRFD | CFS-P4-04 |
| A joist's clip angle at a rim track | CFS-P4-04 |
| A two-story steel building's loads on one stud, one jack and one header, by case and by the worst combination | CFS-P6-01, -02, -04 |
| A top track under joists that miss the studs | CFS-P6-01 |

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
