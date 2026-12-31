// SPDX-License-Identifier: Apache-2.0
/**
 * Compare terrain with the site's surveyed benchmarks.
 *
 * The site, benchmarks and terrain are synthetic. Project zero is at 34.20 m
 * and the ground rises 0.1 m for each metre east. BM-1 is saved at 30.00 m, so
 * the terrain reads 4.20 m above it; downloaded terrain often does, over trees
 * and roofs. BM-2 agrees, BM-3 is off the terrain, and the same surface stated
 * in EGM2008 isn't compared with NAVD88 benchmarks at all.
 * Run: npm run example -- terrain-benchmarks
 */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "civil.grading_surface"] },
  parameters: {},
  run(ctx) {
    if (building.siteCrs(ctx)) {
      ctx.report("Terrain against benchmarks", "This model already has a site. Run this example on a new model.");
      return;
    }
    const m = units.m;
    const benchmark = (id: string, east: number, elevation: number) => ({ id, name: id, easting: m(east), northing: m(0), elevation: m(elevation), description: "Synthetic" });
    building.setSiteCrs(ctx, {
      crsCode: "LOCAL:SYNTHETIC", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "m", projectBaseElevation: m(34.2),
      benchmarks: [benchmark("BM-1", 0, 30), benchmark("BM-2", 10, 35), benchmark("BM-3", 500, 40)],
    });
    const levelId = building.level(ctx, { name: "Site", elevation: m(0) });
    const surface = ctx.id("terrain");
    const corner = (x: number, y: number) => ({ xMm: x * 1000, yMm: y * 1000, elevationMm: x * 100 });
    ctx.edit({
      type: "civil.build_grading_surface", id: surface, name: "Synthetic terrain", role: "existing", linearUnit: "m", levelId, featureLineIds: [],
      spotPoints: [corner(-100, -100), corner(100, -100), corner(100, 100), corner(-100, 100)],
    });

    const check = building.compareBenchmarksWithTerrain(ctx, { surface, terrainDatum: "NAVD88", tolerance: units.mm(500) });
    const other = building.compareBenchmarksWithTerrain(ctx, { surface, terrainDatum: "EGM2008", tolerance: units.mm(500) });
    ctx.report("Terrain against benchmarks", {
      rows: check.rows.map((r) => ({ id: r.benchmarkId, status: r.status, differenceMm: r.differenceMm, reason: r.reason })),
      basis: check.basis, note: check.note, inAnotherDatum: other.counts,
    });
    ctx.label(`Terrain against benchmarks: ${check.counts.differs} differ, ${check.counts.agrees} agree, ${check.counts.not_comparable} not comparable`);
  },
});
