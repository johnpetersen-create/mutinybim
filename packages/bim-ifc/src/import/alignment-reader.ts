import {
  geometryAt,
  alignment3dLengthMm,
  evaluateHorizontalSegment,
  sampleAlignment3d,
  type Alignment3dSpec,
  type CantAlignmentSegment,
  type CantCurveKind,
  type HorizontalAlignmentSegment,
  type HorizontalCurveKind,
  type ImportPoint,
  type VerticalAlignmentSegment,
  type VerticalCurveKind,
} from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import { indexedLinePath } from "./indexed-path";
import { apply, compose, IDENTITY, rotate, type Frame } from "./frame";

/**
 * IFC 4.3 alignment curve & `IfcLinearPlacement` / `IfcAxis2PlacementLinear`
 * evaluator (`IfcCompositeCurve`, `IfcGradientCurve`, `IfcSegmentedReferenceCurve`,
 * `IfcCurveSegment`, `IfcClothoid`, `IfcPolynomialCurve`, spirals, and polylines).
 *
 * Isolated in its own module with per-curve memoization so `geometry.ts` only
 * needs minimal hooks and 2,600+ linear placements on 30 MB+ viaducts resolve
 * in milliseconds.
 */

/** A cached analytic interval ending at a drawing sample. */
interface CurvedSpan {
  readonly frame: Frame;
  readonly segment: HorizontalAlignmentSegment;
  readonly reversed?: boolean;
  readonly startMm: number;
  readonly lengthMm: number;
}

function pointOnSpan(span: CurvedSpan, offsetMm: number) {
  const { x, y, directionRad } = evaluateHorizontalSegment(span.segment, span.startMm + (span.reversed ? span.lengthMm - offsetMm : offsetMm));
  return {
    p: apply(span.frame, { x, y, z: 0 }),
    t: mul3(rotate(span.frame, { x: Math.cos(directionRad), y: Math.sin(directionRad), z: 0 }), span.reversed ? -1 : 1),
  };
}

export interface CurveSample {
  readonly incoming?: CurvedSpan;
  /** Cumulative arc length in mm along the curve. */
  readonly s: number;
  readonly p: ImportPoint;
  /** Unit tangent along increasing arc length. */
  readonly t: ImportPoint;
  /** Unit normal/up reference (for canted `IfcSegmentedReferenceCurve`, else z-up / curve-orthogonal). */
  readonly up: ImportPoint;
}

export interface EvaluatedCurve {
  readonly totalLengthMm: number;
  readonly samples: readonly CurveSample[];
  /** Preserve the exact plan and heading under an elevation profile. */
  readonly horizontal?: EvaluatedCurve;
  /** Grade and cant may cover less than the plan. Keep the plan's original station numbers. */
  readonly coverage?: { readonly start: number; readonly end: number };
}

/** Test station support before using a measured profile for an implicit placement or swept body. */
export function coversStation(curve: EvaluatedCurve, distMm: number): boolean {
  const range = curve.coverage;
  return !range || (distMm >= range.start - 1e-6 && distMm <= range.end + 1e-6);
}

function profileCoverage(curve: EvaluatedCurve, points: readonly ImportPoint[]) {
  const start = Math.max(curve.coverage?.start ?? 0, geometryAt(points, 0).x);
  const end = Math.min(curve.coverage?.end ?? curve.totalLengthMm, geometryAt(points, points.length - 1).x);
  return end > start ? { start, end } : null;
}

function completeProfile(curve: EvaluatedCurve): boolean {
  return coversStation(curve, 0) && coversStation(curve, curve.totalLengthMm);
}

export type AlignmentCurveCache = Map<number, EvaluatedCurve | null>;

const add3 = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub3 = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const mul3 = (a: ImportPoint, k: number): ImportPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot3 = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross3 = (a: ImportPoint, b: ImportPoint): ImportPoint => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const norm3 = (a: ImportPoint, fallback: ImportPoint = { x: 1, y: 0, z: 0 }): ImportPoint => {
  const l = Math.hypot(a.x, a.y, a.z);
  return l > 1e-12 ? mul3(a, 1 / l) : fallback;
};

function refEnt(file: StepFile, t: StepToken | undefined): ReadEntity | null {
  return t?.kind === "ref" ? (file.entities.get(t.id) ?? null) : null;
}

function numVal(t: StepToken | undefined): number | null {
  if (!t) return null;
  if (t.kind === "number") return t.value;
  if (t.kind === "typed") return numVal(t.value);
  return null;
}

function isLengthMeasure(t: StepToken | undefined): boolean {
  if (t?.kind !== "typed") return false;
  const u = t.type.toUpperCase();
  return u === "IFCLENGTHMEASURE" || u === "IFCNONNEGATIVELENGTHMEASURE" || u === "IFCPOSITIVELENGTHMEASURE";
}

const finitePoint = (p: ImportPoint) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);

function coordinates(t: StepToken | undefined, scale: number, dimensions?: number): ImportPoint | null {
  if (t?.kind !== "list" || (dimensions && t.items.length !== dimensions) || (t.items.length !== 2 && t.items.length !== 3)) return null;
  const [x, y, z = 0] = t.items.map(numVal);
  if (x == null || y == null || z === null) return null;
  const point = { x: x * scale, y: y * scale, z: z * scale };
  return finitePoint(point) ? point : null;
}

