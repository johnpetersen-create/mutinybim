// SPDX-License-Identifier: Apache-2.0
import { siteOf, SITE_ID, SITE_LINEAR_UNITS, type SiteFrame, type SiteLinearUnit } from "./site";
import { projectedUnitMm } from "./site-context-ingestion";
import { layoutPointFromSite } from "./datums/layout-points";
import { simpleRingSignedAreaMm2 } from "./placement/area-holes";
import type { Vec2 } from "./types";

/**
 * One polygon from a GeoJSON or WKT file in the site's projected grid, placed
 * in the model through the same survey basis as layout points and site-zone
 * GeoJSON. The grid factor applies to offsets from the project base point.
 *
 * The text is untrusted: the reader is strict and bounded. It reads one
 * polygon with one ring and no holes, in the CRS the saved site uses. It
 * never reprojects and never looks anything up. Nothing is written to the
 * model: the caller decides whether to keep the outline, as a normal edit.
 */

export const SITE_GRID_POLYGON_MAX_BYTES = 1024 * 1024;
export const SITE_GRID_POLYGON_MAX_VERTICES = 1000;

/** A file the reader turns away, with the reason in plain words. */
export class SiteGridPolygonRefusal extends Error {
  override readonly name = "SiteGridPolygonRefusal";
}

export interface SiteGridPolygonOptions {
  /** The file's name. Its ending says the format: `.geojson`, `.json` or `.wkt`. */
  readonly fileName: string;
  /** The file's projected CRS as an EPSG code (`EPSG:2283`, its URN or OGC URI). It must be the saved site's CRS. */
  readonly crsCode: string;
  /** An outlined zone to measure the polygon against. */
  readonly compareZoneId?: string;
  /** How far apart the outlines may be and still agree, mm. Default 10. */
  readonly toleranceMm?: number;
}

export interface SiteGridPolygon {
  readonly format: "geojson" | "wkt";
  readonly crsCode: string;
  readonly linearUnit: SiteLinearUnit;
  readonly gridScaleFactor: number;
  /** Corners, closing corner dropped, in the file's order. */
  readonly vertices: number;
  /** Ground area and perimeter in the model (grid distances divided by the scale factor). */
  readonly areaM2: number;
  readonly perimeterM: number;
  /** The file's grid positions, mm (eastings and northings in the site CRS, before the scale factor is undone). */
  readonly grid: readonly { readonly easting: number; readonly northing: number }[];
  /** The same corners in model plan coordinates, mm. */
  readonly model: readonly Vec2[];
  readonly comparison?: {
    readonly zoneId: string;
    readonly toleranceMm: number;
    /** The farthest a corner of either outline lies from the other outline, mm. */
    readonly maxGapMm: number;
    readonly class: "within_tolerance" | "outside_tolerance";
  };
}

type Ring = readonly (readonly [number, number])[];

function refuse(message: string): never {
  throw new SiteGridPolygonRefusal(message);
}

/** `EPSG:2283`, `urn:ogc:def:crs:EPSG::2283` or `http://www.opengis.net/def/crs/EPSG/0/2283`, as `EPSG:2283`. Null for anything else. */
export function epsgCodeOf(name: unknown): string | null {
  if (typeof name !== "string" || name.length > 200) return null;
  const code = /^(?:EPSG:|urn:ogc:def:crs:EPSG:[\d.]*:|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[\d.]+\/)(\d{4,6})$/i.exec(name.trim())?.[1];
  return code ? `EPSG:${code}` : null;
}

/** The model plan point at a survey grid position (mm in the site CRS). */
export function gridToModel(site: SiteFrame, grid: { readonly easting: number; readonly northing: number }): Vec2 {
  // layoutPointFromSite takes positions in the stated unit. The input here
  // has already been converted from file units to millimetres.
  const { x, y } = layoutPointFromSite(
    { ...site, linearUnit: "m", gridScaleFactor: site.crs?.gridScaleFactor ?? 1 },
    { easting: grid.easting / 1000, northing: grid.northing / 1000, elevation: 0 },
  );
  return { x, y };
}

