import { referenceScaleY } from "./reference-scale";
import { measure, type Measure } from "@permitzip/bim-units";
import { fineLengthText, lengthText, type UnitSystem } from "../display-units";
import { geometryAt } from "../math/geometry-index";
import type { Vec2 } from "../types";
import type { DrawingUnderlay, PageRect, ReferenceMeasurement, ReferenceMeasurementKind, ReferenceRegion } from "./types";

export const REFERENCE_MEASUREMENTS_FEATURE = "spaces:reference-measurements";
/** An area measurement in several outlines, or with deductions, and its stored gross and deducted parts. */
export const REFERENCE_AREA_DEDUCTIONS_FEATURE = "spaces:reference-area-deductions";
/** Named regions of a reference page, each at its own scale, and measurements taken inside one. */
export const REFERENCE_REGIONS_FEATURE = "spaces:reference-regions";
/** Anisotropic X/Y scale calibration for stretched scans, on a page or a named region. */
export const REFERENCE_STRETCHED_SCALE_FEATURE = "spaces:reference-stretched-scale";
/** Maximum allowed ratio between X and Y scale factors (`max(sx/sy, sy/sx)`). Beyond this, one distance or unit is wrong. */
export const REFERENCE_MAX_STRETCH_RATIO = 2;
export const REFERENCE_MEASUREMENT_MAX_POINTS = 200;
export const REFERENCE_MEASUREMENT_MAX_ROWS = 200;
export const REFERENCE_SOURCE_DIGEST = /^(sha256|preview-sha256):[a-f0-9]{64}$/;

/** Two points on a page or image and the real distance between them, along one axis. */
export interface AxisCalibrationInput {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly distanceMm: number;
}

/** An independent diagonal reference distance that must agree with the X and Y scales within a tolerance. */
export interface DiagonalCheckInput {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly distanceMm: number;
  /** Maximum allowed error in millimetres. Absent: `max(1, 0.5% of distanceMm)`. */
  readonly toleranceMm?: number;
}

export type ReferenceMeasurementStatus = "pending" | "accepted" | "omitted" | "stale" | "unverified";

