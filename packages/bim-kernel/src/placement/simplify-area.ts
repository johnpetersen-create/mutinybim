import { cornerAt, signedPolygonArea } from "./area-pieces";
import type { Vec2 } from "../types";
import { areaRingsProblem } from "./area-holes";

/**
 * An area's outline and holes with fewer corners, for one that has more than a placement takes or repeats a corner:
 * corners on a straight line, or a hair from one another, taken out. Only when every corner of the original lies
 * within `toleranceMm` of the new rings and the net area moves by at most `areaShare`; else null, so nothing is
 * changed past what the caller allows. Each ring is simplified with the smallest step that works (0.01 mm first), so
 * as much of the drawn shape as possible is kept.
 */

export interface SimplifyAreaLimits {
  /** The most corners a ring may keep. */
  readonly maxPoints: number;
  /** Every original corner lies this close to its ring afterwards, mm. */
  readonly toleranceMm: number;
  /** The net area (outline less holes) moves by at most this share of itself. */
  readonly areaShare: number;
}

export interface SimplifiedArea {
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  /** The farthest any original corner lies from the new rings, mm. */
  readonly deviationMm: number;
  /** How far the net area moved, as a share of the original's. */
  readonly areaShare: number;
}

/** The steps tried, mm, smallest first. Each is used only while it is within the caller's tolerance. */
const STEPS_MM = [0.01, 0.1, 0.5, 1, 2, 5, 10, 20, 50];

function toSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
}

/** Douglas–Peucker on an open chain, keeping both ends: the indices kept. */
function chain(points: readonly Vec2[], from: number, to: number, step: number, keep: boolean[]): void {
  const stack: [number, number][] = [[from, to]];
  for (let span = stack.pop(); span; span = stack.pop()) {
    const [i, j] = span;
    const a = cornerAt(points, i), b = cornerAt(points, j);
    let far = -1;
    let most = step;
    for (let k = i + 1; k < j; k++) {
      const d = toSegment(cornerAt(points, k), a, b);
      if (d > most) {
        most = d;
        far = k;
      }
    }
    if (far < 0) continue;
    keep[far] = true;
    stack.push([i, far], [far, j]);
  }
}

/** A closed ring simplified at `step`: split at its first corner and the corner farthest from it. */
function ring(points: readonly Vec2[], step: number): Vec2[] {
  const n = points.length;
  if (n <= 3) return [...points];
  const first = cornerAt(points, 0);
  const fromFirst = (k: number) => {
    const p = cornerAt(points, k);
    return Math.hypot(p.x - first.x, p.y - first.y);
  };
  let far = 1;
  let farthest = fromFirst(1);
  for (let k = 2; k < n; k++) {
    const d = fromFirst(k);
    if (d > farthest) {
      farthest = d;
      far = k;
    }
  }
  const keep = new Array<boolean>(n + 1).fill(false);
  keep[0] = keep[far] = keep[n] = true;
  const closed = [...points, first];
  chain(closed, 0, far, step, keep);
  chain(closed, far, n, step, keep);
  return points.filter((_, i) => keep[i]);
}

/** The farthest any of `points` lies from the closed `ring`, stopping once past `limit`. */
function deviation(points: readonly Vec2[], kept: readonly Vec2[], limit: number): number {
  let worst = 0;
  for (const p of points) {
    let best = Infinity;
    for (let i = 0; i < kept.length && best > 0; i++) best = Math.min(best, toSegment(p, cornerAt(kept, i), cornerAt(kept, (i + 1) % kept.length)));
    worst = Math.max(worst, best);
    if (worst > limit) return worst;
  }
  return worst;
}

const net = (outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]): number => Math.abs(signedPolygonArea(outline)) - holes.reduce((s, h) => s + Math.abs(signedPolygonArea(h)), 0);

export function simplifyArea(outline: readonly Vec2[], holes: readonly (readonly Vec2[])[], limits: SimplifyAreaLimits): SimplifiedArea | null {
  const before = net(outline, holes);
  if (!(before > 0)) return null;
  for (const step of STEPS_MM) {
    if (step > limits.toleranceMm) break;
    const o = ring(outline, step);
    const simplified = holes.map((drawn) => ({ drawn, kept: ring(drawn, step) }));
    const h = simplified.map(({ kept }) => kept);
    if ([o, ...h].some((r) => r.length < 3 || r.length > limits.maxPoints)) continue;
    if (areaRingsProblem(o, h)) continue;
    const share = Math.abs(net(o, h) - before) / before;
    if (share > limits.areaShare) continue;
    let worst = deviation(outline, o, limits.toleranceMm);
    for (const { drawn, kept } of simplified) {
      if (worst > limits.toleranceMm) break;
      worst = Math.max(worst, deviation(drawn, kept, limits.toleranceMm));
    }
    if (worst > limits.toleranceMm) continue;
    return { outline: o, holes: h, deviationMm: worst, areaShare: share };
  }
  return null;
}
