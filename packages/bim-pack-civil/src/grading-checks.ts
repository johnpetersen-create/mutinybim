import { formatSlopeRatio, qty, to } from "@permitzip/bim-units";
import {
  storedFields,
  lengthText,
  surfaceProfileAlong,
  type SurfaceProfilePiece,
  unitSystemOf,
  type BimElement,
  type ModelState,
  type UnitSystem,
  type Vec2,
} from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import type { CivilCitation } from "./citations";
import {
  FEATURE_LINE_KIND,
  readFeatureLines,
  resolveFeatureLinePoints,
  type FeatureLine,
  type ResolvedFeatureLinePoint,
} from "./feature-lines";
import { CIVIL_PACK_ID } from "./ids";
import { finishedGradingSurfaces, GRADING_SURFACE_KIND, gradingSurfaceQuery, type GradingSurface } from "./surfaces";
import { pointInPolygon2d } from "./tin-builder";
import { DEFAULT_PONDING_DEPTH_MM, readSurfacePonding, type SurfacePonding } from "./ponding-model";

/**
 * Civil grading and ADA slope compliance checks: pure diagnostic functions
 * returning structured `GradingFinding[]` plus WeakMap-cached element-scope
 * `RuleDef` entries for the lint engine.
 */

export const PAVED_SLOPE_TOO_FLAT_RULE = "civil.paved_slope_too_flat";
export const TURF_SLOPE_TOO_FLAT_RULE = "civil.turf_slope_too_flat";
export const SLOPE_TOO_STEEP_RULE = "civil.slope_too_steep";
export const ADA_SLOPE_VIOLATION_RULE = "civil.ada_slope_violation";
export const PAD_DRAINAGE_TOWARD_BUILDING_RULE = "civil.pad_drainage_toward_building";
export const DAYLIGHT_OUTSIDE_PARCEL_RULE = "civil.daylight_outside_parcel";
export const WATER_TRAPPED_RULE = "civil.water_trapped";

export type GradingRuleId =
  | typeof PAVED_SLOPE_TOO_FLAT_RULE
  | typeof TURF_SLOPE_TOO_FLAT_RULE
  | typeof SLOPE_TOO_STEEP_RULE
  | typeof ADA_SLOPE_VIOLATION_RULE
  | typeof PAD_DRAINAGE_TOWARD_BUILDING_RULE
  | typeof DAYLIGHT_OUTSIDE_PARCEL_RULE
  | typeof WATER_TRAPPED_RULE;

/** ADA slope limits stated in our own words (no copied standard text). */
export const ADA_STANDARDS_405_502_CITATION: CivilCitation = {
  source: "code",
  code: "ADA Standards for Accessible Design",
  edition: "2010",
  clause: "§403.3, §405.2, §405.3, §502.4",
  detail:
    "Accessible parking stalls and access aisles are limited to 1:48 (2.0% design cap) in every direction; accessible ramps are limited to 1:12 (8.33%) running slope and 1:48 (2.0%) cross slope; walking routes steeper than 1:20 (5.0%) require ramp compliance.",
  text: "ADA Standards (2010) §403.3 / §405 / §502 accessible route, ramp, and parking slope limits",
};

export const PAVED_DRAINAGE_SLOPE_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "Civil pack grading criteria",
  edition: null,
  clause: "minimum paved slope",
  detail: "Paved gutters, curbs, walks, and parking areas need at least 0.5% slope to prevent standing water unless a local standard sets another minimum.",
  text: "Minimum paved surface drainage slope 0.5% (civil pack default)",
};

export const TURF_DRAINAGE_SLOPE_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "Civil pack grading criteria",
  edition: null,
  clause: "minimum turf and swale slope",
  detail: "Turf areas and grass swales need at least 2.0% slope to shed surface runoff without ponding.",
  text: "Minimum turf and swale drainage slope 2.0% (civil pack default)",
};

export const EARTH_SLOPE_STABILITY_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "Civil pack grading criteria",
  edition: null,
  clause: "maximum unretained earth slope",
  detail: "Unretained cut and fill embankments are limited to 3:1 (33.33%) by default for stability and mowing access; steeper transitions require a retaining wall or geotechnical design.",
  text: "Maximum unretained cut/fill earth slope 3:1 / 33.33% (civil pack default)",
};

export const BUILDING_POSITIVE_DRAINAGE_CITATION: CivilCitation = {
  source: "code",
  code: "IBC / IRC Site Grading",
  edition: "2021",
  clause: "IBC §1804.4 / IRC R401.3 (?)",
  detail: "Finished grade adjacent to a building foundation must fall away from the structure so surface runoff does not drain toward foundation walls.",
  text: "Positive drainage away from building pad perimeter, IBC §1804.4 / IRC R401.3 (?)",
};

export const PARCEL_DAYLIGHT_BOUNDARY_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "Civil pack grading criteria",
  edition: null,
  clause: "grading tie-in inside parcel boundary",
  detail: "Cut and fill daylight limits must tie into existing grade inside the parcel boundary unless an off-site grading easement is secured.",
  text: "Daylight grading tie-in contained within parcel boundary (civil pack default)",
};

export interface GradingFinding {
  readonly rule: GradingRuleId;
  readonly severity: "warning" | "error";
  readonly elementIds: readonly string[];
  readonly atMm: { readonly x: number; readonly y: number; readonly z: number };
  /** Plain words, at most 160 characters. */
  readonly message: string;
  readonly fix: string;
  readonly citations: readonly CivilCitation[];
  readonly subject?: string;
  /** No known coordinate; mandatory lint marker is only a placeholder. */
  readonly unlocated?: boolean;
}

