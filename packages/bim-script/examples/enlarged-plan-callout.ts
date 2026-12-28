// SPDX-License-Identifier: Apache-2.0
/**
 * Keep the live detail and sheet numbers while hiding the enlarged view's
 * name beside the callout bubble. Omit showLabel to print the name as well.
 *
 * Run with npm run example -- enlarged-plan-callout.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { m, mm } = units;
// Clear of the building on the Showcase.
const at = (x: number, y: number) => ({ x: m(170 + x), y: m(170 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  notes: { publicNote: "Place a plan and a window detail on A-957 with a numbered callout." },
  run(ctx) {
    const level = building.level(ctx, { name: "Callout sample", elevation: m(0) });
    const wall = { level, height: m(3), thickness: mm(200) };
    building.wall(ctx, { ...wall, from: at(0, 0), to: at(0, 5) });
    const north = building.wall(ctx, { ...wall, from: at(0, 5), to: at(9, 5) });
    building.window(ctx, { wall: north, along: m(3), width: m(1.8), height: m(1.4), sill: m(0.9) });

    const overall = documents.planView(ctx, {
      name: "Overall plan", level, scale: 50, crop: { from: at(-2, -2), to: at(11, 9) },
    });
    const { viewId, calloutId } = documents.enlargedPlan(ctx, {
      parent: overall,
      name: "North window",
      from: at(1, 3),
      to: at(6, 6),
      head: at(-0.6, 7),
      scale: 20,
      showLabel: false,
    });
    const sheet = documents.sheet(ctx, { number: "A-957", name: "Window plan detail", titleBlock: "iso_a1_mutinybim" });
    documents.place(ctx, sheet, overall, { x: mm(180), y: mm(290) });
    documents.place(ctx, sheet, viewId, { x: mm(500), y: mm(290) });
    ctx.report("Callout", { sheet, overall, viewId, calloutId });
    ctx.render({ kind: "sheet", targetId: sheet, label: "Window plan detail", maxPx: 1800 });
    ctx.label("Window plan with a live detail reference");
  },
});
