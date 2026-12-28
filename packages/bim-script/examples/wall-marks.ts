// SPDX-License-Identifier: Apache-2.0
/**
 * Name walls as they are drawn, then print the names.
 *
 * `label` on `building.wall`, `building.walls` and `building.curtainWall` is
 * the wall's mark (`values.mark`). Plan tags and schedules read it. Every wall
 * of one `building.walls` run gets the same mark.
 *
 * Run it on a new model: `npm run example -- wall-marks`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const size = { level, thickness: units.mm(200), height: units.m(3) };

    building.walls(ctx, { ...size, points: [at(0, 0), at(9, 0), at(9, 6)], label: "GW-1" });
    building.wall(ctx, { ...size, from: at(9, 6), to: at(0, 6), label: "GW-2" });
    building.curtainWall(ctx, { ...size, from: at(0, 6), to: at(0, 0), label: "CW-1" });

    const plan = documents.planView(ctx, { level, name: "Level 1 - Wall marks", scale: 50 });
    const tags = documents.autoTag(ctx, { view: plan, categories: ["wall"] });
    const schedule = documents.schedule(ctx, { name: "Wall schedule", classes: ["arch.wall"], columns: ["mark", "type", "length"] });

    const sheet = documents.sheet(ctx, { number: "A-111", name: "Wall marks" });
    documents.place(ctx, sheet, plan, { x: units.mm(250), y: units.mm(280) });
    documents.place(ctx, sheet, schedule, { x: units.mm(600), y: units.mm(280) });

    ctx.report("Walls tagged by mark", tags.tagged);
    ctx.label("Four walls, each tagged and scheduled by its own mark");
  },
});
