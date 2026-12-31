import {
  areaConvexPieces,
  areaRingsProblem,
  insetPlanOutline,
  outlineAreaMm2,
  planAreaCoverage,
  polygonAreaAndCentroid,
  type Vec2,
} from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { evaluateSiteYieldInternal, type SiteYieldResult } from "./site-yield";

/**
 * Site yield study → reviewable block massing plan (#2268, later step 1).
 *
 * Reuses `evaluateSiteYieldInternal` directly (single source of truth: zero
 * duplicated zoning, step-back, coverage, FAR, or storey-height math) and
 * turns each active storey's target gross floor area into a clean, valid
 * plan polygon strictly inside the parcel's buildable setback boundary (and
 * inside the storey below it, so the union footprint never exceeds coverage
 * and upper storeys never overhang lower ones).
 *
 * Fail-closed: if the yield study is `blocked`, has missing inputs, produces
 * zero storeys or zero floor area, or cannot produce a valid contained
 * footprint, returns `{ state: "refused", study, reasons }` so the script kit
 * stages zero elements.
 *
 * Pure: reads zones only, writes nothing.
 */

export const SITE_YIELD_MASSING_READ_ID = "civil.site_yield_massing_plan";

/** Minimum meaningful floor area (1 mm²) below which a FAR-exhausted upper storey gets no slab. */
const MIN_STOREY_AREA_MM2 = 1;
const ROUND_FACTOR = 1000;

export interface SiteYieldMassingStoreyPlan {
  readonly storey: number;
  readonly elevationFromMm: number;
  readonly floorToFloorMm: number;
  readonly stepBack: string | null;
  readonly outline: readonly Vec2[];
  readonly targetAreaMm2: number;
  readonly actualAreaMm2: number;
}

export type SiteYieldMassingPlan =
  | {
    readonly state: "refused";
    readonly study: SiteYieldResult;
    readonly reasons: readonly string[];
  }
  | {
    readonly state: "ready";
    readonly study: SiteYieldResult;
    readonly parcelLevelId: string | null;
    readonly maxHeightMm: number;
    readonly storeys: readonly SiteYieldMassingStoreyPlan[];
    readonly roof: {
      readonly outline: readonly Vec2[];
      readonly offsetMm: number;
    };
  };

/** Round coordinates to 0.001 mm, matching `bim-kernel`'s `roundVec` so containment checks match stored slabs bit for bit. */
function roundPoly(pts: readonly Vec2[]): Vec2[] {
  return pts.map((p) => ({
    x: Math.round(p.x * ROUND_FACTOR) / ROUND_FACTOR,
    y: Math.round(p.y * ROUND_FACTOR) / ROUND_FACTOR,
  }));
}

function isContained(candidate: readonly Vec2[], boundary: readonly Vec2[]): boolean {
  if (candidate.length < 3 || areaRingsProblem(candidate)) return false;
  const cov = planAreaCoverage({ outline: candidate }, [], [{ outline: boundary }]);
  return typeof cov !== "string" && measureIn(cov.uncoveredArea, "mm2") === 0;
}

function isContainedWithinArea(
  candidate: readonly Vec2[],
  boundary: readonly Vec2[],
  maxAreaMm2: number,
  areaTolMm2 = 0,
): { readonly ok: true; readonly areaMm2: number } | { readonly ok: false } {
  if (!isContained(candidate, boundary)) return { ok: false };
  const areaMm2 = outlineAreaMm2(candidate);
  if (!Number.isFinite(areaMm2) || areaMm2 <= 0) return { ok: false };
  if (areaMm2 > maxAreaMm2 + areaTolMm2) return { ok: false };
  return { ok: true, areaMm2 };
}

function bboxMinSpan(pts: readonly Vec2[]): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return Math.min(maxX - minX, maxY - minY);
}

function scaleAboutPoint(pts: readonly Vec2[], center: Vec2, scale: number): Vec2[] {
  return pts.map((p) => ({
    x: center.x + (p.x - center.x) * scale,
    y: center.y + (p.y - center.y) * scale,
  }));
}

function tryScaleToArea(
  poly: readonly Vec2[],
  center: Vec2,
  boundary: readonly Vec2[],
  targetMm2: number,
): { readonly outline: readonly Vec2[]; readonly areaMm2: number } | null {
  const polyArea = outlineAreaMm2(poly);
  if (polyArea <= 0 || targetMm2 > polyArea) return null;
  const baseScale = Math.sqrt(targetMm2 / polyArea);
  for (const safety of [1, 1 - 1e-6, 1 - 1e-5, 1 - 1e-4, 1 - 1e-3]) {
    const s = baseScale * safety;
    if (s <= 0) continue;
    const candidate = roundPoly(scaleAboutPoint(poly, center, s));
    const check = isContainedWithinArea(candidate, boundary, targetMm2);
    if (check.ok) return { outline: candidate, areaMm2: check.areaMm2 };
  }
  return null;
}

