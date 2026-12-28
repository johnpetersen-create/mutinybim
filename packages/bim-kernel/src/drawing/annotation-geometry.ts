import { paperTextWidth } from "../annotation/annotations";
import { glyphVerticalExtents } from "../annotation/text-layout";
import { boxToPaper, type TextBlock } from "../annotation/text-note";
import type { Vec2 } from "../types";
import { TEXT_TONE_GREY, type Primitive } from "./sheet";

/**
 * Paper-mm geometry shared by the annotation conflict analysis (`annotation-conflicts.ts`) and automatic leader routing
 * (`annotation/leader-routing.ts`), so both judge a crossing, a clearance and a text box the same way. Moved out of the
 * analysis unchanged.
 */


export interface Seg {
  readonly a: Vec2;
  readonly b: Vec2;
}

export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const len = (s: Seg): number => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);

export type SegHit = { readonly kind: "cross"; readonly at: Vec2; readonly distA: number; readonly distB: number } | { readonly kind: "overlap"; readonly from: Vec2; readonly to: Vec2; readonly length: number };

/** Where two segments meet: a point (with how far it is from the nearest end of each segment), a collinear overlap, or null. */
export function intersect(p: Seg, q: Seg): SegHit | null {
  const r = sub(p.b, p.a);
  const s = sub(q.b, q.a);
  const lp = Math.hypot(r.x, r.y);
  const lq = Math.hypot(s.x, s.y);
  if (lp < 1e-9 || lq < 1e-9) return null;
  const denom = cross(r, s);
  const qp = sub(q.a, p.a);
  if (Math.abs(denom) < 1e-9 * lp * lq) {
    // parallel: only collinear segments can overlap
    if (Math.abs(cross(qp, r)) > 1e-4 * lp) return null;
    const ua = ((q.a.x - p.a.x) * r.x + (q.a.y - p.a.y) * r.y) / (lp * lp);
    const ub = ((q.b.x - p.a.x) * r.x + (q.b.y - p.a.y) * r.y) / (lp * lp);
    const lo = Math.max(0, Math.min(ua, ub));
    const hi = Math.min(1, Math.max(ua, ub));
    if (hi - lo <= 1e-9) return null;
    return { kind: "overlap", from: { x: p.a.x + r.x * lo, y: p.a.y + r.y * lo }, to: { x: p.a.x + r.x * hi, y: p.a.y + r.y * hi }, length: (hi - lo) * lp };
  }
  const t = cross(qp, s) / denom;
  const u = cross(qp, r) / denom;
  const eps = 1e-9;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
  return { kind: "cross", at: { x: p.a.x + r.x * t, y: p.a.y + r.y * t }, distA: Math.min(t, 1 - t) * lp, distB: Math.min(u, 1 - u) * lq };
}

export type Poly = readonly Vec2[];

export function area(poly: Poly): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** The polygon wound counter-clockwise on the page's axes, so the clip tests below share one orientation. */
export const ccw = (poly: Poly): Poly => (area(poly) < 0 ? [...poly].reverse() : poly);

/** Sutherland–Hodgman: `subject` clipped by a convex `clip`. */
export function clipPolygon(subject: Poly, clip: Poly): Vec2[] {
  const c = ccw(clip);
  let out: Vec2[] = [...subject];
  for (let i = 0; i < c.length && out.length > 0; i++) {
    const a = c[i] as Vec2;
    const b = c[(i + 1) % c.length] as Vec2;
    const inside = (p: Vec2) => cross(sub(b, a), sub(p, a)) >= -1e-9;
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const cur = input[j] as Vec2;
      const prev = input[(j + input.length - 1) % input.length] as Vec2;
      const ci = inside(cur);
      const pi = inside(prev);
      if (ci !== pi) {
        const hit = intersect({ a: prev, b: cur }, { a: { x: a.x + (a.x - b.x) * 1e4, y: a.y + (a.y - b.y) * 1e4 }, b: { x: b.x + (b.x - a.x) * 1e4, y: b.y + (b.y - a.y) * 1e4 } });
        if (hit && hit.kind === "cross") out.push(hit.at);
      }
      if (ci) out.push(cur);
    }
  }
  return out;
}

/** The part of a segment inside a convex polygon (Cyrus–Beck), or null. */
export function clipSegmentToPolygon(s: Seg, poly: Poly): Seg | null {
  const c = ccw(poly);
  const d = sub(s.b, s.a);
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < c.length; i++) {
    const a = c[i] as Vec2;
    const b = c[(i + 1) % c.length] as Vec2;
    const e = sub(b, a);
    const num = cross(e, sub(s.a, a));
    const den = cross(e, d);
    if (Math.abs(den) < 1e-12) {
      if (num < 0) return null;
      continue;
    }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return { a: { x: s.a.x + d.x * t0, y: s.a.y + d.y * t0 }, b: { x: s.a.x + d.x * t1, y: s.a.y + d.y * t1 } };
}

