// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-flex --showcase
 *
 * Reads a flex duct that came back from an IFC file. Showcase sheet M-720 has
 * an 8" round supply duct from an IFC file with an 8" flex off its east end,
 * dropping 500 mm into a diffuser neck. The export writes the flex as a tube
 * marked FLEXIBLESEGMENT with its centreline beside it as an Axis polyline;
 * the import rebuilds an editable flex from that axis, joined to the duct.
 * North of it is the same pair as another tool writes it: no axis, only a tube
 * and a type name that says flex. The import proves that flex's centreline from
 * the tube, and it reads back the same way.
 *
 * `ifc.flex` reads it: the file's GlobalId, its size, its length along the
 * curve, every point of its centreline and what each end joins. A rigid duct
 * has no curve, so `ifc.flex` gives null for it. On a model without M-720 the
 * flex isn't there, so the script reports that and stops. Makes no edits.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

const FLEX = "imp.showcase-ifc-flex.2fLeXdUcTaXiS0dQX3x8vUa";
const TUBE_FLEX = "imp.showcase-ifc-flex.2mEsHfLeXdUcT0dQX3x8vU";
const DUCT = "imp.showcase-ifc-flex.2fLeXrIgIdDuCt0dQX3x8vU";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(FLEX)) {
      ctx.report("No imported flex", "This model has no imported flex duct from M-720. Run with --showcase.");
      return;
    }
    const flex = ifc.flex(ctx, FLEX);
    if (!flex) {
      ctx.report("Flex", "The imported duct came back rigid: its flex axis wasn't read.");
      return;
    }
    const [start] = flex.points;
    const end = flex.points.at(-1);
    ctx.report("Flex", {
      globalId: flex.ifcGlobalId, diameterMm: flex.diameterMm, lengthMm: flex.lengthMm,
      points: flex.points.length, start, end, joined: flex.joined,
    });
    const tube = ctx.model.find(TUBE_FLEX) ? ifc.flex(ctx, TUBE_FLEX) : null;
    ctx.report("Flex drawn as a tube", tube ? { globalId: tube.ifcGlobalId, diameterMm: tube.diameterMm, lengthMm: tube.lengthMm, joined: tube.joined } : "Not in this model.");
    ctx.report("Rigid duct", ifc.flex(ctx, DUCT) === null ? "A rigid run: no curve to read." : "Unexpectedly flex.");
  },
});
