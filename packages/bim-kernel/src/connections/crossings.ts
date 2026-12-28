import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../display-units";
import { elementsOfKind } from "../store";
import type { RunSegment } from "../routing/types";
import type { BimElement, Vec2 } from "../types";
import { segmentCenterlineZMm, segmentOuterDiameterMm, segmentPlanWidthMm } from "./regimes/from-model";

/**
 * Spatial-indexed 3D run-to-run crossing clearance and profile projection.
 *
 * Uses a uniform 2D grid over `elementsOfKind(elements, "run_segment")` so
 * crossing detection stays O(N) on large models without O(N^2) pairwise scans.
 * Trade-neutral: callers supply system-kind filters and clearance rules.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type RunCrossingKind = "crossing" | "parallel";
export type RunCrossingAbove = "a" | "b" | "clash";

export interface RunCrossing {
  /** Whether the two segments cross in plan or run close enough to check horizontal separation. */
  readonly kind: RunCrossingKind;
  readonly segmentAId: string;
  readonly segmentBId: string;
  readonly systemKindA: string | null;
  readonly systemKindB: string | null;
  /** Crossing point (or midpoint of closest approach) in plan coordinates, mm. */
  readonly pointMm: Vec2;
  /** Distance along segment A from its `start`, in mm. */
  readonly stationAMm: number;
  /** Distance along segment B from its `start`, in mm. */
  readonly stationBMm: number;
  /** Centerline Z elevation of segment A at the crossing/closest point, mm. */
  readonly centerlineZAMm: number;
  /** Centerline Z elevation of segment B at the crossing/closest point, mm. */
  readonly centerlineZBMm: number;
  /** Outer diameter (vertical envelope) of segment A, mm. */
  readonly outerDiameterAMm: number;
  /** Outer diameter (vertical envelope) of segment B, mm. */
  readonly outerDiameterBMm: number;
  /** Edge-to-edge clear vertical space between outer walls in mm (negative = overlap/clash). */
  readonly verticalClearanceMm: number;
  /** Edge-to-edge clear horizontal space between outer walls in mm (0 at a plan crossing, negative = horizontal overlap). */
  readonly horizontalClearanceMm: number;
  /** Which segment is above the other, or `"clash"` when their 3D outer envelopes intersect. */
  readonly above: RunCrossingAbove;
}

export interface RunCrossingOptions {
  /** Restrict segment A to these system kinds. Absent: all run segments. */
  readonly systemKindsA?: readonly string[];
  /** Restrict segment B to these system kinds. Absent: all run segments. */
  readonly systemKindsB?: readonly string[];
  /**
   * When positive, also detect non-crossing / parallel pairs whose horizontal
   * wall-to-wall clearance is below this threshold (mm).
   */
  readonly minHorizontalClearanceMm?: number;
  /** Skip pairs that link directly to each other or share a linked endpoint/branch element (default: true). */
  readonly excludeConnected?: boolean;
  /** Include pairs belonging to the same `systemId` (default: true). */
  readonly includeSameSystem?: boolean;
  /** Override the uniform 2D spatial grid cell size in mm. */
  readonly cellSizeMm?: number;
  /** Optional override for a segment's outer diameter (vertical & horizontal envelope) in mm. */
  readonly outerDiameterMm?: (segment: RunSegment, elements: Elements) => number | undefined;
  /** Optional override for a segment's centerline Z elevation at `t` in [0, 1], in mm. */
  readonly centerlineZMm?: (segment: RunSegment, t: number, elements: Elements) => number | undefined;
}

export interface CrossingClearanceRules {
  /** Minimum required vertical clear space between outer walls at a crossing, mm. */
  readonly minVerticalMm: number;
  /** Minimum required horizontal clear space between outer walls for parallel runs, mm. */
  readonly minHorizontalMm?: number;
  /** Units for plain-English violation messages (defaults to imperial). */
  readonly units?: UnitSystem;
}

export interface CrossingProfileProjection {
  /** Station along the reference run segment, mm. */
  readonly stationMm: number;
  /** Centerline elevation of the crossing run, mm. */
  readonly elevationMm: number;
  /** Outer diameter (vertical envelope) of the crossing run, mm. */
  readonly diameterMm: number;
}

export type CrossingViolationKind = "clash" | "vertical_clearance" | "horizontal_clearance";