export interface GradingCheckOptions {
  /** Display unit system for length/elevation text (default `"imperial"`). */
  readonly units?: UnitSystem;
  /** Minimum paved drainage slope in % (default `0.5`). */
  readonly minPavedSlopePct?: number;
  /** Minimum turf / swale drainage slope in % (default `2.0`). */
  readonly minTurfSlopePct?: number;
  /** Maximum unretained cut/fill slope expressed as H:1 (default `3.0` -> 33.33%). */
  readonly maxSlopeHToV?: number;
  /** Maximum ADA parking stall/aisle slope in any direction in % (default `2.0`). */
  readonly maxAdaStallSlopePct?: number;
  /** Maximum ADA ramp running slope in % (default `8.33`). */
  readonly maxAdaRampRunningPct?: number;
  /** Maximum ADA route running slope without a ramp in % (default `5.0`). */
  readonly maxAdaRouteRunningPct?: number;
  /** Maximum ADA cross slope in % (default `2.0`). */
  readonly maxAdaCrossSlopePct?: number;
  /** Outward distance from `building_pad` perimeter to sample proposed grade in mm (default `1524` = 5 ft). */
  readonly padCheckOffsetMm?: number;
  /** Boundary tolerance for parcel containment checks in mm (default `5`). */
  readonly parcelToleranceMm?: number;
  /** Smallest reported trapped-water depth in mm (default 25 mm, drafting choice). */
  readonly minPondingDepthMm?: number;
}

type Elements = Readonly<Record<string, BimElement>>;

const PAVED_SLOPE_ROLES: ReadonlySet<FeatureLine["role"]> = new Set<FeatureLine["role"]>([
  "gutter",
  "curb_top",
  "curb_bottom",
  "sidewalk",
  "ada_route",
  "ada_stall",
  "ada_ramp",
]);

const RETAINING_OR_CURB_ROLES: ReadonlySet<FeatureLine["role"]> = new Set<FeatureLine["role"]>([
  "retaining_wall_top",
  "retaining_wall_bottom",
  "curb_top",
  "curb_bottom",
]);

const SLOPED_EARTH_ROLES: ReadonlySet<FeatureLine["role"]> = new Set<FeatureLine["role"]>(["daylight", "swale", "breakline"]);

function clipMessage(text: string): string {
  return text.length <= 160 ? text : `${text.slice(0, 157)}...`;
}

function pointToSegmentDist2d(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distanceToPolygonBoundary2d(px: number, py: number, poly: readonly Vec2[]): number {
  let minDist = Infinity;
  let a = poly.at(-1);
  if (!a) return minDist;
  for (const b of poly) {
    const d = pointToSegmentDist2d(px, py, a.x, a.y, b.x, b.y);
    if (d < minDist) minDist = d;
    a = b;
  }
  return minDist;
}

function polygonSignedArea2d(poly: readonly Vec2[]): number {
  let area2 = 0;
  const [first] = poly;
  if (!first) return area2;
  for (const [i, a] of poly.entries()) {
    const b = poly[i + 1] ?? first;
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2 * 0.5;
}

/** The nearest spot on a line, with its elevation there. */
function nearestOnLine(line: FeatureLine, pts: readonly ResolvedFeatureLinePoint[], p: { readonly xMm: number; readonly yMm: number }): { readonly xMm: number; readonly yMm: number; readonly elevationMm: number } | null {
  let best: { readonly xMm: number; readonly yMm: number; readonly elevationMm: number } | null = null;
  let bestD = Infinity;
  for (const { a, b } of lineSegmentsOf(line, pts)) {
    const dx = b.xMm - a.xMm, dy = b.yMm - a.yMm, d2 = dx * dx + dy * dy;
    const t = d2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.xMm - a.xMm) * dx + (p.yMm - a.yMm) * dy) / d2));
    const spot = { xMm: a.xMm + t * dx, yMm: a.yMm + t * dy, elevationMm: a.elevationMm + t * (b.elevationMm - a.elevationMm) };
    const d = Math.hypot(p.xMm - spot.xMm, p.yMm - spot.yMm);
    if (d < bestD) { bestD = d; best = spot; }
  }
  return best;
}

function lineSegmentsOf(line: FeatureLine, pts: readonly ResolvedFeatureLinePoint[]): {
  readonly a: ResolvedFeatureLinePoint;
  readonly b: ResolvedFeatureLinePoint;
  readonly lenMm: number;
  readonly slopePct: number;
}[] {
  const out: {
    readonly a: ResolvedFeatureLinePoint;
    readonly b: ResolvedFeatureLinePoint;
    readonly lenMm: number;
    readonly slopePct: number;
  }[] = [];
  if (pts.length < 2) return out;
  for (const [i, a] of pts.entries()) {
    const b = pts[i + 1] ?? (line.closed ? pts[0] : undefined);
    if (!b) break;
    const lenMm = Math.hypot(b.xMm - a.xMm, b.yMm - a.yMm);
    if (lenMm < 10) continue;
    const slopePct = (Math.abs(b.elevationMm - a.elevationMm) / lenMm) * 100;
    out.push({ a, b, lenMm, slopePct });
  }
  return out;
}

/** 1. Paved surfaces / feature lines flatter than `minPavedSlopePct` (default 0.5%). */
export function pavedSlopeFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  const units: UnitSystem = options?.units ?? "imperial";
  const minPct = options?.minPavedSlopePct ?? 0.5;
  const { featureLines } = readFeatureLines(elements);
  const out: GradingFinding[] = [];

  for (const line of featureLines) {
    if (!PAVED_SLOPE_ROLES.has(line.role)) continue;
    const pts = resolveFeatureLinePoints(line, elements);
    const segs = lineSegmentsOf(line, pts);
    let worst: (typeof segs)[number] | null = null;
    for (const seg of segs) {
      if (seg.slopePct < minPct - 1e-4 && (worst === null || seg.slopePct < worst.slopePct)) {
        worst = seg;
      }
    }
    if (!worst) continue;
    const reqFallMm = (minPct / 100) * worst.lenMm;
    const actualFallMm = Math.abs(worst.b.elevationMm - worst.a.elevationMm);
    const shortfallMm = Math.max(0, reqFallMm - actualFallMm);
    out.push({
      rule: PAVED_SLOPE_TOO_FLAT_RULE,
      severity: "warning",
      elementIds: [line.id],
      atMm: {
        x: (worst.a.xMm + worst.b.xMm) * 0.5,
        y: (worst.a.yMm + worst.b.yMm) * 0.5,
        z: (worst.a.elevationMm + worst.b.elevationMm) * 0.5,
      },
      message: clipMessage(
        `${line.name} (${line.role}) grades at ${worst.slopePct.toFixed(2)}%, flatter than the ${minPct.toFixed(1)}% paved minimum (${lengthText(shortfallMm, units, { round: "up" })} more fall needed)`,
      ),
      fix: `Steepen ${line.name} to at least ${minPct.toFixed(1)}% or add an intermediate low-point inlet`,
      citations: [PAVED_DRAINAGE_SLOPE_CITATION],
    });
  }
  return out;
}

