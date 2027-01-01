# Decisions: wood connections

The choices behind the NDS connection calculations that go past reading a clause as written. The code is in `packages/bim-pack-structural/src/wood-connection/` and `wood-engineering/fastener-group.ts`. Issue: vibhanshu-mishra/mutinybim#173.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| WC-1, 2026-12-31 | In a fastener group a row runs with the load, not with the grain | Table 12.5.1B, Table 12.5.1D and 11.3.6 all set rows by the direction of load. Two bolts side by side under a load across the grain were read as one row at 4D, where they are two rows that need up to 5D between them | Some groups that passed are refused for their spacing. Stacked bolts now share the load by the group action factor | Proposed | - |
| WC-2, 2026-12-31 | A force at an angle is read both ways, and the lower value serves | The NDS gives rows for loads along and across the grain, and none between. Rejected: choosing the nearer one, which jumps at 45 degrees | Lower values for eccentric groups | Proposed | A published method for rows at an angle |
| WC-3, 2026-12-31 | The smallest geometry factor in the group goes on every fastener | 12.5.1.2 says so. The end distances were read one fastener at a time | Fasteners far from an end lose value too | Proposed | - |
| WC-4, 2026-12-31 | The 5 in. limit across the grain is measured from the first fastener to the last | It was the least gap times the number of rows, so uneven rows 10 in. apart passed. In `struct.wood_connection` a load straight across the grain now measures along its rows | Such layouts are refused | Proposed | A detail for shrinkage can be named (12.5.1.3) |
| WC-5, 2026-12-31 | Uneven spacing uses the least gap for its limit, and the largest for sharing the load | The group action factor falls as the spacing grows, so one number can't serve both | Slightly lower values in uneven rows | Proposed | - |
| WC-6, 2026-12-31 | A twist that nets to no load still shears the wood between the fasteners | One side of the group pushes up and the other down. The check read the net load only, so a pure twist never reached the wood | A twisted group needs the member's outline and Fv' | Proposed | - |
| WC-7, 2026-12-31 | Check stated dimensions against each other | The largest gap cannot be less than the smallest. For a rectangular layout along the load, project the minimum possible extent onto each member’s cross-grain axis. For a measured group, use each member’s actual points instead. | Inconsistent numbers no longer bypass the shrinkage check | Proposed | - |
| WC-8, 2026-12-31 | Include close staggered rows for group action | Apply 11.3.6.2 only to sharing. Keep actual row gaps for the edge and spacing checks and check the more demanding pairing with odd rows. | Close staggered rows can carry less | Proposed | - |
| WC-9, 2026-12-31 | Check the forces on both sides of a cut between bolts | With net load and twist, summing from one end alone changes the result when the axis reverses. | Use the larger shear | Proposed | - |

## Sources

NDS 2018 and 2024: 3.4.3.3, 11.3.6, 12.5.1.2, 12.5.1.3 and Tables 12.5.1A to 12.5.1D. Checked row alignment, staggered pairs, the common geometry factor and the 5 in. shrinkage threshold against Chapters 11 and 12 of the [AWC 2018 NDS](https://awc.org/resources/2018-nds/). Check the adopted edition and any project details permitting larger distances. Table 12.5.1F exceptions for glulam are not inferred from a combined sawn/glulam material label.

## What was compared

| Behavior | Test | Compared with | Tolerance | Not covered |
| --- | --- | --- | --- | --- |
| Rows across the grain | `wood-fastener-group`, "rows follow the load" | 5D, 3D and 4D by hand for a 1/2 in. bolt | 0.01 in | Special shrinkage details |
| Smallest geometry factor | Same | 3.5D of 7D = 0.5 by hand | 1e-6 | - |
| Largest gap in the group action factor | Same | The same row evenly spaced at that gap | 1e-6 | - |
| Twist alone | Same | Statics by hand, 400 lb between the bolts | 0.01 | Wood that turns with the group |

The group action tests in `wood-connection.test.ts` compare with AWC Table 11.3.6A. Additional tests compare staggered rows with equivalent straight rows, reverse the twist under a net force, and check the dimensions in each wood member’s axes.

Engineering review status: none recorded.

## Not checked yet

More than two shear planes, slip, and row and group tear-out for a group whose load is off its centre (`struct.wood_connected_member` takes a load along the grain).