/** Current bytes are checked separately from the model's pin. No observation means no verified acceptance. */
export function referenceMeasurementStatus(underlay: DrawingUnderlay, row: ReferenceMeasurement, observedDigest?: string): ReferenceMeasurementStatus {
  if (row.review === "omitted") return "omitted";
  const { source, calibration } = underlay;
  const calY = calibration ? referenceScaleY(calibration) : undefined;
  const rowCalY = referenceScaleY(row.calibration);
  if (source.format !== "pdf" || source.provider !== row.source.provider || source.ref !== row.source.ref ||
      source.page !== row.source.page || source.sourceDigest !== row.source.sourceDigest ||
      calibration?.mmPerUnit !== row.calibration.mmPerUnit || calY !== rowCalY ||
      (observedDigest !== undefined && observedDigest !== row.source.sourceDigest)) return "stale";
  // A newly named or moved detail can cover a reading taken at the page scale.
  // Recheck the original geometry without changing the scale or quantity on the record.
  if (row.region || underlay.referenceRegions?.length) {
    const now = referenceRegionFor(underlay.referenceRegions ?? [], row.points, row.kind, row.otherOutlines, row.deductions);
    if (typeof now === "string" || now?.id !== row.region?.id) return "stale";
    const nowY = now ? referenceScaleY(now) : undefined;
    const rowRegY = row.region ? referenceScaleY(row.region) : undefined;
    if (now && row.region && (now.mmPerUnit !== row.region.mmPerUnit || nowY !== rowRegY || !sameRect(now.rect, row.region.rect))) return "stale";
  }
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

/** Checks an independent diagonal distance against `(mmPerUnit, mmPerUnitY)`. Returns a refusal message or null. */
export function checkDiagonalScale(mmPerUnit: number, mmPerUnitY: number, diagonal: DiagonalCheckInput, units?: UnitSystem): string | null {
  if (![diagonal.a.x, diagonal.a.y, diagonal.b.x, diagonal.b.y, diagonal.distanceMm].every(Number.isFinite) || !(diagonal.distanceMm > 0)) {
    return "Type a positive real distance for the diagonal check.";
  }
  if (diagonal.toleranceMm !== undefined && (!Number.isFinite(diagonal.toleranceMm) || diagonal.toleranceMm < 0)) {
    return "The diagonal check tolerance must be zero or positive.";
  }
  const dx = diagonal.b.x - diagonal.a.x;
  const dy = diagonal.b.y - diagonal.a.y;
  if (!(Math.hypot(dx, dy) > 1e-9)) return "Pick two different points for the diagonal check.";
  if (Math.abs(dx) <= 1e-9 || Math.abs(dy) <= 1e-9) {
    return "The diagonal check must cross both X and Y so it tests both scales.";
  }
  const predictedMm = Math.hypot(dx * mmPerUnit, dy * mmPerUnitY);
  const tolerance = diagonal.toleranceMm ?? Math.max(1, diagonal.distanceMm * 0.005);
  const diff = Math.abs(predictedMm - diagonal.distanceMm);
  if (!Number.isFinite(diff) || diff > tolerance) {
    return `The diagonal check gives ${lengthText(predictedMm, units)} from the X and Y scales, which differs from ${lengthText(diagonal.distanceMm, units)} by ${fineLengthText(diff, units)} (tolerance ${fineLengthText(tolerance, units)}). Check the points, distances, or sheet skew.`;
  }
  return null;
}

/**
 * Solves independent X and Y scales `(mmPerUnit, mmPerUnitY)` from a horizontal-leaning reference distance and a
 * vertical-leaning reference distance on a stretched scan, with an optional independent diagonal cross-check.
 */
export function solveAnisotropicScale(
  axisX: AxisCalibrationInput,
  axisY: AxisCalibrationInput,
  diagonal?: DiagonalCheckInput,
  units?: UnitSystem,
): { readonly mmPerUnit: number; readonly mmPerUnitY: number } | string {
  const finitePts = [axisX.a.x, axisX.a.y, axisX.b.x, axisX.b.y, axisY.a.x, axisY.a.y, axisY.b.x, axisY.b.y].every(Number.isFinite);
  if (!finitePts) return "Calibration points must have finite coordinates.";
  if (!Number.isFinite(axisX.distanceMm) || !(axisX.distanceMm > 0) || !Number.isFinite(axisY.distanceMm) || !(axisY.distanceMm > 0)) {
    return "Type a positive real distance for both the horizontal (X) and vertical (Y) references.";
  }
  const dx1 = axisX.b.x - axisX.a.x, dy1 = axisX.b.y - axisX.a.y;
  const dx2 = axisY.b.x - axisY.a.x, dy2 = axisY.b.y - axisY.a.y;
  if (!(Math.hypot(dx1, dy1) > 1e-9)) return "Pick two different points for the horizontal (X) distance.";
  if (!(Math.hypot(dx2, dy2) > 1e-9)) return "Pick two different points for the vertical (Y) distance.";
  if (!(Math.abs(dx1) > Math.abs(dy1)) || !(Math.abs(dy2) > Math.abs(dx2))) {
    return "Pick the first distance mostly horizontal (X) and the second mostly vertical (Y) so the two axis scales can be separated.";
  }
  const a11 = dx1 * dx1, a12 = dy1 * dy1, b1 = axisX.distanceMm * axisX.distanceMm;
  const a21 = dx2 * dx2, a22 = dy2 * dy2, b2 = axisY.distanceMm * axisY.distanceMm;
  const det = a11 * a22 - a12 * a21;
  if (!(det > 1e-12 * Math.max(1, a11 * a22))) {
    return "The horizontal and vertical references are too close to parallel to separate the X and Y scales.";
  }
  const sx2 = (b1 * a22 - a12 * b2) / det;
  const sy2 = (a11 * b2 - b1 * a21) / det;
  if (!Number.isFinite(sx2) || !(sx2 > 0) || !Number.isFinite(sy2) || !(sy2 > 0)) {
    return "The two distances cannot both hold on one rectangular X/Y scale. Check the picked points and typed distances.";
  }
  const mmPerUnit = Math.sqrt(sx2);
  const mmPerUnitY = Math.sqrt(sy2);
  const ratio = Math.max(mmPerUnit / mmPerUnitY, mmPerUnitY / mmPerUnit);
  if (!Number.isFinite(ratio) || ratio > REFERENCE_MAX_STRETCH_RATIO) {
    return `The X and Y scales differ by a factor of ${ratio.toFixed(2)} (limit ${REFERENCE_MAX_STRETCH_RATIO}:1). Check the two distances and units.`;
  }
  if (diagonal) {
    const check = checkDiagonalScale(mmPerUnit, mmPerUnitY, diagonal, units);
    if (check) return check;
  }
  return { mmPerUnit, mmPerUnitY };
}

/** Count picked points, measure a polyline, or close and measure one simple outline. Supports optional anisotropic Y scale. */
export function measureReferencePoints(
  kind: ReferenceMeasurementKind,
  points: readonly Vec2[],
  pageSize: Vec2,
  mmPerUnit: number,
  mmPerUnitY: number = mmPerUnit,
): Measure | string {
  const min = kind === "count" ? 1 : kind === "length" ? 2 : 3;
  if (points.length < min) return `Pick at least ${min} point${min === 1 ? "" : "s"} on the page.`;
  if (points.length > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement.";
  if (![pageSize.x, pageSize.y, mmPerUnit, mmPerUnitY].every((v) => Number.isFinite(v) && v > 0) ||
      points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > pageSize.x || p.y > pageSize.y)) return "Every point must be on the calibrated page.";
  if (mmPerUnitY !== mmPerUnit) {
    const ratio = Math.max(mmPerUnit / mmPerUnitY, mmPerUnitY / mmPerUnit);
    if (!Number.isFinite(ratio) || ratio > REFERENCE_MAX_STRETCH_RATIO) {
      return `The X and Y scales differ by a factor of ${ratio.toFixed(2)} (limit ${REFERENCE_MAX_STRETCH_RATIO}:1). Check the calibration.`;
    }
  }
  if (new Set(points.map((p) => `${p.x},${p.y}`)).size !== points.length) return "Pick each point once. The area closes itself.";
  if (kind === "count") return measure("count", points.length, "ea");
  if (kind === "length") {
    let mm = 0;
    let from = geometryAt(points, 0);
    for (let i = 1; i < points.length; i++) {
      const to = geometryAt(points, i);
      mm += Math.hypot((to.x - from.x) * mmPerUnit, (to.y - from.y) * mmPerUnitY);
      from = to;
    }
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
  const area = Math.abs(twiceArea) * 0.5 * mmPerUnit * mmPerUnitY;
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
export function measureReferenceArea(
  outlines: readonly (readonly Vec2[])[],
  deductions: readonly (readonly Vec2[])[],
  pageSize: Vec2,
  mmPerUnit: number,
  mmPerUnitY: number = mmPerUnit,
): ReferenceAreaMeasure | string {
  if (outlines.length === 0) return "Draw at least one outline.";
  if (outlines.length + deductions.length > REFERENCE_AREA_MAX_RINGS) return `One area can have at most ${REFERENCE_AREA_MAX_RINGS} outlines and deductions together.`;
  if ([...outlines, ...deductions].reduce((n, ring) => n + ring.length, 0) > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement.";
  const areaOf = (ring: readonly Vec2[], what: string): number | string => {
    const value = measureReferencePoints("area", ring, pageSize, mmPerUnit, mmPerUnitY);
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

export const REFERENCE_REGION_MAX = 20;
/** A PDF point in millimetres on paper. Reference pages are measured in points. */
const PDF_POINT_MM = 25.4 / 72;
/** The drawing scales a region may claim, as 1:n. Outside them the picked distance cannot be right. */
export const REFERENCE_REGION_MIN_SCALE = 1;
export const REFERENCE_REGION_MAX_SCALE = 10_000;

export function sameRect(a: PageRect, b: PageRect): boolean {
  return a.min.x === b.min.x && a.min.y === b.min.y && a.max.x === b.max.x && a.max.y === b.max.y;
}

/** Inside or on the edge. */
function inRect(p: Vec2, r: PageRect): boolean {
  return p.x >= r.min.x && p.x <= r.max.x && p.y >= r.min.y && p.y <= r.max.y;
}

/** Overlapping or touching: shared edges would leave a point on both. */
function rectsMeet(a: PageRect, b: PageRect): boolean {
  return a.min.x <= b.max.x && b.min.x <= a.max.x && a.min.y <= b.max.y && b.min.y <= a.max.y;
}

/** The scale one region or page states, as 1:n on paper (or `1:nx X / 1:ny Y` when stretched), rounded for messages. */
export function referenceRegionScaleText(mmPerUnit: number, mmPerUnitY?: number): string {
  const fmt = (v: number) => {
    const n = v / PDF_POINT_MM;
    return `1:${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10}`;
  };
  if (mmPerUnitY !== undefined && mmPerUnitY !== mmPerUnit) {
    return `${fmt(mmPerUnit)} X / ${fmt(mmPerUnitY)} Y`;
  }
  return fmt(mmPerUnit);
}

/**
 * Checks a region about to be calibrated against the page and the page's other regions, and works out its X (and
 * optional Y) scale. Supports stretched scans with an optional independent diagonal check.
 */
export function calibrateReferenceRegionAxes(
  region: Pick<ReferenceRegion, "id" | "name" | "rect" | "a" | "b" | "distanceMm" | "calibrationY"> & { readonly diagonal?: DiagonalCheckInput },
  pageSize: Vec2,
  others: readonly ReferenceRegion[],
  units?: UnitSystem,
): { readonly mmPerUnit: number; readonly mmPerUnitY?: number } | string {
  const { rect, a, b, calibrationY, diagonal } = region;
  if (![rect.min.x, rect.min.y, rect.max.x, rect.max.y].every(Number.isFinite) || rect.min.x < 0 || rect.min.y < 0 || rect.max.x > pageSize.x || rect.max.y > pageSize.y)
    return `${region.name} must lie on the page.`;
  if (!(rect.max.x > rect.min.x && rect.max.y > rect.min.y)) return `${region.name} must be a rectangle with some width and height.`;
  if (!inRect(a, rect) || !inRect(b, rect)) return `Pick both points of ${region.name}'s known distance inside it.`;
  if (calibrationY && (!inRect(calibrationY.a, rect) || !inRect(calibrationY.b, rect)))
    return `Pick both points of ${region.name}'s vertical (Y) distance inside it.`;
  if (diagonal && (!inRect(diagonal.a, rect) || !inRect(diagonal.b, rect)))
    return `Pick both points of ${region.name}'s diagonal check inside it.`;

  let mmPerUnit: number;
  let mmPerUnitY: number | undefined;
  if (calibrationY) {
    const solved = solveAnisotropicScale({ a, b, distanceMm: region.distanceMm }, calibrationY, diagonal, units);
    if (typeof solved === "string") return solved;
    mmPerUnit = solved.mmPerUnit;
    mmPerUnitY = solved.mmPerUnitY;
  } else {
    const unitsSpan = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(unitsSpan > 0)) return `Pick two different points for ${region.name}'s known distance.`;
    mmPerUnit = region.distanceMm / unitsSpan;
    if (diagonal) {
      const check = checkDiagonalScale(mmPerUnit, mmPerUnit, diagonal, units);
      if (check) return check;
    }
  }
  const scaleX = mmPerUnit / PDF_POINT_MM;
  if (!Number.isFinite(scaleX) || scaleX < REFERENCE_REGION_MIN_SCALE || scaleX > REFERENCE_REGION_MAX_SCALE)
    return `${region.name} would be drawn at ${referenceRegionScaleText(mmPerUnit)}, which no drawing uses. Check the distance and the two points.`;
  if (mmPerUnitY !== undefined) {
    const scaleY = mmPerUnitY / PDF_POINT_MM;
    if (!Number.isFinite(scaleY) || scaleY < REFERENCE_REGION_MIN_SCALE || scaleY > REFERENCE_REGION_MAX_SCALE)
      return `${region.name} would be drawn at ${referenceRegionScaleText(mmPerUnitY)} along Y, which no drawing uses. Check the vertical distance and points.`;
  }
  const clash = others.find((o) => o.id !== region.id && rectsMeet(o.rect, rect));
  if (clash) return `${region.name} overlaps or touches ${clash.name}. Keep regions apart so each point has one scale.`;
  return mmPerUnitY !== undefined ? { mmPerUnit, mmPerUnitY } : { mmPerUnit };
}

/**
 * Checks a region about to be calibrated against the page and the page's other regions, and works out its scale.
 * Returns the model mm per page unit, or why the region is refused.
 */
export function calibrateReferenceRegionScale(
  region: Pick<ReferenceRegion, "id" | "name" | "rect" | "a" | "b" | "distanceMm">, pageSize: Vec2, others: readonly ReferenceRegion[],
): number | string {
  const res = calibrateReferenceRegionAxes(region, pageSize, others);
  return typeof res === "string" ? res : res.mmPerUnit;
}

/** Counts are independent picks. Lengths follow an open path. Each area has closed outlines less its deductions. */
export function referenceRegionFor(
  regions: readonly ReferenceRegion[], points: readonly Vec2[], kind: ReferenceMeasurementKind = "count",
  otherOutlines: readonly (readonly Vec2[])[] = [], deductions: readonly (readonly Vec2[])[] = [],
): ReferenceRegion | null | string {
  if (!regions.length) return null;
  const outlines = [points, ...otherOutlines];
  const rings = [...outlines, ...deductions];
  const picks = rings.flat();
  for (const region of regions) {
    const inside = picks.filter((p) => inRect(p, region.rect)).length;
    // A rectangle is convex: when all picks are inside, all edges are too.
    if (inside === picks.length && inside > 0) return region;
    if (inside > 0 || (kind !== "count" && crossesRegion(region.rect, kind, outlines, deductions)))
      return `This measurement crosses the edge of ${region.name}, which is drawn at its own scale. Measure inside ${region.name} and outside it separately.`;
  }
  return null;
}

/** Even when all picks are outside a rectangle, an edge can pass through it or an area can surround it. */
function crossesRegion(rect: PageRect, kind: "length" | "area", outlines: readonly (readonly Vec2[])[], deductions: readonly (readonly Vec2[])[]): boolean {
  const { min, max } = rect;
  const box = [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
  if (kind === "length") {
    const path = geometryAt(outlines, 0);
    return path.some((b, i) => i > 0 && box.some((c, j) => intersects(geometryAt(path, i - 1), b, c, geometryAt(box, (j + 1) % 4))));
  }
  if (outlines.some((ring) => edgesMeet(ring, box)) || deductions.some((ring) => edgesMeet(ring, box))) return true;
  return outlines.some((ring) => insideRing(min, ring)) && !deductions.some((ring) => insideRing(min, ring));
}
