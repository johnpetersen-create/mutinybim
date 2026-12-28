import { geometryAt } from "./geometry-index";
import type { ElementId, Vec2 } from "../types";

/**
 * Pure, deterministic 3D infrastructure alignment mathematics for bridges and rail
 * (IFC 4.3 horizontal transition curves, parabolic/circular vertical profiles,
 * superelevation/cant roll curves, station equations, and linear placements).
 *
 * Units: millimetres and radians (degrees where explicitly suffixed `Deg`).
 * Right-handed world frame: +X east, +Y north, +Z up.
 * All integration uses 8-point Gauss-Legendre quadrature over arc length so
 * clothoids and polynomial spirals achieve sub-micrometre accuracy without
 * iterative step drift.
 */

export interface Vec3Mm {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type HorizontalCurveKind =
  | "line"
  | "circular_arc"
  | "clothoid"
  | "cubic_spiral"
  | "bloss_curve"
  | "cosine_spiral"
  | "sine_spiral";

export interface HorizontalAlignmentSegment {
  readonly kind: HorizontalCurveKind;
  readonly startPoint: Vec2;
  /** Counter-clockwise direction from +X (radians). */
  readonly startDirectionRad: number;
  /** Segment horizontal arc length in mm (> 0). */
  readonly lengthMm: number;
  /** Signed radius at segment start in mm (+ left/CCW, - right/CW, 0 or Infinity = straight). */
  readonly startRadiusMm?: number;
  /** Signed radius at segment end in mm (+ left/CCW, - right/CW, 0 or Infinity = straight). */
  readonly endRadiusMm?: number;
}

export type VerticalCurveKind = "constant_gradient" | "parabolic_arc" | "circular_arc";

export interface VerticalAlignmentSegment {
  readonly kind: VerticalCurveKind;
  /** Distance along horizontal alignment at segment start, mm. */
  readonly startDistMm: number;
  /** Horizontal length of the vertical segment, mm (> 0). */
  readonly horizontalLengthMm: number;
  /** Elevation at segment start, mm. */
  readonly startHeightMm: number;
  /** Longitudinal slope dy/ds (dimensionless rise/run) at start. */
  readonly startGradient: number;
  /** Longitudinal slope dy/ds at end (defaults to `startGradient` for constant gradient). */
  readonly endGradient?: number;
}

export type CantCurveKind = "constant_cant" | "linear_transition" | "bloss_curve" | "cosine_curve" | "sine_curve";

export interface CantAlignmentSegment {
  readonly kind: CantCurveKind;
  /** Distance along alignment at segment start, mm. */
  readonly startDistMm: number;
  /** Horizontal length of the cant segment, mm (> 0). */
  readonly horizontalLengthMm: number;
  /** Cant left-rail elevation difference at start, mm (+ banks right-down / left-up). */
  readonly startCantLeftMm: number;
  readonly endCantLeftMm?: number;
  /** Cant right-rail elevation difference at start, mm. */
  readonly startCantRightMm: number;
  readonly endCantRightMm?: number;
}

export interface StationEquation {
  /** Raw distance along alignment from start where station resets, mm. */
  readonly distanceAlongMm: number;
  /** Station label value immediately after `distanceAlongMm`, mm. */
  readonly outgoingStationMm: number;
}

export interface Alignment3dSpec {
  readonly id?: string;
  readonly name?: string;
  /** Starting station/chainage at raw distance 0, mm (default 0). */
  readonly startStationMm?: number;
  readonly horizontal: readonly HorizontalAlignmentSegment[];
  readonly vertical?: readonly VerticalAlignmentSegment[];
  readonly cant?: readonly CantAlignmentSegment[];
  /** Rail-head or cross-slope reference width used to convert cant mm to roll radians (default 1500 mm). */
  readonly railHeadDistanceMm?: number;
  readonly stationEquations?: readonly StationEquation[];
}

export type CantReferenceMode = "follow" | "plumb";

export interface LinearPlacement {
  readonly kind: "linear";
  readonly alignmentId: ElementId;
  /** Distance along alignment in mm (or stationed chainage when `stationMm` is provided). */
  readonly distanceAlongMm: number;
  /** Lateral offset perpendicular to alignment in mm (+ left of direction of travel). */
  readonly lateralOffsetMm?: number;
  /** Vertical offset from alignment profile in mm (+ up). */
  readonly verticalOffsetMm?: number;
  /** Longitudinal tangent offset in mm. */
  readonly longitudinalOffsetMm?: number;
  /** Optional skew rotation about local vertical axis in degrees (+ CCW). */
  readonly skewDeg?: number;
  /** Whether local Z follows alignment cant/superelevation (`follow`) or stays vertical (`plumb`, default). */
  readonly cantMode?: CantReferenceMode;
}

export interface EvaluatedHorizontal2d {
  readonly x: number;
  readonly y: number;
  readonly directionRad: number;
  readonly curvaturePerMm: number;
}

export interface EvaluatedVertical {
  readonly elevationMm: number;
  readonly gradient: number;
}

export interface EvaluatedCant {
  readonly cantMm: number;
  readonly rollRad: number;
}

export interface AlignmentFrame3d {
  readonly distanceAlongMm: number;
  readonly stationMm: number;
  readonly origin: Vec3Mm;
  /** Unit tangent along alignment direction of travel. */
  readonly tangent: Vec3Mm;
  /** Unit lateral vector (+ left of travel in horizontal plane, rolled by cant when applicable). */
  readonly lateral: Vec3Mm;
  /** Unit upward normal (`tangent × lateral`). */
  readonly up: Vec3Mm;
  readonly directionRad: number;
  readonly gradient: number;
  readonly cantRad: number;
}

// 8-point Gauss-Legendre nodes and weights on [0, 1].
const GL8_T = [
  0.019855071751231884, 0.10166676129318663, 0.2372337950418355, 0.4082826787521751,
  0.5917173212478249, 0.7627662049581645, 0.8983332387068134, 0.9801449282487681,
] as const;
const GL8_W = [
  0.05061426814518813, 0.11119051722668723, 0.15685332293894364, 0.18134189168918099,
  0.18134189168918099, 0.15685332293894364, 0.11119051722668723, 0.05061426814518813,
] as const;

function curvatureFromRadius(radiusMm: number | undefined): number {
  if (radiusMm === undefined || !Number.isFinite(radiusMm) || Math.abs(radiusMm) < 1e-9) return 0;
  return 1 / radiusMm;
}

/** Normalized transition shape f(u) in [0, 1] for u in [0, 1], with integral F(u) = ∫_0^u f(t) dt. */
function transitionShape(kind: HorizontalCurveKind | CantCurveKind, u: number): { readonly f: number; readonly integral: number } {
  const c = Math.max(0, Math.min(1, u));
  switch (kind) {
    case "bloss_curve":
      // f(u) = 3u^2 - 2u^3 ; ∫ f = u^3 - 0.5 u^4
      return { f: 3 * c * c - 2 * c * c * c, integral: c * c * c - 0.5 * c * c * c * c };
    case "cosine_spiral":
    case "cosine_curve":
      // f(u) = 0.5 * (1 - cos(pi u)) ; ∫ f = 0.5 * (u - sin(pi u) / pi)
      return { f: 0.5 * (1 - Math.cos(Math.PI * c)), integral: 0.5 * (c - Math.sin(Math.PI * c) / Math.PI) };
    case "sine_spiral":
    case "sine_curve":
      // f(u) = u - sin(2 pi u) / (2 pi) ; ∫ f = 0.5 u^2 + (cos(2 pi u) - 1) / (4 pi^2)
      return {
        f: c - Math.sin(2 * Math.PI * c) / (2 * Math.PI),
        integral: 0.5 * c * c + (Math.cos(2 * Math.PI * c) - 1) / (4 * Math.PI * Math.PI),
      };
    case "clothoid":
    case "cubic_spiral":
    case "linear_transition":
    default:
      // Linear curvature/cant transition: f(u) = u ; ∫ f = 0.5 u^2
      return { f: c, integral: 0.5 * c * c };
  }
}

/** Evaluates a single horizontal segment at local arc distance `sMm` in `[0, seg.lengthMm]`. */
export function evaluateHorizontalSegment(seg: HorizontalAlignmentSegment, sMm: number): EvaluatedHorizontal2d {
  const L = Math.max(0, seg.lengthMm);
  const s = Math.max(0, Math.min(L, sMm));
  const theta0 = seg.startDirectionRad;

  if (seg.kind === "line" || L < 1e-9) {
    return {
      x: seg.startPoint.x + Math.cos(theta0) * s,
      y: seg.startPoint.y + Math.sin(theta0) * s,
      directionRad: theta0,
      curvaturePerMm: 0,
    };
  }

  const k0 = curvatureFromRadius(seg.startRadiusMm);
  const k1 = seg.kind === "circular_arc" ? k0 : curvatureFromRadius(seg.endRadiusMm);

  if (seg.kind === "circular_arc" || Math.abs(k1 - k0) < 1e-15) {
    if (Math.abs(k0) < 1e-15) {
      return {
        x: seg.startPoint.x + Math.cos(theta0) * s,
        y: seg.startPoint.y + Math.sin(theta0) * s,
        directionRad: theta0,
        curvaturePerMm: 0,
      };
    }
    const R = 1 / k0;
    const dTheta = s * k0;
    const theta = theta0 + dTheta;
    return {
      x: seg.startPoint.x + R * (Math.sin(theta) - Math.sin(theta0)),
      y: seg.startPoint.y - R * (Math.cos(theta) - Math.cos(theta0)),
      directionRad: theta,
      curvaturePerMm: k0,
    };
  }

  // Transition spiral (clothoid / Bloss / cosine / sine / cubic): exact Gauss-Legendre integration.
  const dk = k1 - k0;
  const subIntervals = Math.max(1, Math.ceil(Math.abs(s * (Math.abs(k0) + Math.abs(k1))) * 4));
  const ds = s / subIntervals;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < subIntervals; i++) {
    const a = i * ds;
    for (let q = 0; q < 8; q++) {
      const sq = a + geometryAt(GL8_T, q) * ds;
      const u = sq / L;
      const { integral } = transitionShape(seg.kind, u);
      const theta = theta0 + k0 * sq + dk * L * integral;
      const w = geometryAt(GL8_W, q) * ds;
      dx += w * Math.cos(theta);
      dy += w * Math.sin(theta);
    }
  }
  const uEnd = s / L;
  const { f, integral } = transitionShape(seg.kind, uEnd);
  return {
    x: seg.startPoint.x + dx,
    y: seg.startPoint.y + dy,
    directionRad: theta0 + k0 * s + dk * L * integral,
    curvaturePerMm: k0 + dk * f,
  };
}