/**
 * Produces a valid, rounded plan polygon strictly inside `boundary` whose area
 * matches `targetMm2` without exceeding it.
 *
 * 1. Exact/fast path when `parent` already fits `targetMm2` and `boundary`.
 * 2. Concentric uniform inward inset (`insetPlanOutline` + binary search),
 *    preserving architectural form for rectangles and concave (L-shape) lots.
 * 3. Homothetic scaling of the deepest valid inset (or its largest convex
 *    piece for concave shapes) when the target area is smaller than the
 *    deepest non-degenerate inset (e.g. a small FAR penthouse floorplate).
 */
function fitPolygonToTargetArea(
  parent: readonly Vec2[],
  boundary: readonly Vec2[],
  targetMm2: number,
  display: "imperial" | "metric",
): { readonly outline: readonly Vec2[]; readonly areaMm2: number } | null {
  const epsArea = 4 * Number.EPSILON * Math.max(targetMm2, 1);

  // 1. Fast path: `parent` itself (after 0.001 mm rounding) already fits `targetMm2` and stays inside `boundary`.
  const roundedParent = roundPoly(parent);
  const direct = isContainedWithinArea(roundedParent, boundary, targetMm2, epsArea);
  if (direct.ok && direct.areaMm2 >= targetMm2 * (1 - 1e-6)) {
    return { outline: roundedParent, areaMm2: direct.areaMm2 };
  }

  // If `parent` is right at `targetMm2` (within float noise) but rounding nudged a vertex 0.0005 mm across an angled
  // derived-setback edge, try a tiny micrometer inward nudge before running full binary search.
  const parentArea = outlineAreaMm2(parent);
  if (parentArea <= targetMm2 + epsArea) {
    for (const nudgeMm of [0.002, 0.01, 0.05, 0.25]) {
      const nudged = insetPlanOutline(parent, nudgeMm, display);
      if (!nudged.ok) break;
      const cand = roundPoly(nudged.points);
      const check = isContainedWithinArea(cand, boundary, targetMm2, epsArea);
      if (check.ok) return { outline: cand, areaMm2: check.areaMm2 };
    }
  }

  // 2. Binary search on uniform inward inset `insetPlanOutline(parent, d)`.
  const maxHalfSpan = bboxMinSpan(parent) / 2;
  let maxValidD = 0;
  let deepest: { readonly outline: readonly Vec2[]; readonly areaMm2: number } | null = null;

  if (maxHalfSpan > 0) {
    let lo = 0;
    let hi = maxHalfSpan;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      const res = insetPlanOutline(parent, mid, display);
      if (res.ok) {
        const cand = roundPoly(res.points);
        if (isContained(cand, boundary)) {
          maxValidD = mid;
          deepest = { outline: cand, areaMm2: outlineAreaMm2(cand) };
          lo = mid;
          continue;
        }
      }
      hi = mid;
    }
  }

  if (deepest !== null && deepest.areaMm2 <= targetMm2) {
    // Target area lies inside `[deepest.areaMm2, parentArea]`: binary-search exact inset depth.
    let lo = 0;
    let hi = maxValidD;
    let best: { readonly outline: readonly Vec2[]; readonly areaMm2: number } = deepest;
    for (let i = 0; i < 52; i++) {
      const mid = (lo + hi) / 2;
      const res = insetPlanOutline(parent, mid, display);
      if (!res.ok) {
        hi = mid;
        continue;
      }
      const cand = roundPoly(res.points);
      const check = isContainedWithinArea(cand, boundary, targetMm2);
      if (check.ok) {
        best = { outline: cand, areaMm2: check.areaMm2 };
        hi = mid;
      } else {
        lo = mid;
      }
    }
    if (best.areaMm2 >= targetMm2 * 0.995) return best;
  }

  // 3. Fallback: scale the deepest valid inset (or its largest convex piece) about an interior point.
  const base = deepest ? deepest.outline : parent;
  const { centroid } = polygonAreaAndCentroid(base);
  if (centroid) {
    const scaled = tryScaleToArea(base, centroid, boundary, targetMm2);
    if (scaled) return scaled;
  }

  const pieces = areaConvexPieces(base)
    .map((pts) => ({ pts, areaMm2: outlineAreaMm2(pts) }))
    .filter((p) => p.areaMm2 > 0)
    .sort((a, b) => b.areaMm2 - a.areaMm2);
  const largest = pieces[0];
  if (largest) {
    const largestCenter = polygonAreaAndCentroid(largest.pts).centroid;
    if (largestCenter) {
      if (largest.areaMm2 >= targetMm2) {
        const scaledPiece = tryScaleToArea(largest.pts, largestCenter, boundary, targetMm2);
        if (scaledPiece) return scaledPiece;
      }
      const scaledBase = tryScaleToArea(base, largestCenter, boundary, targetMm2);
      if (scaledBase) return scaledBase;
    }
  }

  return null;
}

