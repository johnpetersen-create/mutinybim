# Compare technical-room plan fit

Open synthetic Showcase sheet **Q-211, Technical Room Plan Fit**. A wide and a tight alcove, drawn as native review regions, share the same cabinet, orientation, named inlet and drawing basis. They are not added as occupied spaces. Each declares its way out through the same door: the wide one goes round a pump skid, the tight one has no room to and is blocked by it. The `technical-room-fit` worked script builds the same layout with two named native spaces.

Q-211 reads both alternatives again when it draws. The dashed outlines, declared paths, leaf sweeps, door and equipment widths, blockage and service results come from the current model. To check the link on a disposable copy, narrow D-Q211 from 1000 mm to 600 mm and reopen the sheet. The 700 mm cabinet now exceeds the door width and both paths show blocked.

Use the existing script kit. Declare the model kinds the script needs, including `part`, `space`, and the selected drawing records (`sheet`, `view`, or calibrated `drawing_underlay`).

`documents.technicalRoomFit(ctx, input)` takes one placed `equipmentId`, one common list of `drawingBasisIds`, explicitly selected `inletIds` and `clearanceIds`, and two distinct `{ name, regionId }` choices. Each region is a native space or explicitly outlined `firm:fit_review_region` zone on the equipment's level. Include `zone` in the script's reads for review zones. The report retains the shared model revision, source and type pins, orientation, inlet locations, plan footprint and native clearance envelopes.

The report says `inside_plan`, `crosses_plan`, or `unmeasurable` for each checked item. It detects a notch that crosses an envelope even when all corners lie in the region. The footprint is the existing conservative plan bounding envelope, not exact solid geometry. An open, unmeasured, multi-room or wrong-level region and an absent service envelope never count as a pass. Drawings identify the common basis, not an external-byte verification or automatic scale calibration.

## The way out

A variant may declare one way out: `removal: { doorId, path, hinge, swingsTo }`. `doorId` is a live door in a wall on the equipment's level. `path` is 2 to 64 plan points from inside the equipment's footprint to the door's face on the region's side. `hinge` says which jamb holds the hinges, toward the wall's `"start"` or `"end"`, and `swingsTo` says which side of the wall the leaf opens to, `"left"` or `"right"`, looking from the wall's start to its end. The path is declared, not found.

The variant's `removal` row says whether the path starts in the footprint, stays in the region and ends on the door's face; whether the door is at least as wide as the equipment's narrow side in plan; which parts come within half that width of the path, at any height (`blockedBy`); and what the declared leaf sweeps, a quarter circle as wide as the door (`swingSweeps`: the named clearances, and parts including the equipment). `status` is `blocked` if any of the first checks fails or a part stands in the aisle, and `not_checked` if something could not be measured. The sweep is reported, not judged.

A script that does not read every part (`reads.kinds` without `"part"`, or an area-only read) gets `not_checked` for the aisle and the parts the leaf sweeps, never a clear way out. Walls and columns in the aisle are not checked: the region's outline stands for the room's walls. Door height, turning space at corners, floor capacity and lifting points are not checked. The basis and its id do not change when a way out is declared.

Planned parts have no physical placement. The aisle and leaf checks ignore their placeholders. A placed part without a readable footprint, including a missing imported body, makes those checks incomplete until its geometry is available.

No values are inferred from a standard, and no fit is approved. Clear height, service routing and code approval remain outside this plan-only report.