function readPoint(file: StepFile, t: StepToken | undefined, scale: number, dimensions?: number): ImportPoint | null {
  const e = refEnt(file, t);
  return e?.type === "IFCCARTESIANPOINT" ? coordinates(e.args[0], scale, dimensions) : null;
}

/** Defaults apply only to omitted directions, never to a broken reference or a zero vector. */
function readDir(file: StepFile, t: StepToken | undefined, fallback: ImportPoint, dimensions: number): ImportPoint | null {
  if (t?.kind === "null") return fallback;
  const e = refEnt(file, t);
  if (e?.type !== "IFCDIRECTION") return null;
  const v = coordinates(e.args[0], 1, dimensions);
  if (!v) return null;
  const length = Math.hypot(v.x, v.y, v.z);
  return length > 0 && Number.isFinite(length) ? { x: v.x / length, y: v.y / length, z: v.z / length } : null;
}

function axes(file: StepFile, e: ReadEntity, o: ImportPoint): Frame | null {
  if (e.args.length !== 3) return null;
  const z = readDir(file, e.args[1], { x: 0, y: 0, z: 1 }, 3);
  if (!z) return null;
  const ref = readDir(file, e.args[2], Math.abs(z.x) > 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }, 3);
  if (!ref || Math.abs(dot3(ref, z)) > 1 - 1e-12) return null;
  const x = norm3(add3(ref, mul3(z, -dot3(ref, z))));
  return { o, x, y: cross3(z, x), z };
}

function readAxis2Local(file: StepFile, t: StepToken | undefined, scale: number): Frame | null {
  const e = refEnt(file, t);
  if (!e) return null;
  const planar = e.type === "IFCAXIS2PLACEMENT2D";
  const o = readPoint(file, e.args[0], scale, planar ? 2 : 3);
  if (!o) return null;
  if (planar) {
    const x = readDir(file, e.args[1], { x: 1, y: 0, z: 0 }, 2);
    return x ? { o, x, y: { x: -x.y, y: x.x, z: 0 }, z: { x: 0, y: 0, z: 1 } } : null;
  }
  return e.type === "IFCAXIS2PLACEMENT3D" ? axes(file, e, o) : null;
}

function evalPoly1d(coeffs: readonly number[], u: number): number {
  let acc = 0;
  let pow = 1;
  for (const c of coeffs) {
    acc += c * pow;
    pow *= u;
  }
  return acc;
}

