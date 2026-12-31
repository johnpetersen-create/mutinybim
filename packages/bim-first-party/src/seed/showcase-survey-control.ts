// SPDX-License-Identifier: Apache-2.0
import { contentDigestOfSync, reviewSurveyControlList, siteOf, surveyUnitMm, unitSystemOf, utf8Bytes, type Command, type ModelState, type SiteBenchmark } from "@permitzip/bim-kernel";

/**
 * C-134: a made-up owner's survey control list checked against the site's
 * saved benchmarks (EPSG:2283, NAD83, NAVD88, US survey feet). The table is
 * worked by the same read `building.reviewSurveyControl` runs
 * (`reviewSurveyControlList`) when the Showcase is built: BM-2 matches, BM-3
 * is 30 mm east of the saved monument, CP-10 is new, and BM-4 came in
 * international feet, so it is not compared. Nothing is written: the
 * survey-control example stages CP-10 as a benchmark through the preview.
 */
export const SURVEY_CONTROL_SHEET = "sheet-c134";

const USFT = surveyUnitMm("ftUS");
const bm = (id: string, e: number, n: number, z: number): SiteBenchmark => ({
  id, name: id, eastingMm: Math.round(e * USFT * 1000) / 1000, northingMm: Math.round(n * USFT * 1000) / 1000,
  elevationMm: Math.round(z * USFT * 1000) / 1000, description: "Synthetic horizontal control (NAD83 / NAVD88)",
});

/** Saved on the Showcase site beside BM-1. Made up. */
export const SHOWCASE_CONTROL_BENCHMARKS: readonly SiteBenchmark[] = [
  bm("BM-2", 10, 90, 101.25),
  bm("BM-3", 240, 95, 100.8),
  bm("BM-4", 240, -25, 99.6),
];

/** The received list, the same text the survey-control example reads. */
export const SHOWCASE_CONTROL_CSV = [
  "id,easting,northing,elevation,unit",
  "BM-2,10.003,89.998,101.252,",
  "BM-3,240.0984,95.000,100.800,",
  "CP-10,130.000,-30.000,100.150,",
  "BM-4,240.000,-25.000,99.600,ft",
].join("\n");

export const SHOWCASE_CONTROL_SOURCE = { id: "owner-control", revision: "02" } as const;
export const SHOWCASE_CONTROL_PURPOSE = "Owner-issued control for site coordination";
export const SHOWCASE_CONTROL_RECIPIENT = "Project design team";
export const SHOWCASE_CONTROL_DIGEST = contentDigestOfSync(utf8Bytes(SHOWCASE_CONTROL_CSV), "sha256");

export function showcaseSurveyControl(model: ModelState): readonly Command[] {
  const crs = siteOf(model).crs;
  const review = reviewSurveyControlList(crs, {
    source: SHOWCASE_CONTROL_SOURCE,
    purpose: SHOWCASE_CONTROL_PURPOSE,
    recipient: SHOWCASE_CONTROL_RECIPIENT,
    expectedDigest: SHOWCASE_CONTROL_DIGEST,
    crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", unit: "ftUS",
    csv: SHOWCASE_CONTROL_CSV, toleranceMm: { horizontal: 10, vertical: 5 }, unitSystem: unitSystemOf(model),
  });
  const got = review.points.map((p) => `${p.id}:${p.status}`).join(" ");
  if (got !== "BM-2:matches BM-3:differs CP-10:new_point BM-4:not_comparable") throw new Error(`Showcase C-134: the control review changed: ${got}`);
  const sheetId = SURVEY_CONTROL_SHEET;
  const note = (id: string, x: number, y: number, width: number, size: number, paragraphs: readonly { readonly text: string; readonly bold?: boolean }[]): Command => ({
    type: "create_text_note", itemId: "c134-" + id, ownerId: sheetId, at: { x, y }, width,
    textSize: size, paragraphs: paragraphs.map((p) => ({ runs: [{ text: p.text, bold: p.bold === true }] })),
  });
  const f3 = (mm: number | undefined) => (mm === undefined ? "-" : (mm / USFT).toFixed(3));
  const saved = (crs?.benchmarks ?? []).map((b) => ({ text: `${b.id}   E ${f3(b.eastingMm)}   N ${f3(b.northingMm)}   elev ${f3(b.elevationMm)}` }));
  const received = SHOWCASE_CONTROL_CSV.split("\n").map((text) => ({ text }));
  const delta = (v: number | null | undefined) => (v === null || v === undefined ? "-" : `${v.toFixed(1)}`);
  // The delta columns and header already give the distances and tolerances. Keep the reason for
  // unmeasured rows without baking the seed model’s display units into a switchable sheet.
  const rows = review.points.map((p) => ({
    text: `${p.id}   ${p.status.toUpperCase().replace("_", " ")}   ${p.deltaMm
      ? `dE ${delta(p.deltaMm.easting)}  dN ${delta(p.deltaMm.northing)}  plan ${delta(p.deltaMm.horizontal)}  dZ ${delta(p.deltaMm.elevation)} mm`
      : p.reason ?? "No saved point to compare."}`,
  }));
  return [
    { type: "create_sheet", sheetId, number: "C-134", name: "SURVEY CONTROL CHECK", discipline: "civil", group: "Civil", sortOrder: 134 },
    note("title", 45, 42, 700, 6, [{ text: "RECEIVED CONTROL LIST   /   Does it agree with the site's benchmarks?", bold: true }]),
    note("scope", 45, 62, 700, 3.5, [
      { text: `A made-up owner's control list, ${review.source.id} rev ${review.source.revision} (purpose: ${review.purpose}; recipient: ${review.recipient}; CSV pin ${review.csvDigest.status}: ${review.csvDigest.sha256.slice(0, 23)}...), says it is in ${review.received.crsCode}, ${review.received.horizontalDatum}, ${review.received.verticalDatum}, ${review.received.unit}. Each point is compared with the saved benchmark of the same id. Nothing is converted or fitted, and nothing is written. This is a reference, not a survey.` },
    ]),
    note("saved", 45, 100, 330, 3.2, [
      { text: `SAVED ON THE SITE (${review.site.crsCode}, ${review.site.horizontalDatum}, ${review.site.verticalDatum}, ${review.site.unit})`, bold: true },
      ...saved,
    ]),
    note("received", 400, 100, 330, 3.2, [{ text: "RECEIVED (CSV)", bold: true }, ...received]),
    note("review", 45, 190, 700, 3.2, [
      { text: `REVIEW   tolerance ${review.toleranceMm.horizontal} mm on plan, ${review.toleranceMm.vertical} mm in elevation; differences are received minus saved`, bold: true },
      ...rows,
      { text: `Matches ${review.counts.matches}, differs ${review.counts.differs}, new ${review.counts.new_point}, not comparable ${review.counts.not_comparable}. Saved but not in the list: ${review.notInList.join(", ") || "none"}.` },
    ]),
    note("replay", 45, 300, 700, 3.5, [{ text: "Run the survey-control example (building.reviewSurveyControl) to read the same list from a script. It stages CP-10 as a site benchmark with building.addSurveyBenchmark, keeping the site's CRS and other benchmarks, saved only after approval." }]),
  ];
}
