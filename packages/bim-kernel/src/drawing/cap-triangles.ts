import type { Vec2 } from "../types";

/**
 * Caps of upright prisms with openings: a floor slab with a stair hole, a
 * ceiling round an atrium. The holes are bridged into the outline, then the
 * one ring is ear-clipped, so every triangle corner is a corner of the
 * outline or of a hole. The mesh export, printed 3D views, mesh files
 * and the 3D view's cut walls all fill their faces here, so they agree. In mm.
 */

/** Signed area, positive counter-clockwise. */
export function signedArea2(points: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as Vec2;
    const b = points[(i + 1) % points.length] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

const cross2 = (o: Vec2, a: Vec2, b: Vec2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Drop repeated points and a closing point equal to the first. */
export function cleanRing2(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && first && last && Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) out.pop();
  return out;
}

function inTriangle2(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  return cross2(a, b, p) >= -1e-9 && cross2(b, c, p) >= -1e-9 && cross2(c, a, p) >= -1e-9;
}

/** Within this of a line (mm), a point is on it. Rounding puts corners that line up a hair to one side or the other. */
const ON_LINE_MM = 1e-6;

/** `inTriangle2`, counting a point within `ON_LINE_MM` of a side as inside. */
function nearTriangle2(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const within = (u: Vec2, v: Vec2) => cross2(u, v, p) >= -ON_LINE_MM * Math.hypot(v.x - u.x, v.y - u.y);
  return within(a, b) && within(b, c) && within(c, a);
}

/** Whether a straight bridge between two points is clear of a ring: no edge crosses it and no corner but its own ends lies on it. */
function bridgeClears(ring: readonly Vec2[], from: Vec2, to: Vec2): boolean {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const ux = (to.x - from.x) / length;
  const uy = (to.y - from.y) / length;
  const off = (p: Vec2) => ux * (p.y - from.y) - uy * (p.x - from.x);
  const along = (p: Vec2) => ux * (p.x - from.x) + uy * (p.y - from.y);
  let a = ring[ring.length - 1] as Vec2;
  let offA = off(a);
  for (const b of ring) {
    const offB = off(b);
    if (Math.abs(offB) <= ON_LINE_MM) {
      const s = along(b);
      if (s > ON_LINE_MM && s < length - ON_LINE_MM) return false;
    } else if (Math.abs(offA) > ON_LINE_MM && offA > 0 !== offB > 0) {
      const s = along(a) + ((along(b) - along(a)) * offA) / (offA - offB);
      if (s > 0 && s < length) return false;
    }
    a = b;
    offA = offB;
  }
  return true;
}

/** Whether `p` lies inside the corner at `i` of a counter-clockwise ring: between its two edges, on the ring's inner side. */
function facesFrom(ring: readonly Vec2[], i: number, p: Vec2): boolean {
  const before = ring[(i + ring.length - 1) % ring.length] as Vec2;
  const at = ring[i] as Vec2;
  const after = ring[(i + 1) % ring.length] as Vec2;
  const arriving = cross2(before, at, p) > 0;
  const leaving = cross2(at, after, p) > 0;
  return cross2(before, at, after) > 0 ? arriving && leaving : arriving || leaving;
}

/** Merge interior holes into an outer CCW ring via visible bridge edges (Eberly method). */
export function mergeHolesIntoRing(outerRaw: readonly Vec2[], holesRaw: readonly (readonly Vec2[])[]): Vec2[] {
  let outer = cleanRing2(outerRaw);
  if (outer.length < 3) return [];
  if (signedArea2(outer) < 0) outer = [...outer].reverse();

  const holes: Vec2[][] = [];
  for (const raw of holesRaw) {
    let h = cleanRing2(raw);
    if (h.length < 3) continue;
    if (signedArea2(h) > 0) h = [...h].reverse(); // CW hole
    holes.push(h);
  }
  if (holes.length === 0) return outer;

  // Sort holes by rightmost X descending so each bridge only crosses previously unprocessed holes' exteriors.
  const ranked = holes
    .map((h) => {
      let maxIdx = 0;
      for (let i = 1; i < h.length; i++) {
        if ((h[i] as Vec2).x > (h[maxIdx] as Vec2).x) maxIdx = i;
      }
      return { h, maxIdx, maxX: (h[maxIdx] as Vec2).x };
    })
    .sort((a, b) => b.maxX - a.maxX);

  const waiting = [...ranked];
  let putBack = 0;
  for (let hole = waiting.shift(); hole; hole = waiting.shift()) {
    const { h, maxIdx } = hole;
    const m = h[maxIdx] as Vec2;
    // Shoot ray +X from m to find closest intersection with outer ring edges.
    let bestT = Infinity;
    let bestEdge = -1;
    let bestPt: Vec2 | null = null;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i] as Vec2;
      const b = outer[(i + 1) % outer.length] as Vec2;
      if ((a.y <= m.y && b.y > m.y) || (b.y <= m.y && a.y > m.y)) {
        const t = (m.y - a.y) / (b.y - a.y);
        const ix = a.x + t * (b.x - a.x);
        if (ix >= m.x - 1e-9 && ix - m.x < bestT) {
          bestT = ix - m.x;
          bestEdge = i;
          bestPt = { x: ix, y: m.y };
        }
      }
    }
    if (bestEdge < 0 || !bestPt) continue;
    const e0 = outer[bestEdge] as Vec2;
    const e1 = outer[(bestEdge + 1) % outer.length] as Vec2;
    let bridgeIdx = e0.x >= e1.x ? bestEdge : (bestEdge + 1) % outer.length;
    const p = outer[bridgeIdx] as Vec2;
    // Check if any reflex vertex lies inside triangle (m, bestPt, p); if so pick the one minimizing angle to +X.
    let bestAngle = Infinity;
    let bestDist = Infinity;
    for (let i = 0; i < outer.length; i++) {
      if (i === bridgeIdx) continue;
      const q = outer[i] as Vec2;
      if (q.x < m.x - 1e-9) continue;
      const inside = inTriangle2(q, m, bestPt, p) || inTriangle2(q, m, p, bestPt);
      if (!inside) continue;
      const dx = q.x - m.x;
      const dy = q.y - m.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1e-9) continue;
      const ang = Math.abs(Math.atan2(dy, dx));
      if (ang < bestAngle - 1e-9 || (Math.abs(ang - bestAngle) <= 1e-9 && dist < bestDist)) {
        bestAngle = ang;
        bestDist = dist;
        bridgeIdx = i;
      }
    }
    // An earlier bridge leaves its corner in the ring twice, once for each side of it, and only one copy faces this hole.
    // The bridge must also be clear of every other corner, those of the holes still to come included.
    const others = [h, ...waiting.map((w) => w.h)];
    const clear = (i: number) => facesFrom(outer, i, m) && bridgeClears(outer, outer[i] as Vec2, m) && others.every((r) => bridgeClears(r, outer[i] as Vec2, m));
    const at = outer[bridgeIdx] as Vec2;
    let start = clear(bridgeIdx) ? bridgeIdx : outer.findIndex((q, i) => q.x === at.x && q.y === at.y && clear(i));
    if (start < 0) {
      const far = outer.map((q) => Math.hypot(q.x - m.x, q.y - m.y));
      start = [...far.keys()].sort((a, b) => (far[a] as number) - (far[b] as number)).find(clear) ?? -1;
    }
    if (start < 0 && putBack < waiting.length) {
      // Only a hole still to come can be in the way of every corner, so let the others go first.
      waiting.push(hole);
      putBack++;
      continue;
    }
    putBack = 0;
    if (start >= 0) bridgeIdx = start;
    // Splice hole loop at bridgeIdx: outer[0..bridgeIdx], h[maxIdx..], h[..maxIdx], outer[bridgeIdx..]
    const rotatedHole: Vec2[] = [];
    for (let k = 0; k < h.length; k++) rotatedHole.push(h[(maxIdx + k) % h.length] as Vec2);
    rotatedHole.push(h[maxIdx] as Vec2);
    outer = [
      ...outer.slice(0, bridgeIdx + 1),
      ...rotatedHole,
      outer[bridgeIdx] as Vec2,
      ...outer.slice(bridgeIdx + 1),
    ];
  }
  return outer;
}

