// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-pitched-reducer --showcase
 *
 * Reads the reducer an imported drain came in with. Showcase sheet G-938 has a
 * 100 PVC drain from an IFC file falling 1/4" per foot into a manhole's level
 * 150 inlet through a straight reducer. The route lays the reducer along the
 * drain, so both of its connection points in the file point along the fall.
 * The import keeps that pitch when both points confirm it, and the reducer
 * comes in as a native transition instead of staying linked as a turn.
 *
 * `ifc.fittings` reads the drain's fittings: the transition on its end, with
 * the file's GlobalId and `pitchInPerFt` (the drain's fall). On a model
 * without G-938 the drain isn't there, so the script reports that and stops.
 * Makes no edits.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

const DRAIN = "imp.showcase-ifc-pitched-reducer.2pItChDDrAiN0dQX3x8vUa";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(DRAIN)) {
      ctx.report("No imported drain", "This model has no imported drain from G-938. Run with --showcase.");
      return;
    }
    const run = ifc.fittings(ctx, DRAIN);
    const reducer = run.fittings.find((f) => f.fittingType === "transition");
    ctx.report("Drain fittings", run.fittings.map((f) => ({ kind: f.fittingType, on: f.on, globalId: f.ifcGlobalId, at: f.at, pitchInPerFt: f.pitchInPerFt ?? null })));
    ctx.report("Reducer", reducer
      ? `A native ${reducer.label} on the drain's ${reducer.on}, pitched ${reducer.pitchInPerFt ?? 0}" per ft along the drain (GlobalId ${reducer.ifcGlobalId ?? "none"}).`
      : "The drain has no transition: the reducer stayed linked.");
  },
});
