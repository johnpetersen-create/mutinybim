// SPDX-License-Identifier: Apache-2.0
import { siteOf, SITE_ID, SITE_LINEAR_UNITS, type SiteFrame, type SiteLinearUnit } from "./site";
import { projectedUnitMm } from "./site-context-ingestion";
import { layoutPointFromSite } from "./datums/layout-points";
import { clipPolygonToConvex, polygonBounds, signedPolygonArea, triangulateSimplePolygon } from "./drawing/polygon-clip";
import { simpleRingSignedAreaMm2 } from "./placement/area-holes";
import { elementsOfKind } from "./store";
import type { BimElement, Vec2 } from "./types";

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
    /** Exact farthest edge-to-edge distance (Hausdorff distance) between the two outlines, mm. */
    readonly maxEdgeGapMm: number;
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

function pointToOutlineGapWithEdge(p: Vec2, ring: readonly Vec2[]): { readonly dist: number; readonly edge: number } {
  let best = Infinity;
  let bestEdge = 0;
  for (let i = 0; i < ring.length; i++) {
    const q = ring[i];
    if (!q) continue;
    const d = segmentGap(p, q, ring[(i + 1) % ring.length] ?? q);
    if (d < best) {
      best = d;
      bestEdge = i;
    }
  }
  return { dist: best, edge: bestEdge };
}

function pointToOutlineGap(p: Vec2, ring: readonly Vec2[]): number {
  return pointToOutlineGapWithEdge(p, ring).dist;
}

function edgeSegmentGap(p: Vec2, ring: readonly Vec2[], edge: number): number {
  const a = ring[edge];
  if (!a) return Infinity;
  const b = ring[(edge + 1) % ring.length] ?? a;
  return segmentGap(p, a, b);
}

/**
 * Sound upper bound on max_{p in [u, v]} dist(p, to):
 * - 1-Lipschitz bound: (du + dv + |u - v|) / 2
 * - Single-segment convexity: dist(., S_j) is convex on any line segment, so
 *   max_{p in [u, v]} dist(p, to) <= max(dist(u, S_j), dist(v, S_j)) for any
 *   edge S_j of `to`. Checking j = eu and j = ev prunes parallel and coincident
 *   runs in O(1) with zero subdivisions.
 */
function segmentUpperBound(
  u: Vec2,
  v: Vec2,
  du: number,
  eu: number,
  dv: number,
  ev: number,
  to: readonly Vec2[],
): number {
  if (eu === ev) return Math.max(du, dv);
  const len = Math.hypot(v.x - u.x, v.y - u.y);
  const lip = (du + dv + len) / 2;
  const byEu = Math.max(du, edgeSegmentGap(v, to, eu));
  const byEv = Math.max(dv, edgeSegmentGap(u, to, ev));
  return Math.min(lip, byEu, byEv);
}

interface EdgeSubsegment {
  readonly u: Vec2;
  readonly v: Vec2;
  readonly du: number;
  readonly eu: number;
  readonly dv: number;
  readonly ev: number;
  readonly ub: number;
  readonly depth: number;
}

function heapPush(heap: EdgeSubsegment[], item: EdgeSubsegment): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    const p = heap[parent];
    if (!p || p.ub >= item.ub) break;
    heap[i] = p;
    heap[parent] = item;
    i = parent;
  }
}

function heapPop(heap: EdgeSubsegment[]): EdgeSubsegment | undefined {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length === 0 || !last) return top;
  heap[0] = last;
  let i = 0;
  for (;;) {
    const left = 2 * i + 1;
    const right = left + 1;
    let largest = i;
    const l = heap[left];
    const r = heap[right];
    const cur = heap[largest];
    if (l && cur && l.ub > cur.ub) largest = left;
    const nextCur = heap[largest];
    if (r && nextCur && r.ub > nextCur.ub) largest = right;
    if (largest === i) break;
    const swap = heap[largest];
    const self = heap[i];
    if (!swap || !self) break;
    heap[i] = swap;
    heap[largest] = self;
    i = largest;
  }
  return top;
}

