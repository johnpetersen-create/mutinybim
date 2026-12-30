// SPDX-License-Identifier: Apache-2.0
/**
 * Check which rooms connect, directly or through one intermediate space (such as a corridor).
 *
 * By default it draws four sample rooms in a row on their own level (Reception, Corridor,
 * Office, Store): doors connect Reception -> Corridor -> Office, while only a window lies
 * between Office and Store. It checks direct links and a 1-hop `required_via_one` link
 * through the corridor.
 *
 * With `showcase` on, it edits nothing and checks the Level 1 rooms on the Showcase as
 * sheet A-1165 does, plus a 1-hop check from Reception (103) to Print / Plotter (105)
 * through Design Studio (104).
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
        { a: "sp-103", b: "sp-105", relation: "required_via_one" },
      ]));
      return;
    }
    ctx.note({ publicNote: "Draw four sample rooms on their own level to show direct and 1-hop corridor connections." });
    const level = building.level(ctx, { name: "Adjacency sample", elevation: units.mm(0) });
    // Clear of anything else in the model.
    const p = (x: number, y: number) => ({ x: units.mm(900_000 + x), y: units.mm(900_000 + y) });
    const size = { level, height: units.mm(3000) };
    building.walls(ctx, { ...size, thickness: units.mm(200), closed: true, points: [p(0, 0), p(12000, 0), p(12000, 4000), p(0, 4000)] });
    const first = building.walls(ctx, { ...size, thickness: units.mm(100), points: [p(3000, 0), p(3000, 4000)] });
    const second = building.walls(ctx, { ...size, thickness: units.mm(100), points: [p(6000, 0), p(6000, 4000)] });
    const third = building.walls(ctx, { ...size, thickness: units.mm(100), points: [p(9000, 0), p(9000, 4000)] });
    const reception = building.spaceInWalls(ctx, { level, inside: p(1500, 2000), number: "S1", name: "Reception" });
    const corridor = building.spaceInWalls(ctx, { level, inside: p(4500, 2000), number: "S2", name: "Corridor" });
    const office = building.spaceInWalls(ctx, { level, inside: p(7500, 2000), number: "S3", name: "Office" });
    const store = building.spaceInWalls(ctx, { level, inside: p(10500, 2000), number: "S4", name: "Store" });
    building.door(ctx, { wall: first.element(1), along: units.mm(2000), width: units.mm(900), height: units.mm(2100) });
    building.door(ctx, { wall: second.element(1), along: units.mm(2000), width: units.mm(900), height: units.mm(2100) });
    // A window is no way through: the office and the store share a wall but do not connect.
    building.window(ctx, { wall: third.element(1), along: units.mm(2000), width: units.mm(1200), height: units.mm(1000), sill: units.mm(1000) });
    ctx.label("Draw four sample rooms and check direct and corridor connections");
    ctx.report("Sample adjacency", building.spaceAdjacency(ctx, [
      { a: reception, b: corridor, relation: "required" },
      { a: reception, b: office, relation: "required_via_one" },
      { a: office, b: store, relation: "required" },
      { a: reception, b: store, relation: "prohibited_via_one" },
    ]));
  },
});