/** Total horizontal length of an alignment in mm. */
export function alignment3dLengthMm(spec: Pick<Alignment3dSpec, "horizontal">): number {
  let total = 0;
  for (const s of spec.horizontal) total += Math.max(0, s.lengthMm);
  return total;
}

/** Evaluates horizontal 2D position, tangent heading, and curvature at `distanceAlongMm`. */
export function evaluateHorizontal2d(segments: readonly HorizontalAlignmentSegment[], distanceAlongMm: number): EvaluatedHorizontal2d {
  if (segments.length === 0) {
    return { x: 0, y: 0, directionRad: 0, curvaturePerMm: 0 };
  }
  let acc = 0, i = 0;
  while (i + 1 < segments.length) {
    const next = acc + Math.max(0, geometryAt(segments, i).lengthMm);
    if (distanceAlongMm <= next) break;
    acc = next;
    i++;
  }
  const seg = geometryAt(segments, i);
  const len = Math.max(0, seg.lengthMm);
  const local = distanceAlongMm - acc;
  if (local < 0 && i === 0) {
    // Extrapolate backward along start tangent.
    return {
      x: seg.startPoint.x + Math.cos(seg.startDirectionRad) * local,
      y: seg.startPoint.y + Math.sin(seg.startDirectionRad) * local,
      directionRad: seg.startDirectionRad,
      curvaturePerMm: 0,
    };
  }
  if (local > len && i === segments.length - 1) {
    const end = evaluateHorizontalSegment(seg, len);
    const extra = local - len;
    return {
      x: end.x + Math.cos(end.directionRad) * extra,
      y: end.y + Math.sin(end.directionRad) * extra,
      directionRad: end.directionRad,
      curvaturePerMm: 0,
    };
  }
  return evaluateHorizontalSegment(seg, local);
}

