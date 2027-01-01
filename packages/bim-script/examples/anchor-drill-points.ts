// SPDX-License-Identifier: Apache-2.0
/**
 * Where to drill the ceiling anchors for the run supports on Level 1: each
 * support's rods projected up to the underside of the slab above, in model
 * and site coordinates, with any anchor type and embedment recorded on the
 * support or its type, the distance to the slab edge, beams and openings,
 * and optional run support spacing against a caller-supplied maxSpacing. On
 * the Showcase, RS-1 (the HP-1 feeder saddle on E-104) hangs from two rods;
 * E-105 rings the two holes on a reflected ceiling plan and lists them in a
 * live block, both read from the model at every print. Nothing in the model
 * changes. Layout and geometric slab-thickness checks only, not anchor
 * capacity design.
 *
 * Run it: `npm run example -- anchor-drill-points --showcase`, or paste it to
 * an assistant connected to the MutinyBIM tool server ("run this script").
 */
import { defineScript, documents, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    zoneIn: { type: "number", default: 6, min: 0, max: 48, label: "Flag holes closer than this to an edge, opening or beam, in." },
    maxSpacingFt: { type: "number", default: 0, min: 0, max: 60, label: "Optional max support spacing along a run, ft (0 = do not flag against a limit)" },
    onSheet: { type: "boolean", default: false, label: "Also list each support's holes live on a new sheet (an edit to preview and approve)" },
  },
  run(ctx, { zoneIn, maxSpacingFt, onSheet }) {
    const zone = units.in(zoneIn);
    const anchors = routes.anchorPoints(ctx, {
      levels: ["Level 1"],
      edgeZone: zone,
      beamZone: zone,
      ...(maxSpacingFt > 0 ? { maxSpacing: units.ft(maxSpacingFt) } : {}),
    });
    ctx.report("Anchor points", anchors.points.length ? anchors.points.map((p) => ({
      point: p.id,
      support: p.mark,
      run: p.runId,
      slab: p.hostSlabId,
      beam: p.beamId,
      drill: { x_mm: p.at.x, y_mm: p.at.y, elevation_mm: p.at.z },
      site: { east_mm: p.site.eastWest, north_mm: p.site.northSouth, elevation_mm: p.site.elevation },
      drop_mm: p.dropMm,
      edge_mm: p.edgeDistanceMm,
      beam_mm: p.beamDistanceMm,
      opening_mm: p.openingDistanceMm,
      ...(p.anchorType !== undefined ? { anchorType: p.anchorType } : {}),
      ...(p.embedmentMm !== undefined ? { embedment_mm: p.embedmentMm } : {}),
      ...(p.embedmentWarning !== undefined ? { embedmentWarning: p.embedmentWarning } : {}),
      flags: p.flags.length ? p.flags : ["clear"],
    })) : anchors.unhosted.length
      ? "No drill points. See the supports listed under No structure above."
      : "No support on Level 1 declares the run it carries. Use routes.setSupport first.");
    ctx.report("No structure above", anchors.unhosted.length ? anchors.unhosted.map((u) => `${u.mark || u.supportId}: ${u.reason}`) : "none");
    if (maxSpacingFt > 0) {
      ctx.report("Run support spacing", anchors.runSpacing.map((r) => ({
        segment: r.segmentId,
        length_mm: r.segmentLengthMm,
        supports: r.supportCount,
        maxGap_mm: r.maxGapMm,
        endGaps_mm: r.endGaps,
        overMaxSpacing: r.overMaxSpacing.map((f) => f.message),
      })));
      const bare = anchors.runsNotChecked;
      if (bare && bare.count > 0) {
        ctx.report("Runs with no supports, spacing not checked", { count: bare.count, longest: bare.runIds });
      }
    }
    if (!anchors.siteDefined) ctx.report("Site", "This model has no site, so the site coordinates equal model coordinates.");
    const supports = [...new Set(anchors.points.map((p) => p.supportId))].slice(0, 6);
    if (onSheet && supports.length > 0) {
      // Live blocks, not typed rows: each re-reads its support's holes from the model at every print.
      ctx.note({ publicNote: "Listed the run supports' anchor drill points live on sheet E-ANCHOR." });
      const sheet = documents.sheet(ctx, { number: "E-ANCHOR", name: "ANCHOR DRILL POINTS" });
      const blocks = supports.map((support, i) => routes.placeAnchorPoints(ctx, { support, sheet, edgeZone: zone, beamZone: zone, at: { x: units.mm(40), y: units.mm(40 + 70 * i) } }));
      ctx.report("Live anchor lists", { sheet, blocks });
    }
  },
});
