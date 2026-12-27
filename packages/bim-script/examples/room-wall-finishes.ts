// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- room-wall-finishes
 * With --showcase and showcase set to true, measures office 219 on Showcase A-1106 instead.
 * One wall stands between a washroom and an office: tile on the washroom's side, paint on the office's.
 */
import { building, cost, defineScript, rendering, units } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", default: false, label: "Measure office 219 on Showcase A-1106" } },
  run(ctx, params) {
    let spaceIds = ["sp-219", "sp-219a", "sp-219b"];
    if (!params.showcase) {
      ctx.note({ publicNote: "Build two rooms that share a wall to measure the finish each one sees." });
      const at = (x: number, y: number) => ({ x: m(x), y: m(y) });
      const level = building.level(ctx, { name: "Finish level", elevation: m(100) });
      const paint = rendering.defineMaterial(ctx, { id: "project.eggshell_paint", name: "Interior paint, eggshell", category: "finish", color: "#efe9dc" });
      const tile = rendering.defineMaterial(ctx, { id: "project.wall_tile", name: "Ceramic wall tile", category: "finish", color: "#a9c4cc" });
      const size = { level, height: mm(3000), thickness: mm(200) };
      const shell = building.walls(ctx, { ...size, closed: true, points: [at(0, 0), at(7, 0), at(7, 4), at(0, 4)] });
      rendering.setMaterial(ctx, [1, 2, 3, 4].map((n) => shell.element(n)), paint);
      // Drawn south to north, so the washroom is on its left.
      const shared = building.wall(ctx, { ...size, from: at(3, 0), to: at(3, 4) });
      rendering.setFaceMaterials(ctx, shared, { exterior: tile, interior: paint, exteriorSide: "left" });
      building.door(ctx, { wall: shared, along: m(1), width: mm(900), height: mm(2100) });
      // The window crosses the end of the shared wall, so each room has part of it.
      building.window(ctx, { wall: shell.element(1), along: m(3.2), width: mm(1500), height: mm(1200), sill: mm(900) });
      const washroom = building.spaceInWalls(ctx, { level, inside: at(1, 2), number: "101", name: "Washroom" });
      const office = building.spaceInWalls(ctx, { level, inside: at(5, 2), number: "102", name: "Office" });
      building.ceiling(ctx, { level, outline: [at(0, 0), at(3, 0), at(3, 4), at(0, 4)], height: mm(2400), space: washroom });
      spaceIds = [washroom, office];
    }
    const takeoff = cost.roomWallFinishes(ctx, { spaceIds });
    for (const room of takeoff.rooms) {
      ctx.report(`${room.number} ${room.name}, m²`, {
        byMaterial: room.byMaterial,
        faces: room.faces.map((f) => ({
          wall: f.wallId, side: f.side, finish: f.material?.name ?? f.materialProblem, from: f.material?.source,
          heightMm: f.heightMm, heightFrom: f.heightSource, gross: f.grossM2, openings: f.openingsM2, net: f.netM2,
        })),
        notMeasured: room.notMeasured,
      });
    }
    if (takeoff.notRead.length > 0) ctx.report("Rooms not read", takeoff.notRead);
  },
});
