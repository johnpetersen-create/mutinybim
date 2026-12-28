// SPDX-License-Identifier: Apache-2.0
/**
 * A canopy keeps shading its window in the energy model, whatever else stands
 * on the site.
 *
 * The epJSON export writes the parts of roofs, slabs and canopies that lie
 * past the rooms as `Shading:Building:Detailed`. The script draws a 40 x 20 ft
 * office with a window under a 6 ft canopy and reads its shade, then draws a
 * walled trash enclosure in the yard and reads it again. The shade is the
 * same. The enclosure walls bound no room, so the export leaves them out and
 * says so: `building.spaceBoundaries` lists them in `shadingOmissions` and
 * `thermal.compileEpJson` says so first in `warnings`.
 *
 * Run it: `npm run example -- canopy-shade-with-site-walls`.
 */
import { building, defineScript, thermal, units } from "@permitzip/bim-script";

const ft = units.ft;
// An isolated area, away from the building and other Showcase demos.
const at = (x: number, y: number) => ({ x: ft(3200 + x), y: ft(1400 + y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check that a canopy shades its window the same in the energy model before and after a trash enclosure is drawn on the site." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const outline = [at(0, 0), at(40, 0), at(40, 20), at(0, 20)];
    const walls = building.walls(ctx, { level, points: outline, closed: true, thickness: units.in(8), height: ft(12) });
    building.window(ctx, { wall: walls.element(1), along: ft(20), width: ft(16), height: ft(7) });
    building.spaceInWalls(ctx, { level, inside: at(20, 10), number: "301", name: "Office", use: "office_space" });
    building.roof(ctx, { level, points: outline, form: "flat", baseOffset: ft(12) });
    const canopy = building.roof(ctx, { level, points: [at(10, -6), at(30, -6), at(30, 0), at(10, 0)], form: "flat", baseOffset: ft(10) });

    const shade = () => {
      const bounds = building.spaceBoundaries(ctx);
      if (!("shadingSurfaces" in bounds)) throw new Error("Expected the whole building's boundaries, not one room's.");
      const overWindow = bounds.shadingSurfaces.filter((s) => s.sourceElementId === canopy);
      const compiled = thermal.compileEpJson(ctx, { includeEpJson: false });
      return {
        canopyFt2: Math.round(units.in_(units.of("area", overWindow.reduce((sum, s) => sum + s.grossAreaM2, 0), "m2"), "ft2")),
        surfacesInExport: compiled.summary.counts.shadings,
        wallsLeftOut: bounds.shadingOmissions.filter((o) => o.reason === "freestanding_wall").length,
        warned: compiled.warnings.some((w) => w.includes("Walls that bound no room")),
      };
    };
    const before = shade();
    building.walls(ctx, { level, points: [at(60, -30), at(72, -30), at(72, -20), at(60, -20)], closed: true, thickness: units.in(8), height: ft(6) });
    const after = shade();
    if (before.canopyFt2 === 0) throw new Error("The canopy should shade the window.");
    if (after.canopyFt2 !== before.canopyFt2 || after.surfacesInExport !== before.surfacesInExport) throw new Error("A trash enclosure changed the building's shade.");
    if (after.wallsLeftOut !== before.wallsLeftOut + 4) throw new Error("The four enclosure walls should be listed as left out.");
    if (!after.warned) throw new Error("The export should warn that walls are left out.");
    ctx.report("Canopy shade in the energy model", { beforeTheEnclosure: before, afterTheEnclosure: after });
    ctx.label("Check canopy shade with a trash enclosure on the site");
  },
});
