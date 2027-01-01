# Decisions: where the bracing tables stop

What happens at the edge of IRC 2021 R602.10: a house the tables don't cover, and braced wall lines far apart in high seismic areas. The code is in `packages/bim-pack-structural/src/wall-bracing`. Issue: vibhanshu-mishra/mutinybim#209.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| BL-1, 2026-12-31 | Outside the tables is an error until every line names a lateral system. Then it is a note | The message told people to design the walls, and stayed an error once they had. Rejected: dropping the message, which would hide why nothing is braced by the tables | A designed house can be complete. Each lateral system's own open checks are still errors here | Proposed | - |
| BL-2, 2026-12-31 | A line designed somewhere the model can't see keeps the error | Nothing here can check it. Rejected: taking the note's word for it | Bring the design in as a lateral system to clear it | Proposed | Designs in other files can be read |
| BL-3, 2026-12-31 | More than three stories stays an error whatever is designed | That limit is the IRC's own scope, not the tables' | The house belongs under another code | Proposed | - |
| BL-4, 2026-12-31 | In SDC D0 to D2, two lines 25 to 35 ft apart need a room stated between them, 900 sq ft at most | The table allows the wider spacing only for that. It was taken as allowed everywhere. Rejected: measuring rooms, which a framing model often doesn't have | A house that passed can now have an error, until its room is stated or a line is added | Proposed | Rooms can be read from the model |

R602.10 and Table R602.10.1.3 are cited from memory of the published 2021 IRC and weren't compared with a licensed copy here. Compare the 25 ft, 35 ft and 900 sq ft limits with yours.

## What was compared

| Check | Where | Expected | Result |
| --- | --- | --- | --- |
| Lines 30 ft apart, SDC D1 | `wall-bracing`, "in SDC D1, lines 30 ft apart" | Refused with nothing stated, with 901 sq ft, a repeated pair, competing areas or the wrong pair of lines. Worked out with 720 or 900 sq ft | As expected |
| The same lines in SDC C, and lines 24 ft apart in D1 | Same | Nothing said | As expected |
| 150 mph wind | "outside the tables with every line designed" | A note with four lateral systems named, an error with three | As expected |

Engineering review status: none recorded.