/** The farthest a corner of either closed outline lies from the other outline, mm. */
export function outlineCornerGap(a: readonly Vec2[], b: readonly Vec2[]): number {
  const far = (from: readonly Vec2[], to: readonly Vec2[]) => {
    let worst = 0;
    for (const p of from) worst = Math.max(worst, pointToOutlineGap(p, to));
    return worst;
  };
  return Math.max(far(a, b), far(b, a));
}

function directedEdgeGap(from: readonly Vec2[], to: readonly Vec2[]): number {
  if (from.length === 0 || to.length === 0) return 0;
  const corners = from.map((p) => pointToOutlineGapWithEdge(p, to));
  let best = 0;
  for (const c of corners) if (c.dist > best) best = c.dist;
  const TOL = 0.0005;
  const MAX_DEPTH = 40;
  const MAX_STEPS = 4096;
  const heap: EdgeSubsegment[] = [];
  for (let i = 0; i < from.length; i++) {
    const a = from[i];
    const nextIdx = (i + 1) % from.length;
    const b = from[nextIdx];
    const ca = corners[i];
    const cb = corners[nextIdx];
    if (!a || !b || !ca || !cb) continue;
    const ub = segmentUpperBound(a, b, ca.dist, ca.edge, cb.dist, cb.edge, to);
    if (ub > best + TOL) {
      heapPush(heap, { u: a, v: b, du: ca.dist, eu: ca.edge, dv: cb.dist, ev: cb.edge, ub, depth: 0 });
    }
  }
  let steps = 0;
  while (heap.length > 0 && steps++ < MAX_STEPS) {
    const seg = heapPop(heap);
    if (!seg || seg.ub <= best + TOL) break;
    const mid: Vec2 = { x: (seg.u.x + seg.v.x) / 2, y: (seg.u.y + seg.v.y) / 2 };
    const cm = pointToOutlineGapWithEdge(mid, to);
    if (cm.dist > best) best = cm.dist;
    if (seg.depth + 1 >= MAX_DEPTH) continue;
    const ubLeft = segmentUpperBound(seg.u, mid, seg.du, seg.eu, cm.dist, cm.edge, to);
    if (ubLeft > best + TOL) {
      heapPush(heap, { u: seg.u, v: mid, du: seg.du, eu: seg.eu, dv: cm.dist, ev: cm.edge, ub: ubLeft, depth: seg.depth + 1 });
    }
    const ubRight = segmentUpperBound(mid, seg.v, cm.dist, cm.edge, seg.dv, seg.ev, to);
    if (ubRight > best + TOL) {
      heapPush(heap, { u: mid, v: seg.v, du: cm.dist, eu: cm.edge, dv: seg.dv, ev: seg.ev, ub: ubRight, depth: seg.depth + 1 });
    }
  }
  return best;
}

/** Exact farthest edge-to-edge distance (Hausdorff distance) between two closed outlines, mm. */
export function outlineEdgeGap(a: readonly Vec2[], b: readonly Vec2[]): number {
  return Math.max(directedEdgeGap(a, b), directedEdgeGap(b, a));
}

interface Box2 { readonly min: Vec2; readonly max: Vec2 }
interface ConvexPiece2 { readonly vertices: readonly Vec2[]; readonly box: Box2 }

const boxesOverlapInterior = (a: Box2, b: Box2): boolean =>
  a.max.x > b.min.x && b.max.x > a.min.x && a.max.y > b.min.y && b.max.y > a.min.y;

function stripCollinear(ring: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[(i - 1 + n) % n];
    const b = ring[i];
    const c = ring[(i + 1) % n];
    if (!a || !b || !c) continue;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const bcx = c.x - b.x;
    const bcy = c.y - b.y;
    const lenA = Math.hypot(abx, aby);
    const lenB = Math.hypot(bcx, bcy);
    if (lenA <= 1e-9 || lenB <= 1e-9) continue;
    const cross = Math.abs(abx * bcy - aby * bcx);
    const dot = abx * bcx + aby * bcy;
    if (cross <= 1e-6 * lenA * lenB && dot > 0) continue;
    out.push(b);
  }
  return out.length >= 3 ? out : [...ring];
}

function isConvexCcw(ring: readonly Vec2[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const c = ring[(i + 2) % n];
    if (!a || !b || !c) return false;
    if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < -1e-6) return false;
  }
  return true;
}

