import { PATTERN_DASH, type LinePattern } from "../annotation/detailing";
import { unitSystemOf } from "../display-units";
import { kindRowOf } from "../kinds/rows";
import { activeClassRegistry, classPlanGraphicsOf, classPlanKeyOf } from "../registry";
import { greyOfColor, parseHexColor } from "../materials/luminance";
import { connectionAt, otherEnd } from "../model";
import type { ViewGraphicsHints } from "../layout/view-graphics-point";
import type { PhaseStanding } from "../organization/standing";
import type { PlanGraphic, PlanGraphicsContext, PlanPen } from "../registry/kind-row-faces";
import type { BimElement, ConnectorRef, ModelState, Vec2 } from "../types";
import type { Pen } from "./sheet";

/**
 * The `planGraphics` reader (contract 1.11.0): plans and the one-sheet
 * printout draw a record from its kind row's face before any kind case of
 * their own. A row without the face, or a face that answers null, leaves the
 * record to the drawer's own cases.
 */

/** What `drawing` and `detail` a plan graphics face is asked for, over one model. */
export function planGraphicsContext(model: ModelState, opts: { readonly scale: number; readonly levelId: string; readonly detail: PlanGraphicsContext["detail"]; readonly drawing: PlanGraphicsContext["drawing"]; readonly lookingUp?: boolean; readonly discipline?: string; readonly viewId?: string; readonly viewHints?: ViewGraphicsHints; readonly standing?: PhaseStanding }): PlanGraphicsContext {
  return {
    elements: model.elements,
    unitSystem: unitSystemOf(model),
    scale: opts.scale,
    levelId: opts.levelId,
    detail: opts.detail,
    drawing: opts.drawing,
    lookingUp: opts.lookingUp ?? false,
    ...(opts.discipline ? { discipline: opts.discipline } : {}),
    ...(opts.viewId ? { viewId: opts.viewId } : {}),
    ...(opts.viewHints ? { viewHints: opts.viewHints } : {}),
    ...(opts.standing ? { standing: opts.standing } : {}),
    connectedTo: (ref: ConnectorRef) => {
      const c = connectionAt(model, ref);
      return c ? otherEnd(c, ref) : null;
    },
  };
}

/** The record's plan graphics from its class's row (`kernel.class_plan_graphics`), else its kind row, or null when neither has any. */
export function planGraphicsOf(el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null {
  const byClass = classPlanGraphicsOf(el, ctx, activeClassRegistry());
  if (byClass) return byClass;
  const face = kindRowOf(el.kind)?.planGraphics;
  return face ? face(el, ctx) : null;
}

/** The key the record's class prints over a plan (`planKey`), or null when it has none. */
export const planKeyOf = (el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null => classPlanKeyOf(el, ctx, activeClassRegistry());

/** A plan pen as a drawing pen; `cut` is the heavy cut line unless the view names one. */
export function penOf(pen: PlanPen | "none", cut: Pen = "heavy"): Pen {
  if (pen === "none") return "thin";
  return pen === "cut" ? cut : pen;
}

/** Convert a #rrggbb fill string into a paper greyscale value in [0, 1] (0 = black, 1 = white). */
export function fillHexToGrey(fill: string): number {
  const rgb = parseHexColor(fill.trim());
  return rgb === null ? 0.85 : greyOfColor(rgb);
}

const isPattern = (name: string): name is LinePattern => Object.prototype.hasOwnProperty.call(PATTERN_DASH, name);

/** A line pattern's dash, undefined for solid (and for a pattern plans don't know). */
export function dashOf(name: string | undefined): number[] | undefined {
  if (name === undefined || !isPattern(name)) return undefined;
  const dash = PATTERN_DASH[name];
  return dash ? [...dash] : undefined;
}

const ARC_STEP_DEG = 7.5;

/** An arc as the chord points plans draw it with (one chord per 7.5°, at least one). */
export function arcPoints(g: Extract<PlanGraphic, { readonly form: "arc" }>): Vec2[] {
  const steps = Math.max(1, Math.ceil(Math.abs(g.sweepDeg) / ARC_STEP_DEG));
  const out: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = ((g.startDeg + (g.sweepDeg * i) / steps) * Math.PI) / 180;
    out.push({ x: g.center.x + g.radiusMm * Math.cos(a), y: g.center.y + g.radiusMm * Math.sin(a) });
  }
  return out;
}

/** The corners of a `rect` graphic, counter-clockwise from its low corner. */
export function rectCorners(center: Vec2, size: Vec2): Vec2[] {
  const hx = size.x / 2;
  const hy = size.y / 2;
  return [
    { x: center.x + -hx, y: center.y + -hy },
    { x: center.x + hx, y: center.y + -hy },
    { x: center.x + hx, y: center.y + hy },
    { x: center.x + -hx, y: center.y + hy },
  ];
}

/** Each straight piece a line, polyline or arc graphic draws, in order. */
export function graphicSegments(g: PlanGraphic): Array<readonly [Vec2, Vec2]> {
  switch (g.form) {
    case "line":
      return [[g.a, g.b]];
    case "polyline": {
      if (g.pen === "none") return [];
      const out: Array<readonly [Vec2, Vec2]> = [];
      const n = g.points.length;
      const last = g.closed && n > 2 ? n : n - 1;
      for (let i = 0; i < last; i++) {
        const a = g.points[i];
        const b = g.points[(i + 1) % n];
        if (a && b) out.push([a, b]);
      }
      return out;
    }
    case "arc": {
      const pts = arcPoints(g);
      const out: Array<readonly [Vec2, Vec2]> = [];
      for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i] as Vec2, pts[i + 1] as Vec2]);
      return out;
    }
    case "rect": {
      const c = rectCorners(g.center, g.size);
      return c.map((q, i) => [q, c[(i + 1) % 4] ?? q] as const);
    }
    default:
      return [];
  }
}

