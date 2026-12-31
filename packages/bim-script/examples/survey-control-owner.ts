// SPDX-License-Identifier: Apache-2.0
/**
 * Owner-received survey control list with purpose, recipient, SHA-256 CSV
 * digest pin, and placed part insertion point verification (#2342).
 *
 * Sets a made-up metric site frame (EPSG:32618, WGS84, NAVD88, m), places two
 * survey monument parts (MON-1 on control, MON-2 shifted 25 mm east), verifies
 * the received CSV's exact SHA-256 pin before parsing, records explicit
 * `purpose` and `recipient`, and compares both saved benchmarks and placed part
 * insertion points against the received coordinates.
 *
 * Run: npm run example -- survey-control-owner
 */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const m = units.m;
const mm = units.mm;

const CSV = [
  "id,easting,northing,elevation",
  "MON-1,10.000,20.000,100.000",
  "MON-2,30.000,20.000,100.000",
  "CP-NEW,50.000,40.000,100.500",
].join("\n");

// Exact SHA-256 of the raw UTF-8 bytes of CSV above.
const CSV_SHA256 = "sha256:fd6350bd579313a2e9ad503fced36b81fed63bdc9c381d508ba7a9b679b96b75";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "part"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "L-SITE", name: "Site Datum", elevation: m(0) });
    ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 0, northSouth: 0, elevation: 100_000 } });
    building.setSiteCrs(ctx, {
      crsCode: "EPSG:32618",
      horizontalDatum: "WGS84",
      verticalDatum: "NAVD88",
      linearUnit: "m",
      benchmarks: [
        { id: "MON-1", name: "MON-1", easting: m(10), northing: m(20), elevation: m(100), description: "Site control monument 1" },
        { id: "MON-2", name: "MON-2", easting: m(30), northing: m(20), elevation: m(100), description: "Site control monument 2" },
      ],
    });

    const monument = parts.part("Survey monument", { type: "200 x 200", category: "generic" });
    monument.box({ length: mm(200), width: mm(200), height: mm(100) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.survey-monument", definition: monument.build() }] });

    // MON-1 matches control exactly; MON-2 sits 25 mm east of the received control coordinate.
    const mon1 = equipment.place(ctx, { level, type: "example.survey-monument", mark: "MON-1", at: { x: m(10), y: m(20) } });
    const mon2 = equipment.place(ctx, { level, type: "example.survey-monument", mark: "MON-2", at: { x: m(30.025), y: m(20) } });

    const review = building.reviewSurveyControl(ctx, {
      source: { id: "owner-control-pkg", revision: "R1" },
      purpose: "Owner-issued control for foundation set-out",
      recipient: "Site & structural layout team",
      crs: "EPSG:32618",
      horizontalDatum: "WGS84",
      verticalDatum: "NAVD88",
      units: "m",
      csv: CSV,
      expectedDigest: CSV_SHA256,
      tolerance: { horizontal: mm(10), vertical: mm(5) },
      parts: [mon1.id, { partId: mon2.id, pointId: "MON-2" }],
    });

    const added = review.points.filter((p) => p.status === "new_point").map((p) => building.addSurveyBenchmark(ctx, p));
    ctx.report("Owner survey control review", {
      purpose: review.purpose,
      recipient: review.recipient,
      csvDigest: review.csvDigest,
      counts: review.counts,
      partCounts: review.partCounts,
      partChecks: review.partChecks.map((p) => ({
        partId: p.partId,
        partMark: p.partMark,
        pointId: p.pointId,
        status: p.status,
        deltaMm: p.deltaMm,
        reason: p.reason,
      })),
      stagedBenchmarks: added,
    });
    ctx.note({ publicNote: `Verified owner survey control (${review.purpose}) and checked ${review.partChecks.length} placed monument parts.` });
    ctx.label(`Owner survey control: ${review.partCounts.matches} part matches, ${review.partCounts.differs} differs; staged ${added.join(", ")}`);
  },
});