/** Evaluates vertical profile elevation and longitudinal gradient at `distanceAlongMm`. */
export function evaluateVertical(segments: readonly VerticalAlignmentSegment[] | undefined, distanceAlongMm: number): EvaluatedVertical {
  if (!segments || segments.length === 0) {
    return { elevationMm: 0, gradient: 0 };
  }
  const seg = segments.find(row => distanceAlongMm <= row.startDistMm + Math.max(0, row.horizontalLengthMm)) ?? geometryAt(segments, segments.length - 1);
  const L = Math.max(0, seg.horizontalLengthMm);
  const u = Math.max(0, Math.min(L, distanceAlongMm - seg.startDistMm));
  const g0 = seg.startGradient;
  const g1 = seg.endGradient ?? g0;
  if (seg.kind === "constant_gradient" || L < 1e-9 || Math.abs(g1 - g0) < 1e-12) {
    const rawDelta = distanceAlongMm - seg.startDistMm;
    return { elevationMm: seg.startHeightMm + g0 * rawDelta, gradient: g0 };
  }
  if (seg.kind === "parabolic_arc") {
    const endDist = seg.startDistMm + L;
    // z(u) = z0 + g0*u + (g1 - g0)/(2L) * u^2
    const dg = g1 - g0;
    let elev = seg.startHeightMm + g0 * u + (dg / (2 * L)) * u * u;
    let grad = g0 + (dg / L) * u;
    if (distanceAlongMm < seg.startDistMm) {
      elev = seg.startHeightMm + g0 * (distanceAlongMm - seg.startDistMm);
      grad = g0;
    } else if (distanceAlongMm > endDist) {
      elev += g1 * (distanceAlongMm - endDist);
      grad = g1;
    }
    return { elevationMm: elev, gradient: grad };
  }
  // A circular chord slopes at the mean endpoint angle. This avoids
  // subtracting nearly equal cosines on shallow changes in grade.
  const a0 = Math.atan(g0), a1 = Math.atan(g1);
  const sinA = Math.sin(a0) + (u / L) * (Math.sin(a1) - Math.sin(a0));
  const a = u === L ? a1 : Math.asin(Math.max(-1, Math.min(1, sinA)));
  const rise = u * Math.tan((a0 + a) / 2);
  const gradient = Math.tan(a);
  const extra = distanceAlongMm - seg.startDistMm - u;
  return { elevationMm: seg.startHeightMm + rise + gradient * extra, gradient };
}

