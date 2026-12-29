// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "@jest/globals";
import { reviewSurveyControlList, surveyControlBenchmark, SurveyControlListError, type SiteCrs, type SurveyControlListSpec } from "../src";

const USFT = 1_200_000 / 3937;
const site: SiteCrs = {
  crsCode: "EPSG:2263", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS", gridScaleFactor: 0.99995,
  benchmarks: [
    { id: "BM-1", name: "BM-1", eastingMm: 987654.32 * USFT, northingMm: 212345.67 * USFT, elevationMm: 102.15 * USFT },
    { id: "BM-2", name: "North monument", eastingMm: 987700 * USFT, northingMm: 212400 * USFT, elevationMm: 101.9 * USFT },
    { id: "BM-9", name: "BM-9", elevationMm: 99 * USFT },
  ],
};
const spec = (csv: string, over: Partial<SurveyControlListSpec> = {}): SurveyControlListSpec => ({
  source: { id: "owner-control", revision: "02" }, crsCode: "EPSG:2263", horizontalDatum: "NAD83", verticalDatum: "NAVD88", unit: "ftUS",
  csv: "id,easting,northing,elevation\n" + csv, toleranceMm: { horizontal: 10, vertical: 5 }, unitSystem: "metric", ...over,
});

describe("reviewSurveyControlList", () => {
  it("gives each point matches, differs or new_point, with received minus saved per axis", () => {
    const review = reviewSurveyControlList(site, spec("BM-1,987654.32,212345.67,102.15\nBM-2,987700.1,212400,101.9\nCP-7,987800,212500,101"));
    expect(review.points.map((p) => [p.id, p.status, p.line])).toEqual([["BM-1", "matches", 2], ["BM-2", "differs", 3], ["CP-7", "new_point", 4]]);
    expect(review.points[0]!.deltaMm).toEqual({ easting: 0, northing: 0, horizontal: 0, elevation: 0 });
    // 0.1 US survey foot east, matched by the benchmark's id.
    expect(review.points[1]!.deltaMm).toMatchObject({ easting: 30.5, northing: 0, horizontal: 30.5, elevation: 0 });
    expect(review.points[1]!.reason).toBe("30 mm apart on plan (tolerance 10 mm).");
    expect(reviewSurveyControlList(site, spec("BM-2,987700.1,212400,101.9", { unitSystem: "imperial" })).points[0]!.reason).toBe("0'-1 3/16\" apart on plan (tolerance 0'-0 3/8\").");
    expect(review.counts).toEqual({ matches: 1, differs: 1, new_point: 1, not_comparable: 0 });
    expect(review.notInList).toEqual(["BM-9"]);
    expect(review.frameProblems).toEqual([]);
  });

  it("matches a benchmark by name when no id matches, and compares only elevation where none is saved on plan", () => {
    const review = reviewSurveyControl("North monument,987700,212400,101.9\nBM-9,1,2,99.01");
    expect(review.points[0]).toMatchObject({ status: "matches", benchmarkId: "BM-2" });
    // 0.01 ftUS is 3 mm: within 5 mm. Plan position is not compared, and the reason says so.
    expect(review.points[1]).toMatchObject({ status: "matches", deltaMm: { easting: null, northing: null, horizontal: null, elevation: 3 } });
    expect(review.points[1]!.reason).toBe("BM-9 has no saved easting and northing; only the elevation was compared.");
  });

  it("refuses overflowing numbers and values outside the site command's coordinate range", () => {
    for (const value of ["9".repeat(320), "400000000", "-400000000"]) {
      expect(() => reviewSurveyControl(`CP-7,${value},2,3`)).toThrow("Line 2: easting is outside the site coordinate range.");
    }
    const point = reviewSurveyControl("CP-7,1,2,3").points[0]!;
    expect(() => surveyControlBenchmark(site, { ...point, received: { ...point.received, elevation: 4e8 } })).toThrow("outside the site coordinate range");
  });

  it("never compares international feet with US survey feet", () => {
    const list = reviewSurveyControlList(site, spec("BM-1,987654.32,212345.67,102.15", { unit: "ft" }));
    expect(list.points[0]).toMatchObject({ status: "not_comparable", deltaMm: null, reason: "Given in ft (international feet); the site's benchmarks are in ftUS (US survey feet). Nothing is converted." });
    const row = reviewSurveyControlList(site, { ...spec(""), csv: "id,easting,northing,elevation,unit\nBM-1,987654.32,212345.67,102.15,ft\nBM-2,987700,212400,101.9," });
    expect(row.points.map((p) => p.status)).toEqual(["not_comparable", "matches"]);
  });

  it("names a CRS or datum mismatch and compares nothing, ignoring case and spaces", () => {
    const vertical = reviewSurveyControlList(site, spec("BM-1,987654.32,212345.67,102.15", { verticalDatum: "NGVD29" }));
    expect(vertical.frameProblems).toEqual(["Vertical datum NGVD29 differs from the site's NAVD88."]);
    expect(vertical.points[0]).toMatchObject({ status: "not_comparable", reason: "Vertical datum NGVD29 differs from the site's NAVD88. Nothing was compared." });
    expect(vertical.notInList).toEqual([]);
    const crs = reviewSurveyControlList(site, spec("BM-1,1,2,3", { crsCode: "EPSG:2283", horizontalDatum: "NAD27" }));
    expect(crs.frameProblems).toHaveLength(2);
    expect(reviewSurveyControlList(site, spec("BM-1,987654.32,212345.67,102.15", { crsCode: " epsg:2263 ", horizontalDatum: "nad83" })).points[0]!.status).toBe("matches");
  });

  it("flags a new point within tolerance of a saved benchmark under another name", () => {
    const review = reviewSurveyControlList(site, spec("BM-1A,987654.32,212345.67,102.15"));
    expect(review.points[0]).toMatchObject({ status: "new_point", reason: expect.stringContaining("BM-1 is within the horizontal tolerance") });
  });

  it("refuses a list it cannot read, naming the line", () => {
    const fails = (s: SurveyControlListSpec, crs: SiteCrs | undefined = site) => () => reviewSurveyControlList(crs, s);
    expect(fails({ ...spec(""), csv: "name,x,y,z\nA,1,2,3" })).toThrow(/header must be/);
    expect(fails(spec("A,1,2"))).toThrow("Line 2: expected 4 values, found 3.");
    expect(fails(spec("A,1e3,2,3"))).toThrow('Line 2: easting "1e3" is not a plain number.');
    expect(fails(spec("A,1,2,3\nA,4,5,6"))).toThrow('Line 3: point "A" is listed twice.');
    expect(fails(spec(""))).toThrow("header but no points");
    expect(fails(spec("A,1,2,3", { toleranceMm: { horizontal: 0, vertical: 5 } }))).toThrow(/positive horizontal and vertical tolerance/);
    expect(fails(spec("A,1,2,3"), { crsCode: "EPSG:2263", linearUnit: "ftUS" })).toThrow("The site has no saved horizontal datum or vertical datum.");
    expect(() => reviewSurveyControlList(undefined, spec("A,1,2,3"))).toThrow(SurveyControlListError);
    expect(() => reviewSurveyControlList(undefined, spec("A,1,2,3"))).toThrow("The site has no saved CRS code, horizontal datum, vertical datum or linear unit.");
  });

  it("never picks one of two benchmarks with the same name, in either order", () => {
    const twins = (order: 1 | -1): SiteCrs => {
      const pair = [
        { id: "BM-5", name: "Monument", eastingMm: 987700 * USFT, northingMm: 212400 * USFT, elevationMm: 101.9 * USFT },
        { id: "BM-6", name: "Monument", eastingMm: 987900 * USFT, northingMm: 212600 * USFT, elevationMm: 100 * USFT },
      ];
      return { ...site, benchmarks: order === 1 ? pair : [...pair].reverse() };
    };
    for (const order of [1, -1] as const) {
      const review = reviewSurveyControlList(twins(order), spec("Monument,987700,212400,101.9"));
      expect(review.points[0]).toMatchObject({ status: "not_comparable", benchmarkId: null, deltaMm: null, reason: expect.stringContaining("2 saved benchmarks are named Monument") });
      expect(review.notInList).toEqual([]);
    }
    // An exact id still compares.
    expect(reviewSurveyControlList(twins(1), spec("BM-6,987900,212600,100")).points[0]).toMatchObject({ status: "matches", benchmarkId: "BM-6" });
  });

  it("counts a benchmark named by a row in another unit as in the list", () => {
    const review = reviewSurveyControlList(site, { ...spec(""), csv: "id,easting,northing,elevation,unit\nNorth monument,987700,212400,101.9,ft" });
    expect(review.points[0]!.status).toBe("not_comparable");
    expect(review.notInList).toEqual(["BM-1", "BM-9"]);
  });

  it("skips blank and comment lines but keeps the file's line numbers", () => {
    const review = reviewSurveyControlList(site, spec("\n# owner note\nCP-7,987800,212500,101\r\n"));
    expect(review.points.map((p) => [p.id, p.line])).toEqual([["CP-7", 4]]);
  });
});

