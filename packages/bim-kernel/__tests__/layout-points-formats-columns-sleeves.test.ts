/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS,
  HOST_VOID_POINT,
  LAYOUT_POINT_NAME_KEY,
  LAYOUT_POINTS_HINTS_KEY,
  asElementId,
  asRevision,
  buildViewScene,
  executeCommand,
  partTypeDefinitionSchema,
  sceneToSvg,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
} from "../src";
import { contribute, definePack, resolvePackPins, withPackSet } from "../src/packs";
import {
  LAYOUT_POINTS_DXF_TARGET,
  LAYOUT_POINTS_LANDXML_TARGET,
  exportTo,
  layoutBasisOf,
  layoutPointFromSite,
  readLayoutPoints,
  readLayoutPointsCsv,
  readLayoutPointsDxf,
  readLayoutPointsLandXml,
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

function baseBuilding(extra: readonly Command[] = []): ModelState {
  const empty: ModelState = { modelId: "layout-2277", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return apply(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_element", elementId: "g-1", levelId: "L1", kind: "grid", label: "1", placement: { kind: "line", start: { x: 0, y: -1000 }, end: { x: 0, y: 11000 } } },
    { type: "create_element", elementId: "g-2", levelId: "L1", kind: "grid", label: "2", placement: { kind: "line", start: { x: 8000, y: -1000 }, end: { x: 8000, y: 11000 } } },
    { type: "create_element", elementId: "g-a", levelId: "L1", kind: "grid", label: "A", placement: { kind: "line", start: { x: -1000, y: 0 }, end: { x: 9000, y: 0 } } },
    { type: "create_element", elementId: "g-b", levelId: "L1", kind: "grid", label: "B", placement: { kind: "line", start: { x: -1000, y: 10000 }, end: { x: 9000, y: 10000 } } },
    { type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3500 } },
    { type: "create_hosted", elementId: "sl-w1", kind: "opening", openingType: "opening", hostId: "w1", side: 1, s: 2500, size: { widthMm: 150, heightMm: 150 }, mark: "WS-1", values: { "opening.sill_mm": 1000, "opening.shape": "round" } },
    // Columns on Level 1 (one at level elevation, one with pedestal base offset) and one on Level 2.
    { type: "create_element", elementId: "col-1", kind: "column", levelId: "L1", placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 400, depthMm: 400, heightMm: 4000 }, values: { mark: "C1" } },
    { type: "create_element", elementId: "col-2", kind: "column", levelId: "L1", placement: { kind: "point", position: { x: 8000, y: 10000 } }, baseOffsetMm: 250, size: { widthMm: 400, depthMm: 400, heightMm: 3750 }, values: { mark: "C2" } },
    { type: "create_element", elementId: "col-l2", kind: "column", levelId: "L2", placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 350, depthMm: 350, heightMm: 3500 }, values: { mark: "C2-1" } },
    // Floor slab on Level 1 with two floor openings (holes).
    {
      type: "create_element", elementId: "slab-l1", kind: "slab", levelId: "L1",
      placement: {
        kind: "area",
        outline: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 10000 }, { x: 0, y: 10000 }],
        holes: [
          [{ x: 3000, y: 4000 }, { x: 3600, y: 4000 }, { x: 3600, y: 4600 }, { x: 3000, y: 4600 }],
          [{ x: 5000, y: 6000 }, { x: 5400, y: 6000 }, { x: 5400, y: 6400 }, { x: 5000, y: 6400 }],
        ],
      },
      size: { thicknessMm: 200 },
      values: { mark: "S1" },
    },
    ...extra,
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

const exportInput = (model: ModelState, points: readonly LayoutPoint[], options: Record<string, unknown> = {}) => ({
  model,
  project: { id: "layout-2277", name: "Field Layout 2277" },
  timeStamp: "2026-12-30T14:30:00Z",
  scope: { kind: "model" } as const,
  options: { points, ...options },
});

