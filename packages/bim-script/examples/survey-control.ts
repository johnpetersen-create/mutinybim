// SPDX-License-Identifier: Apache-2.0
/**
 * Check a received survey control list against the site's saved benchmarks
 * (sheet C-134 on the Showcase), then stage the new point as a benchmark.
 *
 * A made-up owner sends four control points and says they are in EPSG:2283,
 * NAD83, NAVD88, US survey feet. BM-2 agrees with the saved monument, BM-3 is
 * 30 mm east of it, CP-10 is new, and BM-4 came in international feet, so it
 * is not compared: nothing is converted and no transform is fitted. CP-10 is
 * staged as a site benchmark, keeping the site's frame and other benchmarks,
 * and saved only when the person applies the run.
 *
 * On a model whose site has no CRS, datums, unit or benchmarks saved (a new
 * model), the script first saves the same made-up frame and benchmarks the
 * Showcase has. On any other site it only reads: it reviews the list and
 * stages nothing unless the site holds exactly this made-up demo control.
 * Run: npm run example -- survey-control
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const ftUS = units.ftUS;
const DEMO_NOTE = "Synthetic horizontal control (NAD83 / NAVD88)";
const DEMO_REVIEW = "BM-2:matches BM-3:differs CP-10:new_point BM-4:not_comparable";
const CSV = [
  "id,easting,northing,elevation,unit",
  "BM-2,10.003,89.998,101.252,",
  "BM-3,240.0984,95.000,100.800,",
  "CP-10,130.000,-30.000,100.150,",
  "BM-4,240.000,-25.000,99.600,ft",
].join("\n");

export default defineScript({
  kind: "layout",
  reads: { kinds: ["site"] },
  parameters: {},
  run(ctx) {
    // Seed only an empty site: a site with benchmarks but no CRS code keeps them.
    const before = building.siteCrs(ctx);
    const empty = !before || Object.values(before).every((v) => v === undefined || (Array.isArray(v) && v.length === 0));
    const bm = (id: string, e: number, n: number, z: number) => ({ id, name: id, easting: ftUS(e), northing: ftUS(n), elevation: ftUS(z), description: DEMO_NOTE });
    const control = [bm("BM-2", 10, 90, 101.25), bm("BM-3", 240, 95, 100.8), bm("BM-4", 240, -25, 99.6)];
    if (empty) {
      building.setSiteCrs(ctx, {
        crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS", benchmarks: control,
      });
    }
    const review = building.reviewSurveyControl(ctx, {
      source: { id: "owner-control", revision: "02" },
      crs: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", units: "ftUS",
      csv: CSV,
      tolerance: { horizontal: units.mm(10), vertical: units.mm(5) },
    });
    ctx.report("Survey control review", {
      counts: review.counts, notInList: review.notInList,
      points: review.points.map((p) => ({ id: p.id, status: p.status, benchmarkId: p.benchmarkId, deltaMm: p.deltaMm, reason: p.reason })),
    });
    // Stage the new point only on the demo control (seeded here, or the Showcase's): never on a real site's list.
    const saved = building.siteCrs(ctx)?.benchmarks ?? [];
    // The Showcase also has its original elevation-only monument. A site with any other
    // point, or a relocated copy of a demo monument, gets the report without a site edit.
    const expected = (feet: ReturnType<typeof ftUS>) => Math.round(units.in_(feet, "mm") * 1000) / 1000;
    const demo = review.points.map((p) => `${p.id}:${p.status}`).join(" ") === DEMO_REVIEW
      && control.every((c) => saved.some((b) => b.id === c.id && b.name === c.name && b.description === DEMO_NOTE
        && b.eastingMm === expected(c.easting) && b.northingMm === expected(c.northing) && b.elevationMm === expected(c.elevation)))
      && (saved.length === control.length || (saved.length === control.length + 1 && saved.some((b) =>
        b.id === "bm-1" && b.name === "BM-1" && b.description === "Synthetic site control monument (NAVD88)"
        && b.elevationMm === units.in_(units.ft(100), "mm") && b.eastingMm === undefined && b.northingMm === undefined)));
    const added = demo ? review.points.filter((p) => p.status === "new_point").map((p) => building.addSurveyBenchmark(ctx, p)) : [];
    if (added.length) ctx.note({ publicNote: "Checked the received control list and added CP-10 as a site benchmark." });
    ctx.label(`Survey control: ${review.counts.matches} match, ${review.counts.differs} differ, ${review.counts.not_comparable} not comparable; staged ${added.join(", ") || "nothing"}`);
  },
});
