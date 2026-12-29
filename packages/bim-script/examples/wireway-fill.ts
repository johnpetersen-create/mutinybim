// SPDX-License-Identifier: Apache-2.0
/** Run with npm run example -- wireway-fill. Repeat at each section with its own inventory. */
import { defineScript, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    for (const enclosure of ["metal_wireway", "sheet_metal_auxiliary_gutter"] as const) {
      const answer = electrical.wirewayFill(ctx, {
        necEdition: "2020", enclosure, clearHeight: units.in(4), clearDepth: units.in(enclosure === "metal_wireway" ? 5 : 3),
        conductors: [{ size: "1", count: 16, insulation: "THHN" }], currentCarrying: 12,
        additionalSpliceArea: units.of("area", 5, "in2"),
      });
      if (!answer.ok) throw new Error(answer.reason);
      ctx.report(enclosure, Object.fromEntries(answer.run.values.map(v => [v.key, v.value])));
    }
  },
});