/** 2. Turf / grass swale feature lines flatter than `minTurfSlopePct` (default 2.0%). */
export function turfSlopeFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  const units: UnitSystem = options?.units ?? "imperial";
  const minPct = options?.minTurfSlopePct ?? 2.0;
  const { featureLines } = readFeatureLines(elements);
  const out: GradingFinding[] = [];

  for (const line of featureLines) {
    if (line.role !== "swale") continue;
    const pts = resolveFeatureLinePoints(line, elements);
    const segs = lineSegmentsOf(line, pts);
    let worst: (typeof segs)[number] | null = null;
    for (const seg of segs) {
      if (seg.slopePct < minPct - 1e-4 && (worst === null || seg.slopePct < worst.slopePct)) {
        worst = seg;
      }
    }
    if (!worst) continue;
    const reqFallMm = (minPct / 100) * worst.lenMm;
    const actualFallMm = Math.abs(worst.b.elevationMm - worst.a.elevationMm);
    const shortfallMm = Math.max(0, reqFallMm - actualFallMm);
    out.push({
      rule: TURF_SLOPE_TOO_FLAT_RULE,
      severity: "warning",
      elementIds: [line.id],
      atMm: {
        x: (worst.a.xMm + worst.b.xMm) * 0.5,
        y: (worst.a.yMm + worst.b.yMm) * 0.5,
        z: (worst.a.elevationMm + worst.b.elevationMm) * 0.5,
      },
      message: clipMessage(
        `${line.name} swale slopes at ${worst.slopePct.toFixed(2)}%, flatter than the ${minPct.toFixed(1)}% turf minimum (${lengthText(shortfallMm, units, { round: "up" })} more fall needed)`,
      ),
      fix: `Increase ${line.name} swale slope to at least ${minPct.toFixed(1)}% or add an area drain`,
      citations: [TURF_DRAINAGE_SLOPE_CITATION],
    });
  }
  return out;
}

function nearRetainingOrCurb(
  xMm: number,
  yMm: number,
  wallSegs: readonly (readonly [Vec2, Vec2])[],
): boolean {
  for (const [a, b] of wallSegs) {
    if (pointToSegmentDist2d(xMm, yMm, a.x, a.y, b.x, b.y) <= 750) return true;
  }
  return false;
}

