// SPDX-License-Identifier: Apache-2.0
// Furniture and casework in floor plans. A new plan for the architect draws the outline of every table and cabinet,
// with an upper cabinet dashed because it is above the cut plane. A plan for another trade draws none until asked:
// here the plumbing plan asks for casework only, and prints it halftone. Its furniture switch stays unset. The room is synthetic.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "component", "view", "sheet", "viewport"] },
  parameters: {},
  notes: { publicNote: "Draw a small room with a table, base cabinets and an upper cabinet, then print it on an architectural and a plumbing plan." },
  run(ctx) {
    const level = building.level(ctx, { name: "Furniture example", elevation: units.ft(0) });
    const p = (x: number, y: number) => ({ x: units.ft(800 + x), y: units.ft(800 + y) });
    const corners = [p(0, 0), p(16, 0), p(16, 12), p(0, 12)] as const;
    corners.forEach((from, i) => building.wall(ctx, { level, from, to: corners[(i + 1) % 4] ?? corners[0], thickness: units.in(5), height: units.ft(9) }));

    building.furniture(ctx, { level, at: p(5, 5), width: units.ft(5), depth: units.in(30), height: units.in(29), rotationDeg: 30, label: "Table" });
    building.furniture(ctx, { level, category: "casework", at: p(12, 10.8), width: units.ft(6), depth: units.in(24), height: units.in(36), label: "Base cabinets" });
    building.furniture(ctx, { level, category: "casework", at: p(12, 11.3), width: units.ft(6), depth: units.in(12), height: units.in(30), baseOffset: units.in(54), label: "Upper cabinets" });

    const crop = { from: p(-2, -2), to: p(18, 14) };
    const furniturePlan = documents.planView(ctx, { level, name: "Example furniture plan", discipline: "architecture", scale: 48, crop });
    const plumbingPlan = documents.planView(ctx, { level, name: "Example plumbing plan", discipline: "plumbing", scale: 48, crop });
    documents.componentFootprints(ctx, plumbingPlan, { casework: true });

    const sheet = documents.sheet(ctx, { number: "A-901", name: "Furniture and casework" });
    documents.place(ctx, sheet, furniturePlan, { x: units.mm(230), y: units.mm(250) });
    documents.place(ctx, sheet, plumbingPlan, { x: units.mm(480), y: units.mm(250) });
    ctx.label("Show furniture and casework in floor plans");
  },
});