function numListOf(t: StepToken | undefined): number[] | null {
  if (t?.kind === "null") return [];
  if (t?.kind !== "list" || !t.items.length) return null;
  const out: number[] = [];
  for (const item of t.items) {
    const n = numVal(item);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

/** IfcCurveMeasureSelect names either a length or a curve parameter. Preserve that distinction. */
function curveMeasureValue(t: StepToken | undefined): number | null {
  if (t?.kind !== "typed") return null;
  if (t.type !== "IFCPARAMETERVALUE") return lengthValue(t);
  return t.value.kind === "number" && Number.isFinite(t.value.value) ? t.value.value : null;
}

/**
 * Samples one `IfcCurveSegment` into local/world 3D points.
 * `IfcCurveSegment(Transition, Placement, SegmentStart, SegmentLength, ParentCurve)`.
 */
function sampleCurveSegment(
  file: StepFile,
  seg: ReadEntity,
  scale: number,
  parentFrame: Frame,
  spans?: Map<ImportPoint, CurvedSpan>,
): ImportPoint[] {
  const local = readAxis2Local(file, seg.args[1], scale);
  const rawStart = curveMeasureValue(seg.args[2]);
  const rawLen = curveMeasureValue(seg.args[3]);
  if (!local || rawStart === null || rawLen === null || !Number.isFinite(rawStart * scale) || !Number.isFinite(rawLen * scale)) return [];
  const segFrame = compose(parentFrame, local);
  const lenIsLen = isLengthMeasure(seg.args[3]);
  const parent = refEnt(file, seg.args[4]);
  if (!parent) return [];

  const absLen = Math.abs(rawLen * scale);
  if (absLen < 1e-6) return [segFrame.o];

  switch (parent.type) {
    case "IFCLINE": {
      const vec = refEnt(file, parent.args[1]);
      const mag = vec?.type === "IFCVECTOR" ? numVal(vec.args[1]) : null;
      if (mag === null || !(mag > 0 && Number.isFinite(mag))) return [];
      const sLen = lenIsLen ? rawLen * scale : rawLen * mag * scale;
      // In IFC 4.3, IfcCurveSegment.Placement already sits at SegmentStart with +X along the segment tangent.
      return [segFrame.o, apply(segFrame, { x: sLen, y: 0, z: 0 })];
    }

    case "IFCCIRCLE":
    case "IFCCLOTHOID": {
      // Placement fixes the start tangent. Convert the IFC parent parameters
      // to signed endpoint curvatures and reuse the kernel's arc-length math.
      const circle = parent.type === "IFCCIRCLE";
      const size = (numVal(parent.args[1]) ?? 0) * scale;
      if (!Number.isFinite(size) || (circle ? size : Math.abs(size)) < 1e-6) return [];
      const signedLength = rawLen * (circle && !lenIsLen ? size : scale);
      const lengthMm = Math.abs(signedLength);
      const sign = Math.sign(signedLength);
      const start = rawStart * scale;
      const slope = 1 / (size * Math.abs(size));
      const radius = (s: number) => s === 0 ? 0 : 1 / (sign * slope * s);
      const segment: HorizontalAlignmentSegment = {
        kind: circle ? "circular_arc" : "clothoid",
        startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm,
        startRadiusMm: circle ? sign * size : radius(start),
        endRadiusMm: circle ? sign * size : radius(start + signedLength),
      };
      const steps = circle
        ? Math.max(4, Math.min(96, Math.ceil(lengthMm / size / (Math.PI / 18))))
        : Math.max(8, Math.min(64, Math.ceil(lengthMm / 2000)));
      const pts = [segFrame.o];
      for (let i = 0; i < steps; i++) {
        const span = { frame: segFrame, segment, startMm: lengthMm * i / steps, lengthMm: lengthMm / steps };
        const { p } = pointOnSpan(span, span.lengthMm);
        spans?.set(p, span);
        pts.push(p);
      }
      return pts;
    }

    case "IFCPOLYNOMIALCURVE": {
      const cx = numListOf(parent.args[1]);
      const cy = numListOf(parent.args[2]);
      const cz = numListOf(parent.args[3]);
      // A missing coefficient cannot be dropped without changing the degree.
      if (!cx || !cy || !cz) return [];
      // For polynomial curves (parabolic vertical curves & Bloss/cubic cant curves),
      // SegmentStart/SegmentLength are parameter/length values; scale outputs by `scale`.
      const u0 = rawStart;
      const uLen = rawLen;
      const steps = 16;
      const x0 = evalPoly1d(cx, u0) * scale;
      const y0 = evalPoly1d(cy, u0) * scale;
      const z0 = cz.length > 0 ? evalPoly1d(cz, u0) * scale : 0;
      const pts: ImportPoint[] = [];
      for (let i = 0; i <= steps; i++) {
        const u = u0 + (uLen * i) / steps;
        const px = evalPoly1d(cx, u) * scale - x0;
        const py = evalPoly1d(cy, u) * scale - y0;
        const pz = cz.length > 0 ? evalPoly1d(cz, u) * scale - z0 : 0;
        pts.push(apply(segFrame, { x: px, y: py, z: pz }));
      }
      return pts;
    }

    default:
      // An unsupported spiral is not a straight line of the same length.
      return [];
  }
}

/** Adjacent curve pieces must meet before their station ranges can be combined. */
function joins(previous: ImportPoint | undefined, next: ImportPoint | undefined): boolean {
  return !!next && (!previous || Math.hypot(next.x - previous.x, next.y - previous.y, next.z - previous.z) <= 1e-4);
}

/** A station/elevation profile cannot skip a gap, run backward or jump at a shared station.
 * The writer's planar cant markers carry stations only. A rolled or offset reference curve
 * needs its own frame evaluator, so it cannot inherit the plumb frame of the base. */
function stationProfile(file: StepFile, entity: ReadEntity, scale: number, kind: "grade" | "marker"): ImportPoint[] | null {
  const refs = entity.args[0];
  if (refs?.kind !== "list" || !refs.items.length) return null;
  const points: ImportPoint[] = [];
  for (const [i, ref] of refs.items.entries()) {
    const segment = refEnt(file, ref);
    if (segment?.type !== "IFCCURVESEGMENT") return null;
    if (kind === "marker" && (refEnt(file, segment.args[1])?.type !== "IFCAXIS2PLACEMENT2D" || refEnt(file, segment.args[4])?.type !== "IFCLINE")) return null;
    const samples = sampleCurveSegment(file, segment, scale, IDENTITY);
    if (!joins(points.at(-1), samples[0])) return null;
    // An IFC alignment can end in a zero-length endpoint segment.
    if (samples.length === 1 && i !== refs.items.length - 1) return null;
    for (const [j, point] of samples.entries()) {
      if (!finitePoint(point) || point.z !== 0 || (kind === "marker" && point.y !== 0)) return null;
      const previous = points.at(-1);
      if (previous && !j) continue;
      if (previous && point.x <= previous.x) return null;
      points.push(point);
    }
  }
  return points.length >= 2 ? points : null;
}

function buildEvaluatedCurveFromPoints(points: readonly ImportPoint[], spans?: ReadonlyMap<ImportPoint, CurvedSpan>): EvaluatedCurve | null {
  const first = points[0];
  if (!first) return null;
  const deduped: ImportPoint[] = [];
  let previous: ImportPoint | undefined;
  for (const point of points) {
    if (!point || !finitePoint(point)) return null;
    if (!previous || !joins(previous, point)) {
      deduped.push(point);
      previous = point;
    }
  }
  if (deduped.length === 1) {
    return {
      totalLengthMm: 0,
      samples: [{ s: 0, p: first, t: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 } }],
    };
  }

  const samples: CurveSample[] = [];
  let s = 0;
  for (let i = 0; i < deduped.length; i++) {
    const cur = geometryAt(deduped, i);
    const incoming = spans?.get(cur);
    const next = deduped[i + 1];
    const outgoing = next && spans?.get(next);
    if (i > 0) {
      const prev = geometryAt(deduped, i - 1);
      s += incoming?.lengthMm ?? Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z);
    }
    const t = outgoing ? pointOnSpan(outgoing, 0).t
      : next ? norm3(sub3(next, cur))
      : incoming ? pointOnSpan(incoming, incoming.lengthMm).t
      : norm3(sub3(cur, geometryAt(deduped, i - 1)));
    samples.push({ s, p: cur, t, up: { x: 0, y: 0, z: 1 }, ...(incoming ? { incoming } : {}) });
  }
  return { totalLengthMm: s, samples };
}

