// SPDX-License-Identifier: Apache-2.0
/**
 * Field layout sheet and multi-format total-station exports (CSV, DXF, LandXML):
 * marks grid intersections, column centres, wall sleeves and floor sleeves on a
 * live floor plan beside a live coordinate table with survey basis and model
 * revision footer, and writes the same points as DXF (POINT + TEXT) and LandXML
 * 1.2 (<CgPoints>) files in the saved survey system.
 *
 * Run it: `npm run example -- layout-points-sheet --showcase`, or paste it to an
 * assistant connected to the MutinyBIM tool server ("run this script").
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "grid", "wall", "opening", "column", "slab"] },
  parameters: {
    sheetNumber: { type: "text", default: "G-946", label: "Layout sheet number" },
  },
  notes: { publicNote: "Create a live Level 1 field layout sheet with plan markers and coordinate table, plus DXF and LandXML point files." },
  run(ctx, { sheetNumber }) {
    const include = ["grid_intersections", "column_center", "sleeves", "floor_sleeve"] as const;
    const pts = documents.layoutPoints(ctx, { level: "Level 1", include });
    ctx.report("Layout points", { count: pts.points.length, unit: pts.unit, basis: pts.basis, skipped: pts.skipped });
    if (pts.basisProblem) {
      ctx.report("Point sheet", pts.basisProblem);
      return;
    }
    if (pts.points.length === 0) {
      ctx.report("Point sheet", "Level 1 has no layout points to plot or export.");
      return;
    }

    const sheet = documents.layoutPointsSheet(ctx, {
      level: "Level 1",
      number: sheetNumber,
      name: "LEVEL 1 FIELD LAYOUT POINTS",
      include,
    });
    ctx.report("Layout sheet", sheet);

    documents.exportModel(ctx, { format: "layout-points-dxf", points: pts, fileName: "L1-layout.dxf", label: "Level 1 layout points (DXF)" });
    documents.exportModel(ctx, { format: "layout-points-landxml", points: pts, fileName: "L1-layout.xml", label: "Level 1 layout points (LandXML 1.2)" });
    ctx.label(`Create field layout sheet ${sheetNumber}`);
  },
});
