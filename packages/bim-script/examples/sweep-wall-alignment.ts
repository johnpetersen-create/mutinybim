// SPDX-License-Identifier: Apache-2.0
import { building, checks, defineScript, units } from "@permitzip/bim-script";

// npm run example -- sweep-wall-alignment
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Create a wall and trim, then move the wall to demonstrate the alignment check." },
  run(ctx) {
    const { mm } = units;
    const level = building.level(ctx, { name: "Trim example level", elevation: mm(0) });
    const wall = building.wall(ctx, {
      level, from: { x: mm(380000), y: mm(280000) }, to: { x: mm(384000), y: mm(280000) },
      thickness: mm(200), height: mm(3000),
    });
    const trim = building.sweepAlongWall(ctx, wall, { side: "right", section: building.trimProfile("band") });
    const check = () => checks.clashes(ctx, { onlyRules: ["architecture.sweep_wall_alignment"], scope: "all", includeLinked: false })
      .filter(f => f.elementIds.includes(trim)).map(f => f.message);
    ctx.report("Before moving the wall", check());
    ctx.edit({ type: "move_elements", ids: [wall], delta: { x: 0, y: 500 } });
    ctx.report("After moving the wall", check());
    ctx.label("Find trim left behind when its wall moves");
  },
});