const isPosition = (value: unknown): value is readonly [number, number] =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number" && Number.isFinite(value[0]) && Number.isFinite(value[1]);

function geojsonRing(text: string): { readonly ring: Ring; readonly crs: string | null } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return refuse("The file isn't valid JSON.");
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return refuse("The file must be one GeoJSON object.");
  const root = doc as { readonly type?: unknown; readonly crs?: unknown; readonly features?: unknown };
  function namedCrs(value: unknown): string {
    const named = value as { readonly type?: unknown; readonly properties?: { readonly name?: unknown } } | null;
    const code = named?.type === "name" ? epsgCodeOf(named.properties?.name) : null;
    return code ?? refuse("The file's crs member doesn't name an EPSG code.");
  }
  const crs = root.crs === undefined ? null : namedCrs(root.crs);
  function checkChild(value: unknown): void {
    if (value && typeof value === "object" && "crs" in value && namedCrs(value.crs) !== crs) {
      refuse("The GeoJSON gives conflicting CRS names for the feature or its geometry.");
    }
  }
  let feature: unknown = root;
  if (root.type === "FeatureCollection") {
    if (!Array.isArray(root.features)) refuse("The FeatureCollection has no features list.");
    if (root.features.length !== 1) refuse(`The file holds ${root.features.length} features. This reads one parcel.`);
    feature = root.features[0];
    checkChild(feature);
  } else if (root.type !== "Polygon" && root.type !== "Feature") {
    refuse("Give one Polygon, one Feature or a FeatureCollection with one feature.");
  }
  let shape: unknown = root;
  if (root.type !== "Polygon") {
    if (!feature || typeof feature !== "object" || !("type" in feature) || feature.type !== "Feature" || !("geometry" in feature)) {
      refuse("Give one Feature with one Polygon geometry.");
    }
    shape = feature.geometry;
    checkChild(shape);
  }
  const geometry = shape as { readonly type?: unknown; readonly coordinates?: unknown } | null;
  if (!geometry || geometry.type !== "Polygon") return refuse("The parcel must be one Polygon (not a MultiPolygon, line or point).");
  const rings = geometry.coordinates;
  if (!Array.isArray(rings) || rings.length === 0) refuse("The Polygon has no ring.");
  if ((rings as unknown[]).length !== 1) refuse("The parcel must be one outer ring with no holes.");
  return { ring: geojsonPositions((rings as unknown[])[0]), crs };
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function wktRing(text: string): Ring {
  const body = /^\s*POLYGON\s*\(\s*\(([^()]*)\)\s*\)\s*$/i.exec(text)?.[1];
  if (body === undefined) return refuse("Give one WKT POLYGON with one ring and no holes.");
  return wktPairs(body);
}