function convexPiecesOf(ring: readonly Vec2[], origin: Vec2): readonly ConvexPiece2[] {
  if (ring.length < 3) return [];
  const shifted = ring.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y }));
  const ccw = stripCollinear(signedPolygonArea(shifted) < 0 ? [...shifted].reverse() : shifted);
  if (ccw.length < 3) return [];
  if (isConvexCcw(ccw)) {
    const box = polygonBounds(ccw);
    return box ? [{ vertices: ccw, box }] : [];
  }
  const pieces: ConvexPiece2[] = [];
  for (const tri of triangulateSimplePolygon(ccw, true)) {
    const box = polygonBounds(tri);
    if (box) pieces.push({ vertices: tri, box });
  }
  return pieces;
}

function overlapAreaFromPiecesMm2(piecesA: readonly ConvexPiece2[], piecesB: readonly ConvexPiece2[]): number {
  let total = 0;
  for (const pA of piecesA) {
    for (const pB of piecesB) {
      if (!boxesOverlapInterior(pA.box, pB.box)) continue;
      const clipped = clipPolygonToConvex(pA.vertices, pB.vertices);
      if (clipped.length >= 3) total += Math.abs(signedPolygonArea(clipped));
    }
  }
  return total;
}

/** Exact interior overlap area of two simple closed polygons, mm². Touching boundaries return 0. */
export function simplePolygonOverlapAreaMm2(a: readonly Vec2[], b: readonly Vec2[]): number {
  const boxA = polygonBounds(a);
  const boxB = polygonBounds(b);
  if (!boxA || !boxB || !boxesOverlapInterior(boxA, boxB)) return 0;
  const origin: Vec2 = { x: Math.max(boxA.min.x, boxB.min.x), y: Math.max(boxA.min.y, boxB.min.y) };
  return overlapAreaFromPiecesMm2(convexPiecesOf(a, origin), convexPiecesOf(b, origin));
}

/** Square millimetres per international square foot (0.3048² m²). */
const SQ_FT_MM2 = 304.8 * 304.8;
/** Minimum interior overlap (0.0005 m²) so every reported overlap rounds to at least 0.001 m² and rotated shared edges don't false-positive. */
const OVERLAP_MIN_MM2 = 500;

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
    const maxEdgeGapMm = round(outlineEdgeGap(points, outline));
    comparison = {
      zoneId: compare.zoneId,
      toleranceMm,
      maxGapMm,
      maxEdgeGapMm,
      class: maxEdgeGapMm <= toleranceMm ? "within_tolerance" : "outside_tolerance",
    };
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
  /** Outlined zone IDs to compare read parcels against without modifying those zones. */
  readonly compareZoneIds?: readonly string[];
  /** Optional zone `purpose` filter to compare read parcels against all matching outlined zones in the model when `compareZoneIds` is omitted. */
  readonly compareZonePurpose?: string;
  /** How far apart a parcel and an existing zone outline may be and still agree, mm. Default 10. */
  readonly toleranceMm?: number;
}

/** Two read parcels in the same file whose interiors overlap. */
export interface SiteGridParcelOverlap {
  /** 1-based file index of the first overlapping parcel (`firstIndex < secondIndex`). */
  readonly firstIndex: number;
  readonly firstLabel: string | null;
  /** 1-based file index of the second overlapping parcel. */
  readonly secondIndex: number;
  readonly secondLabel: string | null;
  /** Interior overlap ground area, m² (rounded to 0.001 m²). */
  readonly areaM2: number;
  /** Interior overlap ground area, international ft² (rounded to 0.001 ft²). */
  readonly areaFt2: number;
}

/** Comparison of one read parcel against an existing outlined zone in the model. */
export interface SiteGridParcelComparison {
  readonly zoneId: string;
  readonly zoneName: string | null;
  /** How the existing zone was matched to this parcel. */
  readonly matchedBy: "id" | "name" | "overlap" | "nearest";
  readonly toleranceMm: number;
  /** Farthest a corner of either outline lies from the other outline, mm. */
  readonly maxGapMm: number;
  /** Exact farthest edge-to-edge distance between the two outlines, mm. */
  readonly maxEdgeGapMm: number;
  /** Existing zone's ground area, m². */
  readonly zoneAreaM2: number;
  /** Parcel ground area minus existing zone ground area, m². */
  readonly areaDeltaM2: number;
  /** Interior overlap ground area between the parcel and existing zone, m². */
  readonly overlapAreaM2: number;
  readonly class: "within_tolerance" | "outside_tolerance";
}

