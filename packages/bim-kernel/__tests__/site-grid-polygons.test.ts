/**
 * @jest-environment node
 *
 * Several parcels in one GeoJSON or WKT file, for lot consolidation. Each parcel is placed through the saved site
 * frame and read or turned away on its own; a problem with the whole file refuses it. The text is untrusted.
 */
import { DEFAULT_SITE, readSiteGridPolygon, readSiteGridPolygons, SITE_GRID_POLYGONS_MAX_FEATURES, type SiteFrame } from "../src";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const BASE_E = 1_500_000;
const BASE_N = 2_000_000;

function siteModel(crs: Partial<NonNullable<SiteFrame["crs"]>> = {}) {
  const site = {
    ...DEFAULT_SITE, id: "site", kind: "site" as const,
    basePointShared: { eastWest: BASE_E * FTUS, northSouth: BASE_N * FTUS, elevation: 0 },
    trueNorthDeg: 0,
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
  });
});
