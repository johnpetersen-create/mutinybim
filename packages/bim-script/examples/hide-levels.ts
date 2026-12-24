// SPDX-License-Identifier: Apache-2.0
/**
 * Hide a level in one elevation.
 *
 * Every section and elevation draws each level in its crop as a line with a
 * head. `documents.setView(ctx, view, { hideElements: [levelId] })` leaves a
 * level's line and head out of that view alone; the level stays in the model
 * and in every other view, and `hideElements: []` brings it back.
 *
 * Run it: `npm run example -- hide-levels`. On Showcase, sheet M-208
 * shows the same.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { ft, in: inch, mm } = units;
/** Far from anything else in the model. */
const at = (x: number, y: number) => ({ x: ft(-600 + x), y: ft(-300 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  notes: { publicNote: "Two elevations of one wall: every level in the first, the joist bearing level hidden in the second." },
  run(ctx) {
    const floor = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const bearing = building.level(ctx, { name: "Joist Bearing", elevation: ft(9), buildingStory: false });
    building.level(ctx, { name: "Top of Wall", elevation: ft(13), buildingStory: false });
    building.wall(ctx, { level: floor, from: at(0, 0), to: at(20, 0), height: ft(13), thickness: inch(8) });

    const look = {
      from: at(-2, -6), to: at(22, -6), direction: 1, depth: ft(12), scale: 48,
      crop: { from: { x: ft(0), y: ft(-1) }, to: { x: ft(34), y: ft(15) } },
    } as const;
    const all = documents.elevationView(ctx, { ...look, name: "Wall elevation, every level" });
    const fewer = documents.elevationView(ctx, { ...look, name: "Wall elevation, bearing level hidden" });
    documents.setView(ctx, fewer, { hideElements: [bearing] });

    const sheet = documents.sheet(ctx, { number: "A-952", name: "Levels in elevations" });
    documents.place(ctx, sheet, all, { x: mm(280), y: mm(300) });
    documents.place(ctx, sheet, fewer, { x: mm(600), y: mm(300) });
    ctx.report("Hidden in the second elevation", documents.viewSettings(ctx, fewer).hiddenElementIds);
    ctx.label("Hide a level in one elevation");
  },
});