/** One parcel of the file, in the file's order, read or turned away on its own. */
export interface SiteGridParcelEntry {
  /** 1 for the file's first feature or polygon. */
  readonly index: number;
  /** The feature's `name`, `parcel`, `parcelId`, `apn` or `id`, when the file gives one. Null for WKT. */
  readonly label: string | null;
  readonly status: "read" | "refused";
  /** Why this parcel was turned away. Present only when refused. */
  readonly reason?: string;
  /** The placed parcel. Present only when read. */
  readonly parcel?: SiteGridPolygon;
  /** Present only when read and matched to an existing outlined zone. */
  readonly comparison?: SiteGridParcelComparison;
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
  /** Pairwise interior overlaps among the read parcels, ordered by `(firstIndex, secondIndex)`. Touching boundaries are not overlaps. */
  readonly overlaps: readonly SiteGridParcelOverlap[];
  /** Present when comparison against existing zones was requested (`compareZoneIds` or `compareZonePurpose`). */
  readonly comparisons?: {
    readonly existingZones: number;
    readonly matched: number;
    readonly withinTolerance: number;
    readonly outsideTolerance: number;
    readonly unmatchedZoneIds: readonly string[];
  };
  readonly parcels: readonly SiteGridParcelEntry[];
}

/** A parcel's raw shape: rings of positions, or the reason it can't be read. */
type RawParcel = { readonly label: string | null } & ({ readonly rings: readonly unknown[] } | { readonly problem: string });

const LABEL_KEYS = ["name", "parcel", "parcelId", "apn", "id"] as const;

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

type WktParcel = { readonly rings: readonly string[] } | { readonly problem: string };

/** Parse `(ring), (ring)` groups of one WKT polygon body. Null when the brackets don't parse. */
function parseWktPolygonRings(body: string): readonly string[] | null {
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
  return rings;
}

/** Split a top-level WKT comma-separated list inside balanced parentheses. Rejects empty, leading, trailing or doubled commas. */
function splitBalancedTopLevel(body: string): readonly string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "(") {
      depth++;
    } else if (c === ")") {
      depth--;
      if (depth < 0) return null;
    } else if (c === "," && depth === 0) {
      const part = body.slice(start, i).trim();
      if (!part) return null;
      parts.push(part);
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  const last = body.slice(start).trim();
  if (!last) return null;
  parts.push(last);
  return parts;
}

const OTHER_WKT_GEOMETRY = /^(?:POINT|LINESTRING|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)\s*(?:EMPTY|\([\s\S]*\))$/i;

