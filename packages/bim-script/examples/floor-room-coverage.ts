// SPDX-License-Identifier: Apache-2.0
// Which part of a slab no room claims, and where rooms overlap, on slabs that are not boxes:
// an L-shaped slab with a stair opening, a slab with a diagonal edge and a sloped slab.
// Set showcase to true to read the saved Level 2 slab, its openings and the four Level 2 spaces on G-468 without editing.
import { building, defineScript, units } from "@permitzip/bim-script";

const ring = (points: readonly (readonly [number, number])[]) => points.map(([x, y]) => ({ x: units.mm(x), y: units.mm(y) }));
const rect = (x0: number, x1: number, y0: number, y1: number) => ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", label: "Read the Showcase Level 2 slab without edits", default: false } },
  run(ctx, { showcase }) {
    ctx.label("Check room coverage on slabs of any outline");
    if (showcase) {
      ctx.report("Level 2 slab, its openings and four spaces", building.floorRoomCoverage(ctx, "slab-l2-main", ["sp-201", "sp-202", "sp-203", "sp-204"]));
      return;
    }
    ctx.note({ publicNote: "Build three sample slabs and their rooms, then read each slab's room coverage." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const t = units.mm(200);
    // 64 m² L-shaped slab less a 2 m² stair opening. The notch room sits off the slab.
    const lSlab = building.floor(ctx, { level, thickness: t, points: ring([[0, 0], [10000, 0], [10000, 4000], [6000, 4000], [6000, 8000], [0, 8000]]),
      holes: [rect(1000, 3000, 5000, 6000)] });
    const office = building.room(ctx, { level, name: "Office", number: "101", outline: rect(0, 6000, 0, 8000) });
    const studio = building.room(ctx, { level, name: "Studio", number: "102", outline: rect(4000, 9000, 0, 4000) });
    const notch = building.room(ctx, { level, name: "Terrace", number: "103", outline: rect(7000, 9000, 5000, 7000) });
    ctx.report("L-shaped slab with a stair opening", building.floorRoomCoverage(ctx, lSlab, [office, studio, notch]));

    // 92 m² slab with one diagonal edge. The bay is cut by it; the corner room is a triangle.
    const diagonal = building.floor(ctx, { level, thickness: t, points: ring([[20000, 0], [30000, 0], [30000, 6000], [26000, 10000], [20000, 10000]]) });
    const corner = building.room(ctx, { level, name: "Corner", number: "104", outline: ring([[20000, 0], [30000, 0], [20000, 10000]]) });
    const bay = building.room(ctx, { level, name: "Bay", number: "105", outline: rect(24000, 30000, 4000, 10000) });
    ctx.report("Slab with a diagonal edge", building.floorRoomCoverage(ctx, diagonal, [corner, bay]));

    // 50 m² in plan, rising 3 in 4: every area is 1.25 times larger on the slab face.
    const ramp = building.floor(ctx, { level, thickness: t, points: rect(40000, 50000, 0, 5000), slope: { directionDeg: 0, pitch: 0.75 } });
    const landing = building.room(ctx, { level, name: "Ramp room", number: "106", outline: rect(40000, 46000, 0, 5000) });
    ctx.report("Sloped slab", building.floorRoomCoverage(ctx, ramp, [landing]));
  },
});
