/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "../src";
import {
  LAYOUT_BASIS_MISSING,
  MAX_SITE_ZONE_VERTICES,
  SITE_ZONES_GEOJSON_TARGET,
  SITE_ZONE_FROM_KEY,
  SITE_ZONE_KEY,
  SITE_ZONE_TO_KEY,
  exportTo,
  layoutBasisOf,
  layoutPointFromSite,
  readSiteZones,
  readSiteZonesGeoJson,
  siteZoneProblems, siteZoneCentroid, siteZoneCentre, siteZoneLine, siteZoneRing, siteZoneWindowProblems,
  type SiteZoneFeature,
} from "../src/formats";

const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

function run(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

const mark = (ids: string[], kind: unknown, extra: Record<string, unknown> = {}): Command =>
  ({ type: "set_element_values", elementIds: ids, values: { [SITE_ZONE_KEY]: kind, ...extra } }) as Command;

const metricSite: readonly Command[] = [
  { type: "set_site_crs", crs: { crsCode: "EPSG:25832", crsLabel: "ETRS89 / UTM zone 32N", horizontalDatum: "ETRS89", verticalDatum: "DHHN2016", linearUnit: "m", gridScaleFactor: 0.9996 } },
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
  { type: "set_true_north", angleDeg: 30 } as Command,
];

function site(extra: readonly Command[] = [], survey: readonly Command[] = metricSite): ModelState {
  const empty: ModelState = { modelId: "zones", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L1C", name: "L1 Ceiling", elevationMm: 2700, buildingStory: false },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_element", elementId: "slab-1", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(0, 0, 20_000) } },
    { type: "create_element", elementId: "slab-1b", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(20_000, 0, 5_000) } },
    { type: "create_element", elementId: "slab-2", kind: "slab", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(0, 0, 20_000) } },
    { type: "create_space", spaces: [
      { spaceId: "sp-elec", levelId: "L1", number: "101", name: "Electrical", outline: square(1_000, 1_000, 3_000) },
      { spaceId: "sp-elec2", levelId: "L2", number: "201", name: "Electrical", outline: square(1_000, 1_000, 3_000) },
    ] } as Command,
    { type: "create_zone", zoneId: "z-crane", name: "Crane swing TC-1", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: [{ x: 30_000, y: 0 }, { x: 30_000, y: 10_000 }, { x: 40_000, y: 10_000 }, { x: 40_000, y: 0 }], topMm: 30_000 } } as Command,
    { type: "create_zone", zoneId: "z-muster", name: "Muster point M-1", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(-10_000, -10_000, 2_000) } } as Command,
    { type: "create_zone", zoneId: "z-rooms", name: "Electrical rooms", purpose: "firm:site_logistics", spaceIds: ["sp-elec", "sp-elec2"] } as Command,
    ...extra,
    ...survey,
  ]);
}

const marked = (extra: readonly Command[] = [], survey?: readonly Command[]) => site([
  mark(["z-crane"], "restricted", { [SITE_ZONE_FROM_KEY]: "2027-03-01", [SITE_ZONE_TO_KEY]: "2027-06-30T17:00Z" }),
  mark(["z-muster"], "muster"),
  mark(["z-rooms"], "restricted"),
  mark(["slab-1", "slab-1b", "slab-2"], "level_boundary"),
  ...extra,
], survey);

const input = (model: ModelState, zones: readonly SiteZoneFeature[], fileName?: string) => ({
  model, project: { id: "zones", name: "Zones" }, timeStamp: "2026-12-27T00:00:00Z", scope: { kind: "model" } as const, options: { zones }, ...(fileName ? { fileName } : {}),
});

