// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  asRevision,
  executeCommand,
  siteOf,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Vec2,
} from "../src";
import {
  KML_GEO_ORIGIN_MISSING,
  KML_ZONES_EXPORT_TARGET,
  KML_ZONES_MEDIA_TYPE,
  KML_ZONES_NAMESPACE,
  KML_ZONES_SCHEMA,
  SITE_ZONES_GEOJSON_TARGET,
  SITE_ZONE_FROM_KEY,
  SITE_ZONE_KEY,
  SITE_ZONE_STAGE_KEY,
  SITE_ZONE_TO_KEY,
  exportReportOf,
  exportTargetDeterminismProblem,
  exportTo,
  kmlGeoAnchorOf,
  layoutBasisOf,
  layoutPointFromSite,
  readSiteZones,
  readSiteZonesGeoJson,
  readSiteZonesKml,
  writeSiteZonesKml,
  type KmlZoneFeature,
} from "../src/formats";
import { localSiteMmToWgs84, wgs84ToLocalSiteMm } from "../src/site-context-ingestion";

const square = (x: number, y: number, s: number): Vec2[] => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
];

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

const geoLocationCmd = (elevationMm?: number): Command => ({
  type: "set_site_location",
  location: {
    latitudeDeg: 37.5407,
    longitudeDeg: -77.436,
    ...(elevationMm !== undefined ? { elevationMm } : {}),
    timeZoneOffsetHours: -5,
    label: "Richmond, VA",
  },
});

const surveyAndGeo: readonly Command[] = [
  {
    type: "set_site_crs",
    crs: {
      crsCode: "EPSG:25832",
      crsLabel: "ETRS89 / UTM zone 32N",
      horizontalDatum: "ETRS89",
      verticalDatum: "NAVD88",
      linearUnit: "m",
      gridScaleFactor: 1,
    },
  },
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 50_000 } },
  { type: "set_true_north", angleDeg: 25 } as Command,
  geoLocationCmd(50_000),
];

function buildModel(extra: readonly Command[] = [], siteCmds: readonly Command[] = surveyAndGeo): ModelState {
  const empty: ModelState = { modelId: "kml-zones-2283", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    { type: "create_element", elementId: "slab-1", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(0, 0, 20_000) } },
    { type: "create_element", elementId: "slab-1b", kind: "slab", levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(20_000, 0, 5_000) } },
    { type: "create_element", elementId: "slab-2", kind: "slab", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: square(0, 0, 20_000) } },
    { type: "create_zone", zoneId: "z-crane", name: "Zone A & <B> \"North\" '1'", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(30_000, 0, 10_000), topMm: 28_000 } } as Command,
    { type: "create_zone", zoneId: "z-excav", name: "Excavation Pit", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(5_000, 25_000, 8_000), bottomMm: -2000, topMm: 1000 } } as Command,
    { type: "create_zone", zoneId: "z-muster", name: "Muster Point M-1", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: square(-10_000, -10_000, 2_000) } } as Command,
    { type: "create_zone", zoneId: "z-l2-keepout", name: "L2 Keep Out", purpose: "firm:site_logistics", outline: { levelId: "L2", outline: square(2_000, 2_000, 6_000) } } as Command,
    { type: "add_construction_stage", stageId: "st-frame", name: "Frame & Hoist", order: 1, plannedStart: "2027-04-01", plannedFinish: "2027-05-15" } as Command,
    ...extra,
    ...siteCmds,
  ]);
}

const markedModel = (extra: readonly Command[] = [], siteCmds?: readonly Command[]) =>
  buildModel(
    [
      mark(["z-crane"], "restricted", { [SITE_ZONE_STAGE_KEY]: "st-frame" }),
      mark(["z-excav"], "hazard", { [SITE_ZONE_FROM_KEY]: "2027-03-01", [SITE_ZONE_TO_KEY]: "2027-03-31" }),
      mark(["z-muster"], "muster"),
      mark(["z-l2-keepout"], "restricted"),
      mark(["slab-1", "slab-1b", "slab-2"], "level_boundary"),
      ...extra,
    ],
    siteCmds,
  );

const exportInput = (
  model: ModelState,
  zones: readonly KmlZoneFeature[],
  extraOptions: Readonly<Record<string, unknown>> = {},
  fileName?: string,
) => ({
  model,
  project: { id: "proj-2283", name: "Safety Site" },
  timeStamp: "2027-01-15T12:00:00Z",
  scope: { kind: "model" } as const,
  options: { zones, ...extraOptions },
  ...(fileName ? { fileName } : {}),
});

