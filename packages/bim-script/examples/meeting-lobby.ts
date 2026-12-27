// SPDX-License-Identifier: Apache-2.0
/**
 * For a project review, press Meet in that project. For a regular gathering
 * without a project, run this once in a blank model you own. Share that model
 * with the people you want there and press the same Meet button.
 * Try it locally with `npm run example -- meeting-lobby`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "A walkable meeting lobby and its floor plan. Sharing stays with the model owner." },
  reads: { levels: true, kinds: ["wall", "slab", "room", "sheet"] },
  parameters: {},
  run(ctx) {
    const levels = ctx.model.levels();
    if (levels.length > 1 || ctx.model.ofKind("wall").length || ctx.model.ofKind("slab").length ||
        ctx.model.ofKind("room").length || ctx.model.ofKind("sheet").length) {
      ctx.report("Meeting lobby", "Start with a blank model. To meet in this building, press Meet.");
      return;
    }
    const level = levels[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const points = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
    building.floor(ctx, { level, points, thickness: mm(150) });
    const walls = building.walls(ctx, { level, points, closed: true, thickness: mm(150), height: mm(3200) });
    building.door(ctx, { wall: walls.element(1), along: mm(4500), width: mm(1100), mark: "101A" });
    for (const along of [1600, 4500, 7400]) {
      building.window(ctx, { wall: walls.element(3), along: mm(along), width: mm(2300), height: mm(1800) });
    }
    // Leave the center clear for people arriving together.
    const space = building.spaceInWalls(ctx, { level, inside: at(4500, 3500), number: "101", name: "Meeting lobby", use: "conference_meeting" });
    building.ceiling(ctx, { level, space, outline: [at(75, 75), at(8925, 75), at(8925, 6925), at(75, 6925)], height: mm(3000) });
    const plan = documents.planView(ctx, { level, name: "Meeting lobby", scale: 50 });
    const sheet = documents.sheet(ctx, { number: "A-101", name: "Meeting lobby" });
    documents.place(ctx, sheet, plan, { x: mm(300), y: mm(280) });
    ctx.report("Meeting lobby", { space, plan, sheet });
  },
});
