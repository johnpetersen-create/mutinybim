// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const rect = (x: number, y: number, w: number, h: number) =>
  [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)];

export default defineScript({
  kind: "layout",
  reads: { ids: ["L1", "sp-102", "sp-105"] },
  parameters: { stage_redraw: { type: "boolean", label: "Preview the selected redraw for approval", default: false } },
  run(ctx, values) {
    ctx.label("Review one bounded outline redraw on synthetic Showcase sheet G-907");
    const region = { min: point(14200, 6200), max: point(17200, 8600) };
    const keepSpaceIds = ["sp-102"];
    const blocked = building.redrawSpaceRegion(ctx, { levelId: "L1", region, keepSpaceIds,
      spaces: [{ spaceId: "sp-105", outline: rect(14500, 6300, 3400, 2000) }] });
    const proposal = building.redrawSpaceRegion(ctx, { levelId: "L1", region, keepSpaceIds, stage: values.stage_redraw,
      spaces: [{ spaceId: "sp-105", outline: rect(14500, 6300, 2400, 2000) }] });
    if (proposal.state === "staged") ctx.note({ publicNote: "Redraw only the synthetic Plotter space inside the reviewed preview rectangle." });
    ctx.report("Out-of-region proposal", blocked);
    ctx.report("Selected native redraw", proposal);
  },
});