/** Evaluates position, tangent, and up vector at distance `distMm` along a cached `EvaluatedCurve`. */
export function evaluateCurveAtDistance(curve: EvaluatedCurve, distMm: number): { readonly p: ImportPoint; readonly t: ImportPoint; readonly up: ImportPoint } {
  const samples = curve.samples;
  const first = geometryAt(samples, 0);
  if (samples.length === 1) return { p: first.p, t: first.t, up: first.up };
  const last = geometryAt(samples, samples.length - 1);
  if (distMm <= first.s) {
    return { p: add3(first.p, mul3(first.t, distMm - first.s)), t: first.t, up: first.up };
  }
  if (distMm >= last.s) {
    return { p: add3(last.p, mul3(last.t, distMm - last.s)), t: last.t, up: last.up };
  }

  // Binary search for segment containing `distMm`.
  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (geometryAt(samples, mid).s <= distMm) lo = mid;
    else hi = mid;
  }
  const a = geometryAt(samples, lo);
  const b = geometryAt(samples, hi);
  const span = Math.max(1e-9, b.s - a.s);
  const f = (distMm - a.s) / span;
  if (b.incoming) return { ...pointOnSpan(b.incoming, distMm - a.s), up: a.up };
  if (curve.horizontal) {
    const h = evaluateCurveAtDistance(curve.horizontal, distMm);
    const dz = b.p.z - a.p.z;
    return { p: { ...h.p, z: a.p.z + dz * f }, t: norm3({ ...h.t, z: dz / span }), up: a.up };
  }
  return {
    p: add3(a.p, mul3(sub3(b.p, a.p), f)),
    t: norm3(sub3(b.p, a.p), a.t),
    up: norm3(add3(mul3(a.up, 1 - f), mul3(b.up, f)), { x: 0, y: 0, z: 1 }),
  };
}

/**
 * Reads and memoizes any IFC 4.3 alignment / directrix curve (`IfcCompositeCurve`,
 * `IfcGradientCurve`, `IfcSegmentedReferenceCurve`, `IfcPolyline`, `IfcIndexedPolyCurve`).
 */
