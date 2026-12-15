// SPDX-License-Identifier: Apache-2.0
// Read the Openings Showcase's hinged and rolling doors in one shape. Reads only.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "element_type", "part_type"] },
  parameters: {},
  run(ctx) {
    for (const elementId of ["op-door-1", "op-door-5"]) {
      ctx.report(`Closure label for ${elementId}`, ctx.read("openings.closure_label", { elementId }));
    }
  },
});
