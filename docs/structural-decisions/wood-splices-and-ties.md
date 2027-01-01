# Decisions: wood splices and collar ties

How `struct.wood_member_splice` and the uplift half of `struct.rafter_ties` read a joint. The code is in `packages/bim-pack-structural/src/wood-engineering/member-splice.ts` and `wood-roof/rafter-ties.ts`. Issue: vibhanshu-mishra/mutinybim#240.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| WS-1, 2026-12-31 | A splice is its own calculation, on forces the engineer states | A drawn lap says nothing of its fasteners. Rejected: a strength for any lap of a given length | A lap with no fasteners is incomplete | Proposed | The framing stores the fasteners at its joints |
| WS-2, 2026-12-31 | At a joint in one ply, the other plies carry the whole moment and shear, against a stated strength | The cut ply ends there. Rejected: counting its nails as if they made it whole | Joints far from low moment fail, as they should | Proposed | - |
| WS-3, 2026-12-31 | The fasteners on each side hand the cut ply 1/N of the shear and moment, as a load across the grain and a twist | Alike plies bend alike, so past the splice each carries its share. The shear's moment over the group's half length is taken as adding | The twist governs most groups. Slip lowers the share and isn't counted, which the result says | Proposed | A measured or published slip model is chosen |
| WS-4, 2026-12-31 | Each fastener goes through `struct.wood_fastener_group` | One place holds the rows, edges and angles to the grain | A change there changes splices too | Proposed | - |
| WS-5, 2026-12-31 | A collar tie's pull under uplift is worked at its own height | Moments about the tie at the plate give T = w a b / (2 h). The ridge's height was used for any collar tie, which is right only for a strap over the ridge. A tie 48 in. up a 72 in. rise pulled 480 lb and was read as 320 | `collar_every` with uplift now needs `collar_above_plate_in`. The framing gives it. A stated design without it is incomplete | Proposed | - |

## Sources

Statics, and the NDS clauses listed for [wood connections](wood-connections.md). `struct.wood_sloped_member` already took the collar tie at its own height, by a frame solution written apart from this one.

## What was compared

| Behavior | Test | Compared with | Tolerance | Not covered |
| --- | --- | --- | --- | --- |
| Lap in tension | `wood-member-splice`, "a lap in tension" | T / n by hand, and the same nails in `struct.wood_fastener_group` | exact | A lap's bending off its line |
| Jointed ply | Same, "a joint in one ply" | V/N, M/N and the worst nail by hand | 1e-6 | Slip, plies that aren't alike |
| Collar tie | `rafter-ties`, "F" | Moments about the plate, by hand | 1 lb | The rafter's bending at the collar tie |

The expected numbers are a second calculation by the same agent. That is an arithmetic cross-check, not an independent one. No published worked example was used.

Engineering review status: none recorded.