/** Triangles of a ring (one from `mergeHolesIntoRing` included) as index triples into it, counter-clockwise; ear clipping, falling back to a fan. */
export function triangulatePolygon2(points: readonly Vec2[]): number[] {
  const exact = clipEars(points, inTriangle2);
  if (coversRing(points, exact)) return exact;
  // An ear cut a hair past a corner in line with it leaves a ring that crosses itself. Try again with that corner in the way.
  const near = clipEars(points, nearTriangle2);
  return coversRing(points, near) ? near : exact;
}

/** The area triangles cover, counting twice what two of them do. */
function coveredArea(points: readonly Vec2[], triangles: readonly number[]): number {
  let area = 0;
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    area += Math.abs(cross2(points[triangles[t] as number] as Vec2, points[triangles[t + 1] as number] as Vec2, points[triangles[t + 2] as number] as Vec2)) / 2;
  }
  return area;
}

/** Whether the triangles add up to the ring's own area, to a millionth. */
function coversRing(points: readonly Vec2[], triangles: readonly number[]): boolean {
  const ring = Math.abs(signedArea2(points));
  return Math.abs(coveredArea(points, triangles) - ring) <= 1e-6 * ring;
}

/** Above this many corners a face looks points up by y. */
const MANY_CORNERS = 64;