export interface CrossingClearanceViolation {
  readonly crossing: RunCrossing;
  readonly kind: CrossingViolationKind;
  readonly actualClearanceMm: number;
  readonly requiredClearanceMm: number;
  readonly shortfallMm: number;
  readonly message: string;
  /** Profile-projection coordinates of segment B plotted along segment A's profile. */
  readonly profileA: CrossingProfileProjection;
  /** Profile-projection coordinates of segment A plotted along segment B's profile. */
  readonly profileB: CrossingProfileProjection;
  /** Convenience profile projection along segment A (station of crossing on A, elevation & diameter of B). */
  readonly stationMm: number;
  readonly elevationMm: number;
  readonly diameterMm: number;
}

const EPS = 1e-6;
const PARALLEL_EPS = 1e-9;
const CELL_STRIDE = 1_048_576; // 2^20; safe exact integer keys for |cx|, |cy| < 2^25
const CELL_OFFSET = 524_288;
const MAX_AABB_CELLS_BEFORE_DDA = 36;

interface PreparedSegment {
  readonly index: number;
  readonly seg: RunSegment;
  readonly systemKind: string | null;
  readonly inA: boolean;
  readonly inB: boolean;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly dx: number;
  readonly dy: number;
  readonly lengthMm: number;
  readonly odMm: number;
  readonly halfWidthMm: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly linkStart: string | null;
  readonly linkEnd: string | null;
  readonly branches: ReadonlySet<string> | null;
}

function systemKindOf(elements: Elements, seg: RunSegment): string | null {
  const sys = elements[seg.systemId];
  return sys?.kind === "mep_system" ? sys.systemKind : null;
}

function areConnected(a: PreparedSegment, b: PreparedSegment): boolean {
  const aId = a.seg.id;
  const bId = b.seg.id;
  if (a.linkStart === bId || a.linkEnd === bId || b.linkStart === aId || b.linkEnd === aId) return true;
  if (a.linkStart !== null && (a.linkStart === b.linkStart || a.linkStart === b.linkEnd)) return true;
  if (a.linkEnd !== null && (a.linkEnd === b.linkStart || a.linkEnd === b.linkEnd)) return true;
  if (a.branches !== null && ((b.linkStart !== null && a.branches.has(b.linkStart)) || (b.linkEnd !== null && a.branches.has(b.linkEnd)))) {
    return true;
  }
  if (b.branches !== null && ((a.linkStart !== null && b.branches.has(a.linkStart)) || (a.linkEnd !== null && b.branches.has(a.linkEnd)))) {
    return true;
  }
  return false;
}

function cellKey(cx: number, cy: number): number | string {
  if (cx >= -CELL_OFFSET && cx < CELL_OFFSET && cy >= -CELL_OFFSET && cy < CELL_OFFSET) {
    return (cx + CELL_OFFSET) * CELL_STRIDE + (cy + CELL_OFFSET);
  }
  return `${cx},${cy}`;
}