export function getEvaluatedCurve(
  file: StepFile,
  curveToken: StepToken | undefined,
  scale: number,
  cache: AlignmentCurveCache,
  depth = 0,
): EvaluatedCurve | null {
  if (depth > 8 || curveToken?.kind !== "ref") return null;
  if (cache.has(curveToken.id)) return cache.get(curveToken.id) ?? null;

  const ent = file.entities.get(curveToken.id);
  if (!ent) {
    cache.set(curveToken.id, null);
    return null;
  }

  // Guard cycles and memoize failures. Skipping any segment shifts every station after it.
  cache.set(curveToken.id, null);
  let result: EvaluatedCurve | null = null;
  switch (ent.type) {
    case "IFCCOMPOSITECURVE": {
      const segRefs = ent.args[0]?.kind === "list" ? ent.args[0].items : [];
      const pts: ImportPoint[] = [];
      const spans = new Map<ImportPoint, CurvedSpan>();
      for (const sRef of segRefs) {
        const seg = refEnt(file, sRef);
        if (!seg) return null;
        if (seg.type === "IFCCURVESEGMENT") {
          const samples = sampleCurveSegment(file, seg, scale, IDENTITY, spans);
          if (!joins(pts.at(-1), samples[0])) return null;
          pts.push(...samples);
        } else if (seg.type === "IFCCOMPOSITECURVESEGMENT") {
          const inner = getEvaluatedCurve(file, seg.args[2], scale, cache, depth + 1);
          const sense = enumVal(seg.args[1]);
          if (!inner || !completeProfile(inner) || (sense !== "T" && sense !== "F")) return null;
          const reversed = sense === "F";
          const seq = reversed ? [...inner.samples].reverse() : inner.samples;
          for (const [i, sample] of seq.entries()) {
            const prev = pts.at(-1);
            // Never join disjoint pieces by a fabricated line. Each occurrence
            // owns its stations even when two segments reuse one parent curve.
            if (!i && !joins(prev, sample.p)) return null;
            const point = { ...sample.p };
            pts.push(point);
            const span = reversed ? seq[i - 1]?.incoming : sample.incoming;
            if (span) spans.set(point, reversed ? { ...span, reversed: !span.reversed } : span);
          }
        } else return null;
      }
      result = buildEvaluatedCurveFromPoints(pts, spans);
      break;
    }

    case "IFCGRADIENTCURVE": {
      // IfcGradientCurve(Segments, SelfIntersect, BaseCurve, EndPoint)
      // Each vertical segment lives in (distanceAlongBase, elevation) 2D space!
      const base = getEvaluatedCurve(file, ent.args[2], scale, cache, depth + 1);
      const vPts = stationProfile(file, ent, scale, "grade");
      if (!base || !vPts) return null;
      const coverage = profileCoverage(base, vPts);
      if (!coverage) return null;
      // Strictly increasing stations allow logarithmic lookup while sampling long profiles.
      const first = geometryAt(vPts, 0), last = geometryAt(vPts, vPts.length - 1);
      const evalZ = (distMm: number): number => {
        if (distMm <= first.x) return first.y;
        if (distMm >= last.x) return last.y;
        let lo = 0, hi = vPts.length - 1;
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (geometryAt(vPts, mid).x <= distMm) lo = mid;
          else hi = mid;
        }
        const a = geometryAt(vPts, lo), b = geometryAt(vPts, hi);
        return a.y + (b.y - a.y) * ((distMm - a.x) / (b.x - a.x));
      };
      // Merge horizontal sample stations and vertical breakpoints for accurate 3D profile.
      // Include both measured ends. The last tangent comes from the preceding
      // measured span, never a fabricated flat continuation to the plan end.
      const stations = new Set([coverage.start, coverage.end]);
      for (const { s } of base.samples) if (s > coverage.start && s < coverage.end) stations.add(s);
      for (const { x } of vPts) if (x > coverage.start && x < coverage.end) stations.add(x);
      const sorted = [...stations].sort((a, b) => a - b);
      if (sorted.length < 2) return null;
      // Preserve horizontal `BaseCurve` distance `s` per IFC 4.3 (DistanceAlong is measured horizontally on IfcGradientCurve).
      const samples3d: CurveSample[] = [];
      for (let i = 0; i < sorted.length; i++) {
        const d = geometryAt(sorted, i);
        const h = evaluateCurveAtDistance(base, d);
        const cur: ImportPoint = { x: h.p.x, y: h.p.y, z: evalZ(d) };
        // The positive-length base always supplies two distinct endpoint stations.
        const other = sorted[i + 1] ?? geometryAt(sorted, i - 1);
        const t = norm3({ ...h.t, z: (evalZ(other) - cur.z) / (other - d) });
        samples3d.push({ s: d, p: cur, t, up: { x: 0, y: 0, z: 1 } });
      }
      result = { totalLengthMm: base.totalLengthMm, samples: samples3d, horizontal: base, coverage };
      break;
    }

    case "IFCSEGMENTEDREFERENCECURVE": {
      // IfcSegmentedReferenceCurve(Segments, SelfIntersect, BaseCurve, EndPoint)
      // Carries cant/roll orientation layered on top of BaseCurve (usually IfcGradientCurve).
      const base = getEvaluatedCurve(file, ent.args[2], scale, cache, depth + 1);
      if (!base || ent.args[3]?.kind !== "null") return null;
      const markers = stationProfile(file, ent, scale, "marker");
      const coverage = markers && profileCoverage(base, markers);
      if (!coverage) return null;
      result = { ...base, coverage };
      break;
    }

    case "IFCPOLYLINE": {
      const pRefs = ent.args[0]?.kind === "list" ? ent.args[0].items : [];
      const pts: ImportPoint[] = [];
      for (const pRef of pRefs) {
        const p = readPoint(file, pRef, scale);
        if (!p) return null;
        pts.push(p);
      }
      result = buildEvaluatedCurveFromPoints(pts);
      break;
    }

    case "IFCINDEXEDPOLYCURVE": {
      const ptList = refEnt(file, ent.args[0]);
      const dimensions = ptList?.type === "IFCCARTESIANPOINTLIST2D" ? 2 : ptList?.type === "IFCCARTESIANPOINTLIST3D" ? 3 : null;
      const coords = ptList?.args[0];
      if (!dimensions || coords?.kind !== "list") return null;
      const pts: ImportPoint[] = [];
      for (const c of coords.items) {
        const p = coordinates(c, scale, dimensions);
        if (!p) return null;
        pts.push(p);
      }
      // Only omitted Segments authorizes storage order. An arc needs its own station and tangent evaluator.
      const segments = ent.args[1];
      if (segments?.kind === "null") result = buildEvaluatedCurveFromPoints(pts);
      else {
        const path = segments?.kind === "list" ? indexedLinePath(segments.items, pts.length) : null;
        if (!path) return null;
        result = buildEvaluatedCurveFromPoints(path.map(index => geometryAt(pts, index - 1)));
      }
      break;
    }

    default:
      result = null;
  }

  if (result && (!(result.totalLengthMm > 0) || !Number.isFinite(result.totalLengthMm))) return null;
  cache.set(curveToken.id, result);
  return result;
}

/**
 * Resolves `IfcAxis2PlacementLinear(Location, Axis, RefDirection)` into a 3D `Frame`
 * by evaluating `Location` (`IfcPointByDistanceExpression`) along its `BasisCurve`.
 */
export function resolveAxis2PlacementLinear(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  cache: AlignmentCurveCache,
): Frame | null {
  if (entity.type !== "IFCAXIS2PLACEMENTLINEAR") return null;
  return resolveLinearStation(file, entity, scale, cache)?.frame ?? null;
}

/** A length in a SELECT must identify its measure. Fixed length attributes may be bare numbers. */
export function lengthValue(t: StepToken | undefined): number | null {
  if (!t) return null;
  if (t.kind === "number") return Number.isFinite(t.value) ? t.value : null;
  if (t.kind !== "typed" || !isLengthMeasure(t) || t.value.kind !== "number") return null;
  const n = t.value.value;
  if (t.type === "IFCPOSITIVELENGTHMEASURE" && n <= 0) return null;
  if (t.type === "IFCNONNEGATIVELENGTHMEASURE" && n < 0) return null;
  return Number.isFinite(n) ? n : null;
}