/** Evaluates superelevation / cant (in mm and roll radians) at `distanceAlongMm`. */
export function evaluateCant(
  segments: readonly CantAlignmentSegment[] | undefined,
  railHeadDistanceMm: number,
  distanceAlongMm: number,
): EvaluatedCant {
  if (!segments || segments.length === 0) return { cantMm: 0, rollRad: 0 };
  const gauge = Math.max(1, railHeadDistanceMm);
  const seg = segments.find(row => distanceAlongMm <= row.startDistMm + Math.max(0, row.horizontalLengthMm)) ?? geometryAt(segments, segments.length - 1);
  const L = Math.max(0, seg.horizontalLengthMm);
  const u = L > 1e-9 ? Math.max(0, Math.min(1, (distanceAlongMm - seg.startDistMm) / L)) : 0;
  const c0 = seg.startCantLeftMm - seg.startCantRightMm;
  const c1 = (seg.endCantLeftMm ?? seg.startCantLeftMm) - (seg.endCantRightMm ?? seg.startCantRightMm);
  const cantMm =
    seg.kind === "constant_cant" ? c0 : c0 + (c1 - c0) * transitionShape(seg.kind, u).f;
  const rollRad = Math.asin(Math.max(-0.5, Math.min(0.5, cantMm / gauge)));
  return { cantMm, rollRad };
}