function segmentGap(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The farthest a corner of either closed outline lies from the other outline, mm. */
export function outlineCornerGap(a: readonly Vec2[], b: readonly Vec2[]): number {
  const far = (from: readonly Vec2[], to: readonly Vec2[]) => {
    let worst = 0;
    for (const p of from) {
      let best = Infinity;
      to.forEach((q, i) => {
        best = Math.min(best, segmentGap(p, q, to[(i + 1) % to.length] ?? q));
      });
      worst = Math.max(worst, best);
    }
    return worst;
  };
  return Math.max(far(a, b), far(b, a));
}

const round = (n: number, places = 3): number => Math.round(n * 10 ** places) / 10 ** places;

interface GridFrame {
  readonly format: "geojson" | "wkt";
  readonly declared: string;
  readonly site: SiteFrame;
  readonly linearUnit: SiteLinearUnit;
  readonly perUnit: number;
  readonly scale: number;
}

/** The checks every file passes before any ring is read: size, format, CRS and the saved site frame. */
function gridFrame(model: { readonly elements: Readonly<Record<string, { readonly kind: string }>> }, text: string, options: { readonly fileName: string; readonly crsCode: string }): GridFrame {
  if (typeof text !== "string") refuse("Give the file's text.");
  // UTF-16 code units bound the UTF-8 size from below; check the bytes too.
  if (text.length > SITE_GRID_POLYGON_MAX_BYTES || new TextEncoder().encode(text).length > SITE_GRID_POLYGON_MAX_BYTES) {
    refuse("The file is larger than 1 MiB.");
  }
  const fileName = typeof options.fileName === "string" ? options.fileName : "";
  const format = /\.wkt$/i.test(fileName) ? "wkt" : /\.(?:geo)?json$/i.test(fileName) ? "geojson" : refuse("Give a .geojson, .json or .wkt file.");
  const declared = epsgCodeOf(options.crsCode) ?? refuse("Name the file's CRS as an EPSG code, for example EPSG:2283.");

  const site = siteOf(model);
  const crs = site.crs;
  const siteCode = model.elements[SITE_ID]?.kind === "site" ? epsgCodeOf(crs?.crsCode) : null;
  if (siteCode !== declared) {
    refuse(`The saved site's CRS is ${crs?.crsCode ?? "not set"}, not ${declared}. This read doesn't reproject: set the site's CRS, or export the file in the site's CRS.`);
  }
  // The saved survey basis supplies the projection. Reject common geographic
  // and geocentric references even when a site incorrectly gives them a unit.
  if (["EPSG:4326", "EPSG:4979", "EPSG:4978", "EPSG:4269", "EPSG:4267", "EPSG:4258"].includes(declared)) {
    refuse(`${declared} isn't a projected grid. Export the parcel in the site's projected CRS.`);
  }
  const linearUnit = crs?.linearUnit;
  if (!linearUnit || !SITE_LINEAR_UNITS.includes(linearUnit)) return refuse("Set the site CRS's linear unit before reading coordinates in it.");
  const perUnit = projectedUnitMm(linearUnit);
  const scale = crs?.gridScaleFactor ?? 1;
  if (![site.basePoint?.x, site.basePoint?.y, site.basePointShared?.eastWest, site.basePointShared?.northSouth, site.trueNorthDeg, scale].every(Number.isFinite) || !(scale > 0)) {
    refuse("The saved site frame needs a finite base point, true north and a positive grid scale.");
  }
  return { format, declared, site, linearUnit, perUnit, scale };
}

/** Place one closed ring through the site frame and measure it. Throws a refusal for a ring it won't keep. */
function placeRing(
  model: { readonly elements: Readonly<Record<string, { readonly kind: string }>> },
  frame: GridFrame,
  ring: Ring,
  compare?: { readonly zoneId: string; readonly toleranceMm?: number },
): { parcel: SiteGridPolygon; areaMm2: number } {
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) refuse("The ring isn't closed: its last position must repeat the first.");
  const open = ring.slice(0, -1);
  if (open.length < 3) refuse("The ring needs at least 3 corners.");

  const grid = open.map(([e, n]) => ({ easting: e * frame.perUnit, northing: n * frame.perUnit }));
  const points = grid.map((g) => {
    const p = gridToModel(frame.site, g);
    return { x: round(p.x), y: round(p.y) };
  });
  if (points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) refuse("A corner falls outside the usable coordinate range.");
  if (new Set(points.map(({ x, y }) => `${x},${y}`)).size !== points.length) refuse("The ring repeats a corner.");
  // A corner can touch a distant edge without crossing it. Check both the
  // original grid and the rounded outline that a zone would actually keep.
  const area = simpleRingSignedAreaMm2(points);
  if (area === null || simpleRingSignedAreaMm2(grid.map(({ easting: x, northing: y }) => ({ x, y }))) === null) {
    refuse("The ring crosses itself, touches itself or has no area.");
  }
  if (Math.abs(area) < 1) refuse("The ring has no area.");
  let perimeter = 0;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length] ?? a;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  });
  if (!Number.isFinite(perimeter)) refuse("The outline is too large to measure.");

  let comparison: SiteGridPolygon["comparison"];
  if (compare !== undefined) {
    const zone = model.elements[compare.zoneId] as { readonly kind: string; readonly deleted?: boolean; readonly bounds?: { readonly kind: string; readonly outline?: readonly Vec2[] } } | undefined;
    const outline = zone?.kind === "zone" && !zone.deleted && zone.bounds?.kind === "outline" ? zone.bounds.outline : undefined;
    if (!outline || outline.length < 3) return refuse(`${compare.zoneId} isn't an outlined zone in this model.`);
    if (simpleRingSignedAreaMm2(outline) === null) refuse("The comparison zone needs a simple, finite outline.");
    const toleranceMm = compare.toleranceMm ?? 10;
    if (!Number.isFinite(toleranceMm) || toleranceMm <= 0) refuse("Choose a positive tolerance in millimetres.");
    const maxGapMm = round(outlineCornerGap(points, outline));
    comparison = { zoneId: compare.zoneId, toleranceMm, maxGapMm, class: maxGapMm <= toleranceMm ? "within_tolerance" : "outside_tolerance" };
  }

  const parcel: SiteGridPolygon = {
    format: frame.format,
    crsCode: frame.declared,
    linearUnit: frame.linearUnit,
    gridScaleFactor: frame.scale,
    vertices: points.length,
    areaM2: round(Math.abs(area) / 1e6),
    perimeterM: round(perimeter / 1000),
    grid: grid.map((g) => ({ easting: round(g.easting), northing: round(g.northing) })),
    model: points,
    ...(comparison ? { comparison } : {}),
  };
  return { parcel, areaMm2: Math.abs(area) };
}

