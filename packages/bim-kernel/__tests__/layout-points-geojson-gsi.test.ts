/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "../src";
import {
  LAYOUT_POINTS_GEOJSON_TARGET,
  LAYOUT_POINTS_GSI_TARGET,
  exportTargetDeterminismProblem,
  exportTargetRowProblems,
  exportTargets,
  exportTo,
  layoutBasisOf,
  layoutPointFromSite,
  parseLayoutPointsGeoJson,
  parseLayoutPointsGsi,
  readLayoutPoints,
  readLayoutPointsCsv,
  readLayoutPointsGeoJson,
  readLayoutPointsGsi,
  writeLayoutPointsGeoJson,
  writeLayoutPointsGsi,
  type LayoutBasis,
  type LayoutPoint,
} from "../src/formats";

const FT = 304.8;

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = { ...r.model, revision: asRevision(m.revision + 1) };
  }
  return m;
}

function sampleModel(site: readonly Command[] = []): ModelState {
  const empty: ModelState = { modelId: "layout-2277-open", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return apply(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "g-1", levelId: "L1", kind: "grid", label: "1", placement: { kind: "line", start: { x: 0, y: -1000 }, end: { x: 0, y: 11000 } } },
    { type: "create_element", elementId: "g-2", levelId: "L1", kind: "grid", label: "2", placement: { kind: "line", start: { x: 8000, y: -1000 }, end: { x: 8000, y: 11000 } } },
    { type: "create_element", elementId: "g-a", levelId: "L1", kind: "grid", label: "A", placement: { kind: "line", start: { x: -1000, y: 0 }, end: { x: 9000, y: 0 } } },
    { type: "create_element", elementId: "g-b", levelId: "L1", kind: "grid", label: "B", placement: { kind: "line", start: { x: -1000, y: 10000 }, end: { x: 9000, y: 10000 } } },
    { type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3500 } },
    { type: "create_hosted", elementId: "sl-w1", kind: "opening", openingType: "opening", hostId: "w1", side: 1, s: 2500, size: { widthMm: 150, heightMm: 150 }, mark: "WS-1", values: { "opening.sill_mm": 1000, "opening.shape": "round" } },
    ...site,
  ]);
}

const metricSite: readonly Command[] = [
  { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m" } },
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
];

const virginiaSite: readonly Command[] = [
  { type: "set_site_crs", crs: { crsCode: "EPSG:2283", crsLabel: "NAD83 / Virginia North (ftUS)", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS", gridScaleFactor: 0.99995 } },
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 3_000_000 * FT, northSouth: 1_000_000 * FT, elevation: 102 * FT } },
  { type: "set_true_north", angleDeg: 18.5 },
];

const localFeetSite: readonly Command[] = [
  { type: "set_site_crs", crs: { crsLabel: "Site Local Grid (ft)", linearUnit: "ft", gridScaleFactor: 1.0001 } },
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: -50_000, northSouth: -120_000, elevation: -5_000 } },
  { type: "set_true_north", angleDeg: -12.25 },
];

const exportInput = (model: ModelState, points: readonly LayoutPoint[], extra: { fileName?: string; options?: Record<string, unknown> } = {}) => ({
  model,
  project: { id: "layout-2277", name: "Field Layout 2277" },
  timeStamp: "2026-12-31T05:30:00Z",
  scope: { kind: "model" } as const,
  ...(extra.fileName !== undefined ? { fileName: extra.fileName } : {}),
  options: { points, ...(extra.options ?? {}) },
});

describe("export target registration and conformance", () => {
  it("registers layout-points-geojson and layout-points-gsi as valid built-in targets", () => {
    expect(exportTargetRowProblems([LAYOUT_POINTS_GEOJSON_TARGET, LAYOUT_POINTS_GSI_TARGET])).toEqual([]);
    const ids = exportTargets().map((t) => t.id);
    expect(ids).toContain("layout-points-geojson");
    expect(ids).toContain("layout-points-gsi");
  });
});

