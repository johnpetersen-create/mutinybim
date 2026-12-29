// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-classification-import --showcase
 *
 * Reads the classification codes two partitions brought from their IFC file (#2145). Showcase sheet G-952 has them:
 * the file codes their type 04 22 00 in MasterFormat 2018, gives the second wall its own 04 22 19 in the same list,
 * and codes both C1010 in Uniformat II. On import each wall stored its own codes, then its type's for every list it
 * doesn't code itself, under a list named from the file: `ifc:masterformat_2018`, `ifc:uniformat_ii`.
 *
 * `building.classification` reads them like any stored code: the list and the code exactly as the file wrote them,
 * with no title (nothing is looked up). A code the import couldn't store is in its report, with the reason, and stays
 * in the linked file. On a model without the walls the script reports that and stops. Makes no edits.
 */
import { building, defineScript } from "@permitzip/bim-script";

const WALLS = [
  { tag: "W-CODE-1", id: "imp.showcase-ifc-codes.0cOdEsWaLlOnE0dQX3x8v1" },
  { tag: "W-CODE-2", id: "imp.showcase-ifc-codes.0cOdEsWaLlTwO0dQX3x8v2" },
];

export default defineScript({
  kind: "layout",
  reads: { ids: ["imp.showcase-ifc-codes.0cOdEsWaLlOnE0dQX3x8v1", "imp.showcase-ifc-codes.0cOdEsWaLlTwO0dQX3x8v2"] },
  parameters: {},
  run(ctx) {
    const here = WALLS.filter((w) => ctx.model.find(w.id));
    if (here.length === 0) {
      ctx.report("No imported walls", "This model has no coded partitions W-CODE-1 and W-CODE-2 from an IFC file. Run with --showcase.");
      return;
    }
    for (const wall of here) {
      const read = building.classification(ctx, wall.id);
      ctx.report(`${wall.tag} codes`, read.codes.map((c) => ({ list: c.system, code: c.code, title: c.title, status: c.status })));
    }
    // Every list the walls' codes came in under, from the file's own names.
    const lists = new Set(here.flatMap((w) => building.classification(ctx, w.id).codes.map((c) => c.system)));
    ctx.report("Code lists from the file", [...lists].sort());
  },
});
