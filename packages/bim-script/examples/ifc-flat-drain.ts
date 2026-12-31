// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-flat-drain --showcase
 *
 * Reads the two drains Showcase G-937 brings in from an IFC file. One falls 1/4 in. per ft, the least its size takes.
 * The other is drawn at 1/16: it comes in as drawn, and `importedRatio` keeps the slope the file gave it. An edit can
 * change that slope, but never to flatter than it came in. On an empty model the drains aren't there, so the script reports that and
 * stops. Makes no edits.
 */
import { defineScript, plumbing } from "@permitzip/bim-script";

const DRAINS = {
  "At the least slope": "imp.showcase-ifc-fittings.3fItTiNgDrAiN0dQX3x8vU",
  "Flatter, as the file draws it": "imp.showcase-ifc-fittings.3fItTiNgFlAtDrAiN0dQX3",
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment"] },
  parameters: {},
  run(ctx) {
    for (const [name, segment] of Object.entries(DRAINS)) {
      if (!ctx.model.find(segment)) {
        ctx.report("No imported drain", "This model has no imported drains from G-937. Run with --showcase.");
        return;
      }
      const { modelledDropMm, modelledRatio, importedRatio } = plumbing.drainFall(ctx, { segment, upstream: "start", downstream: "end" });
      ctx.report(name, { modelledDropMm, modelledRatio, importedRatio });
    }
  },
});
