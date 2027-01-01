# Decisions: wood pieces and their issue

What a shop is given to cut, and what counts as a change to it. The code is in `packages/bim-pack-structural/src/wood-fabrication/`. Issue: vibhanshu-mishra/mutinybim#212.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| WP-1, 2026-12-31 | A hole or notch for a service is kept beside a mark, not in it | Rejected: a mark for each hole pattern. Every stud a pipe passes would get its own mark, and every pipe that moves would retire one | Pieces of one mark can have different holes, so each hole is listed with its member | Proposed | A shop drills the framing before it leaves |
| WP-2, 2026-12-31 | An issue keeps a digest of each mark's holes by framing set, member, reference edges and cut dimensions. Moving a hole onto a different stud changes the list even if both studs have the same mark | A pipe could move after an issue and nothing said so. Rejected: storing every hole, which wouldn't fit in the record | The list says that a mark's holes changed, not what they were | Proposed | The old positions are wanted too |
| WP-3, 2026-12-31 | An issue made before this says it kept no holes, and isn't called out of date for it | Rejected: calling every older issue out of date, or saying nothing | Issue it again to start tracking holes | Proposed | - |
| WP-4, 2026-12-31 | A hole is measured to its middle, from a named end and edge: the bottom, the low end, or a side of the plan with north up the page | "Along from its start" can't be found on a square joist. Rejected: distances from both ends | The end and edge are words to find the piece by where it goes, not a mark on the wood | Proposed | Pieces get a printed end mark |
| WP-5, 2026-12-31 | The size is the service's own | The clearance round a pipe or cable is the trade's to give. Rejected: a built-in allowance | Not a drill size | Proposed | Clearances are stated in the model |

## What was compared

`wood-pieces-model.test.ts` puts a pipe 40 in. above the floor through studs that start on a 1 1/2 in. plate and expects 38 1/2 in. from the bottom of each. It moves the pipe, takes it away, and turns it up through a plate at a known distance from the plate's end and side. No shop's cut list was compared.

Engineering review status: none recorded.