/** Minimal line-like primitive shape inspected by vector SVG/PDF writers (discipline-neutral). */
export interface VectorLineLike {
  readonly kind: string;
  readonly a?: Vec2;
  readonly b?: Vec2;
  readonly pen?: string;
  readonly dash?: readonly number[];
  readonly tone?: string;
  readonly color?: string;
  readonly widthMm?: number;
  readonly noteId?: string;
}

export interface DetectedDotCircle {
  readonly center: Vec2;
  readonly radius: number;
  readonly count: 4;
}

export interface ConnectedLineChain {
  readonly points: readonly Vec2[];
  readonly closed: boolean;
  readonly count: number;
}

const CHAIN_JOIN_TOL_MM = 0.02;
const DOT_LOOP_TOL_MM = 0.05;
const DOT_MIN_SIDE_MM = 0.45;
const DOT_MAX_SIDE_MM = 1.85;

function ptDist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Detects a tiny closed 4-segment heavy square emitted as a schematic junction dot
 * (0.45–1.85 mm per side, closed right-angle loop, solid heavy stroke) so vector
 * SVG and PDF writers can render it as a true crisp filled circle instead of a
 * blocky square.
 */
export function detectSquareJunctionDot(
  primitives: readonly VectorLineLike[],
  startIndex: number,
  skip?: (p: VectorLineLike) => boolean,
): DetectedDotCircle | null {
  if (startIndex + 3 >= primitives.length) return null;
  const p0 = primitives[startIndex];
  const p1 = primitives[startIndex + 1];
  const p2 = primitives[startIndex + 2];
  const p3 = primitives[startIndex + 3];
  if (!p0 || !p1 || !p2 || !p3) return null;
  const segs = [p0, p1, p2, p3] as const;
  for (const s of segs) {
    if (skip?.(s)) return null;
    if (s.kind !== "line" || !s.a || !s.b) return null;
    if (s.pen !== "heavy" || (s.dash && s.dash.length > 0)) return null;
    if (s.tone !== p0.tone || s.color !== p0.color || s.widthMm !== p0.widthMm || s.noteId !== p0.noteId) return null;
  }
  const { a: a0, b: b0 } = p0;
  const { a: a1, b: b1 } = p1;
  const { a: a2, b: b2 } = p2;
  const { a: a3, b: b3 } = p3;
  if (!a0 || !b0 || !a1 || !b1 || !a2 || !b2 || !a3 || !b3) return null;
  if (
    ptDist(b0, a1) > DOT_LOOP_TOL_MM ||
    ptDist(b1, a2) > DOT_LOOP_TOL_MM ||
    ptDist(b2, a3) > DOT_LOOP_TOL_MM ||
    ptDist(b3, a0) > DOT_LOOP_TOL_MM
  ) {
    return null;
  }
  const l0 = ptDist(a0, b0);
  const l1 = ptDist(a1, b1);
  const l2 = ptDist(a2, b2);
  const l3 = ptDist(a3, b3);
  const minL = Math.min(l0, l1, l2, l3);
  const maxL = Math.max(l0, l1, l2, l3);
  if (minL < DOT_MIN_SIDE_MM || maxL > DOT_MAX_SIDE_MM || maxL - minL > 0.08) return null;
  const u0x = (b0.x - a0.x) / l0;
  const u0y = (b0.y - a0.y) / l0;
  const u1x = (b1.x - a1.x) / l1;
  const u1y = (b1.y - a1.y) / l1;
  const u2x = (b2.x - a2.x) / l2;
  const u2y = (b2.y - a2.y) / l2;
  if (Math.abs(u0x * u1x + u0y * u1y) > 0.08 || Math.abs(u1x * u2x + u1y * u2y) > 0.08) return null;
  const side = (l0 + l1 + l2 + l3) / 4;
  return {
    center: {
      x: (a0.x + a1.x + a2.x + a3.x) / 4,
      y: (a0.y + a1.y + a2.y + a3.y) / 4,
    },
    radius: side / 2 + 0.15,
    count: 4,
  };
}