describe("column centres and floor sleeves in readLayoutPoints", () => {
  it("reads column centreline plan coordinates at column base elevation (including base offsets) and filters by level", () => {
    const m = baseBuilding();
    const all = readLayoutPoints(m, { levelId: "L1", columnCenters: true });
    expect(all.skipped).toEqual([]);
    expect(all.points).toEqual([
      { sourceIds: ["col-1"], name: "C1", code: "column_center", x: 0, y: 0, z: 0 },
      { sourceIds: ["col-2"], name: "C2", code: "column_center", x: 8000, y: 10000, z: 250 },
    ]);

    const named = readLayoutPoints(m, { levelId: "L1", columnCenters: ["col-2", "col-l2", "w1", "col-2"] });
    expect(named.points).toEqual([
      { sourceIds: ["col-2"], name: "C2", code: "column_center", x: 8000, y: 10000, z: 250 },
    ]);
    expect(named.skipped).toEqual([
      "Column C2-1 is not on Level 1.",
      "w1 is not a column.",
    ]);
  });

  it("reads floor sleeves from native slab holes, cast-in slab parts, and hosted add-on slab voids", () => {
    const sleeveDef = partTypeDefinitionSchema.parse({
      familyName: "Sleeve", typeName: "4 in. Floor Sleeve", category: "generic",
      typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: "cylinder", axis: "z", center: [0, 0, 0], radius: 55, height: 250 }],
      symbol: [{ kind: "circle", center: [0, 0], radius: 55 }],
      tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    });
    const m = baseBuilding([
      { type: "save_part_types", types: [{ typeId: "floor-slv-type", definition: sleeveDef }] },
      { type: "place_part", partId: "cast-slv-1", typeId: "floor-slv-type", levelId: "L1", position: { x: 1500, y: 2000 }, offsetMm: -200, mark: "FS-CAST-1" },
      { type: "set_cast_in", partIds: ["cast-slv-1"], hostId: "slab-l1" },
    ]);

    // Also verify a second consumer (an add-on HOST_VOID_POINT row on slab).
    const addonPack = definePack(
      { id: "zz", name: "Test add-on", version: "1.0.0", kernel: "*" },
      [
        contribute(HOST_VOID_POINT, [
          {
            kind: "zz.floor_penetration",
            label: "Floor penetration",
            hostKinds: ["slab"],
            voidOf: (el, host) => ((el.kind as string) === "zz.floor_penetration" && (el as { hostId?: string }).hostId === host.id
              ? { elementId: el.id, hostId: host.id, role: "open", profile: [{ x: 6000, y: 1000 }, { x: 6400, y: 1000 }, { x: 6400, y: 1400 }, { x: 6000, y: 1400 }] }
              : null),
          },
        ]),
      ],
    );
    const withAddonEl: ModelState = {
      ...m,
      elements: {
        ...m.elements,
        "zz-pen-1": {
          id: asElementId("zz-pen-1"), version: 1, authoredRev: {}, kind: "zz.floor_penetration",
          hostId: asElementId("slab-l1"), values: { mark: "PEN-1" },
        } as unknown as BimElement,
      },
    };

    const read = withPackSet(resolvePackPins([addonPack], [{ id: "zz", version: "1.0.0" }]).set, () => readLayoutPoints(withAddonEl, { levelId: "L1", floorSleeves: true }));
    expect(read.skipped).toEqual([]);
    expect(read.points).toEqual([
      { sourceIds: ["cast-slv-1", "slab-l1"], name: "FS-CAST-1", code: "floor_sleeve", x: 1500, y: 2000, z: -200 },
      { sourceIds: ["zz-pen-1", "slab-l1"], name: "PEN-1", code: "floor_sleeve", x: 6200, y: 1200, z: 0 },
      { sourceIds: ["slab-l1"], name: "S1-FS1", code: "floor_sleeve", x: 3300, y: 4300, z: 0 },
      { sourceIds: ["slab-l1"], name: "S1-FS2", code: "floor_sleeve", x: 5200, y: 6200, z: 0 },
    ]);
  });

  it("reads sloped slab opening centroid at the true sloped top elevation", () => {
    const m = apply(
      { modelId: "sloped", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
      [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 1000 },
        {
          type: "create_element", elementId: "ramp", kind: "slab", levelId: "L1",
          placement: {
            kind: "area",
            outline: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 4000 }, { x: 0, y: 4000 }],
            holes: [[{ x: 3500, y: 1500 }, { x: 4500, y: 1500 }, { x: 4500, y: 2500 }, { x: 3500, y: 2500 }]],
            slope: { directionDeg: 0, rise: 0.1 },
          },
          size: { thicknessMm: 200 },
          values: { mark: "R1" },
        },
      ],
    );
    const read = readLayoutPoints(m, { levelId: "L1", floorSleeves: true });
    // At x = 4000 mm along rise 0.1 from x = 0 (offset 0, vertical top): top is 1000 + 400 = 1400 mm.
    expect(read.points).toEqual([
      { sourceIds: ["ramp"], name: "R1-FS1", code: "floor_sleeve", x: 4000, y: 2000, z: 1400 },
    ]);
  });
});

