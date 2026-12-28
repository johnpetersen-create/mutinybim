/**
 * Cabinet runs from the boxes as placed. Three 600 mm bases make one 1,800 mm run. A 50 mm gap starts a new one,
 * the uppers are measured apart, and the return round the corner is reported as a corner, not added on.
 */
import { building, cost, defineScript, units } from "@permitzip/bim-script";

const mm = units.mm;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const base = (id: string, x: number, y: number, rotationDeg = 0) =>
      building.furniture(ctx, { id, category: "casework", level, at: { x: mm(x), y: mm(y) }, width: mm(600), depth: mm(600), height: mm(900), rotationDeg, label: "Base cabinet" });
    base("base-1", 300, 0);
    base("base-2", 900, 0);
    base("base-3", 1500, 0);
    base("base-4", 2150, 0); // 50 mm after base-3
    base("return-1", 0 - 300, 0, 90); // round the corner, against the side of base-1
    for (const [i, x] of [450, 1350].entries()) {
      building.furniture(ctx, { id: `upper-${i + 1}`, category: "casework", level, at: { x: mm(x), y: mm(150) }, width: mm(900), depth: mm(300), height: mm(750), baseOffset: mm(1400), label: "Upper cabinet" });
    }
    const turn = (30 * Math.PI) / 180;
    for (const i of [0, 1, 2]) base(`turned-${i + 1}`, 5000 + Math.cos(turn) * 600 * i, Math.sin(turn) * 600 * i, 30);

    ctx.report("Casework runs", cost.caseworkRuns(ctx));
  },
});
