// SPDX-License-Identifier: Apache-2.0
// Review open hot and cold branches that turn back under their own main.
// On the Showcase see the middle main on P-116. A clear route still needs
// inlet, tee spacing and support checks. This report moves nothing.
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "load_point"] },
  parameters: {},
  run(ctx) {
    const hits = checks.clashes(ctx, { onlyRules: ["water-straight-drop"], minSeverity: "info" });
    ctx.report("Review for a straight water drop", hits.map(f => ({ ids: f.elementIds, message: f.message })));
  },
});