describe("stable stored point names (layout.point_name) and duplicate detection", () => {
  it("honors explicit stored layout.point_name across re-exports even after adding/removing sibling elements", () => {
    const m1 = baseBuilding([
      ...metricSite,
      { type: "set_element_values", elementIds: ["col-1"], values: { [LAYOUT_POINT_NAME_KEY]: "COL-A1" } },
      { type: "set_element_values", elementIds: ["sl-w1"], values: { [LAYOUT_POINT_NAME_KEY]: "PT-101" } },
      { type: "set_element_values", elementIds: ["w1"], values: { [LAYOUT_POINT_NAME_KEY]: "W10" } },
    ]);
    const read1 = readLayoutPoints(m1, { levelId: "L1", columnCenters: true, sleeves: true, wallCorners: ["w1"] });
    expect(read1.duplicates).toBeUndefined();
    expect(read1.points.map((p) => `${p.name}:${p.code}`)).toEqual([
      "W10-S:wall", "W10-E:wall", "PT-101:sleeve", "C2:column_center", "COL-A1:column_center",
    ]);

    // Add another column and delete col-2: COL-A1 and PT-101 keep their exact stored point IDs!
    const m2 = apply(m1, [
      { type: "create_element", elementId: "col-0", kind: "column", levelId: "L1", placement: { kind: "point", position: { x: 4000, y: 5000 } }, size: { widthMm: 300, depthMm: 300, heightMm: 4000 }, values: { mark: "C0" } },
      { type: "delete_elements", ids: ["col-2"], policy: "cascade" },
    ]);
    const read2 = readLayoutPoints(m2, { levelId: "L1", columnCenters: true, sleeves: true });
    expect(read2.points.map((p) => p.name)).toContain("COL-A1");
    expect(read2.points.map((p) => p.name)).toContain("PT-101");
    expect(read2.points.find((p) => p.name === "COL-A1")?.sourceIds).toEqual(["col-1"]);
  });

  it("refuses invalid layout.point_name values on write and flags duplicate stored names cleanly without silent collision", () => {
    const m = baseBuilding(metricSite);
    // Invalid values rejected by set_element_values:
    for (const bad of ["", "   ", "BAD,NAME", 'QUOTE"1', "LINE\nBREAK", "X".repeat(41), 123]) {
      const res = withUpgradePolicy(() => true, () => executeCommand(m, {
        type: "set_element_values",
        elementIds: ["col-1"],
        values: { [LAYOUT_POINT_NAME_KEY]: bad as string },
      }));
      expect(res.ok).toBe(false);
    }

    // Duplicate stored names on two different elements are flagged in readLayoutPoints and refused by every export target!
    const dup = apply(m, [
      { type: "set_element_values", elementIds: ["col-1"], values: { [LAYOUT_POINT_NAME_KEY]: "PT-DUP" } },
      { type: "set_element_values", elementIds: ["col-2"], values: { [LAYOUT_POINT_NAME_KEY]: "PT-DUP" } },
    ]);
    const read = readLayoutPoints(dup, { levelId: "L1", columnCenters: true });
    expect(read.duplicates).toHaveLength(1);
    expect(read.duplicates?.[0]?.name).toBe("PT-DUP");
    expect(read.duplicates?.[0]?.sourceIds).toEqual([["col-1"], ["col-2"]]);

    for (const target of ["layout-points-csv", "layout-points-dxf", "layout-points-landxml"] as const) {
      expect(() => exportTo(target, exportInput(dup, read.points))).toThrow(/used twice.*Nothing was written/);
    }
  });
});

