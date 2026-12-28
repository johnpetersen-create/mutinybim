/** @jest-environment node */
import { DEFAULT_PARTITION, DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "../src";
import {
  LAYOUT_BASIS_MISSING,
  LAYOUT_POINTS_CSV_TARGET,
  exportTo,
  layoutBasisOf,
  layoutPointFromSite,
  readLayoutPoints,
  readLayoutPointsCsv,
  type LayoutPoint,
} from "../src/formats";

const FT = 304.8;

function run(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

function building(site: readonly Command[] = []): ModelState {
  const empty: ModelState = { modelId: "layout", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "g-1", levelId: "L1", kind: "grid", label: "1", placement: { kind: "line", start: { x: 0, y: -1000 }, end: { x: 0, y: 11000 } } },
    { type: "create_element", elementId: "g-2", levelId: "L1", kind: "grid", label: "2", placement: { kind: "line", start: { x: 8000, y: -1000 }, end: { x: 8000, y: 11000 } } },
    { type: "create_element", elementId: "g-a", levelId: "L1", kind: "grid", label: "A", placement: { kind: "line", start: { x: -1000, y: 0 }, end: { x: 9000, y: 0 } } },
    { type: "create_element", elementId: "g-b", levelId: "L1", kind: "grid", label: "B", placement: { kind: "line", start: { x: -1000, y: 10000 }, end: { x: 9000, y: 10000 } } },
    { type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } },
    { type: "create_hosted", elementId: "sl-1", kind: "opening", openingType: "opening", hostId: "w1", side: 1, s: 2000, size: { widthMm: 100, heightMm: 100 }, mark: "SL-1", values: { "opening.sill_mm": 950, "opening.shape": "round" } },
    ...site,
  ]);
}

