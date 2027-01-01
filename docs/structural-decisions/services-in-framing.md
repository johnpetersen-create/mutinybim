# Decisions: services through wood framing

The choices behind how cuts for pipes, ducts and conduits are judged. The rules are in `packages/bim-pack-structural/src/framing-cuts`; the tests are `wood-framing-cuts`, `wood-service-contacts` and `linked-services-framing`. "Proposed" means the coding agent chose it and the owner has not approved it.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| SF-1, 2026-12-31 | A stud gets the 60% hole and 40% notch only in a wall stated as nonbearing and interior | R602.6 keeps the lower limits for exterior walls, bearing or not. Before, "nonbearing" alone passed a 60% hole in an exterior wall. Rejected: working out exterior from the rooms, which can be missing or wrong | Exterior is read from the wall's or its type's External value. Where neither says, the cut is a review that names what to state | Proposed | Rooms on both sides are a reliable source |
| SF-2, 2026-12-31 | A hole that isn't round is still held to 60% and 5/8 in | It can't pass a limit its own depth breaks. Before, any duct in a stud was a review, however deep | A duct through most of a stud is now an error | Proposed | - |
| SF-3, 2026-12-31 | A linked pipe is a pipe | Linked runs were all read as ducts, so none was ever asked for a shield plate (P2603.2.1). IfcPipeSegment decides. IfcFlowSegment covers pipes, ducts and conduits in IFC2X3, so it is named as not judged. Rejected: guessing from the size or the name | Linked pipes near an edge are reported | Proposed | The file's distribution system is read |
| SF-4, 2026-12-31 | A run in the pipe domain is a pipe however its size is written | A pipe drawn by its plain outside diameter was left out | More shield plate notices | Proposed | - |
| SF-5, 2026-12-31 | Roof members cite R802.7 | Same limits, but the clause a roof is under. No result changes | The clause printed changes | Proposed | - |

## Sources

IRC 2021 R602.6, R602.6.1, R502.8.1, R502.8.2, R802.7.1, R802.7.2 and P2603.2.1, read on codes.iccsafe.org on 2026-12-26 for the rules already here. **They were not read again for these changes.** Compare R602.6 items 1 and 2 with the adopted code.

## What was compared

Each limit has a hand-worked case either side of it in `wood-framing-cuts`. Nothing here checks a member's strength with the hole in it, and nothing sees a doubled stud, a tie or a shield plate.

Engineering review status: none recorded.
