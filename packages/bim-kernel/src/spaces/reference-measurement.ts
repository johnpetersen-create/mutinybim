import { measure, type Measure } from "@permitzip/bim-units";
import { geometryAt } from "../math/geometry-index";
import type { Vec2 } from "../types";
import type { DrawingUnderlay, ReferenceMeasurement, ReferenceMeasurementKind } from "./types";

export const REFERENCE_MEASUREMENTS_FEATURE = "spaces:reference-measurements";
/** An area measurement in several outlines, or with deductions, and its stored gross and deducted parts. */
export const REFERENCE_AREA_DEDUCTIONS_FEATURE = "spaces:reference-area-deductions";
export const REFERENCE_MEASUREMENT_MAX_POINTS = 200;
export const REFERENCE_MEASUREMENT_MAX_ROWS = 200;
export const REFERENCE_SOURCE_DIGEST = /^(sha256|preview-sha256):[a-f0-9]{64}$/;

export type ReferenceMeasurementStatus = "pending" | "accepted" | "omitted" | "stale" | "unverified";

/** Current bytes are checked separately from the model's pin. No observation means no verified acceptance. */
export function referenceMeasurementStatus(underlay: DrawingUnderlay, row: ReferenceMeasurement, observedDigest?: string): ReferenceMeasurementStatus {
  if (row.review === "omitted") return "omitted";
  const { source, calibration } = underlay;
  if (source.format !== "pdf" || source.provider !== row.source.provider || source.ref !== row.source.ref ||
      source.page !== row.source.page || source.sourceDigest !== row.source.sourceDigest ||
      calibration?.mmPerUnit !== row.calibration.mmPerUnit || (observedDigest !== undefined && observedDigest !== row.source.sourceDigest)) return "stale";
  return row.review === "accepted" && observedDigest === undefined ? "unverified" : row.review;
}

function cross(a: Vec2, b: Vec2, p: Vec2): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function onSegment(a: Vec2, b: Vec2, p: Vec2): boolean {
  return p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
}

function intersects(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const ac = cross(a, b, c), ad = cross(a, b, d), ca = cross(c, d, a), cb = cross(c, d, b);
  return (Math.sign(ac) * Math.sign(ad) < 0 && Math.sign(ca) * Math.sign(cb) < 0) ||
    (ac === 0 && onSegment(a, b, c)) || (ad === 0 && onSegment(a, b, d)) ||
    (ca === 0 && onSegment(c, d, a)) || (cb === 0 && onSegment(c, d, b));
}

/** Count picked points, measure a polyline, or close and measure one simple outline. */
export function measureReferencePoints(kind: ReferenceMeasurementKind, points: readonly Vec2[], pageSize: Vec2, mmPerUnit: number): Measure | string {
  const min = kind === "count" ? 1 : kind === "length" ? 2 : 3;
  if (points.length < min) return `Pick at least ${min} point${min === 1 ? "" : "s"} on the page.`;
  if (points.length > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement.";
  if (![pageSize.x, pageSize.y, mmPerUnit].every((v) => Number.isFinite(v) && v > 0) ||
      points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > pageSize.x || p.y > pageSize.y)) return "Every point must be on the calibrated page.";
  if (new Set(points.map((p) => `${p.x},${p.y}`)).size !== points.length) return "Pick each point once. The area closes itself.";
  if (kind === "count") return measure("count", points.length, "ea");
  if (kind === "length") {
    let length = 0;
    let from = geometryAt(points, 0);
    for (let i = 1; i < points.length; i++) {
      const to = geometryAt(points, i);
      length += Math.hypot(to.x - from.x, to.y - from.y);
      from = to;
    }
    const mm = length * mmPerUnit;
    return Number.isFinite(mm) && mm > 0 ? measure("length", mm, "mm") : "The length is not measurable.";
  }
  const size = points.length;
  let twiceArea = 0;
  // Translate to the first point to avoid cancellation for small outlines far from the origin.
  const origin = geometryAt(points, 0);
  for (let i = 0; i < size; i++) {
    const a = geometryAt(points, i), b = geometryAt(points, (i + 1) % size), prior = geometryAt(points, (i + size - 1) % size);
    if (cross(prior, a, b) === 0 && (onSegment(prior, a, b) || onSegment(a, b, prior))) return "The outline doubles back on itself.";
    twiceArea += cross(origin, a, b);
    for (let j = i + 2; j < size; j++) {
      if (i === 0 && j === size - 1) continue;
      if (intersects(a, b, geometryAt(points, j), geometryAt(points, (j + 1) % size))) return "The outline crosses or touches itself.";
    }
  }
  const area = Math.abs(twiceArea) * 0.5 * mmPerUnit ** 2;
  return Number.isFinite(area) && area > 0 ? measure("area", area, "mm2") : "The outline encloses no measurable area.";
}