describe("surveyControlBenchmark", () => {
  const fresh = reviewSurveyControlList(site, spec("BM-1,987654.32,212345.67,102.15\nCP-7,987800,212500,101")).points;

  it("turns a new point into a benchmark in millimetres with a short source note", () => {
    const b = surveyControlBenchmark(site, fresh[1]!);
    expect(b).toMatchObject({ id: "CP-7", name: "CP-7", description: "From owner-control rev 02, line 3." });
    expect(b.eastingMm).toBeCloseTo(987800 * USFT, 6);
    expect(b.elevationMm).toBeCloseTo(101 * USFT, 6);
  });

  it("refuses a row that is not new, already saved, or in another unit", () => {
    expect(() => surveyControlBenchmark(site, fresh[0]!)).toThrow("Only a new_point row can be added as a benchmark; BM-1 is matches.");
    const saved = { ...site, benchmarks: [...site.benchmarks!, { id: "CP-7", name: "CP-7", elevationMm: 0 }] };
    expect(() => surveyControlBenchmark(saved, fresh[1]!)).toThrow("already has a benchmark called CP-7");
    expect(() => surveyControlBenchmark(site, { ...fresh[1]!, unit: "ft" })).toThrow(/is in ft \(international feet\)/);
    expect(() => surveyControlBenchmark(site, { ...fresh[1]!, frame: undefined as never })).toThrow("does not say which CRS and datums");
    const full = { ...site, benchmarks: Array.from({ length: 200 }, (_, i) => ({ id: `B${i}`, name: `B${i}`, elevationMm: 0 })) };
    expect(() => surveyControlBenchmark(full, fresh[1]!)).toThrow("the most it can");
  });
});

describe("surveyControlBenchmark keeps the frame the row was reviewed in", () => {
  const point = reviewSurveyControlList(site, spec("CP-7,987800,212500,101")).points[0]!;

  it("carries the list's CRS, datums and the row's unit", () => {
    expect(point.frame).toEqual({ crsCode: "EPSG:2263", horizontalDatum: "NAD83", verticalDatum: "NAVD88", unit: "ftUS" });
  });

  it("refuses a row reviewed under NAVD88 once the site is on NGVD29 in the same unit", () => {
    expect(() => surveyControlBenchmark({ ...site, verticalDatum: "NGVD29" }, point)).toThrow("CP-7 was reviewed in vertical datum NAVD88 (now NGVD29). Nothing is converted; review the list again.");
    expect(() => surveyControlBenchmark({ ...site, crsCode: "EPSG:2283" }, point)).toThrow(/CRS EPSG:2263 \(the site is now in EPSG:2283\)/);
  });

  it("adds it while the site is in the same frame, ignoring case and spaces", () => {
    expect(surveyControlBenchmark({ ...site, verticalDatum: " navd88 " }, point).id).toBe("CP-7");
  });
});

function reviewSurveyControl(csv: string) {
  return reviewSurveyControlList(site, spec(csv));
}
