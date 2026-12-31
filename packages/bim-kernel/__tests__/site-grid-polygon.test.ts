/**
 * @jest-environment node
 *
 * One polygon from a GeoJSON or WKT file in the site's projected grid, placed
 * through the saved site frame used by field layout and site zones. The file text is untrusted, so every malformed or
 * out-of-scope file is refused with a plain reason.
 */
import { DEFAULT_SITE, epsgCodeOf, gridToModel, outlineCornerGap, outlineEdgeGap, readSiteGridPolygon, siteMapConversion, SITE_GRID_POLYGON_MAX_BYTES, SITE_GRID_POLYGON_MAX_VERTICES, type SiteFrame, type Vec2 } from "../src";
import { writeSiteZonesGeoJson } from "../src/formats";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const BASE_E = 1_500_000;
const BASE_N = 2_000_000;

function siteModel(over: Partial<SiteFrame> = {}, crs: Partial<NonNullable<SiteFrame["crs"]>> = {}) {
  const site = {
    ...DEFAULT_SITE,
    id: "site",
    kind: "site" as const,
    basePointShared: { eastWest: BASE_E * FTUS, northSouth: BASE_N * FTUS, elevation: 0 },
    trueNorthDeg: 30,
    crs: { crsCode: "EPSG:2283", linearUnit: "ftUS" as const, gridScaleFactor: 0.99995, ...crs },
    ...over,
  };
  return { elements: { site } as Record<string, { readonly kind: string }> };
}

/** Map-conversion cross-check for a project with its base point at the internal origin. */
function toGridFt(site: SiteFrame, p: Vec2): readonly [number, number] {
  const m = siteMapConversion(site);
  const e = m.eastings + m.scale * (m.xAxisAbscissa * p.x - m.xAxisOrdinate * p.y) / 1000;
  const n = m.northings + m.scale * (m.xAxisOrdinate * p.x + m.xAxisAbscissa * p.y) / 1000;
  return [(e * 1000) / FTUS, (n * 1000) / FTUS];
}

const PARCEL: readonly Vec2[] = [{ x: 0, y: 0 }, { x: 30_000, y: 0 }, { x: 30_000, y: 18_000 }, { x: 0, y: 18_000 }];
const wkt = (ring: readonly (readonly [number, number])[]) => `POLYGON ((${[...ring, ring[0]!].map(([e, n]) => `${e} ${n}`).join(", ")}))`;
const geojson = (ring: readonly (readonly [number, number])[], crs: string | null = "urn:ogc:def:crs:EPSG::2283") => JSON.stringify({
  type: "FeatureCollection",
  ...(crs ? { crs: { type: "name", properties: { name: crs } } } : {}),
  features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!]] } }],
});