export const REFERENCE_AREA_MAX_RINGS = 50;

/** An area made of one or more outlines with holes cut out, as recorded from a page. */
export interface ReferenceAreaMeasure {
  /** The outlines' area less the deductions. */
  readonly quantity: Measure;
  readonly gross: Measure;
  readonly deducted: Measure;
}

/** Strictly inside: on the boundary counts as touching, which the edge check refuses first. */
function insideRing(p: Vec2, ring: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = geometryAt(ring, i), b = geometryAt(ring, j);
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function edgesMeet(r: readonly Vec2[], s: readonly Vec2[]): boolean {
  for (let i = 0; i < r.length; i++) {
    for (let j = 0; j < s.length; j++) {
      if (intersects(geometryAt(r, i), geometryAt(r, (i + 1) % r.length), geometryAt(s, j), geometryAt(s, (j + 1) % s.length))) return true;
    }
  }
  return false;
}

/**
 * Measures one area made of several outlines minus holes (a shaft, a courtyard). Each outline and hole must be a
 * simple outline on the page; outlines must not overlap or touch, and each hole must sit wholly inside one outline
 * without touching it or another hole. The result keeps the gross and deducted areas so a reviewer can check them.
 */
export function measureReferenceArea(outlines: readonly (readonly Vec2[])[], deductions: readonly (readonly Vec2[])[], pageSize: Vec2, mmPerUnit: number): ReferenceAreaMeasure | string {
  if (outlines.length === 0) return "Draw at least one outline.";
  if (outlines.length + deductions.length > REFERENCE_AREA_MAX_RINGS) return `One area can have at most ${REFERENCE_AREA_MAX_RINGS} outlines and deductions together.`;
  if ([...outlines, ...deductions].reduce((n, ring) => n + ring.length, 0) > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement.";
  const areaOf = (ring: readonly Vec2[], what: string): number | string => {
    const value = measureReferencePoints("area", ring, pageSize, mmPerUnit);
    return typeof value === "string" ? `${what}: ${value}` : value.value;
  };
  let gross = 0;
  for (const [i, ring] of outlines.entries()) {
    const a = areaOf(ring, `Outline ${i + 1}`);
    if (typeof a === "string") return a;
    gross += a;
    for (const [j, other] of outlines.slice(0, i).entries()) {
      if (edgesMeet(ring, other) || insideRing(geometryAt(ring, 0), other) || insideRing(geometryAt(other, 0), ring))
        return `Outlines ${j + 1} and ${i + 1} overlap or touch. Draw them apart, or cut the overlap out as a deduction.`;
    }
  }
  let deducted = 0;
  for (const [i, ring] of deductions.entries()) {
    const a = areaOf(ring, `Deduction ${i + 1}`);
    if (typeof a === "string") return a;
    deducted += a;
    const host = outlines.findIndex((outline) => !edgesMeet(ring, outline) && ring.every((p) => insideRing(p, outline)));
    if (host < 0) return `Deduction ${i + 1} is not wholly inside one outline. A deduction must sit inside an outline without touching its edge.`;
    for (const [j, other] of deductions.slice(0, i).entries()) {
      if (edgesMeet(ring, other) || insideRing(geometryAt(ring, 0), other) || insideRing(geometryAt(other, 0), ring))
        return `Deductions ${j + 1} and ${i + 1} overlap or touch. Draw them as one deduction.`;
    }
  }
  // Measures hold areas in m².
  const net = gross - deducted;
  if (!(net > 0)) return "The deductions leave no area.";
  return { quantity: measure("area", net, "m2"), gross: measure("area", gross, "m2"), deducted: measure("area", deducted, "m2") };
}
