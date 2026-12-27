// SPDX-License-Identifier: Apache-2.0
// The area column inherits its total rule. A room name has no total.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["room", "view"] },
  parameters: {},
  run(ctx) {
    const name = "Area exercise";
    const level = building.level(ctx, { name, elevation: units.mm(30000) });
    const rooms = [0, 1].map(i => {
      const pt = (x: number, y: number) => ({ x: units.mm(200000 + i * 6000 + x), y: units.mm(200000 + y) });
      return building.room(ctx, { level, number: "EX-" + (i + 1), name: "Office",
        outline: [pt(0, 0), pt(5000, 0), pt(5000, 4000), pt(0, 4000)] });
    });
    const schedule = documents.schedule(ctx, { name: "Exercise areas", levels: [name],
      classes: ["arch.room"], columns: ["number", "name", "area"], totals: true });
    const area = documents.scheduleFields(ctx, "arch.room")[0]?.fields.find(f => f.path === "area");
    ctx.report("Room areas", { schedule, rooms, rule: area?.totals, totals: documents.scheduleRows(ctx, schedule).totals });
    ctx.note({ publicNote: "Check the total area of two synthetic offices on their own level." });
    ctx.label("Schedule the two exercise rooms");
  },
});