/** `poly` pulled in by `by` on every side (a rectangle only: its corners move toward the centre along each axis). */
export function shrinkQuad(q: Poly, by: number): Poly | null {
  const cx = q.reduce((a, p) => a + p.x, 0) / q.length;
  const cy = q.reduce((a, p) => a + p.y, 0) / q.length;
  const w = Math.hypot((q[1] as Vec2).x - (q[0] as Vec2).x, (q[1] as Vec2).y - (q[0] as Vec2).y);
  const h = Math.hypot((q[3] as Vec2).x - (q[0] as Vec2).x, (q[3] as Vec2).y - (q[0] as Vec2).y);
  if (w <= 2 * by || h <= 2 * by) return null;
  const kx = (w - 2 * by) / w;
  const ky = (h - 2 * by) / h;
  const ux = sub(q[1] as Vec2, q[0] as Vec2);
  const uy = sub(q[3] as Vec2, q[0] as Vec2);
  const o = { x: cx - (ux.x * kx + uy.x * ky) / 2, y: cy - (ux.y * kx + uy.y * ky) / 2 };
  return [o, { x: o.x + ux.x * kx, y: o.y + ux.y * kx }, { x: o.x + ux.x * kx + uy.x * ky, y: o.y + ux.y * kx + uy.y * ky }, { x: o.x + uy.x * ky, y: o.y + uy.y * ky }];
}

export interface Near {
  readonly d: number;
  readonly p: Vec2;
  readonly q: Vec2;
}

export function closestOnSegment(pt: Vec2, s: Seg): Vec2 {
  const d = sub(s.b, s.a);
  const l2 = d.x * d.x + d.y * d.y;
  if (l2 < 1e-12) return s.a;
  const t = Math.max(0, Math.min(1, ((pt.x - s.a.x) * d.x + (pt.y - s.a.y) * d.y) / l2));
  return { x: s.a.x + d.x * t, y: s.a.y + d.y * t };
}

/** Shortest distance between two segments, with the nearest point on each; 0 where they meet. */
export function segSegNear(s: Seg, t: Seg): Near {
  const hit = intersect(s, t);
  if (hit) {
    const at = hit.kind === "cross" ? hit.at : hit.from;
    return { d: 0, p: at, q: at };
  }
  let best: Near | null = null;
  const consider = (pt: Vec2, onS: boolean): void => {
    const other = closestOnSegment(pt, onS ? t : s);
    const d = Math.hypot(pt.x - other.x, pt.y - other.y);
    if (!best || d < best.d) best = onS ? { d, p: pt, q: other } : { d, p: other, q: pt };
  };
  consider(s.a, true);
  consider(s.b, true);
  consider(t.a, false);
  consider(t.b, false);
  return best ?? { d: Infinity, p: s.a, q: t.a };
}

export function polyEdges(poly: Poly): Seg[] {
  return poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length] as Vec2 }));
}

/** Shortest distance between a segment and a convex polygon; 0 when they touch or the segment is inside. */
export function segPolyNear(s: Seg, poly: Poly): Near {
  if (pointInPolygon(s.a, poly) || pointInPolygon(s.b, poly)) return { d: 0, p: s.a, q: s.a };
  let best: Near | null = null;
  for (const e of polyEdges(poly)) {
    const n = segSegNear(s, e);
    if (!best || n.d < best.d) best = n;
  }
  return best ?? { d: Infinity, p: s.a, q: s.a };
}

/** Shortest distance between two convex polygons; 0 when they overlap. */
export function polyPolyNear(a: Poly, b: Poly): Near {
  if (pointInPolygon(a[0] as Vec2, b) || pointInPolygon(b[0] as Vec2, a)) return { d: 0, p: a[0] as Vec2, q: a[0] as Vec2 };
  let best: Near | null = null;
  const eb = polyEdges(b);
  for (const e of polyEdges(a)) {
    for (const f of eb) {
      const n = segSegNear(e, f);
      if (!best || n.d < best.d) best = n;
    }
  }
  return best ?? { d: Infinity, p: a[0] as Vec2, q: b[0] as Vec2 };
}

