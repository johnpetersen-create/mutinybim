// SPDX-License-Identifier: Apache-2.0
/**
 * A storefront with a double door and a window in it. The wall places its own frame round them: a mullion at each
 * jamb, a bar at each head and raised sill, and even bays of 1200 mm or less between.
 *
 * Run it with `npm run example -- storefront-door`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // Clear of the Showcase's own storefront (A-1111), so a preview there adds a second one beside it.
    const at = (x: number) => ({ x: units.mm(250_000 + x), y: units.mm(300_000) });
    const storefront = building.curtainWall(ctx, { level, from: at(0), to: at(9000), height: units.mm(3300), thickness: units.mm(127) });
    // `along` is the middle of the opening. Move or resize either one and the frame follows.
    const door = building.door(ctx, { wall: storefront, along: units.mm(3300), width: units.mm(1830), height: units.mm(2134), mark: "SF-1", operation: "double" });
    const window = building.window(ctx, { wall: storefront, along: units.mm(6900), width: units.mm(1500), height: units.mm(1200), sill: units.mm(900) });
    ctx.report("Storefront", { storefront, door, window });
    ctx.note({ publicNote: "A storefront with a double door and a window framed into it." });
    ctx.label("Storefront with a door and a window");
  },
});