/** 3. Cut/fill banks and unretained grading faces steeper than `maxSlopeHToV` (default 3:1 / 33.33%). */
export function steepSlopeFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  const units: UnitSystem = options?.units ?? "imperial";
  const maxHToV = Math.max(0.1, options?.maxSlopeHToV ?? 3.0);
  const maxSlope = 1 / maxHToV;
  const maxSlopePct = maxSlope * 100;
  const { featureLines } = readFeatureLines(elements);
  const resolvedById = new Map<string, { readonly line: FeatureLine; readonly pts: readonly ResolvedFeatureLinePoint[] }>();
  const wallOrCurbSegs: [Vec2, Vec2][] = [];

  for (const line of featureLines) {
    const pts = resolveFeatureLinePoints(line, elements);
    resolvedById.set(line.id, { line, pts });
    if (RETAINING_OR_CURB_ROLES.has(line.role) && pts.length >= 2) {
      for (const [i, a] of pts.entries()) {
        const b = pts[i + 1] ?? (line.closed ? pts[0] : undefined);
        if (!b) break;
        wallOrCurbSegs.push([{ x: a.xMm, y: a.yMm }, { x: b.xMm, y: b.yMm }]);
      }
    }
  }

  const out: GradingFinding[] = [];

  // Check daylight bank transverse slopes against parent feature line + longitudinal slopes on earth feature lines.
  for (const { line, pts } of resolvedById.values()) {
    let worstSlope = 0;
    let worstAt: { readonly x: number; readonly y: number; readonly z: number } | null = null;
    let worstRiseMm = 0;

    if (line.role === "daylight" && line.parentFeatureLineId) {
      const parent = resolvedById.get(line.parentFeatureLineId);
      const parentEnd = parent?.pts.at(-1);
      if (parent && parentEnd) {
        for (const dl of pts) {
          // The slope runs square from the parent, which can have more or fewer points than its daylight line.
          const src = nearestOnLine(parent.line, parent.pts, dl) ?? parentEnd;
          const horizMm = Math.hypot(dl.xMm - src.xMm, dl.yMm - src.yMm);
          const dzMm = Math.abs(dl.elevationMm - src.elevationMm);
          if (horizMm < 10) continue;
          const s = dzMm / horizMm;
          if (s > maxSlope + 1e-4 && s > worstSlope) {
            worstSlope = s;
            worstRiseMm = dzMm;
            worstAt = {
              x: (dl.xMm + src.xMm) * 0.5,
              y: (dl.yMm + src.yMm) * 0.5,
              z: (dl.elevationMm + src.elevationMm) * 0.5,
            };
          }
        }
      }
    }

    if (SLOPED_EARTH_ROLES.has(line.role)) {
      for (const seg of lineSegmentsOf(line, pts)) {
        const s = seg.slopePct / 100;
        if (s > maxSlope + 1e-4 && s > worstSlope) {
          worstSlope = s;
          worstRiseMm = Math.abs(seg.b.elevationMm - seg.a.elevationMm);
          worstAt = {
            x: (seg.a.xMm + seg.b.xMm) * 0.5,
            y: (seg.a.yMm + seg.b.yMm) * 0.5,
            z: (seg.a.elevationMm + seg.b.elevationMm) * 0.5,
          };
        }
      }
    }

    if (worstAt) {
      const ratioStr = formatSlopeRatio(worstSlope);
      const maxRatioStr = formatSlopeRatio(maxSlope);
      out.push({
        rule: SLOPE_TOO_STEEP_RULE,
        severity: "warning",
        elementIds: line.parentFeatureLineId ? [line.id, line.parentFeatureLineId] : [line.id],
        atMm: worstAt,
        message: clipMessage(
          `${line.name} grades at ${ratioStr} (${(worstSlope * 100).toFixed(1)}% over ${lengthText(worstRiseMm, units)} rise), steeper than ${maxRatioStr} (${maxSlopePct.toFixed(1)}%) max`,
        ),
        fix: `Flatten ${line.name} to ${maxRatioStr} or gentler, or introduce a retaining wall`,
        citations: [EARTH_SLOPE_STABILITY_CITATION],
      });
    }
  }

  // Check proposed grading TIN faces not adjacent to retaining walls or curb faces.
  for (const surface of finishedGradingSurfaces(elements)) {
    if (surface.role !== "proposed") continue;
    const ptsMm = surface.points.map((p) => ({
      x: to(p.easting, "mm"),
      y: to(p.northing, "mm"),
      z: to(p.elevation, "mm"),
    }));
    let worstFaceSlope = 0;
    let worstFaceAt: { readonly x: number; readonly y: number; readonly z: number } | null = null;
    for (const f of surface.faces) {
      const a = ptsMm[f.a];
      const b = ptsMm[f.b];
      const c = ptsMm[f.c];
      if (!a || !b || !c) continue;
      const ux = b.x - a.x;
      const uy = b.y - a.y;
      const vx = c.x - a.x;
      const vy = c.y - a.y;
      const det = ux * vy - uy * vx;
      if (Math.abs(det) <= 10) continue;
      const dz1 = b.z - a.z;
      const dz2 = c.z - a.z;
      const riseX = (dz1 * vy - dz2 * uy) / det;
      const riseY = (ux * dz2 - vx * dz1) / det;
      const mag = Math.hypot(riseX, riseY);
      if (mag <= maxSlope + 1e-4) continue;
      const cx = (a.x + b.x + c.x) / 3;
      const cy = (a.y + b.y + c.y) / 3;
      if (nearRetainingOrCurb(cx, cy, wallOrCurbSegs)) continue;
      if (mag > worstFaceSlope) {
        worstFaceSlope = mag;
        worstFaceAt = { x: cx, y: cy, z: (a.z + b.z + c.z) / 3 };
      }
    }
    if (worstFaceAt) {
      const ratioStr = formatSlopeRatio(worstFaceSlope);
      const maxRatioStr = formatSlopeRatio(maxSlope);
      out.push({
        rule: SLOPE_TOO_STEEP_RULE,
        severity: "warning",
        elementIds: [surface.id],
        atMm: worstFaceAt,
        message: clipMessage(
          `${surface.name} has an unretained slope of ${ratioStr} (${(worstFaceSlope * 100).toFixed(1)}%), exceeding the ${maxRatioStr} (${maxSlopePct.toFixed(1)}%) limit`,
        ),
        fix: `Flatten grading in ${surface.name} to ${maxRatioStr} or gentler, or add a retaining wall`,
        citations: [EARTH_SLOPE_STABILITY_CITATION],
      });
    }
  }

  return out;
}