describe("layout-points-geojson export target", () => {
  it("writes deterministic RFC 7946 GeoJSON with CRS/basis metadata, 3D Point coordinates, and round-trips within 0.1 mm", () => {
    for (const [site, expectedUnit, expectedCrs] of [
      [metricSite, "m", "urn:ogc:def:crs:EPSG::25832"],
      [virginiaSite, "ftUS", "urn:ogc:def:crs:EPSG::2283"],
      [localFeetSite, "ft", null],
    ] as const) {
      const m = sampleModel(site);
      const found = layoutBasisOf(m);
      if ("problem" in found) throw new Error(found.problem);
      const { points } = readLayoutPoints(m, { levelId: "L1", gridIntersections: true, sleeves: true });
      const withMeta: readonly LayoutPoint[] = [
        ...points,
        { name: "RS-1-A1", code: "anchor", x: 1200, y: 2400, z: 3455, anchorType: '3/8" drop-in', embedmentMm: 50.8 },
      ];

      const { bytes, row } = exportTo("layout-points-geojson", exportInput(m, withMeta));
      const text = new TextDecoder().decode(bytes);
      const doc = JSON.parse(text) as Record<string, unknown>;

      expect(row).toMatchObject({
        target: "layout-points-geojson",
        mediaType: "application/geo+json",
        schema: "GeoJSON-RFC7946",
        revision: m.revision,
        fileName: "Field_Layout_2277-layout-points.geojson",
        counts: { points: withMeta.length, grid: 4, sleeve: 1, anchor: 1 },
        byEntity: { Feature: withMeta.length },
      });
      expect(row.warnings[0]).toContain("not WGS 84 longitude and latitude");
      expect(exportTargetDeterminismProblem("layout-points-geojson", exportInput(m, withMeta))).toBeNull();

      expect(doc.type).toBe("FeatureCollection");
      expect(doc.mutinybim).toMatchObject({
        kind: "layout_points",
        model_id: m.modelId,
        model_revision: m.revision,
        time_stamp: "2026-12-31T05:30:00Z",
        linear_unit: expectedUnit,
        coordinate_order: "easting_northing_elevation",
      });
      if (expectedCrs) {
        expect(doc.crs).toEqual({ type: "name", properties: { name: expectedCrs } });
      } else {
        expect(doc.crs).toBeUndefined();
        expect(row.warnings.some((w) => w.includes("no authority code"))).toBe(true);
      }

      const parsed = parseLayoutPointsGeoJson(text);
      expect(parsed.crs).toBe(expectedCrs);
      expect(parsed.unit).toBe(expectedUnit);
      expect(parsed.revision).toBe(m.revision);
      expect(parsed.basis).toContain(expectedUnit === "m" ? "metres" : expectedUnit === "ftUS" ? "US survey feet" : "international feet");

      const csvRows = readLayoutPointsCsv(new TextDecoder().decode(exportTo("layout-points-csv", exportInput(m, withMeta)).bytes));
      expect(parsed.rows).toEqual(csvRows);
      expect(readLayoutPointsGeoJson(text)).toEqual(csvRows);

      for (const [i, r] of parsed.rows.entries()) {
        const back = layoutPointFromSite(found.basis, r);
        const p = withMeta[i]!;
        expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
      }
      expect(parsed.rows.find((r) => r.name === "RS-1-A1")).toMatchObject({
        code: "anchor",
        anchorType: '3/8" drop-in',
        embedmentMm: 50.8,
      });
    }
  });

  it("handles negative coordinates, zero normalization, and custom .json/.geojson filenames", () => {
    const m = sampleModel(localFeetSite);
    const pts: readonly LayoutPoint[] = [
      { name: "NEG-1", code: "grid", x: -10_000, y: -20_000, z: -2_000 },
      { name: "ZERO-1", code: "part", x: 0, y: 0, z: 0 },
    ];
    const res1 = exportTo("layout-points-geojson", exportInput(m, pts, { fileName: "custom-points" }));
    expect(res1.row.fileName).toBe("custom-points.geojson");
    const res2 = exportTo("layout-points-geojson", exportInput(m, pts, { fileName: "custom-points.json" }));
    expect(res2.row.fileName).toBe("custom-points.json");

    const parsed = parseLayoutPointsGeoJson(new TextDecoder().decode(res1.bytes));
    const neg = parsed.rows.find((r) => r.name === "NEG-1")!;
    expect(neg.easting).toBeLessThan(0);
    expect(neg.northing).toBeLessThan(0);
    expect(neg.elevation).toBeLessThan(0);
  });

  it("fails closed on missing survey basis, invalid inputs, non-finite coords, and malformed GeoJSON on parse", () => {
    const noBasis = sampleModel();
    const { points } = readLayoutPoints(noBasis, { levelId: "L1", gridIntersections: true });
    expect(() => exportTo("layout-points-geojson", exportInput(noBasis, points))).toThrow(/no saved survey basis.*Nothing was written/);

    const m = sampleModel(metricSite);
    const found = layoutBasisOf(m);
    if ("problem" in found) throw new Error(found.problem);
    const p: LayoutPoint = { name: "P1", code: "grid", x: 0, y: 0, z: 0 };

    expect(() => exportTo("layout-points-geojson", exportInput(m, []))).toThrow(/no points to write/);
    expect(() => exportTo("layout-points-geojson", exportInput(m, [p, p]))).toThrow(/used twice/);
    expect(() => exportTo("layout-points-geojson", exportInput(m, [{ ...p, x: Number.NaN }]))).toThrow(/finite/);
    expect(() => exportTo("layout-points-geojson", exportInput(m, [{ ...p, y: Number.POSITIVE_INFINITY }]))).toThrow(/finite/);
    expect(() => exportTo("layout-points-geojson", { ...exportInput(m, [p]), options: {} })).toThrow(/needs its points/);
    expect(() => exportTo("layout-points-geojson", { ...exportInput(m, [p]), scope: { kind: "level", levelId: "L1" as never } })).toThrow(/writes model, not one level/);
    expect(() => writeLayoutPointsGeoJson({ ...found.basis, gridScaleFactor: Number.NaN }, [p])).toThrow(/non-finite site coordinate/);

    expect(() => parseLayoutPointsGeoJson("{bad json")).toThrow(/not valid JSON/);
    expect(() => parseLayoutPointsGeoJson('{"type":"Feature"}')).toThrow(/FeatureCollection/);
    expect(() => parseLayoutPointsGeoJson(JSON.stringify({
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Point", coordinates: [1, 2, 3] }, properties: { name: "A", code: "grid", easting: 9, northing: 2, elevation: 3 } }],
    }))).toThrow(/do not match properties/);
  });
});