/** Retain offsets in the moving curve basis so intermediate deck sections can interpolate them. */
export function resolveLinearStation(file: StepFile, entity: ReadEntity, scale: number, cache: AlignmentCurveCache) {
  const axis = entity.type === "IFCAXIS2PLACEMENTLINEAR" ? entity : null;
  const loc = axis ? refEnt(file, axis.args[0]) : entity;
  if (!loc || loc.type !== "IFCPOINTBYDISTANCEEXPRESSION" || loc.args.length !== 5) return null;
  const distance = lengthValue(loc.args[0]);
  if (!isLengthMeasure(loc.args[0]) || distance === null) return null;
  const offsets = loc.args.slice(1, 4).map(t => t.kind === "null" ? 0 : lengthValue(t));
  const [lat, vert, along] = offsets;
  if (lat == null || vert == null || along == null) return null;
  const offset = { x: along * scale, y: lat * scale, z: vert * scale };
  const distMm = distance * scale;
  const curve = getEvaluatedCurve(file, loc.args[4], scale, cache);
  if (!curve || !Number.isFinite(distMm) || !finitePoint(offset)) return null;
  const base = curveFrameAtDistance(curve, distMm, offset);
  const local = axis ? axes(file, axis, IDENTITY.o) : IDENTITY;
  if (!base || !local) return null;
  return { distMm, offset, curve, frame: compose(base, local) };
}

export function curveFrameAtDistance(curve: EvaluatedCurve, distMm: number, offset: ImportPoint): Frame | null {
  if (!coversStation(curve, distMm)) return null;
  const { p, t, up: curveUp } = evaluateCurveAtDistance(curve, distMm);
  // Build right-handed curve frame: x = tangent, z = curveUp orthogonalized, y = z × x (left of travel).
  const xCurve = norm3(t, { x: 1, y: 0, z: 0 });
  const yCurve = norm3(cross3(curveUp, xCurve), { x: -xCurve.y, y: xCurve.x, z: 0 });
  const zCurve = norm3(cross3(xCurve, yCurve), { x: 0, y: 0, z: 1 });

  const origin = add3(p, add3(mul3(xCurve, offset.x), add3(mul3(yCurve, offset.y), mul3(zCurve, offset.z))));
  if (!finitePoint(origin) || dot3(yCurve, yCurve) < 1e-12) return null;
  return { o: origin, x: xCurve, y: yCurve, z: zCurve };
}

function enumVal(t: StepToken | undefined): string | null {
  return t?.kind === "enum" ? t.value.toUpperCase() : null;
}

function strVal(t: StepToken | undefined): string | null {
  if (!t) return null;
  if (t.kind === "string") return t.value;
  if (t.kind === "typed") return strVal(t.value);
  return null;
}

/** Maps parent entity id -> nested child entity ids from `IfcRelNests` (and `IfcRelAggregates` for alignment trees). */
export function buildAlignmentNestsIndex(file: StepFile): ReadonlyMap<number, readonly number[]> {
  const out = new Map<number, number[]>();
  for (const e of file.entities.values()) {
    if (e.type !== "IFCRELNESTS" && e.type !== "IFCRELAGGREGATES") continue;
    if (e.args[4]?.kind !== "ref" || e.args[5]?.kind !== "list") continue;
    const parent = file.entities.get(e.args[4].id);
    if (
      !parent ||
      (parent.type !== "IFCALIGNMENT" &&
        parent.type !== "IFCALIGNMENTHORIZONTAL" &&
        parent.type !== "IFCALIGNMENTVERTICAL" &&
        parent.type !== "IFCALIGNMENTCANT")
    ) {
      continue;
    }
    let list = out.get(parent.id);
    if (!list) {
      list = [];
      out.set(parent.id, list);
    }
    for (const item of e.args[5].items) {
      if (item.kind === "ref") list.push(item.id);
    }
  }
  return out;
}

function mapHorizontalKind(raw: string | null): HorizontalCurveKind {
  switch (raw) {
    case "CIRCULARARC":
      return "circular_arc";
    case "CLOTHOID":
      return "clothoid";
    case "BLOSSCURVE":
      return "bloss_curve";
    case "COSINECURVE":
      return "cosine_spiral";
    case "SINECURVE":
      return "sine_spiral";
    case "CUBIC":
    case "HELMERTCURVE":
    case "VIENNESEBEND":
      return "cubic_spiral";
    default:
      return "line";
  }
}

function mapVerticalKind(raw: string | null): VerticalCurveKind {
  switch (raw) {
    case "PARABOLICARC":
    case "CLOTHOID":
      return "parabolic_arc";
    case "CIRCULARARC":
      return "circular_arc";
    default:
      return "constant_gradient";
  }
}

function mapCantKind(raw: string | null): CantCurveKind {
  switch (raw) {
    case "LINEARTRANSITION":
    case "HELMERTCURVE":
    case "VIENNESEBEND":
      return "linear_transition";
    case "BLOSSCURVE":
      return "bloss_curve";
    case "COSINECURVE":
      return "cosine_curve";
    case "SINECURVE":
      return "sine_curve";
    default:
      return "constant_cant";
  }
}