/**
 * One pass of ear clipping. `inEar` says whether a point is in a triangle's way. It always cuts the first corner it
 * can. A corner it can't cut stays that way until a neighbour or the point in its way goes, so it isn't looked at
 * again before then: a wall with dozens of round holes has thousands of corners, and looking at them all for every
 * triangle took most of the time.
 */
function clipEars(points: readonly Vec2[], inEar: typeof inTriangle2): number[] {
  const n = points.length;
  if (n < 3) return [];
  // Corners go by their place in the counter-clockwise ring from here on.
  const ccw = signedArea2(points) >= 0;
  const index = (i: number): number => (ccw ? i : n - 1 - i);
  const ring = ccw ? points : [...points].reverse();
  const at = (i: number): Vec2 => ring[i] as Vec2;
  const before: number[] = [];
  const after: number[] = [];
  const gone: boolean[] = [];
  /** Not yet looked at since something round it changed. */
  const open: boolean[] = [];
  const order: number[] = [];
  for (let i = 0; i < n; i++) {
    before.push(i === 0 ? n - 1 : i - 1);
    after.push(i === n - 1 ? 0 : i + 1);
    gone.push(false);
    open.push(true);
    order.push(i);
  }
  /** The corners each point is in the way of. */
  const waiting = new Map<number, number[]>();
  // Only points level with a triangle can be in it. With many, look them up by y: bridges run mostly along x, so most
  // triangles are low and wide. A few are quicker to go through.
  const sorted = n > MANY_CORNERS;
  if (sorted) order.sort((a, b) => at(a).y - at(b).y);
  const near = (p: Vec2, q: Vec2): boolean => Math.abs(p.x - q.x) < 1e-9 && Math.abs(p.y - q.y) < 1e-9;
  /** A point in the way of cutting triangle `abc`, or -1. */
  const inTheWay = (a: Vec2, b: Vec2, c: Vec2): number => {
    const maxX = Math.max(a.x, b.x, c.x) + 1e-3, minX = Math.min(a.x, b.x, c.x) - 1e-3;
    const minY = Math.min(a.y, b.y, c.y) - 1e-3, maxY = Math.max(a.y, b.y, c.y) + 1e-3;
    let k = 0;
    for (let hi = sorted ? n : 0; k < hi; ) {
      const mid = (k + hi) >> 1;
      if (at(order[mid] as number).y < minY) k = mid + 1;
      else hi = mid;
    }
    for (; k < n; k++) {
      const j = order[k] as number;
      const q = at(j);
      if (q.y > maxY) {
        if (sorted) break;
        continue;
      }
      if (q.y < minY || q.x < minX || q.x > maxX || gone[j] || near(q, a) || near(q, b) || near(q, c)) continue;
      if (inEar(q, a, b, c)) return j;
    }
    return -1;
  };

  const out: number[] = [];
  let count = n;
  let i = 0;
  while (count > 3 && i < n) {
    if (gone[i] || !open[i]) {
      i++;
      continue;
    }
    open[i] = false;
    const ia = before[i] as number, ic = after[i] as number;
    const a = at(ia), b = at(i), c = at(ic);
    if (cross2(a, b, c) <= 1e-9) continue;
    const blocker = inTheWay(a, b, c);
    if (blocker >= 0) {
      const held = waiting.get(blocker);
      if (held) held.push(i);
      else waiting.set(blocker, [i]);
      continue;
    }
    out.push(index(ia), index(i), index(ic));
    after[ia] = ic;
    before[ic] = ia;
    gone[i] = true;
    count--;
    // Back to the first corner this could have freed.
    open[ia] = open[ic] = true;
    let first = Math.min(i, ia, ic);
    for (const k of waiting.get(i) ?? []) {
      open[k] = true;
      if (k < first) first = k;
    }
    i = first;
  }
  const rest: number[] = [];
  for (let k = 0; k < n; k++) if (!gone[k]) rest.push(index(k));
  for (let k = 1; k + 1 < rest.length; k++) out.push(rest[0] as number, rest[k] as number, rest[k + 1] as number);
  return out;
}

/** A face with holes as triangles: index triples into `points`, counter-clockwise. */
export interface CoveredFace {
  readonly points: readonly Vec2[];
  readonly triangles: readonly number[];
}

/** Triangles over an outline less its holes; null when they don't cover it exactly. */
export function coverFace(outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]): CoveredFace | null {
  const points = mergeHolesIntoRing(outline, holes);
  const triangles = triangulatePolygon2(points);
  const area = holes.reduce((sum, h) => sum - Math.abs(signedArea2(h)), Math.abs(signedArea2(outline)));
  return triangles.length > 0 && Math.abs(coveredArea(points, triangles) - area) <= 1e-6 * area ? { points, triangles } : null;
}
