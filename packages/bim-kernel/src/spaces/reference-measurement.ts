import { measure, type Measure } from "@permitzip/bim-units";
import { geometryAt } from "../math/geometry-index";
import type { Vec2 } from "../types";
import type { DrawingUnderlay, ReferenceMeasurement, ReferenceMeasurementKind } from "./types";

export const REFERENCE_MEASUREMENTS_FEATURE = "spaces:reference-measurements";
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
