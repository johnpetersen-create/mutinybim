// SPDX-License-Identifier: Apache-2.0
import { lengthText, type UnitSystem } from "../display-units";
import { signedPolygonArea, type PlanPoint as Pt } from "./area-pieces";
import { outlineProblem, SNAP_MM } from "./outline-union";

export type InsetResult = { readonly ok: true; readonly points: readonly Pt[] } | { readonly ok: false; readonly message: string };

/**
 * A simple plan outline moved inward by `insetMm` on every edge, corners mitred: a podium outline to a tower's
 * (#2290). Each edge keeps its direction and moves along its inward normal; each new corner is where the two moved
 * edges meet. The result keeps the input's winding and corner count. Nothing is trimmed or guessed: an outline that
 * is not simple, an inset that is negative or not a number, and an inset so deep an edge would vanish or turn
 * round (or the moved edges would cross) are refused in words. An inset of 0 returns the corners as given.
 */
export function insetPlanOutline(points: readonly Pt[], insetMm: number, units?: UnitSystem): InsetResult {
  const problem = outlineProblem(points);
  if (problem) return { ok: false, message: `The outline can't be inset: ${problem}.` };
  if (!Number.isFinite(insetMm) || insetMm < 0) return { ok: false, message: "An inset is a distance of 0 or more." };
  if (insetMm === 0) return { ok: true, points: points.map((p) => ({ x: p.x, y: p.y })) };
  const clockwise = signedPolygonArea(points) < 0;
  const ring = clockwise ? [...points].reverse() : [...points];
  const n = ring.length;
  const at = (i: number): Pt => ring[((i % n) + n) % n] as Pt;
  // Counter-clockwise, the inside is on each edge's left.
  const moved = ring.map((a, i) => {
    const b = at(i + 1);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
    return { a: { x: a.x + nx * insetMm, y: a.y + ny * insetMm }, d: { x: (b.x - a.x) / len, y: (b.y - a.y) / len }, nx, ny };
  });
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = moved[(i + n - 1) % n], next = moved[i];
    if (!prev || !next) continue;
    const denom = prev.d.x * next.d.y - prev.d.y * next.d.x;
    if (Math.abs(denom) < 1e-12) {
      // Two edges in one line: the corner moves straight in.
      const p = at(i);
      out.push({ x: p.x + next.nx * insetMm, y: p.y + next.ny * insetMm });
      continue;
    }
    const t = ((next.a.x - prev.a.x) * next.d.y - (next.a.y - prev.a.y) * next.d.x) / denom;
    out.push({ x: prev.a.x + prev.d.x * t, y: prev.a.y + prev.d.y * t });
  }
  for (let i = 0; i < n; i++) {
    const a = out[i], b = out[(i + 1) % n], d = moved[i]?.d;
    if (!a || !b || !d) continue;
    const along = (b.x - a.x) * d.x + (b.y - a.y) * d.y;
    if (along <= SNAP_MM) return { ok: false, message: `An inset of ${lengthText(insetMm, units)} is too deep for this outline: edge ${i + 1} would vanish or turn round. Use a smaller inset or draw the upper outline.` };
  }
  const after = outlineProblem(out);
  if (after) return { ok: false, message: `An inset of ${lengthText(insetMm, units)} is too deep for this outline: ${after}. Use a smaller inset or draw the upper outline.` };
  return { ok: true, points: clockwise ? out.reverse() : out };
}
