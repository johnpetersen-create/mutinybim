// SPDX-License-Identifier: Apache-2.0
import { defineScript, mechanical, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system", "part", "part_type", "load_point"] },
  parameters: {
    elementId: { type: "text", label: "Duct segment ID", default: "m404-future-s1", maxLength: 200 },
    diameter: { type: "number", label: "Alternative diameter in inches", default: 8, min: 2, max: 96 },
  },
  run(ctx, values) {
    if (!ctx.model.find(values.elementId)) {
      ctx.report("Missing input", "Set the duct segment ID to an element in this model or run the example on Showcase.");
      return;
    }
    // M-404, future S-3. Keep the drawn 10 inch duct in place.
    ctx.report("Check the proposed diameter", mechanical.compareDuctSize(ctx, values.elementId, routes.round(units.in(values.diameter))));
  },
});