/** 4. ADA accessible stall/aisle, ramp, and route slope compliance (ADA Standards §405 & §502). */
export function adaSlopeFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  const maxStallPct = options?.maxAdaStallSlopePct ?? 2.0;
  const maxRampRunPct = options?.maxAdaRampRunningPct ?? 8.33;
  const maxRouteRunPct = options?.maxAdaRouteRunningPct ?? 5.0;
  const maxCrossPct = options?.maxAdaCrossSlopePct ?? 2.0;

  const { featureLines } = readFeatureLines(elements);
  const proposedSurfaces = finishedGradingSurfaces(elements).filter((s) => s.role === "proposed");
  const proposedEvaluators = proposedSurfaces
    .map((s) => {
      const el = elements[s.id];
      return el ? { id: s.id, evaluator: gradingSurfaceQuery(el) } : null;
    })
    .filter((e): e is { readonly id: string; readonly evaluator: NonNullable<ReturnType<typeof gradingSurfaceQuery>> } =>
      e !== null && e.evaluator !== null,
    );

  const out: GradingFinding[] = [];

  for (const line of featureLines) {
    if (line.role !== "ada_stall" && line.role !== "ada_ramp" && line.role !== "ada_route") continue;
    const pts = resolveFeatureLinePoints(line, elements);
    const segs = lineSegmentsOf(line, pts);
    const centroid =
      pts.length > 0
        ? {
            x: pts.reduce((acc, p) => acc + p.xMm, 0) / pts.length,
            y: pts.reduce((acc, p) => acc + p.yMm, 0) / pts.length,
            z: pts.reduce((acc, p) => acc + p.elevationMm, 0) / pts.length,
          }
        : { x: 0, y: 0, z: 0 };

    if (line.role === "ada_stall") {
      let maxFoundPct = 0;
      let atMm = centroid;
      let relatedSurfaceId: string | undefined;

      for (const seg of segs) {
        if (seg.slopePct > maxFoundPct) {
          maxFoundPct = seg.slopePct;
          atMm = {
            x: (seg.a.xMm + seg.b.xMm) * 0.5,
            y: (seg.a.yMm + seg.b.yMm) * 0.5,
            z: (seg.a.elevationMm + seg.b.elevationMm) * 0.5,
          };
        }
      }
      if (line.crossSlopePct !== undefined && Math.abs(line.crossSlopePct) > maxFoundPct) {
        maxFoundPct = Math.abs(line.crossSlopePct);
        atMm = centroid;
      }
      for (const { id: surfId, evaluator } of proposedEvaluators) {
        const slope = evaluator.slopeAt?.(centroid.x, centroid.y) ?? null;
        if (slope && slope.magnitude * 100 > maxFoundPct) {
          maxFoundPct = slope.magnitude * 100;
          relatedSurfaceId = surfId;
          atMm = centroid;
        }
      }
      if (maxFoundPct > maxStallPct + 1e-3) {
        out.push({
          rule: ADA_SLOPE_VIOLATION_RULE,
          severity: "error",
          elementIds: relatedSurfaceId ? [line.id, relatedSurfaceId] : [line.id],
          atMm,
          message: clipMessage(
            `ADA stall/aisle ${line.name} slopes at ${maxFoundPct.toFixed(2)}%, exceeding the ${maxStallPct.toFixed(1)}% ADA §502 maximum in any direction`,
          ),
          fix: `Regrade ${line.name} so every direction stays at or below ${maxStallPct.toFixed(1)}%`,
          citations: [ADA_STANDARDS_405_502_CITATION],
        });
      }
      continue;
    }

    const maxRunPct = line.role === "ada_ramp" ? maxRampRunPct : maxRouteRunPct;
    let worstSeg: (typeof segs)[number] | null = null;
    for (const seg of segs) {
      if (seg.slopePct > maxRunPct + 1e-3 && (worstSeg === null || seg.slopePct > worstSeg.slopePct)) {
        worstSeg = seg;
      }
    }
    if (worstSeg) {
      const clauseLabel = line.role === "ada_ramp" ? "ADA §405.2 ramp" : "ADA §403.3 route";
      out.push({
        rule: ADA_SLOPE_VIOLATION_RULE,
        severity: "error",
        elementIds: [line.id],
        atMm: {
          x: (worstSeg.a.xMm + worstSeg.b.xMm) * 0.5,
          y: (worstSeg.a.yMm + worstSeg.b.yMm) * 0.5,
          z: (worstSeg.a.elevationMm + worstSeg.b.elevationMm) * 0.5,
        },
        message: clipMessage(
          `${line.name} running slope is ${worstSeg.slopePct.toFixed(2)}%, exceeding the ${maxRunPct.toFixed(2)}% ${clauseLabel} limit`,
        ),
        fix:
          line.role === "ada_ramp"
            ? `Lengthen ramp ${line.name} or add a landing so running slope is at most ${maxRampRunPct.toFixed(2)}%`
            : `Flatten route ${line.name} to ${maxRouteRunPct.toFixed(1)}% or less, or design it as a compliant ADA ramp`,
        citations: [ADA_STANDARDS_405_502_CITATION],
      });
    }

    if (line.crossSlopePct !== undefined && Math.abs(line.crossSlopePct) > maxCrossPct + 1e-3) {
      out.push({
        rule: ADA_SLOPE_VIOLATION_RULE,
        severity: "error",
        elementIds: [line.id],
        atMm: centroid,
        message: clipMessage(
          `${line.name} cross slope is ${Math.abs(line.crossSlopePct).toFixed(2)}%, exceeding the ${maxCrossPct.toFixed(1)}% ADA §405.3 maximum`,
        ),
        fix: `Reduce ${line.name} cross slope to ${maxCrossPct.toFixed(1)}% or less`,
        citations: [ADA_STANDARDS_405_502_CITATION],
      });
    }
  }

  return out;
}

/** How far out from the wall still counts as beside it, so a slab edge or curb doesn't hide the ground at its foot. */
const WALLSIDE_MM = 300;
const PROFILE_TOLERANCE_MM = 1e-6;

interface GradePoint {
  readonly distanceMm: number;
  readonly elevationMm: number;
}

/** The lowest ground beside the wall, or null when lower ground farther out (a swale, or a plain fall) carries water off. */
function wallsideLow(profile: readonly SurfaceProfilePiece[] | null, distMm: number): GradePoint | null {
  // The minimum of each linear stretch is at an endpoint. Reuse the indexed
  // terrain section so a narrow swale between fixed samples is still seen.
  let beside: GradePoint | null = null;
  let beyond = Infinity;
  let coveredTo = 0;
  for (const segment of profile ?? []) {
    if (segment.conflicting || segment.fromMm > coveredTo + PROFILE_TOLERANCE_MM) return null;
    coveredTo = segment.toMm;
    for (const [distance, z] of [[segment.fromMm, segment.fromElevationMm], [segment.toMm, segment.toElevationMm]] as const) {
      if (distance <= WALLSIDE_MM + PROFILE_TOLERANCE_MM) {
        // Endpoints are ordered. Keep the nearest point on a level stretch.
        if (!beside || z < beside.elevationMm - PROFILE_TOLERANCE_MM) beside = { distanceMm: distance, elevationMm: z };
      } else beyond = Math.min(beyond, z);
    }
  }
  return coveredTo >= distMm - PROFILE_TOLERANCE_MM && beside && beyond >= beside.elevationMm - 1 ? beside : null;
}