/** Converts raw distance along alignment (mm) to displayed station/chainage (mm) applying station equations. */
export function stationAtDistanceMm(spec: Pick<Alignment3dSpec, "startStationMm" | "stationEquations">, distanceAlongMm: number): number {
  let station = (spec.startStationMm ?? 0) + distanceAlongMm;
  if (!spec.stationEquations || spec.stationEquations.length === 0) return station;
  const sorted = [...spec.stationEquations].sort((a, b) => a.distanceAlongMm - b.distanceAlongMm);
  for (const eq of sorted) {
    if (distanceAlongMm >= eq.distanceAlongMm) {
      station = eq.outgoingStationMm + (distanceAlongMm - eq.distanceAlongMm);
    }
  }
  return station;
}

/**
 * Evaluates the full orthonormal 3D frame on an alignment at `distanceAlongMm`,
 * applying optional lateral, vertical, longitudinal, skew, and cant offsets.
 */
export function evaluateAlignmentFrame(
  spec: Alignment3dSpec,
  distanceAlongMm: number,
  options: {
    readonly lateralOffsetMm?: number;
    readonly verticalOffsetMm?: number;
    readonly longitudinalOffsetMm?: number;
    readonly skewDeg?: number;
    readonly cantMode?: CantReferenceMode;
  } = {},
): AlignmentFrame3d {
  const h = evaluateHorizontal2d(spec.horizontal, distanceAlongMm);
  const v = evaluateVertical(spec.vertical, distanceAlongMm);
  const cant = evaluateCant(spec.cant, spec.railHeadDistanceMm ?? 1500, distanceAlongMm);

  const cosH = Math.cos(h.directionRad);
  const sinH = Math.sin(h.directionRad);
  const gNorm = Math.hypot(1, v.gradient);

  // Unit 3D tangent along alignment.
  let tangent: Vec3Mm = { x: cosH / gNorm, y: sinH / gNorm, z: v.gradient / gNorm };
  // Horizontal left-of-travel vector: (-sinH, cosH, 0).
  let lateral: Vec3Mm = { x: -sinH, y: cosH, z: 0 };
  // Upward normal square to tangent & lateral.
  let up: Vec3Mm = {
    x: tangent.y * lateral.z - tangent.z * lateral.y,
    y: tangent.z * lateral.x - tangent.x * lateral.z,
    z: tangent.x * lateral.y - tangent.y * lateral.x,
  };
  // The unit tangent and lateral directions are perpendicular by construction.
  const upLen = Math.hypot(up.x, up.y, up.z);
  up = { x: up.x / upLen, y: up.y / upLen, z: up.z / upLen };

  // Apply cant roll around tangent when cantMode === "follow".
  if ((options.cantMode ?? "plumb") === "follow" && Math.abs(cant.rollRad) > 1e-12) {
    const cr = Math.cos(cant.rollRad);
    const sr = Math.sin(cant.rollRad);
    const nextLat: Vec3Mm = {
      x: lateral.x * cr + up.x * sr,
      y: lateral.y * cr + up.y * sr,
      z: lateral.z * cr + up.z * sr,
    };
    const nextUp: Vec3Mm = {
      x: -lateral.x * sr + up.x * cr,
      y: -lateral.y * sr + up.y * cr,
      z: -lateral.z * sr + up.z * cr,
    };
    lateral = nextLat;
    up = nextUp;
  }

  const latOff = options.lateralOffsetMm ?? 0;
  const verOff = options.verticalOffsetMm ?? 0;
  const lonOff = options.longitudinalOffsetMm ?? 0;
  const origin: Vec3Mm = {
    x: h.x + lateral.x * latOff + up.x * verOff + tangent.x * lonOff,
    y: h.y + lateral.y * latOff + up.y * verOff + tangent.y * lonOff,
    z: v.elevationMm + lateral.z * latOff + up.z * verOff + tangent.z * lonOff,
  };

  // Optional skew rotation about local `up` axis.
  if (options.skewDeg && Math.abs(options.skewDeg) > 1e-9) {
    const rad = (options.skewDeg * Math.PI) / 180;
    const cs = Math.cos(rad);
    const ss = Math.sin(rad);
    const nextTan: Vec3Mm = {
      x: tangent.x * cs + lateral.x * ss,
      y: tangent.y * cs + lateral.y * ss,
      z: tangent.z * cs + lateral.z * ss,
    };
    const nextLat: Vec3Mm = {
      x: -tangent.x * ss + lateral.x * cs,
      y: -tangent.y * ss + lateral.y * cs,
      z: -tangent.z * ss + lateral.z * cs,
    };
    tangent = nextTan;
    lateral = nextLat;
  }

  return {
    distanceAlongMm,
    stationMm: stationAtDistanceMm(spec, distanceAlongMm),
    origin,
    tangent,
    lateral,
    up,
    directionRad: h.directionRad,
    gradient: v.gradient,
    cantRad: cant.rollRad,
  };
}

