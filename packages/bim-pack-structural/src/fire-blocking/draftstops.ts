// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, type Vec2 } from "@permitzip/bim-kernel";

/**
 * Draftstops in a floor's concealed space (IRC 2021 R302.12): lines parallel
 * to the joists, each beside a joist it can be fastened to, that divide the
 * floor into approximately equal areas, none over the limit. The fewest that
 * do it are used; moving a line to its joist can push an area over, and then
 * one more is tried.
 */
export interface Draftstop {
  readonly a: Vec2;
  readonly b: Vec2;
  /** Along the line inside the floor, holes left out, mm. */
  readonly lengthMm: number;
}
type Ring = readonly Vec2[];
const area = (r: Ring) => Math.abs(r.reduce((t, a, i) => { const b = r[(i + 1) % r.length] ?? a; return t + (a.x * b.y - b.x * a.y) / 2; }, 0));

/** The part of a convex ring on one side of `across = at`. */
function below(ring: Ring, across: (p: Vec2) => number, at: number): Vec2[] {
  const out: Vec2[] = [];
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length] ?? a;
    const [p, q] = [across(a) - at, across(b) - at];
    if (p <= 0) out.push(a);
    if ((p < 0 && q > 0) || (p > 0 && q < 0)) out.push({ x: a.x + ((b.x - a.x) * p) / (p - q), y: a.y + ((b.y - a.y) * p) / (p - q) });
  }
  return out;
}

export function draftstopLayout(outline: Ring, holes: readonly Ring[], joists: readonly Ring[], limitMm2: number): { readonly stops: readonly Draftstop[]; readonly areasMm2: readonly number[] } | { readonly refused: string } {
  const pieces = areaConvexPieces(outline, holes);
  const [first] = joists;
  const [a, b, , d] = first ?? [];
  if (!pieces || !a || !b || !d) return { refused: pieces ? "its framing has no joists" : "its outline can't be divided" };
  const long = Math.hypot(b.x - a.x, b.y - a.y) >= Math.hypot(d.x - a.x, d.y - a.y) ? b : d;
  const l = Math.hypot(long.x - a.x, long.y - a.y) || 1;
  const u = { x: (long.x - a.x) / l, y: (long.y - a.y) / l };
  const across = (p: Vec2) => -p.x * u.y + p.y * u.x;
  const along = (p: Vec2) => p.x * u.x + p.y * u.y;
  const upTo = (at: number) => pieces.reduce((s, r) => s + area(below(r, across, at)), 0);
  const all = outline.map(across);
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const total = upTo(hi + 1);
  // Either face of a joist can take the draftstop.
  const faces = [...new Set(joists.flatMap((j) => { const v = j.map(across); return [Math.min(...v), Math.max(...v)]; }).map((v) => Math.round(v * 10) / 10))].filter((v) => v > lo + 1 && v < hi - 1);
  for (let n = Math.ceil(total / limitMm2 - 1e-9); n <= faces.length + 1; n++) {
    const lines: number[] = [];
    for (let k = 1; k < n; k++) {
      const want = (total * k) / n;
      const [best] = faces.filter((f) => !lines.includes(f)).map((f) => ({ f, off: Math.abs(upTo(f) - want) })).sort((p, q) => p.off - q.off || p.f - q.f);
      if (best) lines.push(best.f);
    }
    lines.sort((p, q) => p - q);
    const marks = [0, ...lines.map(upTo), total];
    const areasMm2 = marks.slice(1).map((v, i) => v - (marks[i] ?? 0));
    if (areasMm2.some((v) => v > limitMm2 + 1)) continue;
    return {
      areasMm2,
      stops: lines.map((at) => {
        // Where the line runs inside the floor: each convex piece gives one stretch.
        const spans = pieces.flatMap((r) => {
          const hits = r.flatMap((p, i) => { const q = r[(i + 1) % r.length] ?? p; const [x, y] = [across(p) - at, across(q) - at]; return x === y || (x > 0 && y > 0) || (x < 0 && y < 0) ? [] : [along(p) + ((along(q) - along(p)) * x) / (x - y)]; });
          return hits.length > 1 ? [[Math.min(...hits), Math.max(...hits)] as const] : [];
        });
        const from = Math.min(...spans.map((s) => s[0])), to = Math.max(...spans.map((s) => s[1]));
        const point = (t: number): Vec2 => ({ x: u.x * t - u.y * at, y: u.y * t + u.x * at });
        return { a: point(from), b: point(to), lengthMm: spans.reduce((s, x) => s + x[1] - x[0], 0) };
      }),
    };
  }
  return { refused: "no lines beside its joists keep every area within 1,000 sq ft" };
}
