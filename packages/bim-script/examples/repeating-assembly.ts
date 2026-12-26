// SPDX-License-Identifier: Apache-2.0
// npm run example -- repeating-assembly
import { building, cost, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["ceiling"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const at = (x: number, y: number) => ({ x: units.mm(250000 + x), y: units.mm(260000 + y) });
    const face = building.ceiling(ctx, {
      level, form: "soffit", height: units.mm(2700),
      outline: [at(0, 0), at(2000, 0), at(2000, 3000), at(0, 3000)],
    });
    const pattern = { across: "x", width: units.mm(60), stockLength: units.m(3), allowancePct: 10 } as const;
    const full = { ...pattern, convention: "full_modules" } as const;
    ctx.report("100 mm pitch", cost.repeatingAssembly(ctx, face, { ...full, pitch: units.mm(100) }));
    ctx.report("125 mm pitch", cost.repeatingAssembly(ctx, face, { ...full, pitch: units.mm(125) }));
    ctx.report("Missing pitch", cost.repeatingAssembly(ctx, face, full));
    ctx.report("Missing convention", cost.repeatingAssembly(ctx, face, { ...pattern, pitch: units.mm(100) }));
    ctx.label("Compare stock quantities for one synthetic slatted soffit");
    ctx.note({ publicNote: "One full-length stock piece per slat. The two pitches are alternatives for the same face." });
  },
});