/**
 * Read one polygon from a GeoJSON or WKT file in the saved site's projected
 * CRS and place it in the model. Throws `SiteGridPolygonRefusal` with a plain
 * reason for a file it won't read. Reads only: the model is not changed.
 */
export function readSiteGridPolygon(
  model: { readonly elements: Readonly<Record<string, { readonly kind: string }>> },
  text: string,
  options: SiteGridPolygonOptions,
): SiteGridPolygon {
  const frame = gridFrame(model, text, options);
  let ring: Ring;
  if (frame.format === "geojson") {
    const read = geojsonRing(text);
    checkGeojsonCrs(read.crs, frame.declared);
    ring = read.ring;
  } else {
    ring = wktRing(text);
  }
  return placeRing(model, frame, ring, options.compareZoneId !== undefined
    ? { zoneId: options.compareZoneId, ...(options.toleranceMm !== undefined ? { toleranceMm: options.toleranceMm } : {}) }
    : undefined).parcel;
}

function checkGeojsonCrs(crs: string | null, declared: string): void {
  // RFC 7946: GeoJSON without a crs member is WGS84 longitude and latitude. Never take it as a projected grid.
  if (crs === null) refuse("The GeoJSON names no CRS, which means WGS84 longitude and latitude. Export it with a crs member naming the site's projected CRS.");
  if (crs !== declared) refuse(`The GeoJSON names ${crs}, not ${declared}.`);
}

// ---------------------------------------------------------------------------
// Several parcels in one file, for lot consolidation.

export const SITE_GRID_POLYGONS_MAX_FEATURES = 200;
export const SITE_GRID_POLYGONS_MAX_VERTICES = 10_000;

export interface SiteGridPolygonsOptions {
  /** The file's name. Its ending says the format: `.geojson`, `.json` or `.wkt`. */
  readonly fileName: string;
  /** The file's projected CRS as an EPSG code. It must be the saved site's CRS. */
  readonly crsCode: string;
}

