// SPDX-License-Identifier: Apache-2.0
// The type on the plan follows the same assignment as the schedule.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type", "view", "drawing_item"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const pt = (x: number, y: number) => ({ x: units.ft(800 + x), y: units.ft(800 + y) });
    const wall = building.walls(ctx, { level, points: [pt(0, 0), pt(16, 0)], thickness: units.in(6), height: units.ft(9) });
    const door = building.door(ctx, { wall: wall.element(1), along: units.ft(8), width: units.in(36), mark: "EX-467" });
    building.setType(ctx, door, "architecture.type.door_single_flush_3070");
    const plan = documents.planView(ctx, { name: "Door type plan", level: "Level 1", scale: 48 });
    const tag = documents.tag(ctx, { view: plan, element: door, fields: ["mark", "type"], at: pt(8, 4), leader: true });
    const schedule = documents.schedule(ctx, { name: "Tagged doors", classes: ["arch.door"], columns: ["mark", "type"] });
    const row = documents.scheduleRows(ctx, schedule).rows.find(r => r.element === door);
    ctx.report("Door type", { door, tag, schedule, assigned: row?.cells.type });
    ctx.note({ publicNote: "Show the assigned door type on both the plan and schedule." });
    ctx.label("Tag and schedule a sample door");
  },
});