/**
 * Physical distances in mm, independent of displayed station equations.
 * Keep transition edges even when the sampling grid skips a short segment.
 * Include an interior point of each short interval too: at a discontinuity
 * the exact boundary is evaluated on the preceding segment.
 */
export function alignmentSampleDistances(
  spec: Alignment3dSpec,
  stepMm: number,
  options: { readonly startDistMm?: number; readonly endDistMm?: number } = {},
): number[] {
  const total = alignment3dLengthMm(spec);
  const start = Math.max(0, Math.min(total, options.startDistMm ?? 0));
  const end = Math.min(total, options.endDistMm ?? total);
  if (![start, end, stepMm].every(Number.isFinite)) throw new RangeError("Alignment distances and spacing must be finite");
  if (end <= start) return [start];
  const step = Math.max(1, stepMm);
  const edges = new Set<number>([start, end]);
  const add = (d: number) => { if (d > start && d < end) edges.add(d); };
  let along = 0;
  for (const segment of spec.horizontal) {
    along += segment.lengthMm;
    add(along);
  }
  for (const segments of [spec.vertical, spec.cant]) {
    for (const segment of segments ?? []) {
      add(segment.startDistMm);
      add(segment.startDistMm + segment.horizontalLengthMm);
    }
  }
  const boundaries = [...edges].sort((a, b) => a - b);
  const distances = [start];
  for (let i = 1; i < boundaries.length; i++) {
    const a = geometryAt(boundaries, i - 1), b = geometryAt(boundaries, i);
    const count = Math.max(boundaries.length > 2 ? 2 : 1, Math.ceil((b - a) / step));
    if (distances.length + count > 0xffffffff) throw new RangeError("Alignment sample count exceeds the array limit");
    for (let j = 1; j < count; j++) distances.push(a + (b - a) * (j / count));
    distances.push(b);
  }
  return distances;
}

/** Sample the same stations for a frame, a drawing or a check. */
export function sampleAlignment3d(
  spec: Alignment3dSpec,
  stepMm: number,
  options: { readonly startDistMm?: number; readonly endDistMm?: number; readonly cantMode?: CantReferenceMode } = {},
): AlignmentFrame3d[] {
  return alignmentSampleDistances(spec, stepMm, options).map(
    distance => evaluateAlignmentFrame(spec, distance, { cantMode: options.cantMode }),
  );
}