/** One parcel of the file, in the file's order, read or turned away on its own. */
export interface SiteGridParcelEntry {
  /** 1 for the file's first feature or polygon. */
  readonly index: number;
  /** The feature's `name`, `parcel` or `id`, when the file gives one. Null for WKT. */
  readonly label: string | null;
  readonly status: "read" | "refused";
  /** Why this parcel was turned away. Present only when refused. */
  readonly reason?: string;
  /** The placed parcel. Present only when read. */
  readonly parcel?: SiteGridPolygon;
}

export interface SiteGridPolygons {
  readonly format: "geojson" | "wkt";
  readonly crsCode: string;
  readonly linearUnit: SiteLinearUnit;
  readonly gridScaleFactor: number;
  /** How many parcels the file holds, how many were read and how many turned away. */
  readonly features: number;
  readonly read: number;
  readonly refused: number;
  /** The read parcels' ground areas added up, m². Overlaps are not taken out. */
  readonly totalAreaM2: number;
  readonly parcels: readonly SiteGridParcelEntry[];
}

/** A parcel's raw shape: rings of positions, or the reason it can't be read. */
type RawParcel = { readonly label: string | null } & ({ readonly rings: readonly unknown[] } | { readonly problem: string });

const LABEL_KEYS = ["name", "parcel", "id"] as const;

function labelOf(feature: { readonly id?: unknown; readonly properties?: unknown }): string | null {
  const props = feature.properties && typeof feature.properties === "object" && !Array.isArray(feature.properties) ? feature.properties as Record<string, unknown> : {};
  for (const value of [...LABEL_KEYS.map((k) => props[k]), feature.id]) {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "string") {
      const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
      if (clean) return clean;
    }
  }
  return null;
}

function geojsonParcels(text: string): { readonly parcels: readonly RawParcel[]; readonly crs: string | null } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return refuse("The file isn't valid JSON.");
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return refuse("The file must be one GeoJSON object.");
  const root = doc as { readonly type?: unknown; readonly crs?: unknown; readonly features?: unknown; readonly coordinates?: unknown };
  function namedCrs(value: unknown): string {
    const named = value as { readonly type?: unknown; readonly properties?: { readonly name?: unknown } } | null;
    const code = named?.type === "name" ? epsgCodeOf(named.properties?.name) : null;
    return code ?? refuse("The file's crs member doesn't name an EPSG code.");
  }
  const crs = root.crs === undefined ? null : namedCrs(root.crs);
  // A CRS that differs inside the file would place some parcels wrongly: turn the whole file away.
  function checkChild(value: unknown): void {
    if (value && typeof value === "object" && "crs" in value && namedCrs(value.crs) !== crs) {
      refuse("The GeoJSON gives conflicting CRS names for a feature or its geometry.");
    }
  }
  function fromGeometry(geometry: unknown, label: string | null): RawParcel {
    checkChild(geometry);
    const g = geometry as { readonly type?: unknown; readonly coordinates?: unknown } | null;
    if (!g || typeof g !== "object" || g.type !== "Polygon") return { label, problem: "Not a Polygon (a MultiPolygon, line or point is not read as a parcel)." };
    if (!Array.isArray(g.coordinates)) return { label, problem: "The Polygon has no ring." };
    return { label, rings: g.coordinates };
  }
  let parcels: RawParcel[];
  if (root.type === "FeatureCollection") {
    if (!Array.isArray(root.features)) refuse("The FeatureCollection has no features list.");
    const features = root.features as unknown[];
    if (features.length === 0) refuse("The FeatureCollection has no features.");
    if (features.length > SITE_GRID_POLYGONS_MAX_FEATURES) refuse(`The file holds ${features.length} features, more than ${SITE_GRID_POLYGONS_MAX_FEATURES}.`);
    parcels = features.map((feature) => {
      if (!feature || typeof feature !== "object" || Array.isArray(feature) || !("type" in feature) || feature.type !== "Feature") {
        return { label: null, problem: "Not a GeoJSON Feature." };
      }
      checkChild(feature);
      const f = feature as { readonly id?: unknown; readonly properties?: unknown; readonly geometry?: unknown };
      return fromGeometry(f.geometry, labelOf(f));
    });
  } else if (root.type === "Feature") {
    const f = root as { readonly id?: unknown; readonly properties?: unknown; readonly geometry?: unknown };
    parcels = [fromGeometry(f.geometry, labelOf(f))];
  } else if (root.type === "Polygon") {
    parcels = [{ label: null, rings: Array.isArray(root.coordinates) ? root.coordinates : [] }];
  } else {
    return refuse("Give a FeatureCollection of parcels, one Feature or one Polygon.");
  }
  return { parcels, crs };
}