/** Parse a WKT `GEOMETRYCOLLECTION(...)`, `MULTIPOLYGON(...)`, or one `POLYGON(...)` per line. Null when the file's format doesn't parse. */
function wktParcels(text: string): readonly WktParcel[] | null {
  const collection = /^\s*GEOMETRYCOLLECTION\s*\(([\s\S]*)\)\s*$/i.exec(text)?.[1];
  if (collection !== undefined) {
    const members = splitBalancedTopLevel(collection);
    if (!members || members.length === 0) return null;
    const parcels: WktParcel[] = [];
    for (const member of members) {
      const polyBody = /^POLYGON\s*\(([\s\S]*)\)$/i.exec(member)?.[1];
      if (polyBody !== undefined) {
        const rings = parseWktPolygonRings(polyBody);
        if (!rings) return null;
        parcels.push({ rings });
      } else if (OTHER_WKT_GEOMETRY.test(member)) {
        parcels.push({ problem: "Not a Polygon (a MultiPolygon, line or point is not read as a parcel)." });
      } else {
        return null;
      }
    }
    return parcels;
  }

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
  const parcels: WktParcel[] = [];
  for (const body of polygonBodies) {
    const rings = parseWktPolygonRings(body);
    if (!rings) return null;
    parcels.push({ rings });
  }
  return parcels;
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

interface CandidateZone {
  readonly zoneId: string;
  readonly zoneName: string | null;
  readonly outline: readonly Vec2[];
  readonly areaMm2: number;
  readonly box: Box2;
  pieces?: readonly ConvexPiece2[];
}

type RawZoneElement = {
  readonly kind: string;
  readonly name?: unknown;
  readonly purpose?: unknown;
  readonly deleted?: boolean;
  readonly bounds?: { readonly kind: string; readonly outline?: readonly Vec2[] };
};

function candidateZonesFor(
  model: { readonly elements: Readonly<Record<string, { readonly kind: string }>> },
  options: SiteGridPolygonsOptions,
): { readonly active: boolean; readonly explicit: boolean; readonly toleranceMm: number; readonly zones: readonly CandidateZone[] } {
  if (options.compareZoneIds !== undefined && options.compareZonePurpose !== undefined) {
    refuse("Give either compareZoneIds or compareZonePurpose, not both.");
  }
  const active = options.compareZoneIds !== undefined || options.compareZonePurpose !== undefined;
  const toleranceMm = options.toleranceMm ?? 10;
  if (!Number.isFinite(toleranceMm) || toleranceMm <= 0) refuse("Choose a positive tolerance in millimetres.");
  if (!active) return { active: false, explicit: false, toleranceMm, zones: [] };

  const zones: CandidateZone[] = [];
  if (options.compareZoneIds !== undefined) {
    if (!Array.isArray(options.compareZoneIds) || options.compareZoneIds.length === 0) {
      refuse("Give at least one zone id in compareZoneIds.");
    }
    const seen = new Set<string>();
    for (const rawId of options.compareZoneIds) {
      if (typeof rawId !== "string" || !rawId.trim()) refuse("Every entry in compareZoneIds must be a zone id string.");
      if (seen.has(rawId)) continue;
      seen.add(rawId);
      const zone = model.elements[rawId] as RawZoneElement | undefined;
      const outline = zone?.kind === "zone" && !zone.deleted && zone.bounds?.kind === "outline" ? zone.bounds.outline : undefined;
      if (!outline || outline.length < 3) refuse(`${rawId} isn't an outlined zone in this model.`);
      const signed = simpleRingSignedAreaMm2(outline);
      if (signed === null) refuse(`The comparison zone ${rawId} needs a simple, finite outline.`);
      const box = polygonBounds(outline);
      if (!box) refuse(`The comparison zone ${rawId} needs a simple, finite outline.`);
      zones.push({
        zoneId: rawId,
        zoneName: typeof zone?.name === "string" && zone.name.trim() ? zone.name.trim() : null,
        outline,
        areaMm2: Math.abs(signed),
        box,
      });
    }
    return { active: true, explicit: true, toleranceMm, zones };
  }

  const purpose = options.compareZonePurpose;
  const matchedZones = elementsOfKind(model.elements as Readonly<Record<string, BimElement>>, "zone")
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const zone of matchedZones) {
    if (("deleted" in zone && Boolean(zone.deleted)) || zone.purpose !== purpose) continue;
    const outline = zone.bounds?.kind === "outline" ? zone.bounds.outline : undefined;
    if (!outline || outline.length < 3) continue;
    const signed = simpleRingSignedAreaMm2(outline);
    if (signed === null) continue;
    const box = polygonBounds(outline);
    if (!box) continue;
    zones.push({
      zoneId: zone.id,
      zoneName: typeof zone.name === "string" && zone.name.trim() ? zone.name.trim() : null,
      outline,
      areaMm2: Math.abs(signed),
      box,
    });
  }
  return { active: true, explicit: false, toleranceMm, zones };
}

/**
 * Read every parcel in a GeoJSON FeatureCollection, a WKT GEOMETRYCOLLECTION,
 * a WKT MULTIPOLYGON or a WKT file with one POLYGON per line, in the saved
 * site's projected CRS, and place each through the site frame. A problem with
 * the whole file (size, format, CRS, the site frame) throws
 * `SiteGridPolygonRefusal`. A problem with one parcel (holes, a self-crossing
 * ring, not a polygon) turns away only that parcel, with its reason. Detects
 * pairwise interior overlaps among read parcels without subtracting from their
 * reported areas, and optionally compares against existing outlined zones
 * without modifying them. Reads only: the model is not changed.
 */
