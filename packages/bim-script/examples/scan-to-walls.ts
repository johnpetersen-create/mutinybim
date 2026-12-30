/** Scan to walls: fit straight walls to a linked point cloud, place the ones both faces were seen for, and check them against the scan. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // The host checks the linked file against its digest and sends a bounded sample with the run: the script opens no file.
  reads: { levels: true, pointClouds: ["showcase-scan"] },
  parameters: { place: { type: "boolean", label: "Place the walls both faces were seen for", default: true } },
  run(ctx, { place }) {
    const [scan] = building.scanLinks(ctx);
    if (!scan) {
      ctx.report("Scan to walls", "This host links no point cloud named showcase-scan to the model.");
      return;
    }
    // The unit and placement are what the person stated when linking it; the file's own coordinate system is only cited.
    ctx.report("Linked scan", { label: scan.label, synthetic: scan.synthetic, units: scan.units, basis: scan.basis, crs: scan.crs.wkt ?? "none cited", points: scan.pointCount, sample: scan.samplePoints });
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const cut = building.scanSlice(ctx, { link: scan.link, level, at: units.m(1.2), thickness: units.mm(100) });
    const candidates = building.fitWalls(ctx, cut, { minLength: units.m(0.6), maxThickness: units.mm(400) });
    ctx.report("Wall candidates at 1.2 m", candidates.map((c, i) => ({
      no: i + 1, lengthMm: c.lengthMm, thicknessMm: c.thickness ? Math.round(units.in_(c.thickness, "mm")) : "one face seen",
      residualMm: c.residualMm, confidence: c.confidence, points: c.pointCount,
    })));
    if (!place) return;
    ctx.note({ publicNote: "Walls fitted to the linked scan, placed where the scan saw both faces." });
    // Place only what both faces were seen for; a one-face candidate needs the person's thickness and side.
    const accepted = candidates.filter((c) => c.thickness !== null && c.confidence >= 0.5);
    const walls = accepted.map((c, i) => building.wall(ctx, {
      id: `scan-wall-${i + 1}`, level, from: c.from, to: c.to, thickness: c.thickness!, height: units.m(2.7), label: "Fitted to the scan",
    }));
    const deviation = building.scanDeviation(ctx, { link: scan.link, walls, tolerance: units.mm(10) });
    ctx.report("Deviation from the scan (tolerance 10 mm)", deviation.walls);
    ctx.label(`Place ${walls.length} walls fitted to the linked scan; ${deviation.beyond} beyond 10 mm, ${deviation.partlyMeasured} not measured along their whole length`);
  },
});