/** `(ring), (ring)` groups of one polygon body, as lists of position text. Null when the brackets don't parse. */
function wktPolygons(text: string): readonly (readonly string[])[] | null {
  const multi = /^\s*MULTIPOLYGON\s*\(([\s\S]*)\)\s*$/i.exec(text)?.[1];
  const polygonBodies: string[] = [];
  if (multi !== undefined) {
    // Split the top level into `( ... )` polygon groups, one comma between each: none leading, trailing or doubled.
    let depth = 0;
    let startAt = -1;
    let expectPolygon = true;
    for (let i = 0; i < multi.length; i++) {
      const c = multi[i];
      if (c === "(") {
        if (depth === 0) {
          if (!expectPolygon) return null;
          startAt = i + 1;
        }
        depth++;
        if (depth > 2) return null;
      } else if (c === ")") {
        depth--;
        if (depth < 0) return null;
        if (depth === 0) {
          polygonBodies.push(multi.slice(startAt, i));
          expectPolygon = false;
        }
      } else if (depth === 0 && c === ",") {
        if (expectPolygon) return null;
        expectPolygon = true;
      } else if (depth === 0 && !/\s/.test(c ?? "")) {
        return null;
      }
    }
    if (depth !== 0 || expectPolygon) return null;
  } else {
    // One POLYGON per line.
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const body = /^\s*POLYGON\s*\(([\s\S]*)\)\s*$/i.exec(line)?.[1];
      if (body === undefined) return null;
      polygonBodies.push(body);
    }
    if (polygonBodies.length === 0) return null;
  }
  const polygons: string[][] = [];
  for (const body of polygonBodies) {
    const rings: string[] = [];
    const ringPattern = /\s*\(([^()]*)\)\s*(,|$)/y;
    for (let at = 0; ;) {
      ringPattern.lastIndex = at;
      const match = ringPattern.exec(body);
      if (!match) return null;
      rings.push(match[1] ?? "");
      at = ringPattern.lastIndex;
      if (match[2] === "") break;
    }
    polygons.push(rings);
  }
  return polygons;
}

function wktPosition(pair: string): Ring[number] | null {
  const values = pair.trim().split(/\s+/);
  return values.length === 2 && values.every((v) => DECIMAL.test(v)) ? [Number(values[0]), Number(values[1])] : null;
}

/** Count all rings, even those later refused. Only a real closing copy is free. */
function cornersIn(count: number, first: unknown, last: unknown): number {
  const closed = count > 1 && isPosition(first) && isPosition(last) && first[0] === last[0] && first[1] === last[1];
  return count - (closed ? 1 : 0);
}

function wktPairs(body: string): Ring {
  const pairs = body.split(",");
  if (pairs.length > SITE_GRID_POLYGON_MAX_VERTICES + 1) refuse(`The ring has more than ${SITE_GRID_POLYGON_MAX_VERTICES} corners.`);
  return pairs.map((pair) => {
    const point = wktPosition(pair) ?? refuse("Every position must be two decimal numbers: easting and northing.");
    if (!isPosition(point)) refuse("Every position must be two finite numbers.");
    return point;
  });
}

function geojsonPositions(ring: unknown): Ring {
  if (!Array.isArray(ring)) return refuse("The ring must be a list of positions.");
  if (ring.length > SITE_GRID_POLYGON_MAX_VERTICES + 1) refuse(`The ring has more than ${SITE_GRID_POLYGON_MAX_VERTICES} corners.`);
  if (!ring.every(isPosition)) refuse("Every position must be two finite numbers: easting and northing.");
  return (ring as (readonly [number, number])[]).map((p) => [p[0], p[1]] as const);
}