export function readSiteGridPolygons(
  model: { readonly elements: Readonly<Record<string, { readonly kind: string }>> },
  text: string,
  options: SiteGridPolygonsOptions,
): SiteGridPolygons {
  const frame = gridFrame(model, text, options);
  const compare = candidateZonesFor(model, options);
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
    const wkt = wktParcels(text) ?? refuse("Give one WKT GEOMETRYCOLLECTION, MULTIPOLYGON, or one WKT POLYGON per line.");
    if (wkt.length > SITE_GRID_POLYGONS_MAX_FEATURES) refuse(`The file holds ${wkt.length} polygons, more than ${SITE_GRID_POLYGONS_MAX_FEATURES}.`);
    pending = wkt.map((entry): Pending => {
      if ("problem" in entry) return { label: null, problem: entry.problem };
      for (const ring of entry.rings) {
        const pairs = ring.split(",");
        corners += cornersIn(pairs.length, wktPosition(pairs[0] ?? ""), wktPosition(pairs[pairs.length - 1] ?? ""));
      }
      if (entry.rings.length !== 1) return { label: null, problem: "The parcel has holes. Each parcel must be one outer ring." };
      const body = entry.rings[0] ?? "";
      return { label: null, ring: () => wktPairs(body) };
    });
  }
  if (corners > SITE_GRID_POLYGONS_MAX_VERTICES) refuse(`The file has more than ${SITE_GRID_POLYGONS_MAX_VERTICES} corners in all.`);

  // Add the areas of the placed outlines, rounding only once for the reported total.
  let totalAreaMm2 = 0;
  interface PlacedMeta {
    readonly entryIndex: number;
    readonly index: number;
    readonly label: string | null;
    readonly outline: readonly Vec2[];
    readonly areaMm2: number;
    readonly box: Box2;
    pieces?: readonly ConvexPiece2[];
  }
  const placed: PlacedMeta[] = [];
  const rawParcels: SiteGridParcelEntry[] = pending.map((p, i): SiteGridParcelEntry => {
    const base = { index: i + 1, label: p.label };
    if ("problem" in p) return { ...base, status: "refused", reason: p.problem };
    try {
      const { parcel, areaMm2 } = placeRing(model, frame, p.ring());
      totalAreaMm2 += areaMm2;
      const box = polygonBounds(parcel.model);
      if (box) placed.push({ entryIndex: i, index: i + 1, label: p.label, outline: parcel.model, areaMm2, box });
      return { ...base, status: "read", parcel };
    } catch (error) {
      if (error instanceof SiteGridPolygonRefusal) return { ...base, status: "refused", reason: error.message };
      throw error;
    }
  });

  // Shared local origin for clipping keeps IEEE-754 precision even at large model offsets.
  const sharedOrigin: Vec2 = placed.length > 0
    ? {
      x: placed.reduce((m, p) => Math.min(m, p.box.min.x), Infinity),
      y: placed.reduce((m, p) => Math.min(m, p.box.min.y), Infinity),
    }
    : { x: 0, y: 0 };
  const piecesForParcel = (p: PlacedMeta): readonly ConvexPiece2[] => {
    if (!p.pieces) p.pieces = convexPiecesOf(p.outline, sharedOrigin);
    return p.pieces;
  };
  const piecesForZone = (z: CandidateZone): readonly ConvexPiece2[] => {
    if (!z.pieces) z.pieces = convexPiecesOf(z.outline, sharedOrigin);
    return z.pieces;
  };

  // Pairwise interior overlaps between read parcels. Touching edges do not count.
  const overlaps: SiteGridParcelOverlap[] = [];
  for (let i = 0; i < placed.length; i++) {
    const a = placed[i];
    if (!a) continue;
    for (let j = i + 1; j < placed.length; j++) {
      const b = placed[j];
      if (!b || !boxesOverlapInterior(a.box, b.box)) continue;
      const mm2 = overlapAreaFromPiecesMm2(piecesForParcel(a), piecesForParcel(b));
      if (mm2 < OVERLAP_MIN_MM2) continue;
      overlaps.push({
        firstIndex: a.index,
        firstLabel: a.label,
        secondIndex: b.index,
        secondLabel: b.label,
        areaM2: round(mm2 / 1e6),
        areaFt2: round(mm2 / SQ_FT_MM2),
      });
    }
  }

  // Optional comparison against existing outlined zones without mutating them.
  let parcels = rawParcels;
  let comparisons: SiteGridPolygons["comparisons"];
  if (compare.active) {
    const matchedZoneIds = new Set<string>();
    const comparisonByEntry = new Map<number, SiteGridParcelComparison>();
    let withinTolerance = 0;
    let outsideTolerance = 0;

    for (const p of placed) {
      if (compare.zones.length === 0) break;
      let target: CandidateZone | undefined;
      let matchedBy: SiteGridParcelComparison["matchedBy"] | undefined;
      let precomputedOverlapMm2: number | undefined;
      let precomputedEdgeGapMm: number | undefined;

      if (p.label !== null) {
        const byId = compare.zones.find((z) => z.zoneId === p.label);
        if (byId) {
          target = byId;
          matchedBy = "id";
        } else {
          const lower = p.label.trim().toLowerCase();
          const byName = compare.zones.find((z) => z.zoneName !== null && z.zoneName.toLowerCase() === lower);
          if (byName) {
            target = byName;
            matchedBy = "name";
          }
        }
      }

      if (!target) {
        let bestOverlap = 0;
        let bestZone: CandidateZone | undefined;
        for (const z of compare.zones) {
          if (!boxesOverlapInterior(p.box, z.box)) continue;
          const mm2 = overlapAreaFromPiecesMm2(piecesForParcel(p), piecesForZone(z));
          if (mm2 >= OVERLAP_MIN_MM2 && mm2 > bestOverlap) {
            bestOverlap = mm2;
            bestZone = z;
          }
        }
        if (bestZone) {
          target = bestZone;
          matchedBy = "overlap";
          precomputedOverlapMm2 = bestOverlap;
        }
      }

      if (!target && compare.explicit) {
        let bestGap = Infinity;
        let bestZone: CandidateZone | undefined;
        for (const z of compare.zones) {
          const gap = outlineEdgeGap(p.outline, z.outline);
          if (gap < bestGap) {
            bestGap = gap;
            bestZone = z;
          }
        }
        if (bestZone) {
          target = bestZone;
          matchedBy = "nearest";
          precomputedOverlapMm2 = 0;
          precomputedEdgeGapMm = bestGap;
        }
      }

      if (!target || !matchedBy) continue;
      matchedZoneIds.add(target.zoneId);
      const overlapMm2 = precomputedOverlapMm2 !== undefined
        ? precomputedOverlapMm2
        : boxesOverlapInterior(p.box, target.box)
          ? overlapAreaFromPiecesMm2(piecesForParcel(p), piecesForZone(target))
          : 0;
      const maxGapMm = round(outlineCornerGap(p.outline, target.outline));
      const maxEdgeGapMm = round(precomputedEdgeGapMm !== undefined ? precomputedEdgeGapMm : outlineEdgeGap(p.outline, target.outline));
      const cls: SiteGridParcelComparison["class"] = maxEdgeGapMm <= compare.toleranceMm ? "within_tolerance" : "outside_tolerance";
      if (cls === "within_tolerance") withinTolerance++;
      else outsideTolerance++;
      comparisonByEntry.set(p.entryIndex, {
        zoneId: target.zoneId,
        zoneName: target.zoneName,
        matchedBy,
        toleranceMm: compare.toleranceMm,
        maxGapMm,
        maxEdgeGapMm,
        zoneAreaM2: round(target.areaMm2 / 1e6),
        areaDeltaM2: round((p.areaMm2 - target.areaMm2) / 1e6),
        overlapAreaM2: overlapMm2 >= OVERLAP_MIN_MM2 ? round(overlapMm2 / 1e6) : 0,
        class: cls,
      });
    }

    parcels = rawParcels.map((entry, idx) => {
      const comparison = comparisonByEntry.get(idx);
      return comparison ? { ...entry, comparison } : entry;
    });
    comparisons = {
      existingZones: compare.zones.length,
      matched: comparisonByEntry.size,
      withinTolerance,
      outsideTolerance,
      unmatchedZoneIds: compare.zones.filter((z) => !matchedZoneIds.has(z.zoneId)).map((z) => z.zoneId),
    };
  }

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
    overlaps,
    ...(comparisons ? { comparisons } : {}),
    parcels,
  };
}