function clamp01(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

function pointToSegmentClosest(
  px: number,
  py: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  lenSq: number,
): { readonly t: number; readonly x: number; readonly y: number; readonly distSq: number } {
  const t = lenSq > 1e-12 ? clamp01(((px - x0) * dx + (py - y0) * dy) / lenSq) : 0;
  const cx = x0 + t * dx;
  const cy = y0 + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return { t, x: cx, y: cy, distSq: ex * ex + ey * ey };
}

interface PlanRelation {
  readonly kind: RunCrossingKind;
  readonly tA: number;
  readonly tB: number;
  readonly pointMm: Vec2;
  readonly centerDistMm: number;
}

function segmentPlanRelation(a: PreparedSegment, b: PreparedSegment): PlanRelation {
  const cross = a.dx * b.dy - a.dy * b.dx;
  const lenProd = a.lengthMm * b.lengthMm;
  const rx = b.x0 - a.x0;
  const ry = b.y0 - a.y0;

  if (lenProd > 1e-12 && Math.abs(cross) > PARALLEL_EPS * lenProd) {
    const tA = (rx * b.dy - ry * b.dx) / cross;
    const tB = (rx * a.dy - ry * a.dx) / cross;
    if (tA >= -1e-9 && tA <= 1 + 1e-9 && tB >= -1e-9 && tB <= 1 + 1e-9) {
      const ca = clamp01(tA);
      const cb = clamp01(tB);
      return {
        kind: "crossing",
        tA: ca,
        tB: cb,
        pointMm: { x: a.x0 + ca * a.dx, y: a.y0 + ca * a.dy },
        centerDistMm: 0,
      };
    }
  }

  // Parallel or near-parallel overlapping segments: evaluate at midpoint of overlapping projection.
  if (lenProd > 1e-12 && Math.abs(cross) <= 1e-5 * lenProd) {
    const ux = a.dx / a.lengthMm;
    const uy = a.dy / a.lengthMm;
    const p0 = (b.x0 - a.x0) * ux + (b.y0 - a.y0) * uy;
    const p1 = (b.x1 - a.x0) * ux + (b.y1 - a.y0) * uy;
    const lo = Math.max(0, Math.min(p0, p1));
    const hi = Math.min(a.lengthMm, Math.max(p0, p1));
    if (hi >= lo - 1e-6) {
      const sMid = (lo + hi) / 2;
      const tA = clamp01(sMid / a.lengthMm);
      const pax = a.x0 + tA * a.dx;
      const pay = a.y0 + tA * a.dy;
      const bLenSq = b.dx * b.dx + b.dy * b.dy;
      const onB = pointToSegmentClosest(pax, pay, b.x0, b.y0, b.dx, b.dy, bLenSq);
      const dist = Math.sqrt(onB.distSq);
      return {
        kind: dist <= EPS ? "crossing" : "parallel",
        tA,
        tB: onB.t,
        pointMm: { x: (pax + onB.x) / 2, y: (pay + onB.y) / 2 },
        centerDistMm: dist,
      };
    }
  }

  // General non-crossing closest points between two 2D segments: minimum of the four endpoint projections.
  const aLenSq = a.dx * a.dx + a.dy * a.dy;
  const bLenSq = b.dx * b.dx + b.dy * b.dy;

  const c1 = pointToSegmentClosest(a.x0, a.y0, b.x0, b.y0, b.dx, b.dy, bLenSq);
  let bestDistSq = c1.distSq;
  let bestTA = 0;
  let bestTB = c1.t;
  let bestAX = a.x0;
  let bestAY = a.y0;
  let bestBX = c1.x;
  let bestBY = c1.y;

  const c2 = pointToSegmentClosest(a.x1, a.y1, b.x0, b.y0, b.dx, b.dy, bLenSq);
  if (c2.distSq < bestDistSq) {
    bestDistSq = c2.distSq;
    bestTA = 1;
    bestTB = c2.t;
    bestAX = a.x1;
    bestAY = a.y1;
    bestBX = c2.x;
    bestBY = c2.y;
  }

  const c3 = pointToSegmentClosest(b.x0, b.y0, a.x0, a.y0, a.dx, a.dy, aLenSq);
  if (c3.distSq < bestDistSq) {
    bestDistSq = c3.distSq;
    bestTA = c3.t;
    bestTB = 0;
    bestAX = c3.x;
    bestAY = c3.y;
    bestBX = b.x0;
    bestBY = b.y0;
  }

  const c4 = pointToSegmentClosest(b.x1, b.y1, a.x0, a.y0, a.dx, a.dy, aLenSq);
  if (c4.distSq < bestDistSq) {
    bestDistSq = c4.distSq;
    bestTA = c4.t;
    bestTB = 1;
    bestAX = c4.x;
    bestAY = c4.y;
    bestBX = b.x1;
    bestBY = b.y1;
  }

  const dist = Math.sqrt(bestDistSq);
  return {
    kind: dist <= EPS ? "crossing" : "parallel",
    tA: bestTA,
    tB: bestTB,
    pointMm: { x: (bestAX + bestBX) / 2, y: (bestAY + bestBY) / 2 },
    centerDistMm: dist,
  };
}

function chooseCellSizeMm(items: readonly PreparedSegment[], minHorizontalClearanceMm: number): number {
  if (items.length === 0) return 5_000;
  const spans: number[] = [];
  for (const item of items) {
    spans.push(Math.max(item.maxX - item.minX, item.maxY - item.minY));
  }
  spans.sort((a, b) => a - b);
  const median = spans[Math.floor(spans.length / 2)] ?? 5_000;
  const floor = Math.max(1_000, minHorizontalClearanceMm * 2);
  return Math.min(50_000, Math.max(floor, median));
}

function insertIntoGrid(grid: Map<number | string, number[]>, item: PreparedSegment, inflateMm: number, cellSize: number): void {
  const minCx = Math.floor((item.minX - inflateMm) / cellSize);
  const maxCx = Math.floor((item.maxX + inflateMm) / cellSize);
  const minCy = Math.floor((item.minY - inflateMm) / cellSize);
  const maxCy = Math.floor((item.maxY + inflateMm) / cellSize);
  const spanX = maxCx - minCx + 1;
  const spanY = maxCy - minCy + 1;

  const pushCell = (cx: number, cy: number) => {
    const key = cellKey(cx, cy);
    const bucket = grid.get(key);
    if (bucket) bucket.push(item.index);
    else grid.set(key, [item.index]);
  };

  if (spanX * spanY <= MAX_AABB_CELLS_BEFORE_DDA) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        pushCell(cx, cy);
      }
    }
    return;
  }

  // Long diagonal segment: step along the segment centerline and cover inflated neighborhoods without filling the full AABB.
  const steps = Math.max(1, Math.ceil(item.lengthMm / (cellSize * 0.5)));
  const rCells = Math.ceil(inflateMm / cellSize);
  const visited = new Set<number | string>();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx0 = Math.floor((item.x0 + t * item.dx) / cellSize);
    const cy0 = Math.floor((item.y0 + t * item.dy) / cellSize);
    for (let ox = -rCells; ox <= rCells; ox++) {
      for (let oy = -rCells; oy <= rCells; oy++) {
        const cx = cx0 + ox;
        const cy = cy0 + oy;
        const key = cellKey(cx, cy);
        if (visited.has(key)) continue;
        visited.add(key);
        const bucket = grid.get(key);
        if (bucket) bucket.push(item.index);
        else grid.set(key, [item.index]);
      }
    }
  }
}