function collectNestedDesignSegments(
  file: StepFile,
  layoutId: number,
  nests: ReadonlyMap<number, readonly number[]>,
  expectedDesignType: string,
): ReadEntity[] | null {
  const out: ReadEntity[] = [];
  for (const segId of nests.get(layoutId) ?? []) {
    const seg = file.entities.get(segId);
    if (!seg) return null;
    if (seg.type !== "IFCALIGNMENTSEGMENT") continue;
    const dp = refEnt(file, seg.args[7]);
    if (dp?.type !== expectedDesignType) return null;
    out.push(dp);
  }
  return out;
}

function boundsCornersOfAlignment(spec: Alignment3dSpec): readonly ImportPoint[] {
  const len = alignment3dLengthMm(spec);
  const step = Math.max(500, len / 48);
  const frames = sampleAlignment3d(spec, step);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const f of frames) {
    const p = f.origin;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
  }
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) return [];
  return [
    { x: minX, y: minY, z: minZ },
    { x: maxX, y: maxY, z: maxZ },
  ];
}

/**
 * Reads an IFC 4.3 `IfcAlignment` (its nested `IfcAlignmentHorizontal`, `IfcAlignmentVertical`,
 * `IfcAlignmentCant`, and `IfcAlignmentSegment` design parameters, falling back to its `Curve3D`
 * representation if semantic segments are absent) into an editable `Alignment3dSpec`.
 */
