/**
 * @jest-environment node
 *
 * Several parcels in one GeoJSON or WKT file, for lot consolidation. Each parcel is placed through the saved site
 * frame and read or turned away on its own; a problem with the whole file refuses it. The text is untrusted.
 */
import { DEFAULT_SITE, outlineCornerGap, outlineEdgeGap, readSiteGridPolygon, readSiteGridPolygons, simplePolygonOverlapAreaMm2, SITE_GRID_POLYGONS_MAX_FEATURES, type SiteFrame } from "../src";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const BASE_E = 1_500_000;
const BASE_N = 2_000_000;

function siteModel(crs: Partial<NonNullable<SiteFrame["crs"]>> = {}, extra: Partial<SiteFrame> = {}) {
  const site = {
    ...DEFAULT_SITE, id: "site", kind: "site" as const,
    basePointShared: { eastWest: BASE_E * FTUS, northSouth: BASE_N * FTUS, elevation: 0 },
    trueNorthDeg: 0,
    ...extra,
    crs: { crsCode: "EPSG:2283", linearUnit: "ftUS" as const, gridScaleFactor: 1, ...crs },
  };
  return { elements: { site } as Record<string, { readonly kind: string }> };
}

type Ring = readonly (readonly [number, number])[];
const closed = (ring: Ring) => [...ring, ring[0]!];
/** A 50 ft by 60 ft lot whose west edge is `west` ft east of the base point. */
const lot = (west: number): Ring => [[BASE_E + west, BASE_N], [BASE_E + west + 50, BASE_N], [BASE_E + west + 50, BASE_N + 60], [BASE_E + west, BASE_N + 60]];
const wktBody = (rings: readonly Ring[]) => `(${rings.map((r) => `(${closed(r).map(([e, n]) => `${e} ${n}`).join(", ")})`).join(", ")})`;
const collection = (features: readonly unknown[], crs: string | null = "EPSG:2283") => JSON.stringify({
  type: "FeatureCollection", ...(crs ? { crs: { type: "name", properties: { name: crs } } } : {}), features,
});
const feature = (rings: readonly Ring[], properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ type: "Feature", properties, geometry: { type: "Polygon", coordinates: rings.map(closed) }, ...extra });
const LOT_AREA_M2 = 50 * 60 * (FTUS / 1000) ** 2;