export interface Bounds {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export function boundsOf(pts: readonly Vec2[], pad = 0): Bounds {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

export const boundsMeet = (a: Bounds, b: Bounds): boolean => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

/** A uniform grid of segments, so a box asks only for the lines near it. Candidates come back in insertion order. */
export class SegGrid {
  private readonly cells = new Map<number, number[]>();
  constructor(private readonly cell = 10) {}
  private key(ix: number, iy: number): number {
    return (ix + 100000) * 200003 + (iy + 100000);
  }
  add(index: number, b: Bounds): void {
    for (let ix = Math.floor(b.x0 / this.cell); ix <= Math.floor(b.x1 / this.cell); ix++) {
      for (let iy = Math.floor(b.y0 / this.cell); iy <= Math.floor(b.y1 / this.cell); iy++) {
        const k = this.key(ix, iy);
        const list = this.cells.get(k);
        if (list) list.push(index);
        else this.cells.set(k, [index]);
      }
    }
  }
  query(b: Bounds): number[] {
    const seen = new Set<number>();
    for (let ix = Math.floor(b.x0 / this.cell); ix <= Math.floor(b.x1 / this.cell); ix++) {
      for (let iy = Math.floor(b.y0 / this.cell); iy <= Math.floor(b.y1 / this.cell); iy++) for (const i of this.cells.get(this.key(ix, iy)) ?? []) seen.add(i);
    }
    return [...seen].sort((x, y) => x - y);
  }
}

export const centerOf = (pts: readonly Vec2[]): Vec2 => ({ x: pts.reduce((a, q) => a + q.x, 0) / pts.length, y: pts.reduce((a, q) => a + q.y, 0) / pts.length });

/** True when `pt` lies on the segment, within 0.05 paper mm. */
export function onSegment(pt: Vec2, s: Seg): boolean {
  const d = sub(s.b, s.a);
  const l2 = d.x * d.x + d.y * d.y;
  if (l2 < 1e-12) return Math.hypot(pt.x - s.a.x, pt.y - s.a.y) < 0.05;
  const t = Math.max(0, Math.min(1, ((pt.x - s.a.x) * d.x + (pt.y - s.a.y) * d.y) / l2));
  return Math.hypot(pt.x - (s.a.x + d.x * t), pt.y - (s.a.y + d.y * t)) < 0.05;
}

export function pointInPolygon(p: Vec2, poly: Poly, tol = 1e-6): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i] as Vec2;
    const b = poly[j] as Vec2;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x + tol) inside = !inside;
  }
  return inside;
}

/** Relative luminance of a printed grey (0 black to 1 white). */
export const greyLuminance = (g: number): number => Math.pow(Math.min(1, Math.max(0, g)), 2.2);

/** Relative luminance of a `#rrggbb` colour (sRGB, WCAG), or null when there is none. */
export function hexLuminance(hex: string | undefined): number | null {
  const m = hex ? /^#([0-9a-f]{6})$/i.exec(hex) : null;
  if (!m) return null;
  const v = parseInt(m[1] as string, 16);
  const ch = (n: number): number => {
    const c = n / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch((v >> 16) & 255) + 0.7152 * ch((v >> 8) & 255) + 0.0722 * ch(v & 255);
}

export interface TextBox {
  readonly owner: string | null;
  readonly role: "note_text" | "dimension_text" | "free_text" | "tag";
  readonly text: string;
  readonly quad: Poly;
  readonly masked: boolean;
  readonly exact: boolean;
  /** Why it is approximate, when it is. */
  readonly basis?: string;
  /** Relative luminance of the printed text (0 black, 1 white), for contrast against a fill. */
  readonly lum: number;
}

export function noteLineBoxes(block: TextBlock): TextBox[] {
  const out: TextBox[] = [];
  for (const line of block.layout.lines) {
    const text = line.pieces.map((p) => p.text).join("").trim();
    if (!text) continue;
    out.push({
      owner: block.itemId,
      role: "note_text",
      text,
      quad: [
        boxToPaper(block, { x: line.left, y: line.top }),
        boxToPaper(block, { x: line.right, y: line.top }),
        boxToPaper(block, { x: line.right, y: line.top + line.height }),
        boxToPaper(block, { x: line.left, y: line.top + line.height }),
      ],
      masked: block.mask === true,
      exact: true,
      lum: 0,
    });
  }
  return out;
}

/**
 * A text primitive's box. Width is measured with the writers' own metrics. Height is estimated (cap height plus a
 * quarter) unless `measured`, which uses the font's cap height above the baseline and its descent below.
 */
export function primitiveTextBox(p: Extract<Primitive, { kind: "text" }>, role: TextBox["role"], measured: boolean): TextBox {
  const w = Math.max(paperTextWidth(p.text, p.size, measured && p.bold === true), p.size * 0.5);
  const x0 = p.anchor === "start" ? p.at.x : p.anchor === "end" ? p.at.x - w : p.at.x - w / 2;
  const ext = glyphVerticalExtents(p.size);
  // paper y runs down: the baseline is at.y (or half a cap height below it when centred), caps rise above it
  const base = p.vAlign === "middle" ? p.at.y + p.size / 2 : p.at.y;
  const y0 = measured ? base - ext.capMm : p.vAlign === "middle" ? p.at.y - p.size * 0.6 : p.at.y - p.size;
  const y1 = measured ? base + ext.descentMm : p.vAlign === "middle" ? p.at.y + p.size * 0.6 : p.at.y + p.size * 0.25;
  const rad = ((p.rotate ?? 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const turn = (x: number, y: number): Vec2 => ({ x: p.at.x + (x - p.at.x) * c - (y - p.at.y) * s, y: p.at.y + (x - p.at.x) * s + (y - p.at.y) * c });
  return {
    owner: p.noteId ?? null,
    role,
    text: p.text,
    quad: [turn(x0, y0), turn(x0 + w, y0), turn(x0 + w, y1), turn(x0, y1)],
    masked: p.mask === true,
    exact: measured,
    ...(measured ? {} : { basis: "The text's height is estimated from its size; its width is measured." }),
    lum: hexLuminance(p.color) ?? greyLuminance(TEXT_TONE_GREY[p.tone ?? "ink"]),
  };
}
