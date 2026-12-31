// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  run(ctx) {
    // A-1162 already holds this wall in the Showcase. Read it in place, so a preview doesn't add a second one.
    if (ctx.model.find("showcase-low-wall")) {
      for (const id of ["showcase-low-from-level", "showcase-low-from-base"]) {
        ctx.report(`${id}, above the level (mm)`, building.openingSill(ctx, id, "level"));
        ctx.report(`${id}, above the wall's base (mm)`, building.openingSill(ctx, id));
      }
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const p = (x: number) => ({ x: units.mm(250_000 + x), y: units.mm(290_000) });
    // The wall starts 600 mm below its level, on a footing.
    const wall = building.wall(ctx, { level, from: p(0), to: p(6000), height: units.mm(3600), thickness: units.mm(200), base: { offset: units.mm(-600) } });
    const size = { wall, width: units.mm(900), height: units.mm(1200) };
    // 900 mm above the level: stored as 1500 mm above the wall's base.
    const fromLevel = building.window(ctx, { ...size, id: "demo-from-level", along: units.mm(1500), sill: units.mm(900), sillFrom: "level" });
    // Without `sillFrom`, a sill is above the wall's base: this one is 300 mm above the level.
    const fromBase = building.window(ctx, { ...size, id: "demo-from-base", along: units.mm(4500), sill: units.mm(900) });
    for (const id of [fromLevel, fromBase]) {
      ctx.report(`${id}, above the level (mm)`, building.openingSill(ctx, id, "level"));
      ctx.report(`${id}, above the wall's base (mm)`, building.openingSill(ctx, id));
    }
    // An existing window moves the same way: building.setOpeningSill(ctx, fromBase, units.mm(900), "level").
    ctx.note({ publicNote: "Show a window sill given above the level of a wall whose base is below it." });
    ctx.label("Set window sills above the level of a wall that starts below it");
  },
});
