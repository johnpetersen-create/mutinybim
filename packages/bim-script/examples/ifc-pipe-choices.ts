// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-pipe-choices --showcase
 *
 * Reads what the person chose at import where an IFC file was unclear about
 * its pipes. Showcase sheet G-919 has pipes from a synthetic Revit export:
 * two drains whose only material is "Plastic", which came in as the PVC DWV
 * product the person chose, and a copper pipe drawn at its nominal size,
 * which came in at the size the person reviewed. A third "Plastic" pipe that
 * PVC DWV doesn't make stayed linked.
 *
 * `ifc.importChoices` with no id lists every run this script reads that came
 * in by a choice; with an id, that one element's choices (none when it came in
 * as the file says). The choosing itself happens in the app's import, never in
 * a script. On a model without them it reports that none did. Makes no edits.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment"] },
  parameters: {},
  run(ctx) {
    const chosen = ifc.importChoices(ctx);
    if (chosen.length === 0) {
      ctx.report("Runs that came in by a choice", "None in this model. Run with --showcase for sheet G-919.");
      return;
    }
    ctx.report("Runs that came in by a choice", chosen.map((row) => ({
      run: row.elementId,
      file: row.ifcGlobalId,
      chosen: row.choices.map((c) => c.kind === "pipe_material"
        ? `${c.product} for "${c.fileMaterial ?? "no material"}"`
        : `${c.product} ${c.nominalMm} mm, drawn ${c.drawnMm} mm across, now ${c.outsideMm} mm`),
    })));
    const size = ctx.model.get(chosen[0]?.elementId ?? "");
    ctx.report("First one's size in the model", size.kind === "run_segment" ? size.size : null);
  },
});