/**
 * Pure planner backing `civil.yieldMassing`: works the exact `civil.yieldStudy`
 * and builds per-storey footprints strictly inside the setback envelope.
 */
export function evaluateSiteYieldMassingPlan(
  model: ModelState,
  input: unknown,
  scope?: PackReadScope,
): SiteYieldMassingPlan | { readonly refused: string } {
  const internal = evaluateSiteYieldInternal(model, input, scope);
  if ("refused" in internal) return internal;

  const { study, parcelLevelId, maxHeightMm, buildableOutline, activeTierOutlines } = internal;
  if (study.state === "blocked") {
    return { state: "refused", study, reasons: study.reasons };
  }
  if (study.missing.length > 0) {
    return { state: "refused", study, reasons: study.reasons };
  }
  if (study.storeys === null || study.storeys <= 0) {
    const detail = study.steps.find((s) => s.label === "Storeys under the height cap")?.value ?? "0 storeys fit under the height cap";
    return { state: "refused", study, reasons: [`The site yield study produces no storeys to mass: ${detail}.`] };
  }
  if (study.grossAreaMm2 === null || study.grossAreaMm2 <= MIN_STOREY_AREA_MM2 || !study.storeyBreakdown) {
    return {
      state: "refused",
      study,
      reasons: study.reasons.length > 0 ? study.reasons : ["The site yield study produces no buildable floor area to mass."],
    };
  }
  if (!buildableOutline || buildableOutline.length < 3 || outlineAreaMm2(buildableOutline) <= MIN_STOREY_AREA_MM2 || maxHeightMm === null) {
    return {
      state: "refused",
      study,
      reasons: study.reasons.length > 0 ? study.reasons : ["The setbacks leave no buildable footprint on this parcel."],
    };
  }

  const storeys: SiteYieldMassingStoreyPlan[] = [];
  let prevOutline: readonly Vec2[] = buildableOutline;

  for (const row of study.storeyBreakdown) {
    // Skip upper storeys with zero allocated gross area (when FAR exhausts capacity on lower storeys).
    if (row.grossAreaMm2 <= MIN_STOREY_AREA_MM2) continue;

    // Pick the active exact inset-tier outline if one applies on this storey and stays inside the storey below.
    let parent: readonly Vec2[] = prevOutline;
    let activeInsetOutline: readonly Vec2[] | null = null;
    for (const tier of activeTierOutlines) {
      if (tier.fromStorey <= row.storey) activeInsetOutline = tier.outline;
    }
    if (activeInsetOutline && isContained(activeInsetOutline, prevOutline)) {
      parent = activeInsetOutline;
    }

    const fitted = fitPolygonToTargetArea(parent, prevOutline, row.grossAreaMm2, study.display);
    if (!fitted) {
      return {
        state: "refused",
        study,
        reasons: [`Could not derive a valid floor polygon inside the setback envelope for storey ${row.storey}.`],
      };
    }

    storeys.push({
      storey: row.storey,
      elevationFromMm: row.elevationFromMm,
      floorToFloorMm: row.floorToFloorMm,
      stepBack: row.stepBack,
      outline: fitted.outline,
      targetAreaMm2: row.grossAreaMm2,
      actualAreaMm2: fitted.areaMm2,
    });
    prevOutline = fitted.outline;
  }

  const topStorey = storeys.at(-1);
  if (!topStorey) {
    return { state: "refused", study, reasons: ["The site yield study produced no active floor storeys to mass."] };
  }

  const roofOffsetMm = topStorey.elevationFromMm + topStorey.floorToFloorMm;
  return {
    state: "ready",
    study,
    parcelLevelId,
    maxHeightMm,
    storeys,
    roof: {
      outline: topStorey.outline,
      offsetMm: roofOffsetMm,
    },
  };
}

export const CIVIL_SITE_YIELD_MASSING_PLAN_READ = {
  id: SITE_YIELD_MASSING_READ_ID,
  label: "Plan a reviewable block massing directly from a parcel's site yield study (per-storey polygons inside setbacks, coverage, height and FAR)",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateSiteYieldMassingPlan(model, input, scope);
  },
} satisfies PackReadDef;