/**
 * Detects a filled polygon whose vertices approximate a full circle (>= 8 vertices
 * equidistant from their centroid with a complete 360° monotonic wrap) so vector
 * writers can emit a true circle / cubic Bézier circle instead of a faceted polygon.
 */
export function detectCircularFill(points: readonly Vec2[]): { readonly center: Vec2; readonly radius: number } | null {
  if (points.length < 8) return null;
  const last = points[points.length - 1];
  const first = points[0];
  if (!first || !last) return null;
  const ring = ptDist(first, last) < 1e-4 ? points.slice(0, -1) : points;
  const n = ring.length;
  if (n < 8) return null;
  let cx = 0;
  let cy = 0;
  for (const q of ring) {
    cx += q.x;
    cy += q.y;
  }
  cx /= n;
  cy /= n;
  let rSum = 0;
  const radii: number[] = [];
  for (const q of ring) {
    const r = Math.hypot(q.x - cx, q.y - cy);
    radii.push(r);
    rSum += r;
  }
  const rMean = rSum / n;
  if (rMean <= 0.05) return null;
  const tol = Math.max(0.02, rMean * 0.025);
  for (const r of radii) {
    if (Math.abs(r - rMean) > tol) return null;
  }
  // Verify full 2π monotonic angular wrap with no large gap (excludes pie slices/arcs/quadrants).
  let totalSweep = 0;
  let prevAngle = Math.atan2(first.y - cy, first.x - cx);
  let sign = 0;
  for (let i = 1; i <= n; i++) {
    const q = ring[i % n];
    if (!q) return null;
    const angle = Math.atan2(q.y - cy, q.x - cx);
    let delta = angle - prevAngle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    if (Math.abs(delta) > Math.PI / 2 || Math.abs(delta) < 1e-4) return null;
    if (sign === 0) sign = delta > 0 ? 1 : -1;
    else if ((delta > 0 ? 1 : -1) !== sign) return null;
    totalSweep += delta;
    prevAngle = angle;
  }
  if (Math.abs(Math.abs(totalSweep) - Math.PI * 2) > 0.15) return null;
  return { center: { x: cx, y: cy }, radius: rMean };
}

/**
 * Collects consecutive connected solid `line` primitives of identical stroke style
 * starting at `startIndex` so PDF/vector writers can stroke them as one continuous
 * miter-joined path (with `closePath` when closed) — eliminating right-angle V-notches.
 */
export function collectConnectedSolidLineChain(
  primitives: readonly VectorLineLike[],
  startIndex: number,
  skip?: (p: VectorLineLike) => boolean,
): ConnectedLineChain | null {
  const first = primitives[startIndex];
  if (!first || skip?.(first) || first.kind !== "line" || !first.a || !first.b) return null;
  if (first.dash && first.dash.length > 0) return null;

  const pts: Vec2[] = [first.a, first.b];
  let count = 1;
  let lastPt = first.b;
  let prevA = first.a;

  for (let i = startIndex + 1; i < primitives.length; i++) {
    const next = primitives[i];
    if (!next || skip?.(next) || next.kind !== "line" || !next.a || !next.b) break;
    if (next.dash && next.dash.length > 0) break;
    if (
      next.pen !== first.pen ||
      next.widthMm !== first.widthMm ||
      next.tone !== first.tone ||
      next.color !== first.color ||
      next.noteId !== first.noteId
    ) {
      break;
    }
    // Never swallow a square junction dot into a preceding solid line chain.
    if (next.pen === "heavy" && detectSquareJunctionDot(primitives, i, skip)) break;
    if (ptDist(lastPt, next.a) > CHAIN_JOIN_TOL_MM) break;
    // Chain right-angle (81°–99°) corners so rectangles, walls, boxes and 90° run corners
    // get razor-sharp miter joins while acute angles keep smooth round caps without miter spikes.
    const prevLen = ptDist(prevA, lastPt);
    const nextLen = ptDist(next.a, next.b);
    if (prevLen < 1e-6 || nextLen < 1e-6) break;
    const cosAngle =
      ((lastPt.x - prevA.x) * (next.b.x - next.a.x) + (lastPt.y - prevA.y) * (next.b.y - next.a.y)) / (prevLen * nextLen);
    if (Math.abs(cosAngle) > 0.15) break;
    pts.push(next.b);
    prevA = next.a;
    lastPt = next.b;
    count += 1;
    // Stop cleanly when a closed loop completes so the next primitive starts fresh.
    if (count >= 3 && ptDist(lastPt, first.a) <= CHAIN_JOIN_TOL_MM) {
      return { points: pts.slice(0, -1), closed: true, count };
    }
  }

  return { points: pts, closed: false, count };
}