/** 5. Positive drainage check around every `building_pad` feature line against proposed grading TINs. */
export function padDrainageFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  const units: UnitSystem = options?.units ?? "imperial";
  const checkOffsetMm = Math.max(250, options?.padCheckOffsetMm ?? 1524);
  const { featureLines } = readFeatureLines(elements);
  const pads = featureLines.filter((fl) => fl.role === "building_pad" && fl.vertices.length >= 3);
  if (pads.length === 0) return [];

  const proposedSurfaces = finishedGradingSurfaces(elements).filter((s) => s.role === "proposed");
  if (proposedSurfaces.length === 0) return [];

  const surfaceEvaluators = proposedSurfaces
    .map((s) => {
      const el = elements[s.id];
      const evaluator = el ? gradingSurfaceQuery(el) : null;
      return evaluator ? { surface: s, evaluator } : null;
    })
    .filter((entry): entry is { readonly surface: GradingSurface; readonly evaluator: NonNullable<ReturnType<typeof gradingSurfaceQuery>> } =>
      entry !== null,
    );

  const out: GradingFinding[] = [];

  for (const pad of pads) {
    const pts = resolveFeatureLinePoints(pad, elements);
    if (pts.length < 3) continue;
    const poly2d: Vec2[] = pts.map((p) => ({ x: p.xMm, y: p.yMm }));
    const ccw = polygonSignedArea2d(poly2d) >= 0;

    for (const { surface, evaluator } of surfaceEvaluators) {
      let worstRiseMm = 0;
      let worstDistMm = checkOffsetMm;
      let worstAt: { readonly x: number; readonly y: number; readonly z: number } | null = null;

      for (const [i, a] of pts.entries()) {
        const b = pts[i + 1] ?? pts[0];
        if (!b) break;
        const dx = b.xMm - a.xMm;
        const dy = b.yMm - a.yMm;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 100) continue;
        const ux = dx / segLen;
        const uy = dy / segLen;
        // For CCW polygon, outward normal is right (uy, -ux); for CW, left (-uy, ux).
        const nx = ccw ? uy : -uy;
        const ny = ccw ? -ux : ux;

        const fractions = segLen > 6000 ? [0.25, 0.5, 0.75] : [0.5];
        for (const t of fractions) {
          const ex = a.xMm + dx * t;
          const ey = a.yMm + dy * t;
          const zPad = a.elevationMm + (b.elevationMm - a.elevationMm) * t;
          // Sample outward at checkOffsetMm (fallback to 500 mm near surface edges).
          let dist = checkOffsetMm;
          let zOut = evaluator.elevationAt(ex + nx * dist, ey + ny * dist);
          if (zOut === null) {
            dist = 500;
            zOut = evaluator.elevationAt(ex + nx * dist, ey + ny * dist);
          }
          if (zOut === null) continue;
          const low = wallsideLow(surfaceProfileAlong([evaluator], { x: ex, y: ey }, { x: ex + nx * dist, y: ey + ny * dist }), dist);
          // Rise and run must start at the same point. A tie keeps the pad as the origin.
          const start = low && low.elevationMm < zPad - PROFILE_TOLERANCE_MM ? low : { elevationMm: zPad, distanceMm: 0 };
          const riseTowardPadMm = zOut - start.elevationMm;
          const runMm = dist - start.distanceMm;
          if (runMm > PROFILE_TOLERANCE_MM && riseTowardPadMm > 1 && riseTowardPadMm > worstRiseMm) {
            worstRiseMm = riseTowardPadMm;
            worstDistMm = runMm;
            worstAt = { x: ex, y: ey, z: zPad };
          }
        }
      }

      if (worstAt) {
        const slopePct = (worstRiseMm / worstDistMm) * 100;
        out.push({
          rule: PAD_DRAINAGE_TOWARD_BUILDING_RULE,
          severity: "error",
          elementIds: [pad.id, surface.id],
          atMm: worstAt,
          message: clipMessage(
            `${surface.name} rises ${lengthText(worstRiseMm, units)} over ${lengthText(worstDistMm, units)} (${slopePct.toFixed(1)}%) outside ${pad.name}, draining runoff toward the building`,
          ),
          fix: `Lower proposed grade outside ${pad.name} or add a perimeter swale to achieve positive drainage away from the pad`,
          citations: [BUILDING_POSITIVE_DRAINAGE_CITATION],
        });
      }
    }
  }

  return out;
}

interface ParcelPolygon {
  readonly id: string;
  readonly name: string;
  readonly outline: readonly Vec2[];
}

function readParcelPolygons(elements: Elements): ParcelPolygon[] {
  const parcels: ParcelPolygon[] = [];
  const { featureLines } = readFeatureLines(elements);
  for (const fl of featureLines) {
    if (fl.role !== "parcel_boundary" || fl.vertices.length < 3) continue;
    parcels.push({
      id: fl.id,
      name: fl.name,
      outline: fl.vertices.map((v) => ({ x: v.xMm, y: v.yMm })),
    });
  }

  // Also read any `site.parcel` element that carries an outline/polygon/points array.
  for (const el of Object.values(elements)) {
    if (String(el.kind) !== "site.parcel") continue;
    const raw = storedFields(el);
    const arr = Array.isArray(raw.outline)
      ? raw.outline
      : Array.isArray(raw.polygon)
        ? raw.polygon
        : Array.isArray(raw.points)
          ? raw.points
          : null;
    if (!arr || arr.length < 3) continue;
    const outline: Vec2[] = [];
    for (const pt of arr) {
      if (typeof pt !== "object" || pt === null) continue;
      const p = pt as { x?: unknown; y?: unknown; xMm?: unknown; yMm?: unknown };
      const x = typeof p.x === "number" ? p.x : typeof p.xMm === "number" ? p.xMm : NaN;
      const y = typeof p.y === "number" ? p.y : typeof p.yMm === "number" ? p.yMm : NaN;
      if (Number.isFinite(x) && Number.isFinite(y)) outline.push({ x, y });
    }
    if (outline.length >= 3) {
      parcels.push({
        id: el.id,
        name: typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name : el.id,
        outline,
      });
    }
  }
  return parcels;
}

