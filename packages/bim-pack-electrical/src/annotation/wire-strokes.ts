// SPDX-License-Identifier: Apache-2.0
import { clipSegment, distance, type Primitive, type Vec2 } from "@permitzip/bim-kernel";

export interface WireSegment {
  readonly i: number;
  readonly g: number;
  /** Which of the graphic's polylines (paths then the home run). */
  readonly path: number;
  readonly a: Vec2;
  readonly b: Vec2;
}

const EPS = 1e-8;

/** A crossing can land exactly on a sample in an arc or a bend. Look both
 * ways on THIS span. A terminal has only one arm and cannot cross through. */
function arms(segments: readonly WireSegment[], s: WireSegment, t: number, at: Vec2) {
  const prev = t < EPS ? segments[s.i - 1] : s;
  const next = t > 1 - EPS ? segments[s.i + 1] : s;
  if (!prev || !next || prev.g !== s.g || next.g !== s.g || prev.path !== s.path || next.path !== s.path) return null;
  return [Math.atan2(prev.a.y - at.y, prev.a.x - at.x), Math.atan2(next.b.y - at.y, next.b.x - at.x)] as const;
}

/** The four rays at a real crossing alternate between the two wires. At a
 * tangent touch the two rays of a wire are adjacent. No model-wide end scan. */
export function crossesThrough(segments: readonly WireSegment[], p: WireSegment, q: WireSegment, t: number, u: number, at: Vec2): boolean {
  if (t > EPS && t < 1 - EPS && u > EPS && u < 1 - EPS) return true;
  const a = arms(segments, p, t, at), b = arms(segments, q, u, at);
  if (!a || !b) return false;
  const turn = (angle: number) => (angle - a[0] + 2 * Math.PI) % (2 * Math.PI);
  const end = turn(a[1]), lo = Math.min(turn(b[0]), turn(b[1])), hi = Math.max(turn(b[0]), turn(b[1]));
  return lo > EPS && lo < end - EPS && hi > end + EPS && hi < 2 * Math.PI - EPS;
}

/** Preserve normal clearance at shallow crossings while limiting how much
 * wire disappears when two runs are nearly parallel. */
export function wireHalfGap(p: WireSegment, q: WireSegment, gap: number): number {
  const area = Math.abs((p.b.x - p.a.x) * (q.b.y - q.a.y) - (p.b.y - p.a.y) * (q.b.x - q.a.x));
  const sine = area / (distance(p.a, p.b) * distance(q.a, q.b));
  return gap / Math.max(0.4, Math.min(1, sine));
}

/** SVG and PDF both start each new line at dash zero. Carry the phase around
 * bends by emitting at most one partial dash and then a normal dashed line,
 * regardless of the length of the run. Each crossing break starts a new run. */
export function drawControlLine(
  prims: Primitive[], line: readonly Vec2[], dash: readonly number[], min: Vec2, max: Vec2,
): void {
  const period = dash.reduce((sum, n) => sum + n, 0);
  let walked = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    if (!a || !b) continue;
    const start = walked;
    walked += distance(a, b);
    const clipped = clipSegment(a, b, min, max);
    if (!clipped) continue;
    const [from, to] = clipped, len = distance(from, to);
    if (len < EPS) continue;
    let phase = (start + distance(a, from)) % period, index = 0;
    while (index < dash.length && phase >= (dash[index] ?? 0) - EPS) {
      phase -= dash[index] ?? 0;
      index++;
    }
    const point = (s: number) => ({ x: from.x + (to.x - from.x) * s / len, y: from.y + (to.y - from.y) * s / len });
    let offset = 0;
    if (phase > EPS && index % 2 === 0) {
      offset = (dash[index] ?? 0) - phase;
      // The longest dash is first in both control patterns.
      prims.push({ kind: "line", pen: "thin", a: from, b: point(Math.min(offset, len)), dash });
      index++;
      phase = 0;
    }
    if (index % 2 === 1) {
      offset += (dash[index] ?? 0) - phase;
      index++;
    }
    if (offset >= len - EPS) continue;
    const cycle = index && index < dash.length ? [...dash.slice(index), ...dash.slice(0, index)] : dash;
    prims.push({ kind: "line", pen: "thin", a: point(offset), b: to, dash: cycle });
  }
}
