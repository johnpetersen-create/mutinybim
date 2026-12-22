// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-fittings --showcase
 *
 * Lists the fittings an imported duct run came in with. Showcase sheet G-920
 * has a supply duct from an IFC file that leaves its fittings' kind unsaid, as
 * Revit's IFC2X3 export does: a 25 mm plate on its west end, a takeoff out of
 * its side 60 mm above the centre line, and one up out of its top 150 mm off
 * it. The plate comes in as an end cap; each takeoff as a tap set that far
 * across the face it leaves through.
 *
 * `ifc.fittings` reads them: the cap on the run's start, then each branch with
 * how far along the run it is, the face it leaves through and how far across
 * that face. `routes.section` then reads which way an upright duct beside it is
 * turned: 600 mm east-west, as the file draws it. On an empty model the duct isn't there, so the script reports
 * that and stops. Makes no edits.
 */
import { defineScript, ifc, routes } from "@permitzip/bim-script";

const TRUNK = "imp.showcase-ifc-fittings.3fItTiNgTrUnK0dQX3x8vU";
const RISER = "imp.showcase-ifc-fittings.3fItTiNgUpRiGhT0dQX3x8";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(TRUNK)) {
      ctx.report("No imported duct", "This model has no imported supply trunk from G-920. Run with --showcase.");
      return;
    }
    const run = ifc.fittings(ctx, TRUNK);
    ctx.report("Supply trunk fittings", run.fittings.map((f) => ({
      kind: f.fittingType, on: f.on, globalId: f.ifcGlobalId,
      ...(f.branch ? { along: f.branch.s, face: f.branch.face, across: f.branch.t, tapDepthMm: f.tapDepthMm } : { at: f.at }),
    })));
    if (ctx.model.find(RISER)) {
      const { size, plumb, widthAxis } = routes.section(ctx, RISER);
      ctx.report("Upright duct", { size, plumb, widthAxis });
    }
  },
});
