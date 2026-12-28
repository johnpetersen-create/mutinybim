// SPDX-License-Identifier: Apache-2.0
/**
 * Layout points for a field crew: every grid intersection and wall sleeve on
 * Level 1, named (A-3, a sleeve's mark) and in site coordinates, written as a
 * CSV point file (name, northing, easting, elevation, code) for a total
 * station or robotic layout tool. On Showcase, sheet G-945 lists the same
 * points.
 *
 * The coordinates use the model's saved survey basis: the project base point
 * and its site coordinates, true north, the combined grid scale factor and
 * the coordinate system's unit. A model with no saved basis gets the points
 * and a sentence saying what to set, and no file: the export never guesses.
 * The file's metadata records the basis, the model revision and its SHA-256.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- layout-points --showcase`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "grid", "wall", "opening"] },
  parameters: {},
  run(ctx) {
    const pts = documents.layoutPoints(ctx, { level: "Level 1", include: ["grid_intersections", "sleeves"] });
    ctx.report("Layout points", pts.points.map((p) => ({ name: p.name, code: p.code, ...(p.site ?? {}) })));
    if (pts.basisProblem) {
      ctx.report("Point file", pts.basisProblem);
      return;
    }
    if (pts.points.length === 0) {
      ctx.report("Point file", "Level 1 has no grid intersections or wall sleeves to stake.");
      return;
    }
    ctx.report("Survey basis", `${pts.basis} (${pts.unit})`);
    documents.exportModel(ctx, { format: "layout-points-csv", points: pts, fileName: "L1-layout.csv", label: "Level 1 layout points (CSV)" });
  },
});
