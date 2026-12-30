# Separate lighting supply evidence from drawn circuit paths

Draft for discussion. The examples below are proposed tests and have not been run.

A pendant can have a verified supply and a stale line on the ceiling plan. A second pendant can have a convincing line and no verifiable source. A reviewer needs to see both results for each device.

## Proposed behavior

Report the declared circuit, native supply and drawn path in separate fields. Include device, source and view IDs, revision, reason and the evidence available to the caller. Keep the review read-only.

- Reuse the directed supply evidence from #3571 and the equipment comparison in #3635 where supported. Preserve refusals and incomplete reads. A missing positive result alone cannot establish a disconnected load.
- Trace the selected view to a home run or explicit continuation. Distinguish a missing drawing from an unresolved endpoint. Preserve manual home runs (#3565) and declared control roles (#3665).
- Keep shared feeds, switch legs and travelers distinct. Resolve identity through explicit relationships. A room, label, crossing or nearby endpoint cannot establish supply.

## Proposed acceptance tests

| Synthetic setup | Expected result |
| --- | --- |
| Two loads share a feed. A third sits at a crossing with the same circuit label. | Return the supported paths for the first two. The crossing supplies no evidence for the third. |
| A switch in a corridor controls a room light through a three-way pair. An exit sign has no switch group. | Preserve the cross-room control relationship. Check the sign's supply independently of switching. |
| A continuation resolves on the drawing but the source is inaccessible. | Report a documented continuation and unverified supply. Reveal no inaccessible source details. |
| A load moves while its manual line stays behind. A second view remains correct. | Flag only the stale view. Preserve supply and manual geometry. Undo and reopen restore the expected result. |
| A drawing contains a cycle without a home run. A candidate list exceeds the helper limit. | Terminate the cycle with a reason. Report incomplete coverage explicitly and never certify a partial result. |

Compare editor and script results by device and view. Confirm the review leaves model and view state unchanged. Routing repairs and cross-branch linking are separate work.