describe("readSiteGridPolygon", () => {
  const model = siteModel();
  const site = model.elements.site as unknown as SiteFrame;
  const ring = PARCEL.map((p) => toGridFt(site, p));

  it("recovers the model corners when the base point is the internal origin", () => {
    for (const p of PARCEL) {
      const [e, n] = toGridFt(site, p);
      const back = gridToModel(site, { easting: e * FTUS, northing: n * FTUS });
      expect(back.x).toBeCloseTo(p.x, 3);
      expect(back.y).toBeCloseTo(p.y, 3);
    }
  });

  it("reads the same parcel from WKT and GeoJSON, measures it on the ground and leaves the model alone", () => {
    const before = JSON.stringify(model);
    const fromWkt = readSiteGridPolygon(model, wkt(ring), { fileName: "parcel.wkt", crsCode: "EPSG:2283" });
    const fromJson = readSiteGridPolygon(model, geojson(ring), { fileName: "parcel.geojson", crsCode: "http://www.opengis.net/def/crs/EPSG/0/2283" });
    expect(JSON.stringify(model)).toBe(before);
    expect(fromWkt).toMatchObject({ format: "wkt", crsCode: "EPSG:2283", linearUnit: "ftUS", gridScaleFactor: 0.99995, vertices: 4, areaM2: 540, perimeterM: 96 });
    expect(fromJson.format).toBe("geojson");
    expect(fromJson.model).toEqual(fromWkt.model);
    fromWkt.model.forEach((p, i) => {
      expect(p.x).toBeCloseTo(PARCEL[i]!.x, 2);
      expect(p.y).toBeCloseTo(PARCEL[i]!.y, 2);
    });
    // Grid positions are the file's, in mm: the scale factor is undone only for the model points.
    expect(fromWkt.grid[0]!.easting).toBeCloseTo(ring[0]![0] * FTUS, 2);
  });

  it("measures the gap to a parcel already drawn against the tolerance", () => {
    const zone = (dx: number) => ({ kind: "zone", bounds: { kind: "outline", levelId: "L1", outline: PARCEL.map((p) => ({ x: p.x + dx, y: p.y })) } });
    const withZones = { elements: { ...model.elements, close: zone(4), off: zone(60) } };
    expect(readSiteGridPolygon(withZones, wkt(ring), { fileName: "p.wkt", crsCode: "EPSG:2283", compareZoneId: "close" }).comparison)
      .toEqual({ zoneId: "close", toleranceMm: 10, maxGapMm: 4, maxEdgeGapMm: 4, class: "within_tolerance" });
    expect(readSiteGridPolygon(withZones, wkt(ring), { fileName: "p.wkt", crsCode: "EPSG:2283", compareZoneId: "off", toleranceMm: 100 }).comparison)
      .toMatchObject({ maxGapMm: 60, maxEdgeGapMm: 60, class: "within_tolerance" });
    expect(readSiteGridPolygon(withZones, wkt(ring), { fileName: "p.wkt", crsCode: "EPSG:2283", compareZoneId: "off" }).comparison)
      .toMatchObject({ maxEdgeGapMm: 60, class: "outside_tolerance" });
    expect(() => readSiteGridPolygon(withZones, wkt(ring), { fileName: "p.wkt", crsCode: "EPSG:2283", compareZoneId: "nope" })).toThrow(/isn't an outlined zone/);
    expect(() => readSiteGridPolygon(withZones, wkt(ring), { fileName: "p.wkt", crsCode: "EPSG:2283", compareZoneId: "close", toleranceMm: 0 })).toThrow(/positive tolerance/);
    expect(outlineCornerGap(PARCEL, PARCEL)).toBe(0);
    expect(outlineEdgeGap(PARCEL, PARCEL)).toBe(0);
  });

  it("classifies single-parcel comparison by exact edge-to-edge gap even when every corner coincides", () => {
    // Two 5-vertex simple polygons sharing the exact same 5 corners:
    // polygon A puts the V-notch along the top edge, polygon B along the bottom edge.
    // Every corner of A is a corner of B (maxGapMm === 0), yet mid-edges diverge by 2572.479 mm.
    const topNotch: readonly Vec2[] = [
      { x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 6_000 }, { x: 5_000, y: 3_000 }, { x: 0, y: 6_000 },
    ];
    const bottomNotch: readonly Vec2[] = [
      { x: 0, y: 0 }, { x: 5_000, y: 3_000 }, { x: 10_000, y: 0 }, { x: 10_000, y: 6_000 }, { x: 0, y: 6_000 },
    ];
    const expectedEdgeGap = (5_000 * 3_000) / Math.hypot(5_000, 3_000);
    expect(outlineCornerGap(topNotch, bottomNotch)).toBe(0);
    expect(outlineEdgeGap(topNotch, bottomNotch)).toBeCloseTo(expectedEdgeGap, 2);

    const withNotch = {
      elements: {
        ...model.elements,
        drawn: { kind: "zone", bounds: { kind: "outline", levelId: "L1", outline: bottomNotch } },
      },
    };
    const notchRing = topNotch.map((p) => toGridFt(site, p));
    const read = readSiteGridPolygon(withNotch, wkt(notchRing), {
      fileName: "notch.wkt", crsCode: "EPSG:2283", compareZoneId: "drawn", toleranceMm: 10,
    });
    expect(read.comparison).toMatchObject({
      zoneId: "drawn",
      toleranceMm: 10,
      maxGapMm: 0,
      class: "outside_tolerance",
    });
    expect(read.comparison?.maxEdgeGapMm).toBeCloseTo(expectedEdgeGap, 1);
  });

  it("reads the CRS names a file may carry, and nothing else", () => {
    expect(["EPSG:2283", "epsg:2283", "urn:ogc:def:crs:EPSG::2283", "urn:ogc:def:crs:EPSG:9.9:2283", "http://www.opengis.net/def/crs/EPSG/0/2283"].map(epsgCodeOf))
      .toEqual(Array(5).fill("EPSG:2283"));
    expect(["2283", "ESRI:102719", "urn:ogc:def:crs:OGC:1.3:CRS84", "EPSG:22", 2283, null].map(epsgCodeOf)).toEqual(Array(6).fill(null));
  });

  it("refuses another CRS, an unset site and a GeoJSON that names none", () => {
    const read = (text: string, crsCode = "EPSG:2283", fileName = "p.geojson", m = model) => () => readSiteGridPolygon(m, text, { fileName, crsCode });
    expect(read(geojson(ring), "EPSG:2284")).toThrow(/CRS is EPSG:2283, not EPSG:2284. This read doesn't reproject/);
    expect(read(geojson(ring, "EPSG:2284"))).toThrow(/names EPSG:2284, not EPSG:2283/);
    expect(read(geojson(ring, null))).toThrow(/WGS84 longitude and latitude/);
    expect(read(JSON.stringify({ type: "Polygon", crs: { type: "link", properties: {} }, coordinates: [[...ring, ring[0]]] }))).toThrow(/doesn't name an EPSG code/);
    expect(read(wkt(ring), "the site one", "p.wkt")).toThrow(/as an EPSG code/);
    expect(read(wkt(ring), "EPSG:2283", "p.wkt", { elements: {} })).toThrow(/CRS is not set/);
    expect(read(wkt(ring), "EPSG:2283", "p.wkt", siteModel({}, { linearUnit: undefined }))).toThrow(/linear unit/);
    expect(read(wkt(ring), "EPSG:2283", "p.wkt", siteModel({}, { gridScaleFactor: 0 }))).toThrow(/positive grid scale/);
  });

  it("refuses files it can't read safely: wrong type, several features, holes, open, crossing or repeated rings, odd numbers, size", () => {
    const read = (text: string, fileName = "p.geojson") => () => readSiteGridPolygon(model, text, { fileName, crsCode: "EPSG:2283" });
    const crs = { type: "name", properties: { name: "EPSG:2283" } };
    const closed = [...ring, ring[0]!];
    expect(read(wkt(ring), "parcel.kml")).toThrow(/\.geojson, \.json or \.wkt/);
    expect(read("{not json")).toThrow(/valid JSON/);
    expect(read("[1,2]")).toThrow(/one GeoJSON object/);
    expect(read(JSON.stringify({ type: "FeatureCollection", crs, features: [{ geometry: { type: "Polygon", coordinates: [closed] } }, { geometry: { type: "Polygon", coordinates: [closed] } }] }))).toThrow(/holds 2 features/);
    expect(read(JSON.stringify({ type: "FeatureCollection", crs, features: [null] }))).toThrow(/one Polygon/);
    expect(read(JSON.stringify({ type: "MultiPolygon", crs, coordinates: [[closed]] }))).toThrow(/Give one Polygon/);
    expect(read(JSON.stringify({ type: "Polygon", crs, coordinates: [closed, closed] }))).toThrow(/no holes/);
    expect(read(JSON.stringify({ type: "Polygon", crs, coordinates: [closed.map(([e, n]) => [e, n, 0])] }))).toThrow(/two finite numbers/);
    expect(read(JSON.stringify({ type: "Polygon", crs, coordinates: [ring] }))).toThrow(/isn't closed/);
    expect(read(JSON.stringify({ type: "Polygon", crs, coordinates: [[ring[0], ring[1], ring[0]]] }))).toThrow(/at least 3 corners/);
    expect(read(wkt([ring[0]!, ring[2]!, ring[1]!, ring[3]!]), "p.wkt")).toThrow(/crosses itself/);
    expect(read(wkt([ring[0]!, ring[1]!, ring[1]!, ring[2]!, ring[3]!]), "p.wkt")).toThrow(/repeats a corner/);
    expect(read(wkt([ring[0]!, ring[1]!, ring[0]!.map((v) => v + 1e-9) as unknown as readonly [number, number]]), "p.wkt")).toThrow(/no area|repeats a corner/);
    expect(read("POLYGON ((0x1 2, 3 2, 3 4, 0x1 2))", "p.wkt")).toThrow(/two decimal numbers/);
    expect(read("POLYGON ((1 2 3, 3 2 3, 3 4 3, 1 2 3))", "p.wkt")).toThrow(/two decimal numbers/);
    expect(read("POLYGON ((1e999 2, 3 2, 3 4, 1e999 2))", "p.wkt")).toThrow(/finite/);
    expect(read("POLYGON ((0 0, 1 0, 1 1, 0 0), (0 0, 1 0, 1 1, 0 0))", "p.wkt")).toThrow(/one WKT POLYGON/);
    expect(read("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)))", "p.wkt")).toThrow(/one WKT POLYGON/);
    const many = Array.from({ length: SITE_GRID_POLYGON_MAX_VERTICES + 1 }, (_, i) => [BASE_E + Math.cos(i / 200) * 100, BASE_N + Math.sin(i / 200) * 100] as const);
    expect(read(wkt(many), "p.wkt")).toThrow(/more than 1000 corners/);
    expect(read(geojson(many))).toThrow(/more than 1000 corners/);
    expect(read(" ".repeat(SITE_GRID_POLYGON_MAX_BYTES) + wkt(ring), "p.wkt")).toThrow(/larger than 1 MiB/);
    expect(read("é".repeat(SITE_GRID_POLYGON_MAX_BYTES / 2 + 1), "p.wkt")).toThrow(/larger than 1 MiB/);
  });
});

describe("survey files use the same base point as field layout and site zone exports", () => {
  const basePoint = { x: 120_000, y: -90_000, z: 2500 };
  const frame = {
    basePoint, trueNorthDeg: 90,
    basePointShared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 50_000 },
  };
  const crs = { crsCode: "EPSG:25832", linearUnit: "m", gridScaleFactor: 0.9996 } as const;
  const model = siteModel(frame, crs);
  const file = { fileName: "lot.geojson", crsCode: crs.crsCode };
  // Positive model X runs north and positive Y west. Grid lengths 9.996 m
  // and 4.998 m give ground lengths 10 m and 5 m, from the fixed base point.
  const positions = [[500000, 5400000], [500000, 5400009.996], [499995.002, 5400009.996], [499995.002, 5400000]] as const;
  const expected = [{ x: 120000, y: -90000 }, { x: 130000, y: -90000 }, { x: 130000, y: -85000 }, { x: 120000, y: -85000 }];

  it("anchors both file types and the exported zone at the surveyed point even with rotation and grid scale", () => {
    const exported = writeSiteZonesGeoJson({ ...frame, ...crs, surveyPoint: DEFAULT_SITE.surveyPoint }, [{
      id: "lot", name: "Lot", kind: "restricted", levelId: "L1", levelName: "Level 1",
      polygons: [expected], bottomMm: 0, topMm: null, sourceIds: ["lot"],
    }], { name: "Lot" });
    for (const text of [wkt(positions), geojson(positions, crs.crsCode), exported.text]) {
      expect(readSiteGridPolygon(model, text, { ...file, fileName: text.startsWith("POLYGON") ? "lot.wkt" : file.fileName }))
        .toMatchObject({ model: expected, areaM2: 50, perimeterM: 30 });
    }
  });

  it("distinguishes international feet and US survey feet over long baselines", () => {
    for (const [unit, code, distance] of [["ft", "EPSG:2222", 304800], ["ftUS", "EPSG:2283", 304800.61]] as const) {
      const site = siteModel({ basePointShared: DEFAULT_SITE.basePointShared, trueNorthDeg: 0 }, { crsCode: code, linearUnit: unit, gridScaleFactor: 1 });
      expect(readSiteGridPolygon(site, wkt([[0, 0], [1000, 0], [0, 1]]), { fileName: "lot.wkt", crsCode: code }).model[1]?.x).toBeCloseTo(distance, 3);
    }
  });

  it("refuses a conflicting CRS at either nested GeoJSON level or a non-Feature in the collection", () => {
    const wrong = { type: "name", properties: { name: "EPSG:4326" } };
    const doc = JSON.parse(geojson(positions, crs.crsCode)) as { features: [{ type: string; geometry: object }] };
    const feature = doc.features[0];
    const read = (item: object) => () => readSiteGridPolygon(model, JSON.stringify({ ...doc, features: [item] }), file);
    expect(read({ ...feature, crs: wrong })).toThrow(/CRS|EPSG/);
    expect(read({ ...feature, geometry: { ...feature.geometry, crs: wrong } })).toThrow(/CRS|EPSG/);
    expect(read({ ...feature, type: "LineString" })).toThrow(/Feature/);
  });

  it("never reads known longitude and latitude as a projected grid, even with matching metadata", () => {
    const code = "EPSG:4326";
    const site = siteModel(frame, { ...crs, crsCode: code });
    expect(() => readSiteGridPolygon(site, geojson([[-79, 38], [-79, 39], [-78, 39]], code), { ...file, crsCode: code })).toThrow(/projected/);
  });

  it("refuses a boundary that doubles back or touches an earlier edge", () => {
    const read = (text: string) => () => readSiteGridPolygon(model, text, { ...file, fileName: "a.wkt" });
    expect(read("POLYGON ((0 0,10 0,5 0,5 10,0 10,0 0))")).toThrow(/touches|crosses/);
    expect(read("POLYGON ((0 0,10 0,10 10,5 0,0 10,0 0))")).toThrow(/touches|crosses/);
  });
});