describe("OGC KML 2.2 site safety zones export (kml-zones, #2283)", () => {
  it("writes valid OGC KML 2.2 with multi-level folders, styles, 3D elevation, ExtendedData, XML escaping and deterministic output", () => {
    const model = markedModel();
    const { features } = readSiteZones(model);
    const enriched: KmlZoneFeature[] = features.map((f) =>
      f.id === "z-crane" ? { ...f, notes: "Keep clear: load < 5t & rigging > 2m" } : f,
    );

    const out = exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(model, enriched, {}, "site-zones"));
    expect(out.row.fileName).toBe("site-zones.kml");
    expect(out.row.mediaType).toBe(KML_ZONES_MEDIA_TYPE);
    expect(out.row.schema).toBe(KML_ZONES_SCHEMA);
    expect(out.row.counts).toEqual({
      zones: 6,
      folders: 2,
      restricted: 2,
      hazard: 1,
      muster: 1,
      level_boundary: 2,
    });
    expect(out.row.byEntity).toEqual({
      Folder: 2,
      Placemark: 6,
      Polygon: 6,
      LinearRing: 6,
      Point: 1,
    });
    expect(out.row.warnings).toEqual([]);

    const xml = new TextDecoder().decode(out.bytes);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">')).toBe(true);
    // Verify XML escaping in raw text for special characters.
    expect(xml).toContain("Zone A &amp; &lt;B&gt; &quot;North&quot; &apos;1&apos;");
    expect(xml).toContain("Keep clear: load &lt; 5t &amp; rigging &gt; 2m");

    // Round-trip parse & verify every detail.
    const parsed = readSiteZonesKml(xml);
    expect(parsed.namespace).toBe(KML_ZONES_NAMESPACE);
    expect(parsed.name).toBe("site-zones");
    expect(parsed.extendedData).toMatchObject({
      model_id: "kml-zones-2283",
      model_revision: String(model.revision),
      crs: "WGS84 (EPSG:4326)",
      origin_latitude_deg: "37.5407",
      origin_longitude_deg: "-77.436",
      origin_elevation_m: "50",
      true_north_deg: "25",
      altitude_mode: "absolute",
      vertical_datum: "NAVD88",
      site_crs: "EPSG:25832",
      timestamp: "2027-01-15T12:00:00Z",
    });
    expect(parsed.styleIds).toEqual(["zone-restricted", "zone-hazard", "zone-muster", "zone-level_boundary"]);
    expect(parsed.folders.map((f) => f.name)).toEqual(["Level 1", "Level 2"]);

    const l1 = parsed.folders[0]!;
    const cranePm = l1.placemarks.find((p) => p.id === "z-crane")!;
    expect(cranePm.name).toBe('Zone A & <B> "North" \'1\'');
    expect(cranePm.styleUrl).toBe("#zone-restricted");
    expect(cranePm.timeSpan).toEqual({ begin: "2027-04-01", end: "2027-05-15" });
    expect(cranePm.extendedData).toMatchObject({
      id: "z-crane",
      kind: "restricted",
      level: "Level 1",
      elevation_m: "50",
      top_elevation_m: "78",
      area_m2: "100",
      stage: "Frame & Hoist",
      stage_id: "st-frame",
      notes: "Keep clear: load < 5t & rigging > 2m",
    });
    expect(cranePm.polygons).toHaveLength(1);
    expect(cranePm.polygons[0]!.extrude).toBe(true);
    expect(cranePm.polygons[0]!.altitudeMode).toBe("absolute");
    // Closed ring with first === last vertex and altitude = 78 m MSL.
    const ring = cranePm.polygons[0]!.outerRing;
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(ring.every(([, , alt]) => alt === 78)).toBe(true);

    // Multi-polygon level boundary (2 slabs on Level 1).
    const l1Boundary = l1.placemarks.find((p) => p.id === "level-boundary:L1")!;
    expect(l1Boundary.polygons).toHaveLength(2);
    expect(l1Boundary.extendedData.area_m2).toBe("425");

    // Muster point emitted as <Point> at 50 m MSL.
    const musterPm = l1.placemarks.find((p) => p.id === "z-muster")!;
    expect(musterPm.points).toHaveLength(1);
    expect(musterPm.polygons).toHaveLength(0);
    expect(musterPm.points[0]!.altitudeMode).toBe("absolute");
    expect(musterPm.points[0]!.coordinate[2]).toBe(50);

    // Deterministic output check.
    expect(exportTargetDeterminismProblem(KML_ZONES_EXPORT_TARGET.id, exportInput(model, enriched, {}, "site-zones"))).toBeNull();
  });

  it("supports polygon holes (<innerBoundaryIs>), clockwise hole winding, and net area", () => {
    const model = markedModel();
    const anchorRes = kmlGeoAnchorOf(model);
    if ("problem" in anchorRes) throw new Error(anchorRes.problem);

    const zoneWithHole: KmlZoneFeature = {
      id: "z-courtyard",
      name: "Perimeter Work Zone",
      kind: "restricted",
      levelId: "L1",
      levelName: "Level 1",
      polygons: [square(0, 0, 20_000)],
      holes: [[square(5_000, 5_000, 4_000)]],
      bottomMm: 0,
      topMm: 4_000,
      sourceIds: ["z-courtyard"],
    };

    const kml = writeSiteZonesKml(anchorRes.anchor, [zoneWithHole], {
      name: "holes-test",
      modelId: model.modelId,
      revision: model.revision,
      timeStamp: "2027-01-15T12:00:00Z",
    });
    const parsed = readSiteZonesKml(kml.text);
    const pm = parsed.folders[0]!.placemarks[0]!;
    expect(pm.extendedData.area_m2).toBe("384"); // 400 m2 - 16 m2
    expect(pm.polygons).toHaveLength(1);
    const poly = pm.polygons[0]!;
    expect(poly.innerRings).toHaveLength(1);
    const inner = poly.innerRings[0]!;
    expect(inner).toHaveLength(5);
    expect(inner[0]).toEqual(inner[inner.length - 1]);
    // Outer ring CCW (> 0), inner hole CW (< 0) in lon/lat space per OGC KML 2.2.
    const signed = (coords: readonly (readonly [number, number, number])[]) => {
      let a = 0;
      for (let i = 0; i + 1 < coords.length; i++) {
        a += coords[i]![0] * coords[i + 1]![1] - coords[i + 1]![0] * coords[i]![1];
      }
      return a;
    };
    expect(signed(poly.outerRing)).toBeGreaterThan(0);
    expect(signed(inner)).toBeLessThan(0);
  });

  it("uses clampToGround when site.location.elevationMm is absent and groups by kind when requested", () => {
    const model = markedModel([], [geoLocationCmd(undefined)]);
    const { features } = readSiteZones(model);
    const out = exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(model, features, { groupBy: "kind" }));
    expect(out.row.warnings.some((w) => w.includes("clampToGround"))).toBe(true);
    const parsed = readSiteZonesKml(new TextDecoder().decode(out.bytes));
    expect(parsed.extendedData.altitude_mode).toBe("clampToGround");
    expect(parsed.folders.map((f) => f.name)).toEqual([
      "Restricted zones",
      "Hazard zones",
      "Muster zones",
      "Level boundaries",
    ]);
    const poly = parsed.folders[0]!.placemarks[0]!.polygons[0]!;
    expect(poly.altitudeMode).toBe("clampToGround");
    expect(poly.extrude).toBe(false);
    expect(poly.outerRing.every(([, , alt]) => alt === 0)).toBe(true);
  });

  it("matches site-zones-geojson geometry and round-trips every vertex to model coordinates within 1 mm", () => {
    const model = markedModel();
    const { features } = readSiteZones(model);
    const kmlOut = exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(model, features));
    const geoOut = exportTo(SITE_ZONES_GEOJSON_TARGET.id, exportInput(model, features));

    const kml = readSiteZonesKml(new TextDecoder().decode(kmlOut.bytes));
    const geo = readSiteZonesGeoJson(new TextDecoder().decode(geoOut.bytes));

    const anchorRes = kmlGeoAnchorOf(model);
    if ("problem" in anchorRes) throw new Error(anchorRes.problem);
    const basisRes = layoutBasisOf(model);
    if ("problem" in basisRes) throw new Error(basisRes.problem);

    const kmlById = new Map(kml.folders.flatMap((f) => f.placemarks).map((p) => [p.id, p]));
    expect(kmlById.size).toBe(geo.features.length);

    for (const gf of geo.features) {
      const pm = kmlById.get(gf.id);
      expect(pm).toBeDefined();
      expect(pm!.extendedData.kind).toBe(gf.properties.kind);
      expect(pm!.extendedData.level).toBe(gf.properties.level);
      expect(Number(pm!.extendedData.elevation_m)).toBeCloseTo(gf.properties.bottom, 3);
      if (gf.properties.top !== null) {
        expect(Number(pm!.extendedData.top_elevation_m)).toBeCloseTo(gf.properties.top, 3);
      }

      if (gf.geometry.type === "Point") {
        const [ge, gn] = gf.geometry.coordinates;
        const geoLocal = layoutPointFromSite(basisRes.basis, { easting: ge, northing: gn, elevation: 0 });
        const [lon, lat] = pm!.points[0]!.coordinate;
        const kmlLocal = wgs84ToLocalSiteMm(lat, lon, anchorRes.anchor.origin);
        expect(Math.hypot(kmlLocal.x - geoLocal.x, kmlLocal.y - geoLocal.y)).toBeLessThan(1);
      } else if (gf.geometry.type === "Polygon" || gf.geometry.type === "MultiPolygon") {
        const geoPolys = gf.geometry.type === "Polygon" ? [gf.geometry.coordinates] : gf.geometry.coordinates;
        expect(pm!.polygons).toHaveLength(geoPolys.length);
        geoPolys.forEach(([geoRing], pIdx) => {
          const kmlRing = pm!.polygons[pIdx]!.outerRing;
          expect(kmlRing).toHaveLength(geoRing!.length);
          geoRing!.slice(0, -1).forEach(([ge, gn], vIdx) => {
            const geoLocal = layoutPointFromSite(basisRes.basis, { easting: ge, northing: gn, elevation: 0 });
            const [lon, lat] = kmlRing[vIdx]!;
            const kmlLocal = wgs84ToLocalSiteMm(lat, lon, anchorRes.anchor.origin);
            expect(Math.hypot(kmlLocal.x - geoLocal.x, kmlLocal.y - geoLocal.y)).toBeLessThan(1);
            // Forward check matches localSiteMmToWgs84 directly.
            const expectedWgs = localSiteMmToWgs84(geoLocal.x, geoLocal.y, anchorRes.anchor.origin);
            expect(Math.abs(lon - expectedWgs.longitudeDeg)).toBeLessThan(1e-7);
            expect(Math.abs(lat - expectedWgs.latitudeDeg)).toBeLessThan(1e-7);
          });
        });
      }
    }
  });

  it("supports report(input) preflight with exact parity against write(input)", () => {
    const model = markedModel();
    const { features } = readSiteZones(model);
    const inp = exportInput(model, features, {}, "preflight.kml");

    const rep = exportReportOf(KML_ZONES_EXPORT_TARGET.id, inp);
    const written = exportTo(KML_ZONES_EXPORT_TARGET.id, inp);

    expect(rep.summary).toBe(written.row.summary);
    expect(rep.warnings).toEqual(written.row.warnings);
    expect(rep.counts).toEqual(written.row.counts);
    expect(rep.byEntity).toEqual(written.row.byEntity);
    expect(rep.schema).toBe(written.row.schema);
    expect(rep.elementIdentities).toEqual(Object.fromEntries(features.map((f) => [f.id, f.id])));
  });

  it("fails closed on missing WGS84 geographic anchor, non-finite coordinates, invalid rings/holes, or bad options", () => {
    // Model with survey CRS only, no WGS84 site.location -> must refuse!
    const noGeoModel = markedModel([], [
      {
        type: "set_site_crs",
        crs: { crsCode: "EPSG:25832", linearUnit: "m" },
      },
      { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } },
    ]);
    const { features } = readSiteZones(noGeoModel);
    expect(() => exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(noGeoModel, features))).toThrow(KML_GEO_ORIGIN_MISSING);
    expect(() => exportReportOf(KML_ZONES_EXPORT_TARGET.id, exportInput(noGeoModel, features))).toThrow(KML_GEO_ORIGIN_MISSING);

    const model = markedModel();
    const valid = readSiteZones(model).features;

    // Missing or empty zones.
    expect(() => exportTo(KML_ZONES_EXPORT_TARGET.id, { ...exportInput(model, []), options: {} })).toThrow(/needs its zones/);
    expect(() => exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(model, []))).toThrow(/no zones to write/);

    // Non-finite polygon vertex.
    const badVertex: KmlZoneFeature = {
      ...valid[0]!,
      polygons: [[{ x: Number.NaN, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }]],
    };
    expect(() => exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(model, [badVertex]))).toThrow(/Invalid zone data|finite/);

    // Invalid hole (self-intersecting / degenerate).
    const badHole: KmlZoneFeature = {
      ...valid[0]!,
      holes: [[[{ x: 0, y: 0 }, { x: 100, y: 0 }]]],
    };
    expect(() => exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(model, [badHole]))).toThrow(/invalid polygon hole/);

    // Invalid groupBy option.
    expect(() => exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(model, valid, { groupBy: "floor" }))).toThrow(/groupBy/);

    // Corrupt non-finite site origin directly on model state.
    const corruptSite = {
      ...model,
      elements: {
        ...model.elements,
        site: {
          ...siteOf(model),
          id: "site",
          version: 1,
          authoredRev: {},
          partition: "global",
          location: { latitudeDeg: Number.NaN, longitudeDeg: -77.436 },
        },
      },
    } as unknown as ModelState;
    expect(() => exportTo(KML_ZONES_EXPORT_TARGET.id, exportInput(corruptSite, valid))).toThrow(KML_GEO_ORIGIN_MISSING);
  });
});
