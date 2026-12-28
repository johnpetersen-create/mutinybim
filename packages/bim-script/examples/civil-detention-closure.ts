// SPDX-License-Identifier: Apache-2.0
// Compare two synthetic detention routing inputs through the registered calculation.
// No modeled water, construction, or site design changes.
import { civil, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["civil.detention_routing"] },
  parameters: {},
  run(ctx) {
    ctx.label("Detention volume closure and unsupported storage range");
    const common = { area: 2.5, rainfallIn: 4.5, curveNumber: 86, tcMin: 15 };
    const bounded = civil.detentionRouting(ctx, {
      ...common,
      basin: { kind: "pond", stages: [{ stage_ft: 90, area_ft2: 4000 }, { stage_ft: 92, area_ft2: 6500 }, { stage_ft: 94, area_ft2: 9500 }, { stage_ft: 96, area_ft2: 13000 }] },
      outlets: [{ kind: "orifice_circular", invert_ft: 90, diameter_ft: 0.75 }, { kind: "weir_rectangular", crest_ft: 94.5, length_ft: 6 }],
    });
    const unsupported = civil.detentionRouting(ctx, {
      ...common,
      basin: { kind: "pond", stages: [{ stage_ft: 0, area_ft2: 1 }, { stage_ft: 1, area_ft2: 1 }] },
      outlets: [{ kind: "weir_rectangular", crest_ft: 2, length_ft: 1 }],
    });
    ctx.report("Modeled storage range", bounded.ok
      ? { ok: true, values: bounded.run.values, steps: bounded.run.steps }
      : { ok: false, reason: bounded.reason });
    ctx.report("Insufficient modeled storage", unsupported.ok
      ? { ok: true, values: unsupported.run.values }
      : { ok: false, reason: unsupported.reason });
  },
});
