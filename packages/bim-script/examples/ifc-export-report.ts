// SPDX-License-Identifier: Apache-2.0
/**
 * Read what an IFC export of the model would write, before any file exists.
 *
 * `ifc.exportReport` runs the same IFC writer as
 * `documents.exportModel(ctx, { format: "ifc" })` on the model as this
 * script has it, drops the file and keeps the writer's report: the schema,
 * the counts, the file's entities by name, what it leaves out and why, and
 * coverage by IFC class (how many elements of each class carry a property set
 * and a quantity set of their own).
 *
 * The script prints the coverage as a table per IFC class, names the
 * walls, slabs, beams, columns and footings that would leave with no quantity
 * set, and counts the elements the writer approximates (a proxy, an adjusted
 * predefined type, a placeholder body, no body, triangles) by kind, with the
 * first few by id and the writer's words. On Showcase, sheet G-932 shows the same coverage for ten classes. Run
 * it: `npm run example -- ifc-export-report --showcase`. Writes no file and
 * makes no edit.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

const TAKEOFF_CLASSES = ["IfcWall", "IfcSlab", "IfcBeam", "IfcColumn", "IfcFooting"];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    // It walks the whole model like an export, so read it once and keep it.
    const r = ifc.exportReport(ctx);
    ctx.report("IFC export", {
      schema: r.schema, summary: r.summary, elements: r.counts.elements ?? 0,
      propertySets: r.counts.propertySets ?? 0, quantitySets: r.counts.quantitySets ?? 0, warnings: r.warnings.length,
    });
    const classes = Object.entries(r.coverage);
    if (classes.length === 0) {
      ctx.report("Coverage by IFC class", "Nothing to write yet: draw a wall or a slab, or run with --showcase.");
      return;
    }
    ctx.report("Coverage by IFC class", classes.map(([ifcClass, c]) => ({ ifcClass, ...c })));
    const short = TAKEOFF_CLASSES.flatMap((name) => {
      const c = r.coverage[name];
      return c && c.withQuantitySet < c.elements ? [`${name}: ${c.elements - c.withQuantitySet} of ${c.elements} with no quantity set`] : [];
    });
    ctx.report("Building elements with no quantity set", short.length > 0 ? short : "none");
    const byKind: Record<string, number> = {};
    for (const a of r.approximated) byKind[a.kind] = (byKind[a.kind] ?? 0) + 1;
    ctx.report("Approximated by the writer", r.approximated.length > 0
      ? { byKind, first: r.approximated.slice(0, 5).map((a) => `${a.ifcClass} ${a.why}`) }
      : "none");
    ctx.report("Left out of the file", r.skipped.slice(0, 5).map((s) => `${s.count} ${s.label}: ${s.reason}`));
  },
});
