// SPDX-License-Identifier: Apache-2.0
/**
 * A drill point file for the ceiling anchors on Level 1: each run support's
 * holes at the slab underside (RS-1-A1, RS-1-A2, code anchor) and the
 * support's own insertion point (RS-1, code part), in the saved survey
 * system, written as the same CSV point file (name, northing, easting,
 * elevation, code) a total station, layout tool or drilling robot loads. On
 * Showcase, RS-1 (the HP-1 feeder saddle on E-104) hangs from two rods; E-105
 * rings the two holes and G-945 lists them with the grid and sleeve points.
 *
 * A rod with nothing above it, or a hole inside a slab opening, is listed and
 * never written. A model with no saved survey basis gets the points and what
 * to set, and no file. Nothing in the model changes.
 *
 * Run it: `npm run example -- anchor-layout-points --showcase`, or paste it to
 * an assistant connected to the MutinyBIM tool server ("run this script").
 */
import { defineScript, documents, routes } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // The anchor read needs the whole model, so a slab the script didn't read can't leave a hole out.
  reads: { all: true },
  parameters: {
    withSupports: { type: "boolean", default: true, label: "Also write each support's insertion point (code part)" },
  },
  run(ctx, { withSupports }) {
    const { points, unhosted } = routes.anchorPoints(ctx, { levels: ["Level 1"] });
    const supports = [...new Set([...points, ...unhosted].map((p) => p.supportId))];
    if (supports.length === 0) {
      ctx.report("Point file", "No support on Level 1 declares the run it carries. Use routes.setSupport first.");
      return;
    }
    const pts = documents.layoutPoints(ctx, {
      level: "Level 1",
      include: withSupports ? ["anchors", { parts: supports }] : ["anchors"],
    });
    ctx.report("Drill points", pts.points.map((p) => ({
      name: p.name,
      code: p.code,
      ...(p.site ?? {}),
      ...(p.anchorType !== undefined ? { anchorType: p.anchorType } : {}),
      ...(p.embedmentMm !== undefined ? { embedment_mm: p.embedmentMm } : {}),
    })));
    ctx.report("Left out", pts.skipped.length ? pts.skipped : "none");
    if (pts.basisProblem) {
      ctx.report("Point file", pts.basisProblem);
      return;
    }
    if (pts.points.length === 0) {
      ctx.report("Point file", "Every anchor on Level 1 is left out above, so there is nothing to drill.");
      return;
    }
    ctx.report("Survey basis", `${pts.basis} (${pts.unit})`);
    documents.exportModel(ctx, { format: "layout-points-csv", points: pts, fileName: "L1-anchors.csv", label: "Level 1 ceiling anchor drill points (CSV)" });
  },
});