/**
 * Find 3D run-to-run plan crossings (and optional parallel horizontal-proximity pairs)
 * using a uniform 2D spatial grid over `elementsOfKind(elements, "run_segment")`.
 */
export function findRunCrossings(elements: Elements, opts: RunCrossingOptions = {}): RunCrossing[] {
  const setA = opts.systemKindsA ? new Set(opts.systemKindsA) : null;
  const setB = opts.systemKindsB ? new Set(opts.systemKindsB) : null;
  const checkHorizontal = opts.minHorizontalClearanceMm !== undefined && opts.minHorizontalClearanceMm > 0;
  const minHoriz = checkHorizontal ? (opts.minHorizontalClearanceMm ?? 0) : 0;
  const excludeConnected = opts.excludeConnected ?? true;
  const includeSameSystem = opts.includeSameSystem ?? true;

  const segments = elementsOfKind(elements, "run_segment");
  const prepared: PreparedSegment[] = [];

  for (const seg of segments) {
    const sysKind = systemKindOf(elements, seg);
    const inA = setA === null || (sysKind !== null && setA.has(sysKind));
    const inB = setB === null || (sysKind !== null && setB.has(sysKind));
    if (!inA && !inB) continue;
    const dx = seg.end.x - seg.start.x;
    const dy = seg.end.y - seg.start.y;
    const lengthMm = Math.hypot(dx, dy);
    const customOd = opts.outerDiameterMm?.(seg, elements);
    const odMm = customOd !== undefined && Number.isFinite(customOd) && customOd >= 0 ? customOd : segmentOuterDiameterMm(seg);
    const widthMm = customOd !== undefined && Number.isFinite(customOd) && customOd >= 0 ? customOd : segmentPlanWidthMm(seg);
    prepared.push({
      index: prepared.length,
      seg,
      systemKind: sysKind,
      inA,
      inB,
      x0: seg.start.x,
      y0: seg.start.y,
      x1: seg.end.x,
      y1: seg.end.y,
      dx,
      dy,
      lengthMm,
      odMm,
      halfWidthMm: widthMm / 2,
      minX: Math.min(seg.start.x, seg.end.x),
      maxX: Math.max(seg.start.x, seg.end.x),
      minY: Math.min(seg.start.y, seg.end.y),
      maxY: Math.max(seg.start.y, seg.end.y),
      linkStart: seg.links.start?.elementId ?? null,
      linkEnd: seg.links.end?.elementId ?? null,
      branches: seg.branches.length > 0 ? new Set(seg.branches) : null,
    });
  }

  const n = prepared.length;
  if (n < 2) return [];

  const cellSize = opts.cellSizeMm !== undefined && opts.cellSizeMm > 0 ? opts.cellSizeMm : chooseCellSizeMm(prepared, minHoriz);
  const grid = new Map<number | string, number[]>();
  const halfHoriz = minHoriz / 2;

  for (const item of prepared) {
    const inflate = checkHorizontal ? halfHoriz + item.halfWidthMm : 0;
    insertIntoGrid(grid, item, inflate, cellSize);
  }

  const zOf = (item: PreparedSegment, t: number): number => {
    const custom = opts.centerlineZMm?.(item.seg, t, elements);
    if (custom !== undefined && Number.isFinite(custom)) return custom;
    return segmentCenterlineZMm(item.seg, t, elements, item.odMm);
  };

  const tested = new Set<number>();
  const out: RunCrossing[] = [];

  for (const bucket of grid.values()) {
    const len = bucket.length;
    if (len < 2) continue;
    for (let p = 0; p < len; p++) {
      const i = bucket[p];
      const itemI = i === undefined ? undefined : prepared[i];
      if (i === undefined || !itemI) throw new Error("The crossing search lost one of its runs.");
      for (let q = p + 1; q < len; q++) {
        const j = bucket[q];
        if (j === undefined) throw new Error("The crossing search lost one of its runs.");
        if (i === j) continue;
        const lo = i < j ? i : j;
        const hi = i < j ? j : i;
        const pairKey = lo * n + hi;
        if (tested.has(pairKey)) continue;
        tested.add(pairKey);

        const itemJ = prepared[j];
        if (!itemJ) throw new Error("The crossing search lost one of its runs.");
        let a: PreparedSegment;
        let b: PreparedSegment;
        if (itemI.inA && itemJ.inB) {
          a = itemI;
          b = itemJ;
        } else if (itemJ.inA && itemI.inB) {
          a = itemJ;
          b = itemI;
        } else {
          continue;
        }

        if (!includeSameSystem && a.seg.systemId === b.seg.systemId) continue;
        if (excludeConnected && areConnected(a, b)) continue;

        const pad = checkHorizontal ? minHoriz + a.halfWidthMm + b.halfWidthMm : EPS;
        if (a.maxX + pad < b.minX || b.maxX + pad < a.minX || a.maxY + pad < b.minY || b.maxY + pad < a.minY) {
          continue;
        }

        const rel = segmentPlanRelation(a, b);
        const horizontalClearanceMm = rel.kind === "crossing" ? 0 : rel.centerDistMm - (a.halfWidthMm + b.halfWidthMm);
        if (rel.kind === "parallel" && (!checkHorizontal || horizontalClearanceMm >= minHoriz - EPS)) {
          continue;
        }

        const zA = zOf(a, rel.tA);
        const zB = zOf(b, rel.tB);
        const verticalClearanceMm = Math.abs(zA - zB) - (a.odMm / 2 + b.odMm / 2);
        const isClash = rel.kind === "crossing" ? verticalClearanceMm < -EPS : horizontalClearanceMm < -EPS && verticalClearanceMm < -EPS;
        const above: RunCrossingAbove = isClash ? "clash" : zA >= zB ? "a" : "b";

        out.push({
          kind: rel.kind,
          segmentAId: a.seg.id,
          segmentBId: b.seg.id,
          systemKindA: a.systemKind,
          systemKindB: b.systemKind,
          pointMm: rel.pointMm,
          stationAMm: rel.tA * a.lengthMm,
          stationBMm: rel.tB * b.lengthMm,
          centerlineZAMm: zA,
          centerlineZBMm: zB,
          outerDiameterAMm: a.odMm,
          outerDiameterBMm: b.odMm,
          verticalClearanceMm,
          horizontalClearanceMm,
          above,
        });
      }
    }
  }

  return out;
}

