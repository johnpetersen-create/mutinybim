// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["component"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const p = (x: number, y: number) => ({ x: units.mm(250_000 + x), y: units.mm(260_000 + y) });
    // Furniture and casework keep their own height, from their base.
    const table = building.furniture(ctx, { level, at: p(1500, 2000), width: units.mm(1800), depth: units.mm(900), height: units.mm(740), label: "Table" });
    building.furniture(ctx, { level, category: "casework", at: p(4000, 300), width: units.mm(1200), depth: units.mm(600), height: units.mm(900), label: "Base cabinet" });
    // An upper cabinet: 700 mm tall, starting 1,400 mm above the floor.
    building.furniture(ctx, { level, category: "casework", at: p(4000, 175), width: units.mm(1200), depth: units.mm(350), height: units.mm(700), baseOffset: units.mm(1400), label: "Upper cabinet" });
    // No height: drawn at furniture's usual 760 mm, as before.
    building.furniture(ctx, { level, at: p(1500, 4500), width: units.mm(1500), depth: units.mm(750), label: "Desk" });
    // Raise the table to counter height; its base and plan box stay.
    building.setFurnitureHeight(ctx, table, units.mm(1050));
    ctx.note({ publicNote: "Place furniture and casework at their own heights, an upper cabinet above the floor, and raise a table to counter height." });
    ctx.label("Place furniture and casework at their own heights");
  },
});
