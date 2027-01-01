// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- pipe-label-off-line
 * Codes ("CW") print in their pipe's line. Where pipes run close together, move one off its line, above or below.
 * It moves on that plan only, and `documents.resetRunLabel` puts it back.
 */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { off: { type: "number", label: "Off the pipe, mm on paper", default: 5, min: 1, max: 30 } },
  run(ctx, { off }) {
    ctx.note({ publicNote: "Draw three close water pipes and move their codes off the lines on one of two plans." });
    const level = building.level(ctx, { name: "Pipe label study", elevation: ft(470), buildingStory: false });
    const p = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
    const pipe = (id: string, kind: string, y: number, length: number) =>
      routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: `label-${id}`, kind, name: `${id.toUpperCase()} (label study)` }, height: ft(9), points: [p(0, y), p(length, y)] }).segment(1);
    const cold = pipe("cw", "domestic_cold_water", 0, 12);
    const hot = pipe("hw", "domestic_hot_water", 0.33, 12);
    const back = pipe("hwr", "domestic_hot_water_return", 0.66, 2);

    const crop = { from: p(-2, -4), to: p(14, 5) };
    const plan = documents.planView(ctx, { level, name: "Labels moved off the pipes", scale: 48, discipline: "plumbing" });
    const usual = documents.planView(ctx, { level, name: "Labels as they print", scale: 48, discipline: "plumbing" });
    for (const view of [plan, usual]) documents.setCrop(ctx, view, crop);

    // Below the cold pipe and above the hot one. `code` slides one along its pipe as well.
    documents.moveRunLabel(ctx, { view: plan, run: cold, aside: mm(-off) });
    documents.moveRunLabel(ctx, { view: plan, run: hot, aside: mm(off), code: mm(8) });
    // Too short for a code in its line, so it prints none until one is put beside it.
    documents.moveRunLabel(ctx, { view: plan, run: back, aside: mm(off) });

    ctx.report("Moved labels", { moved: documents.runLabelMoves(ctx, { view: plan }), usual: documents.runLabelMoves(ctx, { view: usual }).length });
    ctx.label("Pipe codes beside their pipes");
  },
});
