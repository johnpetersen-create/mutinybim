// SPDX-License-Identifier: Apache-2.0
/**
 * Check that chosen records made it into an IFC file, and with which GlobalId.
 *
 * A read-only script exports the saved model as IFC 4.3 and names up to 32
 * exact native record IDs in `recordEvidenceIds`. The answer's
 * `exported_files[0].metadata.record_evidence` has one row per ID, in order:
 *
 * - `checked`: the file has the record's own IFC object, with its GlobalId;
 * - `not_checked`: a drawing or document, not written as its own object;
 * - `not_found`: no record the file could hold has that ID;
 * - `not_read`: the writer could not use the record;
 * - `unsupported`: written, but not as an object of its own (a grid line is
 *   one axis of the IFC grid).
 *
 * It does not check the IFC schema, geometry, properties or relationships.
 * On Showcase, sheet G-930 lists the same check for a wall, a grid line and
 * a sheet. Run it: `npm run example -- ifc-record-evidence --showcase`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "grid", "sheet"] },
  parameters: {},
  run(ctx) {
    const firstId = (kind: string) => ctx.model.ofKind(kind).map((e) => e.id).sort()[0];
    const ids = [firstId("wall"), firstId("grid"), firstId("sheet")].filter((id) => id !== undefined);
    if (ids.length === 0) {
      ctx.report("IFC record evidence", "Save a wall, a grid line or a sheet to try this example.");
      return;
    }
    // Exact saved IDs, not labels or marks. An ID nothing has comes back not_found.
    documents.exportModel(ctx, { format: "ifc", fileName: "record-evidence.ifc", recordEvidenceIds: [...ids, "no-such-record"] });
    ctx.report("IFC record evidence", { requested: [...ids, "no-such-record"] });
  },
});
