// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- room-trim
 * With --showcase and showcase set to true, measures office 219 instead (Showcase A-103).
 * Trim follows the inside wall faces. A door breaks the baseboard; an opening breaks the crown only if it reaches it.
 */
import { building, cost, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", default: false, label: "Measure office 219 in the Showcase" } },
  run(ctx, params) {
    let spaceIds = ["sp-219", "sp-219a", "sp-219b"];
    if (!params.showcase) {
      ctx.note({ publicNote: "Build a sample office to measure how doors, windows and openings change the trim lengths." });
      const level = building.level(ctx, { name: "Trim level", elevation: units.m(100) });
      const walls = building.walls(ctx, {
        level, height: units.mm(3000), thickness: units.mm(200), closed: true,
        points: [{ x: units.m(0), y: units.m(0) }, { x: units.m(6), y: units.m(0) }, { x: units.m(6), y: units.m(4) }, { x: units.m(0), y: units.m(4) }],
      });
      building.door(ctx, { wall: walls.element(1), along: units.m(2), width: units.mm(900), height: units.mm(2100) });
      building.window(ctx, { wall: walls.element(3), along: units.m(3), width: units.mm(1200), height: units.mm(1200), sill: units.mm(900) });
      building.opening(ctx, { wall: walls.element(1), along: units.m(4), width: units.mm(1000), height: units.mm(3000) });
      spaceIds = [building.spaceInWalls(ctx, { level, inside: { x: units.m(3), y: units.m(2) }, number: "101", name: "Office" })];
    }
    const takeoff = cost.roomTrim(ctx, {
      spaceIds,
      baseboardHeight: units.mm(100),
      crown: { top: units.mm(2700), height: units.mm(90) },
    });
    ctx.report("Room trim, mm", takeoff.rooms.map((r) => ({
      room: `${r.number} ${r.name}`,
      baseboard: r.baseboard && { gross: r.baseboard.grossMm, openings: r.baseboard.deductedMm, net: r.baseboard.netMm, issues: r.baseboard.issues },
      crown: r.crown && { gross: r.crown.grossMm, openings: r.crown.deductedMm, net: r.crown.netMm, issues: r.crown.issues },
      separationLines: r.virtualMm,
    })));
    ctx.report("Not measured", takeoff.notMeasured);
  },
});
