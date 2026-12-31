// SPDX-License-Identifier: Apache-2.0
/**
 * Rename and renumber rooms in place without deleting and redrawing them.
 *
 * Creates two rooms (101 Office and 102 Storage) with tags on a floor plan,
 * then swaps their numbers and renames room 101 to "Meeting room" in one step.
 * Both rooms keep their original IDs, outlines, and room tags; tags and
 * schedules read the new numbers and names immediately, and one undo brings
 * the original numbers and names back.
 *
 * Run locally with `npm run example -- edit-room`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["room", "view", "drawing_item"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const plan = documents.planView(ctx, { id: "view-edit-room-plan", level, name: "Level 1 Room Renumber Plan", scale: 96 });

    const officeId = building.room(ctx, {
      id: "rm-edit-101",
      level,
      number: "101",
      name: "Office",
      outline: [
        { x: ft(0), y: ft(0) },
        { x: ft(16), y: ft(0) },
        { x: ft(16), y: ft(12) },
        { x: ft(0), y: ft(12) },
      ],
    });
    const storageId = building.room(ctx, {
      id: "rm-edit-102",
      level,
      number: "102",
      name: "Storage",
      outline: [
        { x: ft(16), y: ft(0) },
        { x: ft(28), y: ft(0) },
        { x: ft(28), y: ft(12) },
        { x: ft(16), y: ft(12) },
      ],
    });

    const officeTag = documents.tag(ctx, { view: plan, element: officeId, at: { x: ft(8), y: ft(6) }, template: "name_number" });
    const storageTag = documents.tag(ctx, { view: plan, element: storageId, at: { x: ft(22), y: ft(6) }, template: "name_number" });

    // Swap room numbers and rename 101 Office -> 102 Meeting room in place (one atomic batch, one undo).
    building.editRoom(ctx, officeId, { number: "102", name: "Meeting room" });
    building.editRoom(ctx, storageId, { number: "101" });

    ctx.report("Updated rooms", [
      { id: officeId, tagId: officeTag, number: "102", name: "Meeting room" },
      { id: storageId, tagId: storageTag, number: "101", name: "Storage" },
    ]);
    ctx.label("Renumber and rename rooms in place");
  },
});
