// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-tap-insulation --showcase
 *
 * How an IFC export writes the insulation on duct fittings. Showcase sheet
 * G-939 has two 24 x 16 supply trunks, each with an 8 in round takeoff out of
 * its side through a conical tap, the takeoff wrapped in 1 1/2 in insulation.
 * The north trunk is bare, so the file writes that tap's insulation as a
 * closed shell around the cone and its collar. The south trunk has a 2 in wrap
 * of its own, written as one tube with no cutout where the tap leaves it, so
 * that tap's covering keeps its thickness with no shape, and the export says
 * why on a line of its own.
 *
 * `ifc.fittingInsulation` reads the same answer the export writes: each
 * tap's shell, or the reason it has none. With no id it lists every insulated
 * fitting the script reads. On an empty model the trunks aren't there, so the
 * script reports that and stops. Makes no edits.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

const BARE_TRUNK = "g939-bare-s1";
const WRAPPED_TRUNK = "g939-wrapped-s1";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const bare = ctx.model.find(BARE_TRUNK), wrapped = ctx.model.find(WRAPPED_TRUNK);
    if (bare?.kind !== "run_segment" || wrapped?.kind !== "run_segment") {
      ctx.report("No G-939 trunks", "This model has no G-939 supply trunks. Run with --showcase.");
      return;
    }
    for (const [name, trunk] of [["North takeoff, bare trunk", bare], ["South takeoff, wrapped trunk", wrapped]] as const) {
      const tap = ifc.fittings(ctx, trunk.id).fittings.find((f) => f.fittingType === "tap");
      if (!tap) continue;
      const [read] = ifc.fittingInsulation(ctx, tap.elementId);
      ctx.report(name, read ? { tap: read.elementId, family: read.family, insulation: read.insulation, shell: read.shell, reason: read.reason } : "no insulation");
    }
    const all = ifc.fittingInsulation(ctx);
    ctx.report("Every insulated fitting", {
      withShell: all.filter((f) => f.shell).length,
      withoutShape: all.filter((f) => !f.shell).map((f) => `${f.elementId}: ${f.reason}`),
    });
  },
});
