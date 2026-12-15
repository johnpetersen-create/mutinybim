// SPDX-License-Identifier: Apache-2.0
// Exercise the Openings Showcase only. No account, credential or access rule is changed.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening"] },
  parameters: {},
  run(ctx) {
    ctx.report("Reader doors not named by a supplied level", ctx.read("openings.access_gaps", { levels: [] }));
    ctx.report("Review with a made-up level naming OP-2", ctx.read("openings.access_gaps", { levels: [{ name: "Synthetic review level", doors: ["op-door-2"] }] }));
  },
});
