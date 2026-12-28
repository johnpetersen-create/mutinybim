// SPDX-License-Identifier: Apache-2.0
/**
 * Write the saved model as one IFC 4.3 file for Revit, Navisworks and
 * contractors: levels, spaces, zones, systems, circuits and every building
 * element with its parameters. Walls, slabs, beams and columns carry their
 * standard base quantities (`Qto_WallBaseQuantities`...), as the takeoff
 * measures them. Each body has the color the 3D editor shows, by its material,
 * its system or its kind, so the file opens looking like the model.
 *
 * The answer's `exported_files[0].metadata` says what is in the file
 * (`counts`, `summary`) and what is not. `counts.elements` is every IfcElement
 * except feature elements and typical-layout assemblies. It includes model records and the parts written for them
 * (a roof's body slab, a stair's flights); `counts.openings` is every
 * IfcOpeningElement. `by_entity` gives the same by IFC entity ("IfcWall": 12),
 * so a reader can check the counts against the file. `skipped` lists each kind of record
 * left out (views, sheets, types, decisions...), how many and why, and
 * `warnings` names elements written as generic proxies. The editor's Export IFC
 * (Sheets rail › Issue) shows the same list before the download.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- export-ifc --showcase`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    if (ctx.model.ofKind("level").length === 0) {
      ctx.report("IFC export", "Save at least one level to try this example.");
      return;
    }
    documents.exportModel(ctx, { format: "ifc", fileName: "model.ifc" });
  },
});