const metricSite: readonly Command[] = [
  { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m" } },
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
];
const input = (model: ModelState, points: readonly LayoutPoint[], options: Record<string, unknown> = {}) => ({
  model, project: { id: "layout", name: "Layout" }, timeStamp: "2026-12-25T00:00:00Z", scope: { kind: "model" } as const, options: { points, ...options },
});

describe("layout points", () => {
  it("names grid intersections, wall corners and sleeves on a level", () => {
    const { points, skipped } = readLayoutPoints(building(), { levelId: "L1", gridIntersections: true, wallCorners: ["w1"], sleeves: true });
    expect(skipped).toEqual([]);
    expect(points.map((p) => `${p.name}:${p.code}`)).toEqual(["A-1:grid", "A-2:grid", "B-1:grid", "B-2:grid", "w1-S:wall", "w1-E:wall", "SL-1:sleeve"]);
    expect(points.find((p) => p.name === "B-2")).toMatchObject({ x: 8000, y: 10000, z: 0 });
    // The sleeve's centre: 2 m along the wall, 950 mm sill plus half its 100 mm height.
    expect(points.find((p) => p.name === "SL-1")).toMatchObject({ x: 2000, y: 0, z: 1000 });
  });

  it("projects shared grids onto an upper level without copying the walls or sleeves", () => {
    const m = run(building(), [{ type: "create_level", levelId: "L2", name: "Upper", elevationMm: 4000 }]);
    const read = readLayoutPoints(m, { levelId: "L2", gridIntersections: true, sleeves: true, wallCorners: ["w1"] });
    expect(read.points.map(p => [p.name, p.z])).toEqual([["A-1", 4000], ["A-2", 4000], ["B-1", 4000], ["B-2", 4000]]);
    expect(read.skipped).toHaveLength(2);
  });

  it("resolves wall ends and hosted sleeves through a legacy partition", () => {
    const m = building();
    const wall = m.elements.w1;
    if (wall?.kind !== "wall") throw new Error("Missing wall");
    const legacy = { ...wall, partition: { ...DEFAULT_PARTITION, level: "Level 1" } };
    Reflect.deleteProperty(legacy, "levelId");
    Reflect.deleteProperty(legacy, "placement");
    const read = readLayoutPoints({ elements: { ...m.elements, w1: legacy } }, { levelId: "L1", wallCorners: ["w1"], sleeves: true });
    expect(read.points.map(p => p.name)).toEqual(["w1-S", "w1-E", "SL-1"]);
    expect(read.skipped).toEqual([]);
  });

  it("refuses a model with no saved survey basis and says what to set", () => {
    const model = building();
    expect(layoutBasisOf(model)).toEqual({ problem: LAYOUT_BASIS_MISSING });
    const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true });
    expect(() => exportTo("layout-points-csv", input(model, points))).toThrow(/no saved survey basis.*set_site_crs.*Nothing was written/);
    // A coordinate system with no linear unit is no basis either.
    const noUnit = building([{ type: "set_site_crs", crs: { crsCode: "EPSG:2283" } }]);
    expect("problem" in layoutBasisOf(noUnit)).toBe(true);
  });

  it("writes metric site coordinates from a moved base point, with the basis and digest in the row", () => {
    const model = building(metricSite);
    const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true, sleeves: true });
    const { bytes, row } = exportTo("layout-points-csv", input(model, points));
    const text = new TextDecoder().decode(bytes);
    const lines = text.split("\r\n");
    expect(lines[0]).toBe("name,northing,easting,elevation,code");
    expect(lines).toContain("B-2,5400010.0000,500008.0000,42.0000,grid");
    expect(lines).toContain("SL-1,5400000.0000,500002.0000,43.0000,sleeve");
    expect(row).toMatchObject({ target: "layout-points-csv", mediaType: "text/csv", revision: model.revision, counts: { points: 5, grid: 4, sleeve: 1 } });
    expect(row.digest).toMatch(/^sha/);
    expect(row.summary).toContain("EPSG:25832");
    expect(row.summary).toContain("metres");
    expect(row.fileName).toBe("Layout-layout-points.csv");
    // Same model and time stamp, same bytes.
    expect(exportTo("layout-points-csv", input(model, points)).row.digest).toBe(row.digest);
  });

  it("turns with true north and scales by the saved grid factor from the base point, in US survey feet", () => {
    const model = building([
      { type: "set_site_crs", crs: { crsCode: "EPSG:2283", linearUnit: "ftUS", gridScaleFactor: 0.99995, verticalDatum: "NAVD88" } },
      { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 3_000_000 * FT, northSouth: 1_000_000 * FT, elevation: 102 * FT } },
      { type: "set_true_north", angleDeg: 90 },
    ]);
    const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true });
    const rows = readLayoutPointsCsv(new TextDecoder().decode(exportTo("layout-points-csv", input(model, points, { columns: "easting_northing" })).bytes));
    const usFt = 1_200_000 / 3937;
    // True north 90° clockwise from plan north points along plan +X, so plan +Y (grid B, 10 m up the plan) is true west.
    const a1 = rows.find((r) => r.name === "A-1")!;
    const b1 = rows.find((r) => r.name === "B-1")!;
    expect((a1.easting - b1.easting) * usFt).toBeCloseTo(10_000 * 0.99995, 1);
    expect((b1.northing - a1.northing) * usFt).toBeCloseTo(0, 1);
    expect(a1.elevation).toBeCloseTo((102 * FT) / usFt, 4);
  });

  it("reads back into model coordinates within 0.1 mm, metric and imperial", () => {
    for (const site of [metricSite, [
      { type: "set_site_crs", crs: { crsLabel: "Local grid (ft)", linearUnit: "ft", gridScaleFactor: 1.0002 } },
      { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 12_345_678, northSouth: 98_765_432, elevation: 3000 } },
      { type: "set_true_north", angleDeg: -23.5 },
    ] as const satisfies readonly Command[]]) {
      const model = building(site);
      const found = layoutBasisOf(model);
      if ("problem" in found) throw new Error(found.problem);
      const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true, wallCorners: ["w1"], sleeves: true });
      const rows = readLayoutPointsCsv(new TextDecoder().decode(exportTo("layout-points-csv", input(model, points)).bytes));
      expect(rows.map((r) => r.name)).toEqual(points.map((p) => p.name));
      for (const [i, r] of rows.entries()) {
        const back = layoutPointFromSite(found.basis, r);
        const p = points[i]!;
        expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
      }
    }
  });

  it("keeps code counts separate from the total and inherited properties", () => {
    const points = ["points", "constructor", "toString", "__proto__", "grid"].map((code, i) => ({
      name: `P${i}`, code, x: i * 100, y: 0, z: 0,
    }));
    const { row } = exportTo("layout-points-csv", input(building(metricSite), points));
    expect(row.counts.points).toBe(5);
    for (const code of ["code:points", "constructor", "toString", "__proto__", "grid"]) {
      expect(row.counts[code]).toBe(1);
    }
    expect(row.summary).toContain("1 points, 1 constructor");
  });

  it("refuses duplicate names, bad codes and missing points", () => {
    const model = building(metricSite);
    const p = { name: "P1", code: "grid", x: 0, y: 0, z: 0 };
    expect(() => exportTo("layout-points-csv", input(model, [p, p]))).toThrow(/used twice/);
    expect(() => exportTo("layout-points-csv", input(model, [{ ...p, code: "no spaces" }]))).toThrow(/needs a code/);
    expect(() => exportTo("layout-points-csv", { ...input(model, []), options: {} })).toThrow(/needs its points/);
    expect(() => exportTo("layout-points-csv", input(model, [p], { columns: "xyz" }))).toThrow(/Column order/);
    expect(LAYOUT_POINTS_CSV_TARGET.scopes).toEqual(["model"]);
  });
});