export function readSemanticAlignment(
  file: StepFile,
  alignmentEntity: ReadEntity,
  scale: number,
  frame: Frame,
  angleToRad: number,
  nests: ReadonlyMap<number, readonly number[]>,
  curveCache: AlignmentCurveCache,
): { readonly spec: Alignment3dSpec; readonly boundsPoints: readonly ImportPoint[] } | null {
  if (alignmentEntity.type !== "IFCALIGNMENT") return null;

  const frameYawRad = Math.atan2(frame.x.y, frame.x.x);
  const horizontal: HorizontalAlignmentSegment[] = [];
  let vertical: VerticalAlignmentSegment[] = [];
  let cant: CantAlignmentSegment[] = [];
  let railHeadDistanceMm: number | undefined;

  for (const layoutId of nests.get(alignmentEntity.id) ?? []) {
    const layout = file.entities.get(layoutId);
    if (!layout) return null;

    if (layout.type === "IFCALIGNMENTHORIZONTAL" && horizontal.length === 0) {
      const segments = collectNestedDesignSegments(file, layout.id, nests, "IFCALIGNMENTHORIZONTALSEGMENT");
      if (!segments) return null;
      for (const dp of segments) {
        const lengthMm = (numVal(dp.args[6]) ?? NaN) * scale;
        if (lengthMm === 0) continue; // Zero-length terminal marker.
        const rawPt = readPoint(file, dp.args[2], scale);
        const startDirectionRad = (numVal(dp.args[3]) ?? NaN) * angleToRad + frameYawRad;
        if (!rawPt || !(lengthMm > 0) || !Number.isFinite(lengthMm) || !Number.isFinite(startDirectionRad)) return null;
        const worldPt = apply(frame, rawPt);
        const rawR0 = numVal(dp.args[4]);
        const rawR1 = numVal(dp.args[5]);
        const startRadiusMm = rawR0 !== null && Math.abs(rawR0) > 1e-9 ? rawR0 * scale : undefined;
        const endRadiusMm = rawR1 !== null && Math.abs(rawR1) > 1e-9 ? rawR1 * scale : undefined;
        horizontal.push({
          kind: mapHorizontalKind(enumVal(dp.args[8])),
          startPoint: { x: worldPt.x, y: worldPt.y },
          startDirectionRad,
          lengthMm,
          ...(startRadiusMm !== undefined ? { startRadiusMm } : {}),
          ...(endRadiusMm !== undefined ? { endRadiusMm } : {}),
        });
      }
    } else if (layout.type === "IFCALIGNMENTVERTICAL" && vertical.length === 0) {
      const segments = collectNestedDesignSegments(file, layout.id, nests, "IFCALIGNMENTVERTICALSEGMENT");
      if (!segments) return null;
      for (const dp of segments) {
        const horizontalLengthMm = (numVal(dp.args[3]) ?? NaN) * scale;
        if (horizontalLengthMm === 0) continue;
        const startDistMm = (numVal(dp.args[2]) ?? NaN) * scale;
        if (!(horizontalLengthMm > 0) || !Number.isFinite(horizontalLengthMm + startDistMm)) return null;
        const startHeightMm = (numVal(dp.args[4]) ?? NaN) * scale + frame.o.z;
        const startGradient = numVal(dp.args[5]) ?? NaN;
        const endGradient = numVal(dp.args[6]) ?? NaN;
        if (![startHeightMm, startGradient, endGradient].every(Number.isFinite)) return null;
        vertical.push({
          kind: mapVerticalKind(enumVal(dp.args[8])),
          startDistMm,
          horizontalLengthMm,
          startHeightMm,
          startGradient,
          endGradient,
        });
      }
    } else if (layout.type === "IFCALIGNMENTCANT" && cant.length === 0) {
      const rhd = numVal(layout.args[7]);
      if (rhd !== null && rhd > 0) railHeadDistanceMm = rhd * scale;
      const segments = collectNestedDesignSegments(file, layout.id, nests, "IFCALIGNMENTCANTSEGMENT");
      if (!segments) return null;
      for (const dp of segments) {
        const horizontalLengthMm = (numVal(dp.args[3]) ?? NaN) * scale;
        if (horizontalLengthMm === 0) continue;
        const startDistMm = (numVal(dp.args[2]) ?? NaN) * scale;
        if (!(horizontalLengthMm > 0) || !Number.isFinite(horizontalLengthMm + startDistMm)) return null;
        const startCantLeftMm = (numVal(dp.args[4]) ?? NaN) * scale;
        const startCantRightMm = (numVal(dp.args[6]) ?? NaN) * scale;
        const endCantLeftMm = dp.args[5]?.kind === "null" ? startCantLeftMm : (numVal(dp.args[5]) ?? NaN) * scale;
        const endCantRightMm = dp.args[7]?.kind === "null" ? startCantRightMm : (numVal(dp.args[7]) ?? NaN) * scale;
        if (![startCantLeftMm, endCantLeftMm, startCantRightMm, endCantRightMm].every(Number.isFinite)) return null;
        // IFC 4.3 ADD2 puts PredefinedType at args[8]; RC4 included SmoothingLength at args[8] and PredefinedType at args[9].
        const kindRaw = enumVal(dp.args[8]) ?? enumVal(dp.args[9]);
        cant.push({
          kind: mapCantKind(kindRaw),
          startDistMm,
          horizontalLengthMm,
          startCantLeftMm,
          endCantLeftMm,
          startCantRightMm,
          endCantRightMm,
        });
      }
    }
  }

  // Fallback: geometry-only IfcAlignment without semantic nested layouts -> synthesize piecewise-linear spec from its Curve3D.
  if (horizontal.length === 0 && alignmentEntity.args[6]?.kind === "ref") {
    const repShape = file.entities.get(alignmentEntity.args[6].id);
    const repList = repShape?.args[2]?.kind === "list" ? repShape.args[2].items : [];
    for (const rRef of repList) {
      const rep = refEnt(file, rRef);
      const items = rep?.args[3]?.kind === "list" ? rep.args[3].items : [];
      for (const itemRef of items) {
        const curve = getEvaluatedCurve(file, itemRef, scale, curveCache);
        if (!curve || !completeProfile(curve) || curve.samples.length < 2) continue;
        let acc = 0;
        for (let i = 1; i < curve.samples.length; i++) {
          const a = apply(frame, geometryAt(curve.samples, i - 1).p);
          const b = apply(frame, geometryAt(curve.samples, i).p);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const hLen = Math.hypot(dx, dy);
          if (!(hLen > 1e-6)) continue;
          horizontal.push({
            kind: "line",
            startPoint: { x: a.x, y: a.y },
            startDirectionRad: Math.atan2(dy, dx),
            lengthMm: hLen,
          });
          vertical.push({
            kind: "constant_gradient",
            startDistMm: acc,
            horizontalLengthMm: hLen,
            startHeightMm: a.z,
            startGradient: (b.z - a.z) / hLen,
            endGradient: (b.z - a.z) / hLen,
          });
          acc += hLen;
        }
        if (horizontal.length > 0) break;
      }
      if (horizontal.length > 0) break;
    }
  }

  if (horizontal.length === 0) return null;

  // Normalize chainage-shifted vertical/cant StartDistAlong (e.g. real rail models where StartDistAlong carries km-post chainage).
  const totalHLen = alignment3dLengthMm({ horizontal });
  let startStationMm: number | undefined;
  const vFirst = vertical[0]?.startDistMm;
  const vLast = vertical.at(-1);
  const vLastEnd = vLast ? vLast.startDistMm + vLast.horizontalLengthMm : 0;
  const cFirst = cant[0]?.startDistMm;
  const cLast = cant.at(-1);
  const cLastEnd = cLast ? cLast.startDistMm + cLast.horizontalLengthMm : 0;

  if (vFirst !== undefined && vFirst > 1000 && vLastEnd > totalHLen + 1000) {
    // Prefer the layout whose total span matches horizontal length closest (handles slight vertical overshoot).
    const vSpanDiff = Math.abs(vLastEnd - vFirst - totalHLen);
    const cSpanDiff = cFirst !== undefined ? Math.abs(cLastEnd - cFirst - totalHLen) : Infinity;
    const offsetMm = cFirst !== undefined && cFirst > 1000 && cSpanDiff < vSpanDiff ? cFirst : vFirst;
    startStationMm = Math.round(offsetMm * 1000) / 1000;
    vertical = vertical.map((seg) => ({ ...seg, startDistMm: seg.startDistMm - offsetMm }));
    cant = cant.map((seg) => ({ ...seg, startDistMm: seg.startDistMm - offsetMm }));
  } else if (vFirst === undefined && cFirst !== undefined && cFirst > 1000 && cLastEnd > totalHLen + 1000) {
    startStationMm = Math.round(cFirst * 1000) / 1000;
    cant = cant.map((seg) => ({ ...seg, startDistMm: seg.startDistMm - cFirst }));
  }

  const name = strVal(alignmentEntity.args[2]) ?? undefined;
  const spec: Alignment3dSpec = {
    ...(name ? { name } : {}),
    ...(startStationMm !== undefined ? { startStationMm } : {}),
    ...(railHeadDistanceMm !== undefined ? { railHeadDistanceMm } : {}),
    horizontal,
    ...(vertical.length > 0 ? { vertical } : {}),
    ...(cant.length > 0 ? { cant } : {}),
  };

  const boundsPoints = boundsCornersOfAlignment(spec);
  return boundsPoints.length ? { spec, boundsPoints } : null;
}
