// SPDX-License-Identifier: Apache-2.0
/**
 * A storefront with its own mullion settings: exact positions, one face width and two transoms, with a single glazed
 * door on a 255 mm bottom rail, between 90 mm stiles. A second one keeps even bays, no wider than the spacing given, and no transom.
 *
 * Run it with `npm run example -- storefront-mullions`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // Clear of the Showcase's own storefronts (A-1111 and A-1112), so a preview there adds two more beside them.
    const at = (x: number, y: number) => ({ x: units.mm(265_000 + x), y: units.mm(300_000 + y) });
    const wall = { level, height: units.mm(3300), thickness: units.mm(127) };
    const front = building.curtainWall(ctx, {
      ...wall, from: at(0, 0), to: at(7200, 0),
      // From the wall's start. The ends and both sides of the door get a mullion without being listed.
      mullions: { positions: [900, 1800, 2700, 4950, 5800].map((x) => units.mm(x)), width: units.mm(50), transoms: [units.mm(2159), units.mm(2750)] },
    });
    // A door in a storefront has a glazed leaf in the mullions' finish. Give `glazedLeaf: false` for a solid one.
    // `bottomRail` is the rail under its glass. Left out, it is 120 mm.
    // `stile` is the uprights beside the glass, which the rail over it matches. Left out, they are 60 mm.
    const door = building.door(ctx, { wall: front, along: units.mm(3600), width: units.mm(1000), height: units.mm(2134), mark: "SF-2", hinge: "right", bottomRail: units.mm(255), stile: units.mm(90) });
    const even = building.curtainWall(ctx, { ...wall, from: at(0, 4000), to: at(7200, 4000) });
    building.setMullions(ctx, even, { spacing: units.mm(1500), transoms: [] });
    ctx.report("Storefronts", { front, door, even, bottomRail: building.bottomRail(ctx, door), stile: building.stile(ctx, door) });
    ctx.note({ publicNote: "Two storefronts: one with set-out mullions and a glazed door, one with even bays." });
    ctx.label("Storefronts with their own mullions");
  },
});
