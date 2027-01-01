# Decisions: concealed spaces and the space under a stair

The choices behind how IRC 2021 R302.7, R302.11, R302.12 and the chimney and fireplace clearances are read. The rules are in `packages/bim-pack-structural/src/fire-blocking`; the tests are `concealed-spaces.test.ts` and `under-stair-enclosure.test.ts` in that package, and `concealed-spaces-checks.test.ts` and `showcase-concealed-spaces-s623.test.ts`. "Proposed" means the coding agent chose it and the owner has not approved it.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| CS-1, 2026-12-26 | The engineer states spaces the model has no element for | Rejected: guessing a soffit or chase from walls, which would be wrong quietly | One nobody states is not reported | Proposed | The model gains chimney or soffit elements |
| CS-2, 2026-12-26 | A chimney never takes the set's fireblocking material | R1003.19 asks for noncombustible material. Rejected: a warning beside a lumber block | Its closure is stated separately | Proposed | - |
| CS-3, 2026-12-26 | Report framing inside a clearance; don't move it | The owner's rule: no trade's element is changed | The engineer reframes the opening | Proposed | - |
| CS-4, 2026-12-26 | A factory-built chimney has no clearance until its listing is stated | Its listing governs (R1005.1). Rejected: using the masonry distance | Nothing is checked until then, and it says so | Proposed | - |
| CS-5, 2026-12-26 | A rated shaft stays open until its assembly is named | A rating comes from a test, not from fireblocking | It can't be answered with "block" | Proposed; extended by CS-9 | - |
| CS-6, 2026-12-26 | Stringer blocks are listed, not drawn | The model has no stringers to place them against | They aren't saved as parts | Superseded by CS-7 | - |
| CS-7, 2026-12-26 | Place stringer blocks from the stair's shape and the stated stringers | Rejected: leaving them as a count | The cut list and the drawing agree | Proposed | Stairs gain stringers of their own |
| CS-8, 2026-12-26 | Under-stair lining is its own rule, apart from fireblocking | R302.7 and R302.11 ask for different things. Rejected: one status for both | A closet can pass one and fail the other | Proposed | - |
| CS-9, 2026-12-26 | A listing is compared with the drawing; its hours are quoted, never calculated | A rating comes from a test | Without a listing it stays open | Proposed | - |
| CS-10, 2026-12-26 | Name each gap in the enclosure over 1/2 in | The code gives no tolerance. Rejected: exact contact, which reports drawing rounding | A smaller gap is not named | Proposed | A project states another tolerance |
| CS-11, 2026-12-26 | Whether the space is closed in is its own place, apart from its lining | Rejected: one status for both | A lined closet can still be open | Proposed | - |
| CS-12, 2026-12-26 | Say that R302.7 asks nothing of doors, fasteners or joints | Rejected: inventing a requirement | "Not stated" is information, not a failure | Proposed | A local amendment asks |
| CS-13, 2026-12-26 | Compare fastening with a stated specification only | Table R702.3.5 belongs to its publisher. Rejected: copying it | With none stated, spacing is shown and not judged | Proposed | A license to include it |
| CS-14, 2026-12-26 | A listing's limit that nobody stated is a problem, never a match | Rejected: passing on silence | Listings saved before this are stated again | Proposed | - |
| CS-15, 2026-12-26 | A comparison keeps a digest of the listing it was made with | Rejected: trusting a listing edited afterwards | An edited listing reads as out of date | Proposed | - |
| CS-16, 2026-12-26 | The model's wall layers can contradict a stated lining, never pass one | Board is told by its category or name, which is no proof | A statement is still needed | Proposed | Materials gain a board type |
| CS-17, 2026-12-26 | A masonry fireplace is stated, with 4 in at its back and 2 in elsewhere | R1001.11. Rejected: treating it as a chimney | A factory-built one needs its listing. Other exceptions of R1001.11 are the engineer's | Proposed | The model gains fireplaces |
| CS-18, 2026-12-26 | Floors framed side by side are added up for draftstopping | Rejected: judging each alone, which hides a large space | The engineer says what divides them | Proposed | - |
| CS-19, 2026-12-26 | Every Showcase stair keeps its body on the stair in IFC, so the count of flights without one is 3 | Rejected: changing the exporter, importer and scorer for every model in this work | The raised test count needs the owner's agreement | Proposed | Stair flights gain bodies |
| CS-20, 2026-12-31 | A wall's or floor's rating is read as hours, as text or from its type | Architecture stores hours as a number, often on the type. Only text on the wall itself counted before, so a 1 hour wall could read as unrated and take a note. "0.5 HR" read as none. Rejected: taking a rating that doesn't read as a time for none | A service through such a wall now needs a listed firestop. A rating with no time in it stays open until it is restated | Proposed | - |
| CS-21, 2026-12-31 | A note on a service answers for sealing its openings, and nothing else | "Fire caulk at each plate" also cleared the same pipe inside a chimney's clearance, through a stair's lining and through a draftstop. Rejected: one note for everything | Those three are noted at their own place, as `service:<id>@<place>` | Proposed | - |
| CS-22, 2026-12-31 | A chase is closed at every ceiling it goes up through, not only at floors | R302.11 item 1 names ceiling and floor levels. A ceiling within 300 mm of a listed floor's underside is that floor's place | A chase into an attic is asked about at the top ceiling | Proposed | - |
| CS-23, 2026-12-31 | Floors side by side are added up even where one alone is over 1,000 sq ft | Extends CS-18. A large floor hid the space it shares with its neighbor. With every floor solid and its ceiling fixed to it, neither condition of R302.12 is met and nothing is asked | One more question for some houses | Proposed | - |
| CS-24, 2026-12-31 | A listing can cover a service at one wall or floor, as `<service>@<host>` | A pipe through a rated wall and a rated floor needs two listings, and only one could be stated. Rejected: a second list | The listing for that host is used before one for the service anywhere | Proposed | - |
| CS-25, 2027-01-01 | A linked file's pipe or duct is held to the same openings as our own, and is named `linked:<link>/<GlobalId>` in a note or a listing | R302.11 doesn't care which file draws the pipe. The link's own id is used, not its version's, so a note lasts when the file is issued again. Rejected: reading them without being asked, since the check's own setting for linked models decides | New findings where linked models are checked. A file issued again with the pipe moved keeps its note | Proposed | Notes carry the place they were made for |
| CS-26, 2027-01-01 | A linked body that isn't a straight run is read by the box round it, and the finding says so | Its shape isn't in the index. Rejected: leaving it out, which hides a riser | Some findings where only the box reaches the plate | Proposed | The index carries its shape |

## Sources

IRC 2021 R302.2, R302.4, R302.7, R302.11 to R302.13, R702.3.1 to R702.3.5.1, R1001.11, R1001.12, R1002.5, R1003.18, R1003.19, R1004.1 and R1005.1 to R1005.8, as published by the ICC, read 2026-12-26. **Not read:** R602.8, the ASTM and UL standards, and any real listing. The listings in the tests and the Showcase are synthetic and say so.

## What was compared

For CS-20 to CS-24 the clauses were not read again. Gap areas, lining areas, block lengths and clearances were compared with hand arithmetic written in the tests. Gap areas were also compared with a separate count of points, written by the same agent. No published worked example was found.

Engineering review status: none recorded.
