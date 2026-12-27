import type { Vec2 } from "../types";

/** Add `p` to one side of a hull, dropping the points it leaves inside. */
function extendHull(side: Vec2[], p: Vec2): void {
  while (side.length >= 2) {
    const o = side[side.length - 2], a = side[side.length - 1];
    if (!o || !a) throw new Error("An outline is missing a corner.");
    if (!((a.x - o.x) * (p.y - o.y) - (a.y - o.y) * (p.x - o.x) <= 0)) break;
    side.pop();
  }
  side.push(p);
}

/**
 * Convex hull of drawing-frame points, counter-clockwise. A leaf on purpose:
 * annotation and the view mapping both need it, and neither may import the
 * solid layer to get it.
 */
export function drawingHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const lower: Vec2[] = [];
  for (const p of pts) extendHull(lower, p);
  const upper: Vec2[] = [];
  for (const p of pts.reverse()) extendHull(upper, p);
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Where a ray from the outline's centre through `toward` leaves the outline. */
export function outlineRim(outline: readonly Vec2[], toward: Vec2): Vec2 | null {
  if (outline.length < 3) return null;
  let cx = 0;
  let cy = 0;
  for (const p of outline) {
    cx += p.x;
    cy += p.y;
  }
  cx /= outline.length;
  cy /= outline.length;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx * dx + dy * dy < 1e-6) return null;
  let best = 0;
  let hit: Vec2 | null = null;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (a === undefined || b === undefined) throw new Error("An outline is missing a corner.");
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const wx = a.x - cx;
    const wy = a.y - cy;
    const t = (wx * ey - wy * ex) / den;
    const u = (wx * dy - wy * dx) / den;
    if (t > best && u >= -1e-6 && u <= 1 + 1e-6) {
      best = t;
      hit = { x: cx + dx * t, y: cy + dy * t };
    }
  }
  return hit;
}
