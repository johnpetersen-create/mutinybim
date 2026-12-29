import type { Vec2 } from "@permitzip/bim-kernel/types";

/** A length of a tributary strip with one width, as distances along its support from the support's start, mm. */
export interface StripStep {
  readonly fromMm: number;
  readonly toMm: number;
  readonly areaMm2: number;
}

/**
 * Where a tributary strip's width steps along its support. The strip's corners are square (`tributaryStrips`), so
 * between two corner stations its width is one number.
 */
export function stripSteps(outline: readonly Vec2[], start: Vec2, end: Vec2): StripStep[] {
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const [first, second] = outline;
  if (!first || !second || !(length > 0)) return [];
  const along = { x: (end.x - start.x) / length, y: (end.y - start.y) / length };
  const edge = Math.hypot(second.x - first.x, second.y - first.y);
  let p = { x: (second.x - first.x) / edge, y: (second.y - first.y) / edge };
  if (Math.abs(p.x * along.x + p.y * along.y) < Math.SQRT1_2) p = { x: -p.y, y: p.x };
  if (p.x * along.x + p.y * along.y < 0) p = { x: -p.x, y: -p.y };
  const corners = outline.map((v) => ({ t: v.x * p.x + v.y * p.y, s: v.y * p.x - v.x * p.y }));
  const origin = start.x * p.x + start.y * p.y;
  const stations = corners.map((c) => c.t).sort((a, b) => a - b);
  const out: StripStep[] = [];
  for (let i = 1; i < stations.length; i++) {
    const from = stations[i - 1] ?? 0;
    const to = stations[i] ?? 0;
    if (to - from < 1) continue;
    const mid = (from + to) / 2;
    const cuts: number[] = [];
    corners.forEach((a, k) => {
      const b = corners[(k + 1) % corners.length] ?? a;
      if (a.t < mid !== b.t < mid) cuts.push(a.s + ((b.s - a.s) * (mid - a.t)) / (b.t - a.t));
    });
    cuts.sort((a, b) => a - b);
    let width = 0;
    for (let k = 1; k < cuts.length; k += 2) width += (cuts[k] ?? 0) - (cuts[k - 1] ?? 0);
    if (!(width > 0)) continue;
    out.push({ fromMm: Math.min(length, Math.max(0, from - origin)), toMm: Math.min(length, Math.max(0, to - origin)), areaMm2: width * (to - from) });
  }
  return out;
}