describe("layout-points-dxf and layout-points-landxml export targets", () => {
  it("refuses both DXF and LandXML when no survey basis is saved", () => {
    const m = baseBuilding();
    const { points } = readLayoutPoints(m, { levelId: "L1", gridIntersections: true, columnCenters: true });
    expect(() => exportTo("layout-points-dxf", exportInput(m, points))).toThrow(/no saved survey basis.*Nothing was written/);
    expect(() => exportTo("layout-points-landxml", exportInput(m, points))).toThrow(/no saved survey basis.*Nothing was written/);
  });

  it("writes valid ASCII DXF POINT + TEXT entities in site (E, N, Z) with clean layers and round-trips within 0.1 mm", () => {
    const m = baseBuilding([
      ...virginiaSite,
      { type: "set_element_values", elementIds: ["col-1"], values: { [LAYOUT_POINT_NAME_KEY]: "COL-A1" } },
    ]);
    const found = layoutBasisOf(m);
    if ("problem" in found) throw new Error(found.problem);
    const { points } = readLayoutPoints(m, { levelId: "L1", gridIntersections: true, columnCenters: true, sleeves: true, floorSleeves: true });
    const { bytes, row } = exportTo("layout-points-dxf", exportInput(m, points));
    const dxf = new TextDecoder().decode(bytes);

    expect(LAYOUT_POINTS_DXF_TARGET.scopes).toEqual(["model"]);
    expect(row).toMatchObject({
      target: "layout-points-dxf",
      mediaType: "image/vnd.dxf",
      schema: "DXF-R12",
      revision: m.revision,
      fileName: "Field_Layout_2277-layout-points.dxf",
      byEntity: { POINT: points.length, TEXT: points.length },
      counts: { points: points.length, grid: 4, column_center: 2, sleeve: 1, floor_sleeve: 2 },
    });
    expect(dxf).toContain("$ACADVER\r\n1\r\nAC1009");
    expect(dxf).toContain("$INSUNITS\r\n70\r\n21"); // US survey feet
    expect(dxf).toContain("LAYOUT_PTS_GRID");
    expect(dxf).toContain("LAYOUT_PTS_COLUMN_CENTER");
    expect(dxf).toContain("LAYOUT_PTS_FLOOR_SLEEVE");
    expect(dxf).toContain("LAYOUT_LABELS");
    expect(dxf).toContain("COL-A1");

    // Deterministic digest
    expect(exportTo("layout-points-dxf", exportInput(m, points)).row.digest).toBe(row.digest);

    // Exact round-trip into model coordinates within 0.1 mm
    const backRows = readLayoutPointsDxf(dxf);
    expect(backRows.map((r) => `${r.name}:${r.code}`)).toEqual(points.map((p) => `${p.name}:${p.code}`));
    for (const [i, r] of backRows.entries()) {
      const back = layoutPointFromSite(found.basis, r);
      const p = points[i]!;
      expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
    }
  });

  it("writes valid LandXML 1.2 <CgPoints> (Northing Easting Elevation) matching units & CRS and agrees with CSV and DXF", () => {
    for (const [site, expectedUnit, expectedEpsg] of [
      [metricSite, '<Metric linearUnit="meter"', 'epsgCode="25832"'],
      [virginiaSite, '<Imperial linearUnit="USSurveyFoot"', 'epsgCode="2283"'],
    ] as const) {
      const m = baseBuilding([
        ...site,
        { type: "set_element_values", elementIds: ["col-1"], values: { [LAYOUT_POINT_NAME_KEY]: "COL&1" } },
      ]);
      const found = layoutBasisOf(m);
      if ("problem" in found) throw new Error(found.problem);
      const { points } = readLayoutPoints(m, { levelId: "L1", gridIntersections: true, columnCenters: true, sleeves: true, floorSleeves: true });

      const xmlRes = exportTo("layout-points-landxml", exportInput(m, points));
      const csvRes = exportTo("layout-points-csv", exportInput(m, points));
      const xml = new TextDecoder().decode(xmlRes.bytes);

      expect(LAYOUT_POINTS_LANDXML_TARGET.scopes).toEqual(["model"]);
      expect(xmlRes.row).toMatchObject({
        target: "layout-points-landxml",
        mediaType: "application/xml",
        schema: "LandXML-1.2",
        revision: m.revision,
        fileName: "Field_Layout_2277-layout-points.xml",
        byEntity: { CgPoint: points.length },
        counts: csvRes.row.counts,
      });
      expect(xml).toContain('xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="2026-12-30" time="14:30:00"');
      expect(xml).toContain(expectedUnit);
      expect(xml).toContain(expectedEpsg);
      expect(xml).toContain('name="COL&amp;1"'); // XML escaped!
      expect(exportTo("layout-points-landxml", exportInput(m, points)).row.digest).toBe(xmlRes.row.digest);

      const xmlRows = readLayoutPointsLandXml(xml);
      const csvRows = readLayoutPointsCsv(new TextDecoder().decode(csvRes.bytes));
      expect(xmlRows).toEqual(csvRows);
      for (const [i, r] of xmlRows.entries()) {
        const back = layoutPointFromSite(found.basis, r);
        const p = points[i]!;
        expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
      }
    }
  });
});

describe("LAYOUT_POINTS_VIEW_GRAPHICS live plan markers", () => {
  it("draws crosshair targets and point names on floor plans and refuses non-plan views", () => {
    const m = baseBuilding([
      ...metricSite,
      { type: "set_element_values", elementIds: ["col-1"], values: { [LAYOUT_POINT_NAME_KEY]: "COL-A1" } },
      {
        type: "create_view", viewId: "v-layout", name: "L1 Layout Plan", viewType: "floor_plan",
        crop: { min: { x: -3000, y: -3000 }, max: { x: 11000, y: 13000 } },
        props: {
          level: "Level 1", scale: 100,
          [LAYOUT_POINTS_HINTS_KEY]: { gridIntersections: true, columnCenters: true, sleeves: true, floorSleeves: true },
        },
      },
    ]);
    const svg = sceneToSvg(buildViewScene(m, "v-layout").scene);
    expect(svg).toContain("COL-A1");
    expect(svg).toContain("WS-1");
    expect(svg).toContain("S1-FS1");
    expect(svg).toContain("<circle");

    const bad = withUpgradePolicy(() => true, () => executeCommand(m, {
      type: "create_view", viewId: "v-detail", name: "Detail", viewType: "detail",
      props: { [LAYOUT_POINTS_HINTS_KEY]: { gridIntersections: true } },
    }));
    expect(bad.ok).toBe(false);
  });
});