describe("layout-points-gsi export target (Leica GSI-16)", () => {
  it("writes valid Leica GSI-16 records in metres (indicator 6) and feet (indicator 7) and round-trips within 0.1 mm", () => {
    for (const [site, expectedIndicator, expectedUnit] of [
      [metricSite, "6", "m"],
      [virginiaSite, "7", "ft"],
      [localFeetSite, "7", "ft"],
    ] as const) {
      const m = sampleModel(site);
      const found = layoutBasisOf(m);
      if ("problem" in found) throw new Error(found.problem);
      const { points } = readLayoutPoints(m, { levelId: "L1", gridIntersections: true, sleeves: true });

      const { bytes, row } = exportTo("layout-points-gsi", exportInput(m, points));
      const text = new TextDecoder().decode(bytes);
      const lines = text.split("\r\n").filter((l) => l.length > 0);

      expect(row).toMatchObject({
        target: "layout-points-gsi",
        mediaType: "text/plain",
        schema: "Leica-GSI-16",
        revision: m.revision,
        fileName: "Field_Layout_2277-layout-points.gsi",
        counts: { points: points.length, grid: 4, sleeve: 1 },
        byEntity: { Record: points.length },
      });
      expect(exportTargetDeterminismProblem("layout-points-gsi", exportInput(m, points))).toBeNull();
      expect(lines).toHaveLength(points.length);

      // Every line starts with *11<0001..>, uses exact 23-char words, and carries the expected unit indicator.
      for (const [idx, line] of lines.entries()) {
        expect(line.startsWith(`*11${String(idx + 1).padStart(4, "0")}+`)).toBe(true);
        const words = line.slice(1).split(" ");
        expect(words).toHaveLength(5);
        for (const w of words) expect(w).toHaveLength(23);
        expect(words[1]?.startsWith(`81..1${expectedIndicator}`)).toBe(true);
        expect(words[2]?.startsWith(`82..1${expectedIndicator}`)).toBe(true);
        expect(words[3]?.startsWith(`83..1${expectedIndicator}`)).toBe(true);
        expect(words[4]?.startsWith("71....+")).toBe(true);
      }

      if (expectedUnit === "ft") {
        expect(row.warnings.some((w) => w.includes("without distinguishing international feet from US survey feet"))).toBe(true);
      }

      const parsed = parseLayoutPointsGsi(text);
      expect(parsed.unitIndicator).toBe(expectedIndicator);
      expect(parsed.unit).toBe(expectedUnit);
      expect(parsed.rows.map((r) => r.lineIndex)).toEqual(points.map((_, i) => i + 1));

      const csvRows = readLayoutPointsCsv(new TextDecoder().decode(exportTo("layout-points-csv", exportInput(m, points)).bytes));
      expect(readLayoutPointsGsi(text)).toEqual(csvRows);

      for (const [i, r] of parsed.rows.entries()) {
        const back = layoutPointFromSite(found.basis, r);
        const p = points[i]!;
        expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
      }
    }
  });

  it("handles negative coordinates, zero sign normalization, extended-metadata notes, and all standard GSI unit indicators on parse", () => {
    const m = sampleModel(localFeetSite);
    const pts: readonly LayoutPoint[] = [
      { name: "NEG-1", code: "grid", x: -12_345, y: -67_890, z: -2_500 },
      { name: "RS-1-A1", code: "anchor", x: 0, y: 0, z: 0, anchorType: '3/8" drop-in', embedmentMm: 50.8 },
    ];
    const { bytes, row } = exportTo("layout-points-gsi", exportInput(m, pts));
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("81..17-");
    expect(text).toContain("82..17-");
    expect(text).toContain("83..17-");
    expect(row.notes?.[0]).toContain("layout-points-csv or layout-points-geojson");

    const parsed = parseLayoutPointsGsi(text);
    expect(parsed.rows[0]?.easting).toBeLessThan(0);
    expect(parsed.rows[0]?.northing).toBeLessThan(0);
    expect(parsed.rows[0]?.elevation).toBeLessThan(0);

    // Zero normalization (-0.00001 -> +0000000000000000, never -0000000000000000)
    const zeroBasis: LayoutBasis = {
      crsCode: "EPSG:25832",
      linearUnit: "m",
      gridScaleFactor: 1,
      basePoint: { x: 0, y: 0, z: 0 },
      basePointShared: { eastWest: 0, northSouth: 0, elevation: 0 },
      surveyPoint: { x: 0, y: 0, z: 0 },
      trueNorthDeg: 0,
    };
    const zeroGsi = writeLayoutPointsGsi(zeroBasis, [{ name: "Z0", code: "grid", x: -0.001, y: 0, z: -0.001 }]);
    expect(zeroGsi.text).toContain("81..16+0000000000000000");
    expect(zeroGsi.text).not.toContain("-0000000000000000");

    // Parser supports indicator 0 (1 mm), 1 (0.001 ft), 8 (0.01 mm), and optional missing word 71.
    const gsiMm = "*110001+0000000000000P-1 81..10+0000000000123456 82..10-0000000000005500 83..10+0000000000001250\r\n";
    const parsedMm = parseLayoutPointsGsi(gsiMm);
    expect(parsedMm.unitIndicator).toBe("0");
    expect(parsedMm.unit).toBe("m");
    expect(parsedMm.rows).toEqual([
      { lineIndex: 1, name: "P-1", code: "", easting: 123.456, northing: -5.5, elevation: 1.25, unitIndicator: "0" },
    ]);

    const gsiFt3 = "*110001+0000000000000P-2 81..11+0000000000010500 82..11+0000000000020250 83..11-0000000000003750 71....+000000000000code\r\n";
    expect(parseLayoutPointsGsi(gsiFt3).rows[0]).toMatchObject({ name: "P-2", code: "code", easting: 10.5, northing: 20.25, elevation: -3.75, unitIndicator: "1" });

    const gsiUm = "*110001+0000000000000P-3 81..18+0000000000123456 82..18+0000000000000000 83..18+0000000000000000\r\n";
    expect(parseLayoutPointsGsi(gsiUm).rows[0]).toMatchObject({ name: "P-3", easting: 1.23456, unitIndicator: "8" });
  });

  it("fails closed on missing basis, unsupported units, overflow, invalid IDs/codes, zero-pad collisions, and malformed GSI-16", () => {
    const noBasis = sampleModel();
    const { points } = readLayoutPoints(noBasis, { levelId: "L1", gridIntersections: true });
    expect(() => exportTo("layout-points-gsi", exportInput(noBasis, points))).toThrow(/no saved survey basis.*Nothing was written/);

    const m = sampleModel(metricSite);
    const found = layoutBasisOf(m);
    if ("problem" in found) throw new Error(found.problem);
    const p: LayoutPoint = { name: "P1", code: "grid", x: 0, y: 0, z: 0 };

    // Unsupported linear unit
    expect(() => writeLayoutPointsGsi({ ...found.basis, linearUnit: "mm" as never }, [p])).toThrow(/not supported by Leica GSI-16/);

    // Overflow of 16-digit signed numeric block and non-finite coordinates
    expect(() => writeLayoutPointsGsi(found.basis, [{ ...p, x: 1e16 }])).toThrow(/overflows the Leica GSI-16 16-digit numeric block/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, z: Number.NaN }]))).toThrow(/finite/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, x: Number.NEGATIVE_INFINITY }]))).toThrow(/finite/);

    // Point ID > 16 chars, spaces, control chars, non-ASCII, duplicate, empty
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, name: "POINT_ID_TOO_LONG_17" }]))).toThrow(/1 to 16 printable ASCII/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, name: "A 1" }]))).toThrow(/1 to 16 printable ASCII/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, name: "A\t1" }]))).toThrow(/1 to 16 printable ASCII/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, name: "A\n1" }]))).toThrow(/needs a name/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, name: "PÜ-1" }]))).toThrow(/1 to 16 printable ASCII/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [{ ...p, name: "" }]))).toThrow(/needs a name/);
    expect(() => exportTo("layout-points-gsi", exportInput(m, [p, p]))).toThrow(/used twice/);

    // Distinct strings that collapse to identical zero-padded 16-char GSI-16 point IDs
    expect(() => exportTo("layout-points-gsi", exportInput(m, [
      { ...p, name: "01" },
      { ...p, name: "1", x: 1000 },
    ]))).toThrow(/same 16-character GSI-16 point ID block/);

    // Strict parser failures
    expect(() => parseLayoutPointsGsi("")).toThrow(/contains no records/);
    expect(() => parseLayoutPointsGsi("110001+00000000000000P1 81..16+0000000000000000 82..16+0000000000000000 83..16+0000000000000000\r\n")).toThrow(/missing the Leica GSI-16 "\*" prefix/);
    expect(() => parseLayoutPointsGsi("*110001+00000000000000P1 81..12+0000000000000000 82..12+0000000000000000 83..12+0000000000000000\r\n")).toThrow(/unsupported coordinate header/);
    expect(() => parseLayoutPointsGsi("*110001+00000000000000P1 81..16+0000000000000000 82..17+0000000000000000 83..16+0000000000000000\r\n")).toThrow(/mixed GSI unit indicators/);
    expect(() => parseLayoutPointsGsi("*110001+00000000000000P1 81..16+0000000000000000 82..16+0000000000000000\r\n")).toThrow(/incomplete GSI-16 record/);
  });
});
