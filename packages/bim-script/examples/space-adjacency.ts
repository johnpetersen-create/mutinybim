// SPDX-License-Identifier: Apache-2.0
/**
 * Check which rooms connect, against a made-up brief.
 *
 * By default it draws three sample rooms in a row on their own level: a door
 * in the wall between the first two, and only a window in the wall between
 * the second and third. It then checks two required links (one met, one
 * blocked by the wall with no door) and one prohibited link.
 *
 * With `showcase` on, it edits nothing and checks the Level 1 rooms on the
 * Showcase as sheet A-1165 does.
 *
 * Run: npm run example -- space-adjacency
 */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["space", "wall", "opening", "space_separator", "ceiling", "slab", "roof"] },
  parameters: { showcase: { type: "boolean", label: "Check the Showcase Level 1 rooms (A-1165) and edit nothing", default: false } },
  run(ctx, { showcase }) {
    if (showcase) {
      ctx.report("Level 1 adjacency (A-1165)", building.spaceAdjacency(ctx, [
        { a: "sp-103", b: "sp-104", relation: "required" },
        { a: "sp-101", b: "sp-102", relation: "required" },
        { a: "sp-104", b: "sp-105", relation: "preferred" },
        { a: "sp-101", b: "sp-103", relation: "prohibited" },
      ]));
      return;
    }
    ctx.note({ publicNote: "Draw three sample rooms on their own level to show which rooms connect." });
    const level = building.level(ctx, { name: "Adjacency sample", elevation: units.mm(0) });
    // Clear of anything else in the model.
    const p = (x: number, y: number) => ({ x: units.mm(900_000 + x), y: units.mm(900_000 + y) });
    const size = { level, height: units.mm(3000) };
    building.walls(ctx, { ...size, thickness: units.mm(200), closed: true, points: [p(0, 0), p(9000, 0), p(9000, 4000), p(0, 4000)] });
    const first = building.walls(ctx, { ...size, thickness: units.mm(100), points: [p(3000, 0), p(3000, 4000)] });
    const second = building.walls(ctx, { ...size, thickness: units.mm(100), points: [p(6000, 0), p(6000, 4000)] });
    const reception = building.spaceInWalls(ctx, { level, inside: p(1500, 2000), number: "S1", name: "Reception" });
    const office = building.spaceInWalls(ctx, { level, inside: p(4500, 2000), number: "S2", name: "Office" });
    const store = building.spaceInWalls(ctx, { level, inside: p(7500, 2000), number: "S3", name: "Store" });
    building.door(ctx, { wall: first.element(1), along: units.mm(2000), width: units.mm(900), height: units.mm(2100) });
    // A window is no way through: the office and the store share a wall but do not connect.
    building.window(ctx, { wall: second.element(1), along: units.mm(2000), width: units.mm(1200), height: units.mm(1000), sill: units.mm(1000) });
    ctx.label("Draw three sample rooms and check which ones connect");
    ctx.report("Sample adjacency", building.spaceAdjacency(ctx, [
      { a: reception, b: office, relation: "required" },
      { a: office, b: store, relation: "required" },
      { a: reception, b: store, relation: "prohibited" },
    ]));
  },
});