/** 6. Daylight feature line vertices extending outside parcel boundary polygons. */
export function daylightOutsideParcelFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  const units: UnitSystem = options?.units ?? "imperial";
  const tolMm = Math.max(0, options?.parcelToleranceMm ?? 5);
  const parcels = readParcelPolygons(elements);
  if (parcels.length === 0) return [];

  const { featureLines } = readFeatureLines(elements);
  const daylights = featureLines.filter((fl) => fl.role === "daylight");
  if (daylights.length === 0) return [];

  const out: GradingFinding[] = [];

  for (const dl of daylights) {
    const pts = resolveFeatureLinePoints(dl, elements);
    let outsideCount = 0;
    let worstExcursionMm = 0;
    let worstAt: { readonly x: number; readonly y: number; readonly z: number } | null = null;
    let nearestParcel: ParcelPolygon | null = null;

    for (const p of pts) {
      let insideAny = false;
      let minDistToParcel = Infinity;
      let closestParcel: ParcelPolygon | null = null;
      for (const parcel of parcels) {
        if (pointInPolygon2d(p.xMm, p.yMm, parcel.outline)) {
          insideAny = true;
          break;
        }
        const d = distanceToPolygonBoundary2d(p.xMm, p.yMm, parcel.outline);
        if (d <= tolMm) {
          insideAny = true;
          break;
        }
        if (d < minDistToParcel) {
          minDistToParcel = d;
          closestParcel = parcel;
        }
      }
      if (!insideAny) {
        outsideCount += 1;
        if (minDistToParcel > worstExcursionMm) {
          worstExcursionMm = minDistToParcel;
          worstAt = { x: p.xMm, y: p.yMm, z: p.elevationMm };
          nearestParcel = closestParcel;
        }
      }
    }

    if (outsideCount > 0 && worstAt && nearestParcel) {
      out.push({
        rule: DAYLIGHT_OUTSIDE_PARCEL_RULE,
        severity: "error",
        elementIds: [dl.id, nearestParcel.id],
        atMm: worstAt,
        message: clipMessage(
          `${dl.name} extends ${lengthText(worstExcursionMm, units, { round: "up" })} outside ${nearestParcel.name} (${outsideCount} ${outsideCount === 1 ? "vertex" : "vertices"})`,
        ),
        fix: `Steepen daylight slope, adjust pad elevation, or add a retaining wall so ${dl.name} ties in inside ${nearestParcel.name}`,
        citations: [PARCEL_DAYLIGHT_BOUNDARY_CITATION],
      });
    }
  }

  return out;
}

/** Drafting finding only: no assertion of hydraulic or downstream drainage. */
export function pondingFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  return findingsForPonding(readSurfacePonding(elements, options?.minPondingDepthMm), options);
}

function findingsForPonding(ponding: readonly SurfacePonding[], options?: GradingCheckOptions): GradingFinding[] {
  const out: GradingFinding[] = [];
  for (const { surfaceId, surfaceName, relatedSurfaceIds, atMm, result } of ponding) {
    if (result.status === "not-proven") {
      out.push({
        rule: WATER_TRAPPED_RULE, severity: "warning", elementIds: [surfaceId, ...relatedSurfaceIds],
        atMm: atMm ?? { x: 0, y: 0, z: 0 },
        subject: "ponding-scope",
        ...(atMm === null ? { unlocated: true } : {}),
        message: clipMessage(`Water trapping not proven${atMm === null ? " (unlocated)" : ""}: ${result.reason ?? surfaceName}`),
        fix: "Check the proposed surface inventory, triangle geometry and inlet rim elevations.",
        citations: [],
      });
      continue;
    }
    for (const pocket of result.pockets) {
      if (pocket.classification !== "ponding" && pocket.classification !== "not-proven") continue;
      const message = pocket.classification === "not-proven"
        ? `${surfaceName}: water trapping not proven (${pocket.unknownReasons?.join("; ") ?? "incomplete surface evidence"})`
        : `${surfaceName}: trapped water ${lengthText(pocket.depthMm, options?.units ?? "imperial")} deep (drafting check)`;
      out.push({
        rule: WATER_TRAPPED_RULE, severity: "warning", elementIds: [surfaceId],
        atMm: pocket.lowPoint, message: clipMessage(message),
        subject: `pocket:${pocket.lowPoint.x},${pocket.lowPoint.y},${pocket.lowPoint.z}:${pocket.spillMm}`,
        fix: "Review this low point, spill route and inlet rim; downstream drainage and non-terrain barriers were not checked.",
        citations: [],
      });
    }
  }
  return out;
}

/** The slope, ADA and parcel checks, without the ponding solve. */
function slopeFindings(elements: Elements, options?: GradingCheckOptions): GradingFinding[] {
  return [
    ...pavedSlopeFindings(elements, options),
    ...turfSlopeFindings(elements, options),
    ...steepSlopeFindings(elements, options),
    ...adaSlopeFindings(elements, options),
    ...padDrainageFindings(elements, options),
    ...daylightOutsideParcelFindings(elements, options),
  ];
}

/** Run grading, ADA and ponding checks over a model's elements. */
export function evaluateGradingChecks(elements: Elements, options?: GradingCheckOptions): readonly GradingFinding[] {
  return evaluateGradingDiagnostics(elements, options).findings;
}

/** Report the quantities and findings from the same surface inventory. */
export function evaluateGradingDiagnostics(elements: Elements, options?: GradingCheckOptions, pondingUnavailable?: string) {
  const ponding = readSurfacePonding(elements, options?.minPondingDepthMm, pondingUnavailable);
  return { ponding, findings: [...slopeFindings(elements, options), ...findingsForPonding(ponding, options)] };
}

interface CachedGradingLint {
  readonly units: UnitSystem;
  readonly byElement: ReadonlyMap<string, readonly GradingFinding[]>;
}

const gradingCache = new WeakMap<Elements, CachedGradingLint>();

function gradingFindingsForModel(model: Pick<ModelState, "elements" | "settings">): CachedGradingLint {
  const elements = model.elements;
  const units = unitSystemOf(model);
  const hit = gradingCache.get(elements);
  if (hit && hit.units === units) return hit;

  // Ponding has its own rule and depth setting. Solving it here too would push that rule's answer out of the cache.
  const all = slopeFindings(elements, { units });
  const byElement = new Map<string, GradingFinding[]>();
  for (const f of all) {
    const primaryId = f.elementIds[0];
    if (!primaryId) continue;
    const list = byElement.get(primaryId);
    if (list) list.push(f);
    else byElement.set(primaryId, [f]);
  }
  const entry: CachedGradingLint = { units, byElement };
  gradingCache.set(elements, entry);
  return entry;
}

const mmToFt = (mm: number): number => to(qty("length", mm, "mm"), "ft");