describe("readSiteGridPolygons", () => {
  const model = siteModel();

  it("reads every lot of a FeatureCollection in order, with its name, and adds up the read areas without changing the model", () => {
    const before = JSON.stringify(model);
    const text = collection([feature([lot(0)], { name: "Lot 1" }), feature([lot(50)], { parcel: 7 }), feature([lot(100)], {}, { id: "APN-0003" })]);
    const read = readSiteGridPolygons(model, text, { fileName: "lots.geojson", crsCode: "urn:ogc:def:crs:EPSG::2283" });
    expect(read).toMatchObject({ format: "geojson", crsCode: "EPSG:2283", features: 3, read: 3, refused: 0 });
    expect(read.parcels.map((p) => [p.index, p.label, p.status])).toEqual([[1, "Lot 1", "read"], [2, "7", "read"], [3, "APN-0003", "read"]]);
    expect(read.totalAreaM2).toBeCloseTo(3 * LOT_AREA_M2, 2);
    // The second lot's south-west corner is 50 ft east of the base point.
    expect(read.parcels[1]?.parcel?.model[0]?.x).toBeCloseTo(50 * FTUS, 2);
    expect(JSON.stringify(model)).toBe(before);
  });

  it("places each lot exactly as the one-parcel read does", () => {
    const one = readSiteGridPolygon(model, `POLYGON ${wktBody([lot(50)])}`, { fileName: "one.wkt", crsCode: "EPSG:2283" });
    const many = readSiteGridPolygons(model, `MULTIPOLYGON (${wktBody([lot(0)])}, ${wktBody([lot(50)])})`, { fileName: "lots.wkt", crsCode: "EPSG:2283" });
    expect(many.parcels[1]?.parcel).toEqual(one);
  });

  it("reads a WKT MULTIPOLYGON and a WKT file with one POLYGON per line the same way", () => {
    const multi = readSiteGridPolygons(model, `MULTIPOLYGON (${wktBody([lot(0)])}, ${wktBody([lot(50)])})`, { fileName: "lots.wkt", crsCode: "EPSG:2283" });
    const lines = readSiteGridPolygons(model, `POLYGON ${wktBody([lot(0)])}\r\n\nPOLYGON ${wktBody([lot(50)])}\n`, { fileName: "lots.wkt", crsCode: "EPSG:2283" });
    expect(multi).toEqual(lines);
    expect(multi).toMatchObject({ format: "wkt", features: 2, read: 2, refused: 0 });
    expect(multi.parcels.every((p) => p.label === null)).toBe(true);
  });

  it("turns away only the parcel that has a problem, with its reason", () => {
    const hole: Ring = [[BASE_E + 110, BASE_N + 10], [BASE_E + 110, BASE_N + 20], [BASE_E + 120, BASE_N + 20], [BASE_E + 120, BASE_N + 10]];
    const bowtie: Ring = [[BASE_E, BASE_N + 100], [BASE_E + 50, BASE_N + 160], [BASE_E + 50, BASE_N + 100], [BASE_E, BASE_N + 160]];
    const text = collection([
      feature([lot(0)], { name: "Lot 1" }),
      feature([lot(100), hole], { name: "Easement" }),
      feature([bowtie], { name: "Bow tie" }),
      { type: "Feature", properties: { name: "Line" }, geometry: { type: "LineString", coordinates: [[BASE_E, BASE_N], [BASE_E + 1, BASE_N]] } },
      { type: "Feature", properties: { name: "Text" }, geometry: { type: "Polygon", coordinates: [[["a", "b"]]] } },
      "not a feature",
    ]);
    const read = readSiteGridPolygons(model, text, { fileName: "lots.json", crsCode: "EPSG:2283" });
    expect(read).toMatchObject({ features: 6, read: 1, refused: 5 });
    expect(read.totalAreaM2).toBeCloseTo(LOT_AREA_M2, 2);
    const reasons = read.parcels.map((p) => p.reason ?? "read");
    expect(reasons[0]).toBe("read");
    expect(reasons[1]).toMatch(/holes/);
    expect(reasons[2]).toMatch(/crosses itself/);
    expect(reasons[3]).toMatch(/Not a Polygon/);
    expect(reasons[4]).toMatch(/two finite numbers/);
    expect(reasons[5]).toMatch(/Not a GeoJSON Feature/);
    expect(read.parcels[1]?.parcel).toBeUndefined();
    // The same hole in WKT.
    const wkt = readSiteGridPolygons(model, `MULTIPOLYGON (${wktBody([lot(0)])}, ${wktBody([lot(100), hole])})`, { fileName: "lots.wkt", crsCode: "EPSG:2283" });
    expect(wkt.parcels.map((p) => p.status)).toEqual(["read", "refused"]);
    expect(wkt.parcels[1]?.reason).toMatch(/holes/);
  });

  it("keeps only plain text from a feature's name", () => {
    const read = readSiteGridPolygons(model, collection([feature([lot(0)], { name: `Lot\u0000 1\n${"x".repeat(300)}` }), feature([lot(50)], { name: { evil: true } })]), { fileName: "lots.geojson", crsCode: "EPSG:2283" });
    expect(read.parcels[0]?.label).toMatch(/^Lot  1 x+$/);
    expect(read.parcels[0]?.label?.length).toBe(120);
    expect(read.parcels[1]?.label).toBeNull();
  });

  it("refuses the whole file for a problem with the file, not one parcel", () => {
    const one = collection([feature([lot(0)])]);
    const read = (text: string, fileName = "lots.geojson", crsCode = "EPSG:2283") => () => readSiteGridPolygons(model, text, { fileName, crsCode });
    expect(read(one, "lots.geojson", "EPSG:2284")).toThrow(/not EPSG:2284/);
    expect(read(collection([feature([lot(0)])], null))).toThrow(/names no CRS/);
    expect(read(collection([feature([lot(0)], {}, { crs: { type: "name", properties: { name: "EPSG:2284" } } })]))).toThrow(/conflicting CRS/);
    expect(read(collection([]))).toThrow(/no features/);
    expect(read(collection(Array.from({ length: SITE_GRID_POLYGONS_MAX_FEATURES + 1 }, (_, i) => feature([lot(i * 50)]))))).toThrow(/more than 200/);
    expect(read("{")).toThrow(/valid JSON/);
    expect(read(JSON.stringify({ type: "GeometryCollection", geometries: [] }))).toThrow(/FeatureCollection/);
    expect(read(one, "lots.dxf")).toThrow(/\.geojson, \.json or \.wkt/);
    expect(read("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0))", "lots.wkt")).toThrow(/MULTIPOLYGON/);
    expect(read("MULTIPOLYGON ((((0 0, 1 0, 1 1, 0 0))))", "lots.wkt")).toThrow(/MULTIPOLYGON/);
    expect(read(`POLYGON ${wktBody([lot(0)])}\nLINESTRING (0 0, 1 1)`, "lots.wkt")).toThrow(/one WKT POLYGON per line/);
    // A MULTIPOLYGON's polygon list must be separated by exactly one comma, with none leading or trailing.
    const body = wktBody([lot(0)]);
    for (const bad of [`(${body},)`, `(, ${body})`, `(${body}, , ${body})`, `(${body} ${body})`, `(${body},${body},)`]) {
      expect(read(`MULTIPOLYGON ${bad}`, "lots.wkt")).toThrow(/MULTIPOLYGON/);
    }
    expect(read("x".repeat(1024 * 1024 + 1))).toThrow(/larger than 1 MiB/);
    // 11 lots of 1000 corners each: within each ring's limit, over the file's total.
    const many = Array.from({ length: 11 }, (_, k) => {
      const ring: [number, number][] = Array.from({ length: 1000 }, (_, i) => {
        const a = (2 * Math.PI * i) / 1000;
        return [BASE_E + k * 100 + 40 * Math.cos(a), BASE_N + 40 * Math.sin(a)];
      });
      return feature([ring]);
    });
    expect(read(collection(many))).toThrow(/10000 corners in all/);
  });

  it("counts a ring's closing position once, so ten lots of 1000 corners fit the file's 10000", () => {
    const circle = (k: number): Ring => Array.from({ length: 1000 }, (_, i) => {
      const a = (2 * Math.PI * i) / 1000;
      return [BASE_E + k * 100 + 40 * Math.cos(a), BASE_N + 40 * Math.sin(a)] as const;
    });
    const geojson = readSiteGridPolygons(model, collection(Array.from({ length: 10 }, (_, k) => feature([circle(k)]))), { fileName: "lots.geojson", crsCode: "EPSG:2283" });
    expect(geojson).toMatchObject({ features: 10, read: 10, refused: 0 });
    const wkt = readSiteGridPolygons(model, `MULTIPOLYGON (${Array.from({ length: 10 }, (_, k) => wktBody([circle(k)])).join(", ")})`, { fileName: "lots.wkt", crsCode: "EPSG:2283" });
    expect(wkt).toMatchObject({ features: 10, read: 10, refused: 0 });
  });

  it("counts open rings and holes against the file limit, skipping only an actual closing copy", () => {
    const check = (rings: Ring[]) => {
      const geometry = { type: "Polygon", coordinates: rings };
      const geo = collection([{ type: "Feature", geometry }]);
      const wkt = `POLYGON (${rings.map((ring) => `(${ring.map(([x, y]) => `${x} ${y}`).join(", ")})`).join(", ")})`;
      for (const [fileName, text] of [["lots.geojson", geo], ["lots.wkt", wkt]] as const) {
        expect(() => readSiteGridPolygons(model, text, { fileName, crsCode: "EPSG:2283" })).toThrow(/10000 corners in all/);
      }
    };
    const open: Ring = Array.from({ length: 10001 }, (_, i) => [i, 0] as const);
    check([open]);
    check([closed(lot(0)), closed(open.slice(0, 9997))]);
  });

  it("adds ground areas before rounding so small differences accumulate across lots", () => {
    const parcels = Array.from({ length: 5 }, (_, i) => feature([[[i, 0], [i + 1, 0], [i + 1, 1.0004], [i, 1.0004]]]));
    const result = readSiteGridPolygons(siteModel({ linearUnit: "m" }), collection(parcels), { fileName: "lots.geojson", crsCode: "EPSG:2283" });
    expect(result.read).toBe(5);
    expect(result.totalAreaM2).toBe(5.002);
    expect(result.overlaps).toEqual([]);
  });

  it("reads parcelId and apn label properties alongside name, parcel and id", () => {
    const text = collection([
      feature([lot(0)], { parcelId: "PID-101" }),
      feature([lot(50)], { apn: "012-345-67" }),
      feature([lot(100)], { name: "Named First", parcelId: "PID-ignored", apn: "APN-ignored" }),
      feature([lot(150)], { parcel: "P-4", apn: "APN-ignored" }),
    ]);
    const read = readSiteGridPolygons(model, text, { fileName: "apns.geojson", crsCode: "EPSG:2283" });
    expect(read.parcels.map((p) => p.label)).toEqual(["PID-101", "012-345-67", "Named First", "P-4"]);
  });

  it("reads WKT GEOMETRYCOLLECTION and turns away non-polygon or hole members individually", () => {
    const wkt = `GEOMETRYCOLLECTION (\n  POLYGON ${wktBody([lot(0)])},\n  POLYGON ${wktBody([lot(50)])}\n)`;
    const gc = readSiteGridPolygons(model, wkt, { fileName: "lots.wkt", crsCode: "EPSG:2283" });
    const multi = readSiteGridPolygons(model, `MULTIPOLYGON (${wktBody([lot(0)])}, ${wktBody([lot(50)])})`, { fileName: "lots.wkt", crsCode: "EPSG:2283" });
    expect(gc).toEqual(multi);

    const hole: Ring = [[BASE_E + 110, BASE_N + 10], [BASE_E + 110, BASE_N + 20], [BASE_E + 120, BASE_N + 20], [BASE_E + 120, BASE_N + 10]];
    const mixed = `GEOMETRYCOLLECTION (POLYGON ${wktBody([lot(0)])}, POINT (${BASE_E} ${BASE_N}), POLYGON ${wktBody([lot(100), hole])}, LINESTRING (${BASE_E} ${BASE_N}, ${BASE_E + 10} ${BASE_N}), POLYGON ${wktBody([lot(50)])})`;
    const read = readSiteGridPolygons(model, mixed, { fileName: "mixed.wkt", crsCode: "EPSG:2283" });
    expect(read).toMatchObject({ format: "wkt", features: 5, read: 2, refused: 3, overlaps: [] });
    expect(read.parcels.map((p) => p.status)).toEqual(["read", "refused", "refused", "refused", "read"]);
    expect(read.parcels[1]?.reason).toMatch(/Not a Polygon/);
    expect(read.parcels[2]?.reason).toMatch(/holes/);
    expect(read.parcels[3]?.reason).toMatch(/Not a Polygon/);

    for (const bad of [
      "GEOMETRYCOLLECTION ()",
      "GEOMETRYCOLLECTION EMPTY",
      `GEOMETRYCOLLECTION (POLYGON ${wktBody([lot(0)])},)`,
      `GEOMETRYCOLLECTION (, POLYGON ${wktBody([lot(0)])})`,
      `GEOMETRYCOLLECTION (POLYGON ${wktBody([lot(0)])} POLYGON ${wktBody([lot(50)])})`,
      `GEOMETRYCOLLECTION (POLYGON ${wktBody([lot(0)])}`,
      "GEOMETRYCOLLECTION (NOTWKT (1 2))",
    ]) {
      expect(() => readSiteGridPolygons(model, bad, { fileName: "bad.wkt", crsCode: "EPSG:2283" })).toThrow(/GEOMETRYCOLLECTION, MULTIPOLYGON, or one WKT POLYGON per line/);
    }
  });

  it("keeps GeoJSON MultiPolygon refused both as root and as feature geometry", () => {
    const rootMulti = JSON.stringify({
      type: "MultiPolygon",
      crs: { type: "name", properties: { name: "EPSG:2283" } },
      coordinates: [[closed(lot(0))], [closed(lot(50))]],
    });
    expect(() => readSiteGridPolygons(model, rootMulti, { fileName: "multi.geojson", crsCode: "EPSG:2283" })).toThrow(/FeatureCollection/);
    const featureMulti = collection([{ type: "Feature", properties: { name: "Multi" }, geometry: { type: "MultiPolygon", coordinates: [[closed(lot(0))]] } }]);
    const read = readSiteGridPolygons(model, featureMulti, { fileName: "multi.geojson", crsCode: "EPSG:2283" });
    expect(read).toMatchObject({ features: 1, read: 0, refused: 1, overlaps: [] });
    expect(read.parcels[0]?.reason).toMatch(/Not a Polygon/);
  });

  it("detects pairwise interior overlaps in m² and ft² without subtracting from individual or total areas", () => {
    // Lot A: [0, 50] x [0, 60]; Lot B: [40, 90] x [0, 60] -> 10 ftUS x 60 ftUS overlap.
    // Lot C: [90, 140] x [0, 60] -> touches Lot B along x = 90, NOT an overlap.
    const text = collection([
      feature([lot(0)], { name: "Lot A" }),
      feature([lot(40)], { apn: "APN-B" }),
      feature([lot(90)], { parcelId: "PID-C" }),
    ]);
    const read = readSiteGridPolygons(model, text, { fileName: "overlap.geojson", crsCode: "EPSG:2283" });
    expect(read.read).toBe(3);
    expect(read.totalAreaM2).toBeCloseTo(3 * LOT_AREA_M2, 2);
    expect(read.overlaps).toHaveLength(1);
    const expectedOverlapM2 = 10 * 60 * (FTUS / 1000) ** 2;
    const expectedOverlapFt2 = expectedOverlapM2 / (0.3048 ** 2);
    expect(read.overlaps[0]).toMatchObject({
      firstIndex: 1,
      firstLabel: "Lot A",
      secondIndex: 2,
      secondLabel: "APN-B",
    });
    expect(read.overlaps[0]?.areaM2).toBeCloseTo(expectedOverlapM2, 3);
    expect(read.overlaps[0]?.areaFt2).toBeCloseTo(expectedOverlapFt2, 2);
  });

  it("handles concave polygon overlaps accurately and reports zero overlap on rotated shared boundaries or nested notches", () => {
    // Rotated site frame: two adjoining lots sharing an edge must produce zero overlap.
    const rotated = siteModel({}, { trueNorthDeg: 33 });
    const touching = readSiteGridPolygons(rotated, `MULTIPOLYGON (${wktBody([lot(0)])}, ${wktBody([lot(50)])})`, { fileName: "rot.wkt", crsCode: "EPSG:2283" });
    expect(touching.overlaps).toEqual([]);

    // L-shaped parcel (metric site): outer 20x20 with upper-right 10x10 cut out (area 300 m²).
    const mModel = siteModel({ linearUnit: "m" });
    const lShape: Ring = [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]];
    // Square sitting neatly inside the notch [10,20] x [10,20]: AABBs overlap, interiors do NOT.
    const inNotch: Ring = [[10, 10], [20, 10], [20, 20], [10, 20]];
    // Square overlapping the L-shape on [5, 15] x [5, 15]: overlap is 100 m² minus the 5x5 = 25 m² notch = 75 m².
    const acrossNotch: Ring = [[5, 5], [15, 5], [15, 15], [5, 15]];
    const noHit = readSiteGridPolygons(mModel, collection([feature([lShape], { name: "L" }), feature([inNotch], { name: "Notch" })]), { fileName: "l.geojson", crsCode: "EPSG:2283" });
    expect(noHit.overlaps).toEqual([]);

    const hit = readSiteGridPolygons(mModel, collection([feature([lShape], { name: "L" }), feature([acrossNotch], { name: "Cross" })]), { fileName: "l2.geojson", crsCode: "EPSG:2283" });
    expect(hit.overlaps).toHaveLength(1);
    expect(hit.overlaps[0]?.areaM2).toBeCloseTo(75, 3);
    expect(hit.overlaps[0]?.areaFt2).toBeCloseTo(75 / (0.3048 ** 2), 2);
    expect(simplePolygonOverlapAreaMm2(
      [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }],
      [{ x: 1000, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 1000 }, { x: 1000, y: 1000 }],
    )).toBe(0);
  });

  it("computes exact edge-to-edge gap even when every corner coincides or a long parallel run hides a mid-edge notch", () => {
    // 1) Shared-vertex polygons: A puts the V-notch on top, B on bottom -> corner gap is 0 mm,
    // while exact edge-to-edge gap is 5000*3000 / hypot(5000, 3000) ≈ 2572.479 mm.
    const topNotch = [
      { x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 6_000 }, { x: 5_000, y: 3_000 }, { x: 0, y: 6_000 },
    ];
    const bottomNotch = [
      { x: 0, y: 0 }, { x: 5_000, y: 3_000 }, { x: 10_000, y: 0 }, { x: 10_000, y: 6_000 }, { x: 0, y: 6_000 },
    ];
    const expectedSharedVertexGap = (5_000 * 3_000) / Math.hypot(5_000, 3_000);
    expect(outlineCornerGap(topNotch, bottomNotch)).toBe(0);
    expect(outlineEdgeGap(topNotch, bottomNotch)).toBeCloseTo(expectedSharedVertexGap, 2);

    // 2) Long 100 m edge whose right half [50m, 100m] runs parallel at 15 mm while its left half
    // [0, 50m] bridges a symmetric 5 m deep V-notch: every corner of A is within 15 mm of B and
    // every corner of B is within 15 mm of A (corner gap = 15 mm), yet the mid-edge gap at
    // (25_000, 0) and (25_000, 10_015) is 25_000 * 5_015 / hypot(25_000, 5_000) ≈ 4917.612 mm.
    // A naive depth-first subdivision without convexity pruning exhausts its step budget on the flat
    // parallel half and misses the 4.9 m gap completely.
    const longTopNotch = [
      { x: 0, y: 0 }, { x: 100_000, y: 0 }, { x: 100_000, y: 10_000 }, { x: 50_000, y: 10_000 }, { x: 25_000, y: 5_000 }, { x: 0, y: 10_000 },
    ];
    const longBottomNotchShifted = [
      { x: 0, y: 15 }, { x: 25_000, y: 5_015 }, { x: 50_000, y: 15 }, { x: 100_000, y: 15 }, { x: 100_000, y: 10_015 }, { x: 0, y: 10_015 },
    ];
    const expectedLongGap = (25_000 * 5_015) / Math.hypot(25_000, 5_000);
    expect(outlineCornerGap(longTopNotch, longBottomNotchShifted)).toBeCloseTo(15, 2);
    expect(outlineEdgeGap(longTopNotch, longBottomNotchShifted)).toBeCloseTo(expectedLongGap, 1);

    // 3) Shifted square by 15 mm in X: both corner and edge gap equal 15 mm.
    const square = [{ x: 0, y: 0 }, { x: 100_000, y: 0 }, { x: 100_000, y: 100_000 }, { x: 0, y: 100_000 }];
    const shifted = square.map((p) => ({ x: p.x + 15, y: p.y }));
    expect(outlineCornerGap(square, shifted)).toBeCloseTo(15, 3);
    expect(outlineEdgeGap(square, shifted)).toBeCloseTo(15, 3);
  });

  it("ranks nearest fallback zones by exact edge-to-edge gap rather than corner-only gap", () => {
    const mModel = siteModel({ linearUnit: "m" });
    const baseEM = (BASE_E * FTUS) / 1000;
    const baseNM = (BASE_N * FTUS) / 1000;
    const mPt = (xMm: number, yMm: number): readonly [number, number] => [baseEM + xMm / 1000, baseNM + yMm / 1000];
    // Compare a 10m x 6m parcel against two non-overlapping zones below y = 0 sharing the exact same 5 corners:
    // - zone-top-notch puts its V-notch on the top edge (farther from the parcel's bottom edge mid-span)
    // - zone-bot-notch puts its V-notch on the bottom edge (flat top edge at y = -1m, smaller exact edge-to-edge gap).
    const parcelRing: Ring = [mPt(0, 0), mPt(10_000, 0), mPt(10_000, 6_000), mPt(0, 6_000)];
    const elements = mModel.elements as Record<string, Record<string, unknown>>;
    const zTopNotch = [{ x: 0, y: -1_000 }, { x: 5_000, y: -4_000 }, { x: 10_000, y: -1_000 }, { x: 10_000, y: -7_000 }, { x: 0, y: -7_000 }];
    const zBotNotch = [{ x: 0, y: -1_000 }, { x: 10_000, y: -1_000 }, { x: 10_000, y: -7_000 }, { x: 5_000, y: -4_000 }, { x: 0, y: -7_000 }];
    const parcelPts = [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 6_000 }, { x: 0, y: 6_000 }];
    expect(outlineCornerGap(parcelPts, zTopNotch)).toBeCloseTo(outlineCornerGap(parcelPts, zBotNotch), 3);
    expect(outlineEdgeGap(parcelPts, zBotNotch)).toBeLessThan(outlineEdgeGap(parcelPts, zTopNotch));

    elements["zone-top-notch"] = { id: "zone-top-notch", kind: "zone", name: "Top Notch", purpose: "lot.boundary", bounds: { kind: "outline", outline: zTopNotch } };
    elements["zone-bot-notch"] = { id: "zone-bot-notch", kind: "zone", name: "Bot Notch", purpose: "lot.boundary", bounds: { kind: "outline", outline: zBotNotch } };
    const read = readSiteGridPolygons(mModel, collection([feature([parcelRing], { name: "Query" })]), {
      fileName: "nearest.geojson", crsCode: "EPSG:2283", compareZoneIds: ["zone-top-notch", "zone-bot-notch"],
    });
    expect(read.parcels[0]?.comparison).toMatchObject({ zoneId: "zone-bot-notch", matchedBy: "nearest" });
  });

  it("compares read parcels against existing outlined zones by id, name, overlap or nearest without mutating the model", () => {
    const mModel = siteModel({ linearUnit: "m" });
    const rect = (x0: number, y0: number, w: number, h: number) => [
      { x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h },
    ];
    // Existing zones in model mm (site basePointShared = BASE_E * FTUS, BASE_N * FTUS; with linearUnit="m", 1 m = 1000 mm).
    // Note BASE_E * FTUS mm is the basePointShared; so grid easting in metres corresponding to model x = 0 is BASE_E * FTUS / 1000!
    const baseEM = (BASE_E * FTUS) / 1000;
    const baseNM = (BASE_N * FTUS) / 1000;
    const mLot = (x0M: number, wM: number, hM: number): Ring => [
      [baseEM + x0M, baseNM], [baseEM + x0M + wM, baseNM], [baseEM + x0M + wM, baseNM + hM], [baseEM + x0M, baseNM + hM],
    ];
    const elements = mModel.elements as Record<string, Record<string, unknown>>;
    elements["zone-lot-1"] = { id: "zone-lot-1", kind: "zone", name: "Lot One", purpose: "lot.boundary", bounds: { kind: "outline", outline: rect(0, 0, 20000, 30000) } };
    elements["zone-lot-2"] = { id: "zone-lot-2", kind: "zone", name: "Lot Two", purpose: "lot.boundary", bounds: { kind: "outline", outline: rect(20000, 0, 20000, 30000) } };
    elements["zone-lot-3"] = { id: "zone-lot-3", kind: "zone", name: "Lot Three", purpose: "lot.boundary", bounds: { kind: "outline", outline: rect(60000, 0, 20000, 30000) } };
    elements["zone-other"] = { id: "zone-other", kind: "zone", name: "Other Zone", purpose: "other.purpose", bounds: { kind: "outline", outline: rect(0, 0, 20000, 30000) } };
    elements["zone-deleted"] = { id: "zone-deleted", kind: "zone", name: "Deleted", purpose: "lot.boundary", deleted: true, bounds: { kind: "outline", outline: rect(0, 0, 20000, 30000) } };

    const before = JSON.stringify(mModel);
    // Parcel 1 matches zone-lot-1 by name (shifted 0.005 m = 5 mm -> within 10 mm tolerance).
    // Parcel 2 matches zone-lot-2 by overlap (wider by 1 m -> 1000 mm outside tolerance, +30 m² areaDelta).
    // Parcel 3 is far away (x = 120 m) with no matching name/overlap -> unmatched under compareZonePurpose.
    const text = collection([
      feature([mLot(0.005, 20, 30)], { name: "lot one" }),
      feature([mLot(20, 21, 30)], { apn: "APN-2" }),
      feature([mLot(120, 10, 10)], { parcelId: "NEW-LOT" }),
    ]);
    const byPurpose = readSiteGridPolygons(mModel, text, { fileName: "cmp.geojson", crsCode: "EPSG:2283", compareZonePurpose: "lot.boundary", toleranceMm: 10 });
    expect(byPurpose.comparisons).toEqual({
      existingZones: 3,
      matched: 2,
      withinTolerance: 1,
      outsideTolerance: 1,
      unmatchedZoneIds: ["zone-lot-3"],
    });
    expect(byPurpose.parcels[0]?.comparison).toMatchObject({
      zoneId: "zone-lot-1",
      zoneName: "Lot One",
      matchedBy: "name",
      maxGapMm: 5,
      maxEdgeGapMm: 5,
      zoneAreaM2: 600,
      areaDeltaM2: 0,
      class: "within_tolerance",
    });
    expect(byPurpose.parcels[1]?.comparison).toMatchObject({
      zoneId: "zone-lot-2",
      zoneName: "Lot Two",
      matchedBy: "overlap",
      maxGapMm: 1000,
      maxEdgeGapMm: 1000,
      zoneAreaM2: 600,
      areaDeltaM2: 30,
      overlapAreaM2: 600,
      class: "outside_tolerance",
    });
    expect(byPurpose.parcels[2]?.comparison).toBeUndefined();

    // Explicit compareZoneIds matches by id and falls back to nearest when non-overlapping.
    const textId = collection([
      feature([mLot(0, 20, 30)], { parcelId: "zone-lot-1" }),
      feature([mLot(120, 10, 10)], { name: "Far Lot" }),
    ]);
    const byIds = readSiteGridPolygons(mModel, textId, { fileName: "cmp2.geojson", crsCode: "EPSG:2283", compareZoneIds: ["zone-lot-1", "zone-lot-3"] });
    expect(byIds.parcels[0]?.comparison).toMatchObject({ zoneId: "zone-lot-1", matchedBy: "id", maxGapMm: 0, class: "within_tolerance" });
    expect(byIds.parcels[1]?.comparison).toMatchObject({ zoneId: "zone-lot-3", matchedBy: "nearest", overlapAreaM2: 0, class: "outside_tolerance" });
    expect(byIds.comparisons).toMatchObject({ existingZones: 2, matched: 2, withinTolerance: 1, outsideTolerance: 1, unmatchedZoneIds: [] });

    // Refusals for invalid comparison inputs.
    expect(() => readSiteGridPolygons(mModel, text, { fileName: "cmp.geojson", crsCode: "EPSG:2283", compareZoneIds: [] })).toThrow(/at least one zone id/);
    expect(() => readSiteGridPolygons(mModel, text, { fileName: "cmp.geojson", crsCode: "EPSG:2283", compareZoneIds: ["missing-zone"] })).toThrow(/isn't an outlined zone/);
    expect(() => readSiteGridPolygons(mModel, text, { fileName: "cmp.geojson", crsCode: "EPSG:2283", compareZoneIds: ["zone-deleted"] })).toThrow(/isn't an outlined zone/);
    expect(() => readSiteGridPolygons(mModel, text, { fileName: "cmp.geojson", crsCode: "EPSG:2283", compareZoneIds: ["zone-lot-1"], compareZonePurpose: "lot.boundary" })).toThrow(/not both/);
    expect(() => readSiteGridPolygons(mModel, text, { fileName: "cmp.geojson", crsCode: "EPSG:2283", compareZoneIds: ["zone-lot-1"], toleranceMm: 0 })).toThrow(/positive tolerance/);
    expect(JSON.stringify(mModel)).toBe(before);
  });
});
