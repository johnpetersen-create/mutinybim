// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-imports --showcase
 *
 * Lists the IFC files a model was imported from. An import leaves a record of
 * what it knew when it ran: the file's digest and schema, where the link sat,
 * and the level each of the file's storeys went on. Showcase sheet G-912 shows
 * the one behind its imported partition.
 *
 * `ifc.imports` reads them. Compare `digest` with the SHA-384 of a file to
 * tell whether it is the one that was imported. On a model with no import, or
 * one from before this was kept, the list is empty and the script says so.
 * Makes no edits.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const imports = ifc.imports(ctx);
    if (imports.length === 0) {
      ctx.report("No IFC imports", "This model has no record of an IFC import. Run with --showcase.");
      return;
    }
    for (const i of imports) {
      ctx.report(i.label, { schema: i.schema, digest: i.digest, movedBy: i.placement, objectsLeft: i.objects });
      ctx.report(`${i.label}: storeys`, i.storeys?.map((s) => ({ storey: s.ifcGlobalId, level: s.levelName ?? s.state })) ?? "Not known: the import had too much to keep this list.");
    }
  },
});