function emitRuleFindings(ctx: RuleContext, el: BimElement, ruleId: GradingRuleId): void {
  const cached = gradingFindingsForModel(ctx.model);
  const list = cached.byElement.get(el.id);
  if (!list) return;
  for (const f of list) {
    if (f.rule !== ruleId) continue;
    emitGradingFinding(ctx, el, f);
  }
}

function emitGradingFinding(ctx: RuleContext, el: BimElement, f: GradingFinding): void {
  ctx.emit({
    rule: f.rule,
    severity: f.severity,
    elementIds: f.elementIds,
    ...(f.subject ? { subject: f.subject } : {}),
    at: {
      level: f.unlocated ? "Unlocated" : ctx.levelNameOf(el),
      x_ft: mmToFt(f.atMm.x),
      y_ft: mmToFt(f.atMm.y),
      z_ft: mmToFt(f.atMm.z),
    },
    message: f.message,
  });
}

export const PAVED_SLOPE_TOO_FLAT: RuleDef = {
  id: PAVED_SLOPE_TOO_FLAT_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Paved grading feature line flatter than minimum drainage slope",
  scope: "element",
  kinds: [FEATURE_LINE_KIND],
  reads: [GRADING_SURFACE_KIND],
  run(ctx, el) {
    if (String(el.kind) !== FEATURE_LINE_KIND) return;
    emitRuleFindings(ctx, el, PAVED_SLOPE_TOO_FLAT_RULE);
  },
};

export const TURF_SLOPE_TOO_FLAT: RuleDef = {
  id: TURF_SLOPE_TOO_FLAT_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Turf or swale grading flatter than 2.0% minimum slope",
  scope: "element",
  kinds: [FEATURE_LINE_KIND],
  reads: [GRADING_SURFACE_KIND],
  run(ctx, el) {
    if (String(el.kind) !== FEATURE_LINE_KIND) return;
    emitRuleFindings(ctx, el, TURF_SLOPE_TOO_FLAT_RULE);
  },
};

export const SLOPE_TOO_STEEP: RuleDef = {
  id: SLOPE_TOO_STEEP_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Cut or fill grading slope steeper than 3:1 maximum",
  scope: "element",
  kinds: [FEATURE_LINE_KIND, GRADING_SURFACE_KIND],
  reads: [FEATURE_LINE_KIND, GRADING_SURFACE_KIND],
  run(ctx, el) {
    const k = String(el.kind);
    if (k !== FEATURE_LINE_KIND && k !== GRADING_SURFACE_KIND) return;
    emitRuleFindings(ctx, el, SLOPE_TOO_STEEP_RULE);
  },
};

export const ADA_SLOPE_VIOLATION: RuleDef = {
  id: ADA_SLOPE_VIOLATION_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "error",
  title: "ADA accessible stall, route, or ramp exceeds maximum slope",
  scope: "element",
  kinds: [FEATURE_LINE_KIND],
  reads: [GRADING_SURFACE_KIND],
  run(ctx, el) {
    if (String(el.kind) !== FEATURE_LINE_KIND) return;
    emitRuleFindings(ctx, el, ADA_SLOPE_VIOLATION_RULE);
  },
};

export const PAD_DRAINAGE_TOWARD_BUILDING: RuleDef = {
  id: PAD_DRAINAGE_TOWARD_BUILDING_RULE,
  version: 2,
  pack: CIVIL_PACK_ID,
  severity: "error",
  title: "Proposed grade slopes toward building pad instead of away",
  scope: "element",
  kinds: [FEATURE_LINE_KIND],
  reads: [GRADING_SURFACE_KIND],
  run(ctx, el) {
    if (String(el.kind) !== FEATURE_LINE_KIND) return;
    emitRuleFindings(ctx, el, PAD_DRAINAGE_TOWARD_BUILDING_RULE);
  },
};

export const DAYLIGHT_OUTSIDE_PARCEL: RuleDef = {
  id: DAYLIGHT_OUTSIDE_PARCEL_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "error",
  title: "Daylight grading extends outside the parcel boundary",
  scope: "element",
  kinds: [FEATURE_LINE_KIND],
  reads: [FEATURE_LINE_KIND, "site.parcel"],
  run(ctx, el) {
    if (String(el.kind) !== FEATURE_LINE_KIND) return;
    emitRuleFindings(ctx, el, DAYLIGHT_OUTSIDE_PARCEL_RULE);
  },
};

export const WATER_TRAPPED: RuleDef = {
  id: WATER_TRAPPED_RULE,
  version: 1,
  pack: CIVIL_PACK_ID,
  severity: "warning",
  title: "Potential trapped surface water or incomplete ponding evidence",
  scope: "element",
  kinds: [GRADING_SURFACE_KIND],
  reads: [GRADING_SURFACE_KIND, "part", "slab"],
  params: {
    minPondingDepthMm: { type: "number", default: DEFAULT_PONDING_DEPTH_MM, min: 0, unit: "mm", description: "Report trapped water deeper than this drafting threshold (not a code limit)." },
  },
  run(ctx, el) {
    if (String(el.kind) !== GRADING_SURFACE_KIND) return;
    const configured = ctx.params.minPondingDepthMm;
    const threshold = typeof configured === "number" ? configured : DEFAULT_PONDING_DEPTH_MM;
    const findings = ctx.once("civil.water_trapped", () => pondingFindings(ctx.model.elements, { units: unitSystemOf(ctx.model), minPondingDepthMm: threshold }));
    for (const f of findings) if (f.elementIds[0] === el.id) emitGradingFinding(ctx, el, f);
  },
};

/** Civil grading and ADA slope compliance lint rules. */
export const GRADING_LINT_RULES: readonly RuleDef[] = [
  PAVED_SLOPE_TOO_FLAT,
  TURF_SLOPE_TOO_FLAT,
  SLOPE_TOO_STEEP,
  ADA_SLOPE_VIOLATION,
  PAD_DRAINAGE_TOWARD_BUILDING,
  DAYLIGHT_OUTSIDE_PARCEL,
  WATER_TRAPPED,
];
