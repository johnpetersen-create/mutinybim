// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units, type SpaceRegionEditCarry } from "@permitzip/bim-script";

// After reviewing the saved hand edit, replace undefined with its carry object.
const carry: SpaceRegionEditCarry | undefined = undefined;

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { ids: ["L1", "sp-102", "sp-105"] },
  parameters: {
    option_id: { type: "text", label: "Option to stage from the review", default: "" },
    input_digest: { type: "text", label: "Layout digest from the review", default: "" },
  },
  run(ctx, values) {
    ctx.label("Review native placements for the Showcase Plotter room");
    const placement = building.layoutSpaceRegion(ctx, { levelId: "L1", moveSpaceId: "sp-105", keepSpaceIds: ["sp-102"],
      region: { min: point(14200, 6200), max: point(17200, 8800) },
      ...(carry ? { carry } : {}),
      ...(values.option_id ? { stage: { id: values.option_id, inputDigest: values.input_digest } } : {}) });
    if (placement.state === "staged") ctx.note({ publicNote: "Translate only the selected synthetic room to a reviewed placement without changing its outline dimensions." });
    ctx.report("Native placements", placement);
  },
});