/**
 * Evaluate detected crossings and parallel proximities against minimum vertical and
 * optional horizontal clearance rules, returning structured violations with plain-English
 * messages and profile-projection coordinates.
 */
export function evaluateCrossingClearances(
  crossings: readonly RunCrossing[],
  rules: CrossingClearanceRules,
): CrossingClearanceViolation[] {
  const units = rules.units ?? DEFAULT_UNIT_SYSTEM;
  const len = (mm: number): string => lengthText(mm, units);
  const violations: CrossingClearanceViolation[] = [];

  for (const c of crossings) {
    const profileA: CrossingProfileProjection = {
      stationMm: c.stationAMm,
      elevationMm: c.centerlineZBMm,
      diameterMm: c.outerDiameterBMm,
    };
    const profileB: CrossingProfileProjection = {
      stationMm: c.stationBMm,
      elevationMm: c.centerlineZAMm,
      diameterMm: c.outerDiameterAMm,
    };

    if (c.kind === "crossing") {
      if (c.verticalClearanceMm < -EPS) {
        const overlap = -c.verticalClearanceMm;
        const shortfall = rules.minVerticalMm - c.verticalClearanceMm;
        violations.push({
          crossing: c,
          kind: "clash",
          actualClearanceMm: c.verticalClearanceMm,
          requiredClearanceMm: rules.minVerticalMm,
          shortfallMm: shortfall,
          message: `Run ${c.segmentAId} clashes with run ${c.segmentBId} by ${len(overlap)} vertically at station ${len(c.stationAMm)}; at least ${lengthText(rules.minVerticalMm, units, { round: "up" })} vertical clearance is required`,
          profileA,
          profileB,
          stationMm: profileA.stationMm,
          elevationMm: profileA.elevationMm,
          diameterMm: profileA.diameterMm,
        });
      } else if (c.verticalClearanceMm + EPS < rules.minVerticalMm) {
        const shortfall = rules.minVerticalMm - c.verticalClearanceMm;
        violations.push({
          crossing: c,
          kind: "vertical_clearance",
          actualClearanceMm: c.verticalClearanceMm,
          requiredClearanceMm: rules.minVerticalMm,
          shortfallMm: shortfall,
          message: `Run ${c.segmentAId} crosses run ${c.segmentBId} with ${len(c.verticalClearanceMm)} vertical clearance; needs ${lengthText(rules.minVerticalMm, units, { round: "up" })} (${lengthText(shortfall, units, { round: "up" })} more)`,
          profileA,
          profileB,
          stationMm: profileA.stationMm,
          elevationMm: profileA.elevationMm,
          diameterMm: profileA.diameterMm,
        });
      }
      continue;
    }

    // Parallel / non-crossing horizontal proximity.
    if (c.horizontalClearanceMm < -EPS && c.verticalClearanceMm < -EPS) {
      const req = rules.minHorizontalMm ?? rules.minVerticalMm;
      const shortfall = req - c.horizontalClearanceMm;
      violations.push({
        crossing: c,
        kind: "clash",
        actualClearanceMm: c.horizontalClearanceMm,
        requiredClearanceMm: req,
        shortfallMm: shortfall,
        message: `Run ${c.segmentAId} clashes with adjacent run ${c.segmentBId} horizontally and vertically at station ${len(c.stationAMm)}`,
        profileA,
        profileB,
        stationMm: profileA.stationMm,
        elevationMm: profileA.elevationMm,
        diameterMm: profileA.diameterMm,
      });
    } else if (rules.minHorizontalMm !== undefined && c.horizontalClearanceMm + EPS < rules.minHorizontalMm) {
      const shortfall = rules.minHorizontalMm - c.horizontalClearanceMm;
      violations.push({
        crossing: c,
        kind: "horizontal_clearance",
        actualClearanceMm: c.horizontalClearanceMm,
        requiredClearanceMm: rules.minHorizontalMm,
        shortfallMm: shortfall,
        message: `Run ${c.segmentAId} passes within ${len(c.horizontalClearanceMm)} horizontally of run ${c.segmentBId}; needs ${lengthText(rules.minHorizontalMm, units, { round: "up" })} (${lengthText(shortfall, units, { round: "up" })} more)`,
        profileA,
        profileB,
        stationMm: profileA.stationMm,
        elevationMm: profileA.elevationMm,
        diameterMm: profileA.diameterMm,
      });
    }
  }

  return violations;
}

/**
 * Project every crossing involving `segmentId` onto that segment's profile coordinates,
 * sorted ascending by `stationMm`.
 */
export function crossingProfileProjections(
  crossings: readonly RunCrossing[],
  segmentId: string,
): readonly (CrossingProfileProjection & { readonly otherSegmentId: string; readonly crossing: RunCrossing })[] {
  const out: Array<CrossingProfileProjection & { readonly otherSegmentId: string; readonly crossing: RunCrossing }> = [];
  for (const c of crossings) {
    if (c.segmentAId === segmentId) {
      out.push({
        stationMm: c.stationAMm,
        elevationMm: c.centerlineZBMm,
        diameterMm: c.outerDiameterBMm,
        otherSegmentId: c.segmentBId,
        crossing: c,
      });
    } else if (c.segmentBId === segmentId) {
      out.push({
        stationMm: c.stationBMm,
        elevationMm: c.centerlineZAMm,
        diameterMm: c.outerDiameterAMm,
        otherSegmentId: c.segmentAId,
        crossing: c,
      });
    }
  }
  out.sort((a, b) => a.stationMm - b.stationMm);
  return out;
}