describe("site safety zones", () => {
  it("reads marked zones, spaces and slabs with floor ranges from their levels", () => {
    const { features, skipped } = readSiteZones(marked());
    expect(skipped).toEqual([]);
    expect(features.map((f) => `${f.kind}:${f.id}`)).toEqual([
      "restricted:z-crane", "restricted:z-rooms@L1", "restricted:z-rooms@L2", "muster:z-muster", "level_boundary:level-boundary:L1", "level_boundary:level-boundary:L2",
    ]);
    const crane = features.find((f) => f.id === "z-crane")!;
    // The outline zone's own top; its bottom is its level's floor. Drawn clockwise, read counter-clockwise.
    expect(crane).toMatchObject({ bottomMm: 0, topMm: 30_000, levelName: "Level 1", window: { from: "2027-03-01", to: "2027-06-30T17:00Z" } });
    expect(crane.polygons[0]).toEqual([{ x: 40_000, y: 0 }, { x: 40_000, y: 10_000 }, { x: 30_000, y: 10_000 }, { x: 30_000, y: 0 }]);
    // A zone of spaces on two levels is one feature per level; Level 1's top skips the ceiling datum to Level 2.
    expect(features.find((f) => f.id === "z-rooms@L1")).toMatchObject({ name: "Electrical rooms (Level 1)", bottomMm: 0, topMm: 4000 });
    expect(features.find((f) => f.id === "z-rooms@L2")).toMatchObject({ bottomMm: 4000, topMm: null });
    // Both Level 1 slabs make one boundary.
    expect(features.find((f) => f.id === "level-boundary:L1")).toMatchObject({ name: "Level 1 boundary", polygons: [square(0, 0, 20_000), square(20_000, 0, 5_000)], sourceIds: ["slab-1", "slab-1b"], bottomMm: 0, topMm: 4000 });
  });

  it("omits a stale open room both as a direct mark and as a zone member", () => {
    const m = marked([mark(["sp-elec"], "hazard")]);
    const room = m.elements["sp-elec"];
    if (room?.kind !== "space" || !room.levelId) throw new Error("Missing room");
    const seed = { x: 1500, y: 1500 };
    const stale = { ...room, bounds: { kind: "bounded" as const, levelId: room.levelId, seed, outline: square(1000, 1000, 3000), boundary: [], open: { near: seed } } };
    const read = readSiteZones({ elements: { ...m.elements, [room.id]: stale } });
    expect(read.skipped.filter(v => v.includes("open boundary"))).toHaveLength(2);
    expect(read.features.filter(f => f.id === room.id || (f.id.startsWith("z-rooms") && f.levelId === "L1"))).toEqual([]);
    expect(read.features.some(f => f.id.startsWith("z-rooms") && f.levelId === "L2")).toBe(true);
  });

  it("closes the last story at a roof datum only, not its ceiling", () => {
    const ceiling: Command = { type: "create_level", levelId: "L2C", name: "Ceiling", elevationMm: 6700, buildingStory: false };
    const roof: Command = { type: "create_level", levelId: "Roof", name: "Roof", elevationMm: 8000, buildingStory: false };
    const tops = (...commands: Command[]) => readSiteZones(marked(commands)).features.filter(f => f.levelId === "L2").map(f => f.topMm);
    expect(tops(ceiling)).toEqual([null, null]);
    expect(tops(ceiling, roof)).toEqual([8000, 8000]);
  });

  it("preserves future zone kinds and additive fields on read", () => {
    const feature = {
      type: "Feature", id: "f", metadata: { updated: true }, geometry: { type: "Point", coordinates: [4, 8] },
      properties: { name: "Entry", kind: "future", level: "L1", bottom: 1, top: null, source_ids: ["f"], confidence: 1 },
    };
    expect(readSiteZonesGeoJson(JSON.stringify({ type: "FeatureCollection", features: [feature] })).features).toEqual([feature]);
  });

  it("filters by kind and level in the features and in what it skips alike", () => {
    const m = marked([mark(["slab-2"], "hazard")]);
    expect(readSiteZones(m).skipped).toEqual([expect.stringContaining("slab-2")]);
    const l1 = readSiteZones(m, { levelIds: ["L1"] });
    expect(l1.skipped).toEqual([]);
    expect(l1.features.map((f) => f.id)).toEqual(["z-crane", "z-rooms@L1", "z-muster", "level-boundary:L1"]);
    const musterOnly = readSiteZones(m, { kinds: ["muster"] });
    expect(musterOnly).toEqual({ features: [expect.objectContaining({ id: "z-muster" })], skipped: [] });
  });

  it("names every marked element it can't read instead of dropping it", () => {
    const full = marked([
      mark(["sp-elec"], "hazard", { [SITE_ZONE_FROM_KEY]: "2027-06-01", [SITE_ZONE_TO_KEY]: "2027-05-01" }),
      mark(["z-muster"], "assembly"),
    ]);
    // A peer's model where a member space is already gone (the zone still names it).
    const { "sp-elec2": _gone, ...rest } = full.elements;
    const m: ModelState = { ...full, elements: rest };
    const { features, skipped } = readSiteZones(m);
    expect(skipped).toEqual([
      expect.stringMatching(/101 Electrical \(sp-elec\): its window ends \(2027-05-01\) before it starts \(2027-06-01\)\. Nothing was exported/),
      expect.stringMatching(/Muster point M-1 \(z-muster\): site_safety.zone is "assembly", not one of restricted, hazard, muster, level_boundary/),
      expect.stringMatching(/Electrical rooms \(z-rooms\): its space sp-elec2 is gone\. The rest of it was exported/),
    ]);
    // The rest of a zone of spaces is still written, under its own id now that it is on one level.
    expect(features.map((f) => f.id)).toEqual(["z-crane", "z-rooms", "level-boundary:L1", "level-boundary:L2"]);
  });

  it("writes GeoJSON in the saved projected CRS that reads back to the model within 1 mm", () => {
    const m = marked();
    const { features } = readSiteZones(m);
    const out = exportTo(SITE_ZONES_GEOJSON_TARGET.id, input(m, features, "stage-2"));
    expect(out.row.fileName).toBe("stage-2.geojson");
    expect(out.row.counts).toEqual({ zones: 6, restricted: 3, hazard: 0, muster: 1, level_boundary: 2 });
    expect(out.row.summary).toContain(`model revision ${m.revision}`);
    expect(out.row.warnings[0]).toMatch(/EPSG:25832 easting and northing in m, not WGS 84/);
    const text = new TextDecoder().decode(out.bytes);
    const file = readSiteZonesGeoJson(text);
    expect(file.crs).toBe("urn:ogc:def:crs:EPSG::25832");
    expect(file.revision).toBe(m.revision);
    const found = layoutBasisOf(m);
    if ("problem" in found) throw new Error(found.problem);
    for (const f of file.features) {
      const source = features.find((s) => s.id === f.id)!;
      expect(f.properties).toMatchObject({ name: source.name, kind: source.kind, level: source.levelName });
      if (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon") {
        const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
        polys.forEach(([ring], i) => {
          // Closed and counter-clockwise, as RFC 7946 asks.
          expect(ring![0]).toEqual(ring![ring!.length - 1]);
          let a = 0;
          for (let k = 0; k + 1 < ring!.length; k++) a += ring![k]![0] * ring![k + 1]![1] - ring![k + 1]![0] * ring![k]![1];
          expect(a).toBeGreaterThan(0);
          ring!.slice(0, -1).forEach(([e, n], k) => {
            const back = layoutPointFromSite(found.basis, { easting: e, northing: n, elevation: 0 });
            const p = source.polygons[i]![k]!;
            expect(Math.hypot(back.x - p.x, back.y - p.y)).toBeLessThan(1);
          });
        });
      }
    }
    // The muster zone is the point people gather at: its centre.
    const muster = file.features.find((f) => f.id === "z-muster")!;
    expect(muster.geometry.type).toBe("Point");
    const [e, n] = muster.geometry.coordinates as readonly [number, number];
    const back = layoutPointFromSite(found.basis, { easting: e, northing: n, elevation: 0 });
    expect(Math.hypot(back.x + 9_000, back.y + 9_000)).toBeLessThan(1);
    // Floor ranges in the vertical datum: project zero is 42 m.
    expect(file.features.find((f) => f.id === "level-boundary:L1")?.properties).toMatchObject({ bottom: 42, top: 46 });
    expect(file.features.find((f) => f.id === "level-boundary:L2")?.properties).toMatchObject({ bottom: 46, top: null });
    expect(file.features.find((f) => f.id === "z-crane")?.properties).toMatchObject({ bottom: 42, top: 72, from: "2027-03-01", to: "2027-06-30T17:00Z", source_ids: ["z-crane"] });
  });

  it("keeps a muster point inside a concave zone, takes the largest outline and rejects crossing edges", () => {
    const l = [[0, 0], [5000, 0], [5000, 1000], [1000, 1000], [1000, 5000], [0, 5000]].map(([x, y]) => ({ x: Number(x), y: Number(y) }));
    const point = siteZoneCentroid(l);
    expect(point.x > 0 && point.y > 0 && point.x < 5000 && point.y < 5000 && (point.x < 1000 || point.y < 1000)).toBe(true);
    expect(siteZoneCentre({ polygons: [square(5000, 5000, 100), l] })).toEqual(point);
    expect(siteZoneRing([{ x: 0, y: 0 }, { x: 800, y: 1000 }, { x: 0, y: 1000 }, { x: 400, y: 0 }])).toBeNull();
    expect(siteZoneWindowProblems({ from: "2027-02-29" })).toHaveLength(1);
    expect(siteZoneWindowProblems({ from: "2028-02-29" })).toEqual([]);
    const m = marked();
    const [first] = readSiteZones(m).features;
    expect(() => exportTo(SITE_ZONES_GEOJSON_TARGET.id, input(m, [{ ...first!, sourceIds: [42] } as never]))).toThrow(/sourceIds/);
  });

  it("refuses a model with no saved survey basis and writes nothing", () => {
    const m = marked([], []);
    const { features } = readSiteZones(m);
    expect(features.length).toBe(6);
    expect(() => exportTo(SITE_ZONES_GEOJSON_TARGET.id, input(m, features))).toThrow(LAYOUT_BASIS_MISSING);
  });

  it("refuses an empty, missing or broken zone list in words", () => {
    const m = marked();
    expect(() => exportTo(SITE_ZONES_GEOJSON_TARGET.id, input(m, []))).toThrow("There are no zones to write. Nothing was written.");
    expect(() => exportTo(SITE_ZONES_GEOJSON_TARGET.id, { ...input(m, []), options: {} })).toThrow(/needs its zones/);
    const [first] = readSiteZones(m).features;
    expect(siteZoneProblems([first!, first!])).toEqual([expect.stringContaining("repeats the id")]);
    expect(siteZoneProblems([{ ...first!, polygons: [[{ x: 0, y: 0 }, { x: 1, y: 0 }]] }])).toEqual([expect.stringContaining("at least one outline")]);
    expect(siteZoneProblems([{ ...first!, topMm: first!.bottomMm }])).toEqual([expect.stringContaining("top above its bottom")]);
    expect(siteZoneProblems([{ ...first!, kind: "keep_out" as never }])).toEqual([expect.stringContaining("needs a kind")]);
  });

  it("follows the model: moving the survey basis moves every coordinate", () => {
    const m = marked();
    const before = readSiteZonesGeoJson(new TextDecoder().decode(exportTo(SITE_ZONES_GEOJSON_TARGET.id, input(m, readSiteZones(m).features)).bytes));
    const moved = run(m, [{ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_010_000, northSouth: 5_400_000_000, elevation: 42_000 } }]);
    const after = readSiteZonesGeoJson(new TextDecoder().decode(exportTo(SITE_ZONES_GEOJSON_TARGET.id, input(moved, readSiteZones(moved).features)).bytes));
    const at = (f: typeof before) => f.features.find((x) => x.id === "z-muster")!.geometry.coordinates as readonly [number, number];
    expect(at(after)[0] - at(before)[0]).toBeCloseTo(10, 3);
    expect(at(after)[1]).toBeCloseTo(at(before)[1], 4);
  });

  it("writes linear zone features as LineString and MultiLineString in the saved projected CRS", () => {
    const m = marked();
    const found = layoutBasisOf(m);
    if ("problem" in found) throw new Error(found.problem);
    const singleLine: SiteZoneFeature = {
      id: "line-hazard-1",
      name: "Edge hazard north",
      kind: "hazard",
      levelId: "L2",
      levelName: "Level 2",
      polygons: [],
      lines: [[{ x: 0, y: 20_000 }, { x: 20_000, y: 20_000 }]],
      bottomMm: 0,
      topMm: 4_000,
      sourceIds: ["slab-2"],
    };
    const multiLine: SiteZoneFeature = {
      id: "line-hazard-2",
      name: "Edge hazard east-west",
      kind: "hazard",
      levelId: "L2",
      levelName: "Level 2",
      polygons: [],
      lines: [
        [{ x: 0, y: 0 }, { x: 0, y: 10_000 }, { x: 0, y: 20_000 }],
        [{ x: 20_000, y: 0 }, { x: 20_000, y: 20_000 }],
      ],
      bottomMm: 0,
      topMm: 4_000,
      sourceIds: ["slab-2"],
    };
    const combined = [...readSiteZones(m).features, singleLine, multiLine];
    const out = exportTo(SITE_ZONES_GEOJSON_TARGET.id, input(m, combined, "with-lines"));
    expect(out.row.counts).toEqual({ zones: 8, restricted: 3, hazard: 2, muster: 1, level_boundary: 2 });
    const file = readSiteZonesGeoJson(new TextDecoder().decode(out.bytes));

    const f1 = file.features.find((f) => f.id === "line-hazard-1")!;
    expect(f1.geometry.type).toBe("LineString");
    expect(f1.properties).toMatchObject({ name: "Edge hazard north", kind: "hazard", level: "Level 2", bottom: 42, top: 46, source_ids: ["slab-2"] });
    const coords1 = f1.geometry.coordinates as readonly (readonly [number, number])[];
    expect(coords1).toHaveLength(2);
    coords1.forEach(([e, n], idx) => {
      const back = layoutPointFromSite(found.basis, { easting: e, northing: n, elevation: 0 });
      const orig = singleLine.lines![0]![idx]!;
      expect(Math.hypot(back.x - orig.x, back.y - orig.y)).toBeLessThan(1);
    });

    const f2 = file.features.find((f) => f.id === "line-hazard-2")!;
    expect(f2.geometry.type).toBe("MultiLineString");
    const coords2 = f2.geometry.coordinates as readonly (readonly (readonly [number, number])[])[];
    expect(coords2).toHaveLength(2);
    expect(coords2[0]).toHaveLength(3);
    expect(coords2[1]).toHaveLength(2);
    expect(siteZoneCentre(singleLine)).toEqual({ x: 10_000, y: 20_000 });
    expect(siteZoneCentre({ polygons: [], lines: [[{ x: 0, y: 0 }, { x: 2000, y: 0 }], [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 10_000 }]] })).toEqual({ x: 10_000, y: 0 });
  });

  it("validates polylines cleanly and refuses degenerate, mixed, oversized or muster linear features", () => {
    expect(siteZoneLine([{ x: 0, y: 0 }])).toBeNull();
    expect(siteZoneLine([{ x: 0, y: 0 }, { x: 0, y: 0 }])).toBeNull();
    expect(siteZoneLine([{ x: 0, y: 0 }, { x: 0.2, y: 0 }])).toBeNull();
    expect(siteZoneLine([{ x: 0, y: 0 }, { x: Number.NaN, y: 1000 }])).toBeNull();
    expect(siteZoneLine(Array.from({ length: MAX_SITE_ZONE_VERTICES + 1 }, (_, i) => ({ x: i * 100, y: 0 })))).toBeNull();
    expect(siteZoneLine([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1000, y: 0 }])).toEqual([{ x: 0, y: 0 }, { x: 1000, y: 0 }]);

    const base: SiteZoneFeature = {
      id: "lin-1",
      name: "Linear hazard",
      kind: "hazard",
      levelId: "L1",
      levelName: "Level 1",
      polygons: [],
      lines: [[{ x: 0, y: 0 }, { x: 5000, y: 0 }]],
      bottomMm: 0,
      topMm: 3000,
      sourceIds: ["s1"],
    };
    expect(siteZoneProblems([base])).toEqual([]);
    expect(siteZoneProblems([{ ...base, lines: [] }])).toEqual([expect.stringContaining("at least one outline")]);
    expect(siteZoneProblems([{ ...base, polygons: [square(0, 0, 2000)] }])).toEqual([expect.stringContaining("both outlines and polylines")]);
    expect(siteZoneProblems([{ ...base, kind: "muster" }])).toEqual([expect.stringContaining("muster zone")]);
    expect(siteZoneProblems([{ ...base, lines: [[{ x: 0, y: 0 }, { x: 0, y: 0 }]] }])).toEqual([expect.stringContaining("polylines of 2")]);
  });
});
