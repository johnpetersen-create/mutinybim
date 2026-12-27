import { gridArcLineCrossings, gridCurveLength, gridCurvePoint, gridCurveSegments, type GridArc } from "../datums/grid-curve";
import type { Vec2 } from "../types";
import { GRID_MARGIN_MM } from "../view-extents";
import { GRID_BUBBLE_RADIUS_MM } from "./callouts";

/**
 * An arc grid line on paper: its chain-dash strokes along the true arc and
 * its bubbles. Beside `gridBubbleEndpoints`, which lays out a straight one.
 */
export interface GridArcMark {
  /** The whole ring, drawn as one true circle; its dashes are the pen's. */
  readonly circle: { readonly at: Vec2; readonly r: number } | null;
  /** The visible dashes when any of the ring is missing, already broken into their pattern. */
  readonly strokes: readonly (readonly [Vec2, Vec2])[];
  readonly bubbles: readonly Vec2[];
}

/** Centre-line pattern of a grid line, mm on paper: dash, gap, dot, gap. */
export const GRID_LINE_DASH: readonly number[] = [6, 1.5, 1, 1.5];
/** How far a stroke's joining lines may leave the arc, mm on paper (finer than a thin pen is wide). */
const SAG_PAPER_MM = 0.02;
/** Below this length on paper a line carries one bubble, not two (as a straight one does). */
const TWO_BUBBLES_PAPER_MM = 65;

export interface GridArcWindow {
  readonly scale: number;
  readonly min: Vec2;
  readonly max: Vec2;
  /** A polygonal crop: an arc that never enters it isn't drawn. */
  readonly clipPoly?: readonly Vec2[];
  readonly toPaper: (p: Vec2) => Vec2;
}

const corners = (min: Vec2, max: Vec2): Vec2[] => [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];

const sidesOf = (poly: readonly Vec2[]) =>
  poly.flatMap((b, i) => {
    const a = poly[i === 0 ? poly.length - 1 : i - 1];
    return a ? [[a, b] as const] : [];
  });

function insidePolygon(q: Vec2, poly: readonly Vec2[]): boolean {
  return sidesOf(poly).filter(([a, b]) => a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x).length % 2 === 1;
}

/** The stretches of an arc inside a polygon, as fractions along it; one across a ring's own start runs past 1. */
export function gridArcStretches(arc: GridArc, poly: readonly Vec2[]): (readonly [number, number])[] {
  const cuts = sidesOf(poly).flatMap(([a, b]) => gridArcLineCrossings(arc, a, b).flatMap((h) => (h.s >= 0 && h.s <= 1 ? [h.t] : [])));
  const out: [number, number][] = [];
  let t0 = 0;
  for (const t1 of [...new Set([...cuts, 1])].sort((a, b) => a - b)) {
    const from = t0;
    t0 = t1;
    if (t1 - from < 1e-9 || !insidePolygon(gridCurvePoint(arc, (from + t1) / 2), poly)) continue;
    const last = out[out.length - 1];
    if (last && last[1] === from) last[1] = t1;
    else out.push([from, t1]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (arc.full && first && last && first !== last && first[0] === 0 && last[1] === 1) {
    out.shift();
    last[1] = 1 + first[1];
  }
  return out;
}

/** Each part of the arc the window shows, with its strokes and bubbles; empty when it shows none. */
export function gridArcMarks(arc: GridArc, w: GridArcWindow): GridArcMark[] {
  const pad = GRID_MARGIN_MM * w.scale;
  const shown = gridArcStretches(arc, corners({ x: w.min.x - pad, y: w.min.y - pad }, { x: w.max.x + pad, y: w.max.y + pad }));
  // The margin alone holds no model: a stretch counts where it enters the window (or its polygon crop) itself.
  const seen = gridArcStretches(arc, w.clipPoly ?? corners(w.min, w.max));
  const enters = ([t0, t1]: readonly [number, number]) => seen.some(([a, b]) => [0, 1, -1].some((k) => a + k < t1 && b + k > t0));
  return shown.filter(enters).map(([t0, t1]) => (arc.full && t1 - t0 === 1 ? ringMark(arc, w) : stretchMark(arc, t0, t1, w)));
}

function ringMark(arc: GridArc, w: GridArcWindow): GridArcMark {
  // The bubble sits on the ring where it starts, its white face breaking the line.
  return { circle: { at: w.toPaper(arc.center), r: arc.radiusMm / w.scale }, strokes: [], bubbles: [w.toPaper(arc.start)] };
}

function stretchMark(arc: GridArc, t0: number, t1: number, w: GridArcWindow): GridArcMark {
  const length = gridCurveLength(arc) / w.scale;
  const strokes: (readonly [Vec2, Vec2])[] = [];
  const total = (t1 - t0) * length;
  for (let at = 0, i = 0; at < total; i++) {
    const next = Math.min(total, at + (GRID_LINE_DASH[i % GRID_LINE_DASH.length] ?? total));
    if (i % 2 === 0 && next - at > 1e-6) {
      for (const [a, b] of gridCurveSegments(arc, SAG_PAPER_MM * w.scale, t0 + at / length, t0 + next / length)) strokes.push([w.toPaper(a), w.toPaper(b)]);
    }
    at = next;
  }
  // Each bubble carries on from its end of the arc, along the way the arc was heading.
  const bubble = (t: number, back: 1 | -1): Vec2 => {
    const end = gridCurvePoint(arc, t);
    const a = arc.startAngle + arc.sweep * t;
    const way = Math.sign(arc.sweep) * back * GRID_BUBBLE_RADIUS_MM * w.scale;
    return w.toPaper({ x: end.x - Math.sin(a) * way, y: end.y + Math.cos(a) * way });
  };
  const a = bubble(t0, -1);
  const b = bubble(t1, 1);
  // A nearly closed ring's two ends would print one bubble over the other.
  const two = total > TWO_BUBBLES_PAPER_MM && Math.hypot(b.x - a.x, b.y - a.y) >= 2 * GRID_BUBBLE_RADIUS_MM;
  return { circle: null, strokes, bubbles: two ? [a, b] : [a] };
}
