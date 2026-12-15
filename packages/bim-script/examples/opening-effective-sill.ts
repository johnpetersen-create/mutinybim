// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const p = (x: number) => ({ x: units.mm(250_000 + x), y: units.mm(260_000) });
    const wall = building.wall(ctx, { level, from: p(0), to: p(6000), height: units.mm(2700), thickness: units.mm(200) });
    const typeId = ctx.id("demo-inherited-sill");
    ctx.edit({
      type: "create_element_type", typeId, name: "Demo window: 1100 mm sill",
      forKinds: ["opening"], values: { "opening.sill_mm": 1100 },
    });
    const spec = { wall, width: units.mm(900) };
    building.window(ctx, { ...spec, id: "demo-sill-default", along: units.mm(1500), height: units.mm(1700) });
    building.window(ctx, { ...spec, id: "demo-sill-inherited", typeId, along: units.mm(3000), height: units.mm(1500) });
    // To see the refusal, change the inherited window height from 1500 to 1650 mm.
    // The script stops without offering any edits: 1100 + 1650 > 2700 mm.
    ctx.note({ publicNote: "Show how a default or inherited window sill changes wall fit." });
    ctx.label("Fit windows using their default or inherited sill");
  },
});