/**
 * Read every parcel in a GeoJSON FeatureCollection, a WKT MULTIPOLYGON or a
 * WKT file with one POLYGON per line, in the saved site's projected CRS, and
 * place each through the site frame. A problem with the whole file (size,
 * format, CRS, the site frame) throws `SiteGridPolygonRefusal`. A problem with
 * one parcel (holes, a self-crossing ring, not a polygon) turns away only that
 * parcel, with its reason. Reads only: the model is not changed.
 */
export function readSiteGridPolygons(
  model: { readonly elements: Readonly<Record<string, { readonly kind: string }>> },
  text: string,
  options: SiteGridPolygonsOptions,
): SiteGridPolygons {
  const frame = gridFrame(model, text, options);
  type Pending = { readonly label: string | null; readonly ring: () => Ring } | { readonly label: string | null; readonly problem: string };
  let pending: Pending[];
  let corners = 0;
  if (frame.format === "geojson") {
    const read = geojsonParcels(text);
    checkGeojsonCrs(read.crs, frame.declared);
    pending = read.parcels.map((p): Pending => {
      if ("problem" in p) return p;
      for (const ring of p.rings) if (Array.isArray(ring)) corners += cornersIn(ring.length, ring[0], ring[ring.length - 1]);
      if (p.rings.length === 0) return { label: p.label, problem: "The Polygon has no ring." };
      if (p.rings.length !== 1) return { label: p.label, problem: "The parcel has holes. Each parcel must be one outer ring." };
      const ring = p.rings[0];
      return { label: p.label, ring: () => geojsonPositions(ring) };
    });
  } else {
    const polygons = wktPolygons(text) ?? refuse("Give one WKT MULTIPOLYGON, or one WKT POLYGON per line.");
    if (polygons.length > SITE_GRID_POLYGONS_MAX_FEATURES) refuse(`The file holds ${polygons.length} polygons, more than ${SITE_GRID_POLYGONS_MAX_FEATURES}.`);
    pending = polygons.map((rings): Pending => {
      for (const ring of rings) {
        const pairs = ring.split(",");
        corners += cornersIn(pairs.length, wktPosition(pairs[0] ?? ""), wktPosition(pairs[pairs.length - 1] ?? ""));
      }
      if (rings.length !== 1) return { label: null, problem: "The parcel has holes. Each parcel must be one outer ring." };
      const body = rings[0] ?? "";
      return { label: null, ring: () => wktPairs(body) };
    });
  }
  if (corners > SITE_GRID_POLYGONS_MAX_VERTICES) refuse(`The file has more than ${SITE_GRID_POLYGONS_MAX_VERTICES} corners in all.`);

  // Add the areas of the placed outlines, rounding only once for the reported total.
  let totalAreaMm2 = 0;
  const parcels = pending.map((p, i): SiteGridParcelEntry => {
    const base = { index: i + 1, label: p.label };
    if ("problem" in p) return { ...base, status: "refused", reason: p.problem };
    try {
      const { parcel, areaMm2 } = placeRing(model, frame, p.ring());
      totalAreaMm2 += areaMm2;
      return { ...base, status: "read", parcel };
    } catch (error) {
      if (error instanceof SiteGridPolygonRefusal) return { ...base, status: "refused", reason: error.message };
      throw error;
    }
  });
  const read = parcels.filter((p) => p.status === "read");
  return {
    format: frame.format,
    crsCode: frame.declared,
    linearUnit: frame.linearUnit,
    gridScaleFactor: frame.scale,
    features: parcels.length,
    read: read.length,
    refused: parcels.length - read.length,
    totalAreaM2: round(totalAreaMm2 / 1e6),
    parcels,
  };
}
