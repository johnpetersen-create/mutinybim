import { DEFAULT_UNIT_SYSTEM, fineLengthText, lengthText, type UnitSystem } from "../display-units";
import type { UnderlayVectorData } from "./types";

/**
 * Reading a plan's walls and doors from its drawing vectors: the first step
 * of a vector-PDF sheet import (idea bank #4). It only reads. It places
 * nothing in the model and picks no wall or door type.
 *
 * The input is what `parseVectorPdf` (or a DWG/DXF read) returns: line
 * segments in sheet points, curves already flattened into short segments.
 * The caller gives the sheet scale as millimetres of model per sheet point.
 *
 * Every wall candidate says why it was read, and which source segments it
 * came from (`s<index>` into `vectors.segments`):
 *
 * - `paired`: two parallel faces a wall thickness apart that run alongside
 *   each other for longer than that thickness. Its centreline runs between
 *   them. Ends that stop short of a crossing wall are carried to that wall's
 *   centreline, so a room's walls meet at their corners. A wall broken by a
 *   door opening reads as one wall with the door on it.
 * - `gap_closed`: paired faces broken by a short gap with no door in it,
 *   bridged. `gapMm` says how much was bridged.
 * - `single_face`: one line with no partner face whose two ends meet walls
 *   that were read. The line is taken as the centreline and the thickness is
 *   assumed.
 * - `layer_only`: one line with no partner face on a layer the caller named
 *   as a wall layer. The thickness is assumed.
 *
 * A door is a swing arc whose centre carries a straight leaf as long as the
 * arc's radius, ending at one end of the arc. The centre is the hinge; the
 * other end of the arc is the strike side of the opening.
 *
 * Anything that is not clearly a wall or a door (a hatch, a swing arc with no
 * leaf, a lone line, a door on no wall) goes in `notes` in plain words with
 * its segment ids, never dropped silently.
 */

export interface PlanReadPoint {
  readonly x: number;
  readonly y: number;
}

/** Why a wall candidate was read. */
export type PlanWallConfidence = "paired" | "single_face" | "gap_closed" | "layer_only";

export interface PlanReadWall {
  /** `W1`, `W2`... in reading order. */
  readonly id: string;
  /** Centreline start, model mm from the sheet origin (bottom-left, Y up). */
  readonly start: PlanReadPoint;
  readonly end: PlanReadPoint;
  readonly thicknessMm: number;
  readonly confidence: PlanWallConfidence;
  /** For `gap_closed`: the length of drawing bridged, mm. */
  readonly gapMm?: number;
  /** The source segments it was read from: `s<index>` into the underlay's segments. */
  readonly segmentIds: readonly string[];
}

export interface PlanReadDoor {
  /** Arc centre: where the leaf turns. */
  readonly hinge: PlanReadPoint;
  /** The far side of the opening: the end of the swing arc the leaf does not reach. */
  readonly strike: PlanReadPoint;
  /** The free end of the leaf as drawn. */
  readonly leafTip: PlanReadPoint;
  /** Leaf length (the arc's radius). */
  readonly widthMm: number;
  /** How far the drawn leaf stands open, in degrees. */
  readonly swingDeg: number;
  /** Index into `walls` of the wall the opening is in, or null when it is on none. */
  readonly wallIndex: number | null;
  /** Distance from the wall's start to the middle of the opening, or null when it is on no wall. */
  readonly centerAlongWallMm: number | null;
  /** The swing arc's and the leaf's source segments. */
  readonly segmentIds: readonly string[];
}

/** Something seen but not read, with the source segments it covers (empty when it is only a count). */
export interface PlanReadNote {
  readonly reason: string;
  readonly segmentIds: readonly string[];
}

export interface PlanRead {
  readonly walls: readonly PlanReadWall[];
  readonly doors: readonly PlanReadDoor[];
  /** What was seen but not read, in plain words. */
  readonly notes: readonly PlanReadNote[];
}

export interface ReadPlanOptions {
  /** Model millimetres per sheet point: 25.4 / 72 x the scale denominator (17.639 at 1:50). */
  readonly mmPerPoint: number;
  /** Thinnest and thickest wall to read. Default 50 to 600 mm. */
  readonly wallThicknessMm?: readonly [number, number];
  /** Narrowest and widest door leaf to read. Default 500 to 1500 mm. */
  readonly doorWidthMm?: readonly [number, number];
  /** Longest break in a wall's faces with no door that is bridged (`gap_closed`). Default 300 mm; 0 bridges none. */
  readonly maxGapMm?: number;
  /** Layer names whose lines may be walls. Absent: every layer (a vector PDF usually has one). Doors are read from any layer. */
  readonly layers?: readonly string[];
  /** Thickness given to a `single_face` or `layer_only` wall. Default the middle paired thickness, else the thinnest allowed. */
  readonly assumedThicknessMm?: number;
  /** Units the notes print lengths in: the model's (`unitSystemOf(model)`). Default the kernel's default. */
  readonly units?: UnitSystem;
}

interface Line {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  readonly ids: readonly number[];
}

interface Arc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly p0: PlanReadPoint;
  readonly p1: PlanReadPoint;
  readonly sweepDeg: number;
  readonly ids: readonly number[];
}

interface WallPiece {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  readonly t: number;
  readonly confidence: PlanWallConfidence;
  readonly gap: number;
  /** An end cut by another pair is occupied, not a drawing gap to bridge. */
  readonly cutStart?: boolean;
  readonly cutEnd?: boolean;
  readonly ids: number[];
}

const r1 = (n: number): number => Math.round(n * 10) / 10 + 0;
const pt = (x: number, y: number): PlanReadPoint => ({ x: r1(x), y: r1(y) });
const len = (l: Pick<Line, "ax" | "ay" | "bx" | "by">): number => Math.hypot(l.bx - l.ax, l.by - l.ay);
const near = (ax: number, ay: number, bx: number, by: number, tol: number): boolean => Math.hypot(bx - ax, by - ay) <= tol;
/** An element known to be there: indexes in this file come from the array's own bounds. */
function item<T>(list: readonly T[], i: number): T {
  const v = list[i];
  if (v === undefined) throw new Error(`Plan read: no item ${i} of ${list.length}.`);
  return v;
}
const sid = (ids: Iterable<number>): string[] => [...new Set(ids)].sort((a, b) => a - b).map((i) => `s${i}`);

/** Unit direction of a line, pointing to +x (or +y when vertical), so parallel lines compare by sign-free dot. */
function dir(l: Pick<Line, "ax" | "ay" | "bx" | "by">): { ux: number; uy: number } {
  const d = len(l) || 1;
  let ux = (l.bx - l.ax) / d;
  let uy = (l.by - l.ay) / d;
  if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0)) {
    ux = -ux;
    uy = -uy;
  }
  return { ux, uy };
}

function circleThrough(a: PlanReadPoint, b: PlanReadPoint, c: PlanReadPoint): { cx: number; cy: number; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { cx, cy, r: Math.hypot(a.x - cx, a.y - cy) };
}

/** A run of at least four short connected segments whose points all sit on one circle. */
function arcFromChain(chain: readonly Line[]): Arc | null {
  if (chain.length < 4) return null;
  const pts: PlanReadPoint[] = [{ x: item(chain, 0).ax, y: item(chain, 0).ay }, ...chain.map((l) => ({ x: l.bx, y: l.by }))];
  const c = circleThrough(item(pts, 0), item(pts, Math.floor(pts.length / 2)), item(pts, pts.length - 1));
  if (!c) return null;
  const tol = Math.max(0.01 * c.r, 1);
  for (const p of pts) if (Math.abs(Math.hypot(p.x - c.cx, p.y - c.cy) - c.r) > tol) return null;
  // Chords must be short against the radius, or a polygon's corners would pass.
  for (const l of chain) if (len(l) > 0.35 * c.r) return null;
  let sweep = 0;
  for (const l of chain) {
    const a0 = Math.atan2(l.ay - c.cy, l.ax - c.cx);
    const a1 = Math.atan2(l.by - c.cy, l.bx - c.cx);
    let da = a1 - a0;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    sweep += da;
  }
  return {
    cx: c.cx, cy: c.cy, r: c.r, p0: item(pts, 0), p1: item(pts, pts.length - 1),
    sweepDeg: Math.abs((sweep * 180) / Math.PI), ids: chain.flatMap((l) => l.ids),
  };
}

/** Merge collinear lines that touch or overlap into one, keeping every source id. */
function mergeCollinear(lines: readonly Line[], tol: number): Line[] {
  const out: Line[] = [];
  const used = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const { ux, uy } = dir(item(lines, i));
    const ox = item(lines, i).ax;
    const oy = item(lines, i).ay;
    const along = (x: number, y: number) => (x - ox) * ux + (y - oy) * uy;
    const off = (x: number, y: number) => -(x - ox) * uy + (y - oy) * ux;
    let lo = Math.min(along(item(lines, i).ax, item(lines, i).ay), along(item(lines, i).bx, item(lines, i).by));
    let hi = Math.max(along(item(lines, i).ax, item(lines, i).ay), along(item(lines, i).bx, item(lines, i).by));
    const ids = [...item(lines, i).ids];
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < lines.length; j++) {
        if (used[j]) continue;
        const l = item(lines, j);
        const d = dir(l);
        if (Math.abs(d.ux * uy - d.uy * ux) > 0.01) continue;
        if (Math.abs(off(l.ax, l.ay)) > tol || Math.abs(off(l.bx, l.by)) > tol) continue;
        const a = along(l.ax, l.ay);
        const b = along(l.bx, l.by);
        if (Math.min(a, b) > hi + tol || Math.max(a, b) < lo - tol) continue;
        lo = Math.min(lo, a, b);
        hi = Math.max(hi, a, b);
        ids.push(...l.ids);
        used[j] = true;
        grew = true;
      }
    }
    out.push({ ax: ox + lo * ux, ay: oy + lo * uy, bx: ox + hi * ux, by: oy + hi * uy, ids });
  }
  return out;
}

/**
 * Hatching: three or more parallel lines, each overlapping the next, at one even spacing no wider than a wall.
 * A wall has two faces; an even run of three or more is a pattern. Returns each run's line indexes.
 */
function findHatches(lines: readonly Line[], maxSpacing: number, tol: number): number[][] {
  const parent = lines.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(item(parent, i))));
  for (let i = 0; i < lines.length; i++) {
    const li = item(lines, i);
    if (len(li) <= tol) continue;
    const { ux, uy } = dir(li);
    const along = (x: number, y: number) => (x - li.ax) * ux + (y - li.ay) * uy;
    const off = (x: number, y: number) => -(x - li.ax) * uy + (y - li.ay) * ux;
    for (let j = i + 1; j < lines.length; j++) {
      const lj = item(lines, j);
      const dj = dir(lj);
      if (len(lj) <= tol || Math.abs(dj.ux * uy - dj.uy * ux) > 0.01) continue;
      const o = Math.abs((off(lj.ax, lj.ay) + off(lj.bx, lj.by)) / 2);
      if (o <= tol || o > maxSpacing) continue;
      const lo = Math.max(Math.min(along(li.ax, li.ay), along(li.bx, li.by)), Math.min(along(lj.ax, lj.ay), along(lj.bx, lj.by)));
      const hi = Math.min(Math.max(along(li.ax, li.ay), along(li.bx, li.by)), Math.max(along(lj.ax, lj.ay), along(lj.bx, lj.by)));
      if (hi - lo <= tol) continue;
      parent[root(j)] = root(i);
    }
  }
  const groups = new Map<number, number[]>();
  lines.forEach((_, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), i]));
  const out: number[][] = [];
  for (const members of groups.values()) {
    if (members.length < 3) continue;
    const base = item(lines, item(members, 0));
    const { ux, uy } = dir(base);
    const offs = members.map((m) => {
      const l = item(lines, m);
      return -((l.ax + l.bx) / 2 - base.ax) * uy + ((l.ay + l.by) / 2 - base.ay) * ux;
    });
    const levels: number[] = [];
    for (const o of [...offs].sort((a, b) => a - b)) if (!levels.length || o - item(levels, levels.length - 1) > tol) levels.push(o);
    if (levels.length < 3) continue;
    const gaps = levels.slice(1).map((o, k) => o - item(levels, k));
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    if (gaps.every((g) => Math.abs(g - mean) <= Math.max(tol, 0.05 * mean))) out.push(members);
  }
  return out;
}

/** Pair parallel faces into wall pieces, thinnest first; each stretch of a face is used once. Returns the pieces and the lines used. */
function pairFaces(lines: readonly Line[], minT: number, maxT: number): { pieces: WallPiece[]; used: Set<number> } {
  interface Candidate {
    readonly i: number;
    readonly j: number;
    readonly gap: number;
    readonly lo: number;
    readonly hi: number;
    readonly ux: number;
    readonly uy: number;
    readonly ox: number;
    readonly oy: number;
    readonly mid: number;
  }
  const cands: Candidate[] = [];
  for (let i = 0; i < lines.length; i++) {
    const li = item(lines, i);
    const { ux, uy } = dir(li);
    const ox = li.ax;
    const oy = li.ay;
    const along = (x: number, y: number) => (x - ox) * ux + (y - oy) * uy;
    const off = (x: number, y: number) => -(x - ox) * uy + (y - oy) * ux;
    for (let j = i + 1; j < lines.length; j++) {
      const lj = item(lines, j);
      const dj = dir(lj);
      if (Math.abs(dj.ux * uy - dj.uy * ux) > 0.01) continue;
      const oa = off(lj.ax, lj.ay);
      const ob = off(lj.bx, lj.by);
      const gap = Math.abs((oa + ob) / 2);
      if (gap < minT || gap > maxT) continue;
      const lo = Math.max(Math.min(along(li.ax, li.ay), along(li.bx, li.by)), Math.min(along(lj.ax, lj.ay), along(lj.bx, lj.by)));
      const hi = Math.min(Math.max(along(li.ax, li.ay), along(li.bx, li.by)), Math.max(along(lj.ax, lj.ay), along(lj.bx, lj.by)));
      if (hi - lo <= gap) continue;
      cands.push({ i, j, gap, lo, hi, ux, uy, ox, oy, mid: (oa + ob) / 4 });
    }
  }
  cands.sort((a, b) => a.gap - b.gap || a.i - b.i || a.j - b.j);
  // Store occupied lengths on each face. Project both lists onto the current candidate so
  // a shorter, thinner pair can claim the middle without consuming either free end.
  const axes = lines.map(dir);
  const claimed = lines.map(() => [] as Array<readonly [number, number]>);
  const pieces: WallPiece[] = [];
  const used = new Set<number>();
  for (const c of cands) {
    const faces = [c.i, c.j].map((k) => {
      const line = item(lines, k);
      const axis = item(axes, k);
      const origin = (line.ax - c.ox) * c.ux + (line.ay - c.oy) * c.uy;
      // Parallel by construction, but the two axes can point in opposite directions.
      const scale = axis.ux * c.ux + axis.uy * c.uy;
      return { origin, scale, spans: item(claimed, k) };
    });
    const blocked: Array<readonly [number, number]> = [];
    for (const { origin, scale, spans } of faces) {
      for (const [a, b] of spans) {
        const start = origin + a * scale;
        const end = origin + b * scale;
        const lo = Math.max(c.lo, Math.min(start, end));
        const hi = Math.min(c.hi, Math.max(start, end));
        if (hi - lo > 1e-6) blocked.push([lo, hi]);
      }
    }
    const addPiece = (lo: number, hi: number) => {
      if (hi - lo <= c.gap) return;
      for (const { origin, scale, spans } of faces) spans.push([(lo - origin) / scale, (hi - origin) / scale]);
      used.add(c.i);
      used.add(c.j);
      pieces.push({
        sx: c.ox + lo * c.ux - c.uy * c.mid, sy: c.oy + lo * c.uy + c.ux * c.mid,
        ex: c.ox + hi * c.ux - c.uy * c.mid, ey: c.oy + hi * c.uy + c.ux * c.mid,
        cutStart: lo > c.lo, cutEnd: hi < c.hi, t: c.gap,
        confidence: "paired", gap: 0, ids: [...item(lines, c.i).ids, ...item(lines, c.j).ids],
      });
    };
    let cursor = c.lo;
    for (const [lo, hi] of blocked.sort((a, b) => a[0] - b[0])) {
      addPiece(cursor, lo);
      cursor = Math.max(cursor, hi);
    }
    addPiece(cursor, c.hi);
  }
  return { pieces, used };
}

/** Carry each wall end that stops short of a crossing wall to that wall's centreline. */
function joinCorners(walls: WallPiece[], tol: number): void {
  for (const w of walls) {
    for (const end of ["s", "e"] as const) {
      let best: { x: number; y: number; d: number } | null = null;
      for (const o of walls) {
        if (o === w) continue;
        const wx = w.ex - w.sx;
        const wy = w.ey - w.sy;
        const ox = o.ex - o.sx;
        const oy = o.ey - o.sy;
        const den = wx * oy - wy * ox;
        const wl = Math.hypot(wx, wy);
        const ol = Math.hypot(ox, oy);
        if (Math.abs(den) < 0.1 * wl * ol) continue;
        const t = ((o.sx - w.sx) * oy - (o.sy - w.sy) * ox) / den;
        const u = ((o.sx - w.sx) * wy - (o.sy - w.sy) * wx) / den;
        const px = w.sx + t * wx;
        const py = w.sy + t * wy;
        const ex = end === "s" ? w.sx : w.ex;
        const ey = end === "s" ? w.sy : w.ey;
        const d = Math.hypot(px - ex, py - ey);
        const reach = (w.t + o.t) / 2 + tol;
        // The crossing must lie off this end (not inside the wall) and within the other wall, give or take its half thickness.
        const beyond = end === "s" ? t <= 0.5 : t >= 0.5;
        const uSlack = (o.t / 2 + tol) / ol;
        if (!beyond || d > reach || u < -uSlack || u > 1 + uSlack) continue;
        if (!best || d < best.d) best = { x: px, y: py, d };
      }
      if (!best) continue;
      if (end === "s") {
        w.sx = best.x;
        w.sy = best.y;
      } else {
        w.ex = best.x;
        w.ey = best.y;
      }
    }
  }
}

function orient(w: WallPiece): WallPiece {
  if (w.ex < w.sx - 1e-6 || (Math.abs(w.ex - w.sx) <= 1e-6 && w.ey < w.sy)) return { ...w, sx: w.ex, sy: w.ey, ex: w.sx, ey: w.sy, cutStart: w.cutEnd, cutEnd: w.cutStart };
  return w;
}

/** Shortest distance from a point to a wall's centreline segment. */
function distToPiece(w: WallPiece, x: number, y: number): number {
  const wx = w.ex - w.sx;
  const wy = w.ey - w.sy;
  const l2 = wx * wx + wy * wy || 1;
  const t = Math.min(1, Math.max(0, ((x - w.sx) * wx + (y - w.sy) * wy) / l2));
  return Math.hypot(x - (w.sx + t * wx), y - (w.sy + t * wy));
}

/** Read walls and doors from plan vectors (sheet points) at the given scale. */
export function readPlanFromVectors(vectors: UnderlayVectorData, options: ReadPlanOptions): PlanRead {
  return readPlanCore(vectors, options, vectors.segments.map((_, i) => i));
}

function readPlanCore(vectors: UnderlayVectorData, options: ReadPlanOptions, sourceIndex: readonly number[]): PlanRead {
  const k = options.mmPerPoint;
  if (!(k > 0) || !Number.isFinite(k)) throw new Error("Give the sheet scale as model millimetres per sheet point (17.639 at 1:50).");
  const [minT, maxT] = options.wallThicknessMm ?? [50, 600];
  const [minW, maxW] = options.doorWidthMm ?? [500, 1500];
  const maxGap = options.maxGapMm ?? 300;
  if (![minT, maxT, minW, maxW, maxGap].every(Number.isFinite) || minT <= 0 || maxT < minT || minW <= 0 || maxW < minW || maxGap < 0)
    throw new Error("Give positive wall thickness and door width ranges (smallest first) and a gap of 0 mm or more.");
  // PDF extraction rounds in sheet points. CAD source units are arbitrary, so compare
  // CAD geometry with the same model-space slack as a millimetre drawing.
  const slackScale = vectors.cadUnit || vectors.sourceVersion?.startsWith("AC") ? 1 : k;
  const tol = Math.max(1, 0.25 * slackScale);
  const notes: PlanReadNote[] = [];
  const units = options.units ?? DEFAULT_UNIT_SYSTEM;
  const where = (x: number, y: number) => `(${lengthText(x, units)}, ${lengthText(y, units)}) from the sheet origin`;
  const wallLayers = options.layers?.length ? new Set(options.layers.map((n) => n.trim().toUpperCase())) : null;
  const layerName = (i: number) => (vectors.layers[i]?.name ?? "0").trim().toUpperCase();

  const raw: Array<Line & { readonly layer: number }> = vectors.segments.map(([ax, ay, bx, by, layer], n) => ({
    ax: ax * k, ay: ay * k, bx: bx * k, by: by * k, ids: [item(sourceIndex, n)], layer,
  }));

  // 1. Swing arcs: runs of connected short segments on one circle.
  const inArc = new Array<boolean>(raw.length).fill(false);
  const arcs: Arc[] = [];
  let i = 0;
  while (i < raw.length) {
    let j = i + 1;
    while (j < raw.length && near(item(raw, j - 1).bx, item(raw, j - 1).by, item(raw, j).ax, item(raw, j).ay, 1e-6 + 0.002 * slackScale)) j++;
    // A path may run straight into an arc (a leaf drawn on to its swing): take the longest arc from each start.
    let s = i;
    while (s < j) {
      let best: { arc: Arc; e: number } | null = null;
      for (let e = s + 4; e <= j; e++) {
        const arc = arcFromChain(raw.slice(s, e));
        if (!arc) break;
        best = { arc, e };
      }
      if (!best) {
        s++;
        continue;
      }
      arcs.push(best.arc);
      for (let m = s; m < best.e; m++) inArc[m] = true;
      s = best.e;
    }
    i = j;
  }

  // Leaves are matched on the lines as drawn: merged, a leaf would run on into the jamb it stands on.
  const straight = raw.filter((_, n) => !inArc[n]);

  // 2. Doors: an arc whose centre carries a leaf as long as its radius, ending at one end of the arc.
  const leafUsed = new Set<Line>();
  const found: Array<{ hinge: PlanReadPoint; strike: PlanReadPoint; tip: PlanReadPoint; r: number; sweep: number; ids: readonly number[] }> = [];
  for (const a of arcs) {
    const at = where(a.cx, a.cy);
    if (a.r < minW || a.r > maxW) {
      notes.push({ reason: `An arc of radius ${lengthText(a.r, units)} centred at ${at} is not read: its radius is outside the door widths read.`, segmentIds: sid(a.ids) });
      continue;
    }
    if (a.sweepDeg < 45 || a.sweepDeg > 135) {
      notes.push({ reason: `A ${Math.round(a.sweepDeg)} degree arc centred at ${at} is not read as a door swing: a swing is drawn between 45 and 135 degrees.`, segmentIds: sid(a.ids) });
      continue;
    }
    let match: { leaf: Line; tip: PlanReadPoint; strike: PlanReadPoint } | null = null;
    for (const l of straight) {
      if (leafUsed.has(l) || Math.abs(len(l) - a.r) > Math.max(tol, 0.02 * a.r)) continue;
      const ends: Array<[number, number, number, number]> = [
        [l.ax, l.ay, l.bx, l.by],
        [l.bx, l.by, l.ax, l.ay],
      ];
      for (const [hx, hy, tx, ty] of ends) {
        if (!near(hx, hy, a.cx, a.cy, tol)) continue;
        if (near(tx, ty, a.p0.x, a.p0.y, tol)) match = { leaf: l, tip: a.p0, strike: a.p1 };
        else if (near(tx, ty, a.p1.x, a.p1.y, tol)) match = { leaf: l, tip: a.p1, strike: a.p0 };
        if (match) break;
      }
      if (match) break;
    }
    if (!match) {
      notes.push({
        reason: `A door swing centred at ${at} has no leaf line from its centre to the end of the arc, so it was not read as a door. Draw the leaf, or place this door by hand.`,
        segmentIds: sid(a.ids),
      });
      continue;
    }
    leafUsed.add(match.leaf);
    found.push({ hinge: { x: a.cx, y: a.cy }, strike: match.strike, tip: match.tip, r: a.r, sweep: a.sweepDeg, ids: [...a.ids, ...match.leaf.ids] });
  }

  // 3. Lines that may be walls: not a leaf, on a wall layer when the caller named some.
  const candidates: Line[] = [];
  const excludedIds: number[] = [];
  for (const l of straight) {
    if (leafUsed.has(l)) continue;
    if (wallLayers && !wallLayers.has(layerName(l.layer))) excludedIds.push(...l.ids);
    else candidates.push(l);
  }
  if (excludedIds.length) notes.push({
    reason: `${excludedIds.length} lines on layers not named as wall layers were not read as walls.`,
    segmentIds: sid(excludedIds),
  });

  // 4. Hatching is set aside before pairing: its even lines would otherwise pair as thin walls.
  const hatches = findHatches(candidates, maxT, tol);
  const inHatch = new Set(hatches.flat());
  const hatchBoxes = hatches.map((members) => {
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, ids: [] as number[] };
    for (const m of members) {
      const l = item(candidates, m);
      box.minX = Math.min(box.minX, l.ax, l.bx);
      box.minY = Math.min(box.minY, l.ay, l.by);
      box.maxX = Math.max(box.maxX, l.ax, l.bx);
      box.maxY = Math.max(box.maxY, l.ay, l.by);
      box.ids.push(...l.ids);
    }
    return box;
  });

  // 5. Walls: paired faces, corners joined.
  const lines = mergeCollinear(candidates.filter((_, n) => !inHatch.has(n)), tol);
  const paired = pairFaces(lines, minT, maxT);
  let pieces = paired.pieces;
  joinCorners(pieces, tol);
  pieces = pieces.map(orient);

  const opensOnto = (w: WallPiece, d: (typeof found)[number]): { lo: number; hi: number } | null => {
    const wl = Math.hypot(w.ex - w.sx, w.ey - w.sy) || 1;
    const ux = (w.ex - w.sx) / wl;
    const uy = (w.ey - w.sy) / wl;
    const off = (p: PlanReadPoint) => Math.abs(-(p.x - w.sx) * uy + (p.y - w.sy) * ux);
    if (off(d.hinge) > w.t / 2 + tol || off(d.strike) > w.t / 2 + tol) return null;
    const a = (d.hinge.x - w.sx) * ux + (d.hinge.y - w.sy) * uy;
    const b = (d.strike.x - w.sx) * ux + (d.strike.y - w.sy) * uy;
    return { lo: Math.min(a, b), hi: Math.max(a, b) };
  };

  // 6. Pieces either side of a door opening are one wall; either side of a short break with no door, one wall with the
  // gap bridged. Pieces that only touch (a wall meeting another at a T) stay separate.
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let p = 0; p < pieces.length; p++) {
      for (let q = 0; q < pieces.length; q++) {
        if (p === q) continue;
        const a = item(pieces, p);
        const b = item(pieces, q);
        if (a.cutEnd || b.cutStart || Math.abs(a.t - b.t) > tol) continue;
        const al = Math.hypot(a.ex - a.sx, a.ey - a.sy) || 1;
        const ux = (a.ex - a.sx) / al;
        const uy = (a.ey - a.sy) / al;
        const off = (x: number, y: number) => Math.abs(-(x - a.sx) * uy + (y - a.sy) * ux);
        if (off(b.sx, b.sy) > tol || off(b.ex, b.ey) > tol) continue;
        const bs = (b.sx - a.sx) * ux + (b.sy - a.sy) * uy;
        if (bs < al - tol) continue;
        const gap = bs - al;
        const door = found.some((d) => {
          const o = opensOnto(a, d);
          return o !== null && o.lo <= al + tol && o.hi >= bs - tol;
        });
        const shortGap = !door && gap > tol && gap <= maxGap + tol;
        if (!door && !shortGap) continue;
        const confidence: PlanWallConfidence = shortGap || a.confidence === "gap_closed" || b.confidence === "gap_closed" ? "gap_closed" : "paired";
        pieces[p] = { sx: a.sx, sy: a.sy, ex: b.ex, ey: b.ey, cutStart: a.cutStart, cutEnd: b.cutEnd, t: a.t, confidence, gap: a.gap + b.gap + (shortGap ? gap : 0), ids: [...a.ids, ...b.ids] };
        pieces.splice(q, 1);
        merged = true;
        break outer;
      }
    }
  }

  // 7. Lines no pair used: a wall end or jamb joins its wall's sources; a long line meeting walls at both ends is a
  // single-face wall; one on a named wall layer is a layer-only wall; anything else is a note.
  const reach = (x: number, y: number) => pieces.find((w) => distToPiece(w, x, y) <= w.t + tol);
  const middle = [...pieces.map((w) => w.t)].sort((a, b) => a - b)[Math.floor(pieces.length / 2)];
  const assumed = options.assumedThicknessMm ?? middle ?? minT;
  if (!(assumed > 0) || !Number.isFinite(assumed)) throw new Error("Give the assumed thickness of a single-face wall in mm, more than 0.");
  const inBox = (l: Line) => hatchBoxes.find((b) => [[l.ax, l.ay], [l.bx, l.by]].every(([x = NaN, y = NaN]) =>
    x >= b.minX - tol && x <= b.maxX + tol && y >= b.minY - tol && y <= b.maxY + tol));
  const lone: PlanReadNote[] = [];
  const shortIds: number[] = [];
  const singles: WallPiece[] = [];
  lines.forEach((l, n) => {
    if (paired.used.has(n)) return;
    const box = inBox(l);
    if (box) {
      box.ids.push(...l.ids);
      return;
    }
    const atA = reach(l.ax, l.ay);
    const atB = reach(l.bx, l.by);
    if (len(l) <= maxT) {
      if (atA && atB) atA.ids.push(...l.ids);
      else shortIds.push(...l.ids);
      return;
    }
    if (atA && atB) singles.push({ sx: l.ax, sy: l.ay, ex: l.bx, ey: l.by, t: assumed, confidence: "single_face", gap: 0, ids: [...l.ids] });
    else if (wallLayers) singles.push({ sx: l.ax, sy: l.ay, ex: l.bx, ey: l.by, t: assumed, confidence: "layer_only", gap: 0, ids: [...l.ids] });
    else lone.push({
      reason: `A ${lengthText(len(l), units)} line from ${where(l.ax, l.ay)} has no partner face and does not meet walls at both ends, so it was not read as a wall.`,
      segmentIds: sid(l.ids),
    });
  });
  hatchBoxes.forEach((b) => notes.push({
    reason: `A hatch of evenly spaced parallel lines between ${where(b.minX, b.minY)} and ${where(b.maxX, b.maxY)} is not a wall and was not read.`,
    segmentIds: sid(b.ids),
  }));
  notes.push(...lone);
  if (shortIds.length) notes.push({ reason: `${sid(shortIds).length} short lines that end at no wall were not read.`, segmentIds: sid(shortIds) });

  pieces = [...pieces, ...singles.map(orient)];
  pieces.sort((a, b) => a.sx - b.sx || a.sy - b.sy || a.ex - b.ex || a.ey - b.ey);
  const walls: PlanReadWall[] = pieces.map((w, n) => ({
    id: `W${n + 1}`,
    start: pt(w.sx, w.sy),
    end: pt(w.ex, w.ey),
    thicknessMm: r1(w.t),
    confidence: w.confidence,
    ...(w.confidence === "gap_closed" ? { gapMm: r1(w.gap) } : {}),
    segmentIds: sid(w.ids),
  }));

  const doors: PlanReadDoor[] = found.map((d) => {
    let host: { index: number; center: number } | null = null;
    pieces.forEach((w, index) => {
      if (host || w.confidence === "single_face" || w.confidence === "layer_only") return;
      const o = opensOnto(w, d);
      const wl = Math.hypot(w.ex - w.sx, w.ey - w.sy);
      if (o && o.lo >= -tol && o.hi <= wl + tol) host = { index, center: (o.lo + o.hi) / 2 };
    });
    const h = host as { index: number; center: number } | null;
    if (!h) notes.push({ reason: `The door hinged at ${where(d.hinge.x, d.hinge.y)} opens onto no wall that was read; check the wall lines around it.`, segmentIds: sid(d.ids) });
    return {
      hinge: pt(d.hinge.x, d.hinge.y),
      strike: pt(d.strike.x, d.strike.y),
      leafTip: pt(d.tip.x, d.tip.y),
      widthMm: r1(d.r),
      swingDeg: r1(d.sweep),
      wallIndex: h ? h.index : null,
      centerAlongWallMm: h ? r1(h.center) : null,
      segmentIds: sid(d.ids),
    };
  });

  return { walls, doors, notes };
}

/** Sheet coordinates are PDF points, with Y up. Model coordinates are mm.
 * The first two controls set the scale and bearing. The others independently check them. */
export interface PlanFrame {
  readonly crop: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly controls: readonly { readonly sheet: PlanReadPoint; readonly modelMm: PlanReadPoint }[];
  readonly toleranceMm: number;
  /** Layer names whose lines may be walls. Absent: every layer. */
  readonly layers?: readonly string[];
  /** Thinnest and thickest wall to read, mm. Default 50 to 600. */
  readonly wallThicknessMm?: readonly [number, number];
  /** Longest break with no door bridged as `gap_closed`, mm. Default 300; 0 bridges none. */
  readonly maxGapMm?: number;
  /** Thickness given to a `single_face` or `layer_only` wall, mm. Default the middle paired thickness. */
  readonly assumedThicknessMm?: number;
}
export interface RegisteredPlan extends PlanRead {
  readonly mmPerPoint: number;
  readonly residualsMm: readonly number[];
  readonly excludedSegments: number;
  readonly labels: readonly { readonly text: string; readonly at: PlanReadPoint }[];
}

/** Register a single plan window without guessing the page scale or importing insets.
 * Wall and door coordinates are in the checked frame. Notes retain sheet-relative distances. */
export function readRegisteredPlan(vectors: UnderlayVectorData, frame: PlanFrame, units?: UnitSystem): RegisteredPlan {
  const { controls, crop: { minX, minY, maxX, maxY }, toleranceMm } = frame;
  if (![minX, minY, maxX, maxY, toleranceMm].every(Number.isFinite) || minX >= maxX || minY >= maxY || toleranceMm <= 0)
    throw new Error("Give a finite plan window with positive area and a positive check tolerance in mm.");
  const inside = (x: number, y: number) => x >= minX && x <= maxX && y >= minY && y <= maxY;
  if (controls.length < 3 || controls.some(({sheet, modelMm}) =>
    ![sheet.x, sheet.y, modelMm.x, modelMm.y].every(Number.isFinite) || !inside(sheet.x, sheet.y)))
    throw new Error("Give at least three finite grid controls inside this plan window.");
  const first = item(controls, 0), second = item(controls, 1);
  const dx = second.sheet.x - first.sheet.x, dy = second.sheet.y - first.sheet.y;
  const mx = second.modelMm.x - first.modelMm.x, my = second.modelMm.y - first.modelMm.y;
  const denom = dx * dx + dy * dy;
  const a = (mx * dx + my * dy) / denom, b = (my * dx - mx * dy) / denom;
  const mmPerPoint = Math.hypot(a, b);
  if (!Number.isFinite(mmPerPoint) || mmPerPoint <= 0 || Math.hypot(mx, my) <= toleranceMm)
    throw new Error("Choose two distinct grid controls for the baseline.");
  const at = (x: number, y: number): PlanReadPoint => {
    const u = x - first.sheet.x, v = y - first.sheet.y;
    const point = { x: first.modelMm.x + a * u - b * v, y: first.modelMm.y + b * u + a * v };
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Check the drawing coordinates and grid scale.");
    return point;
  };
  if (!controls.slice(2).some(({sheet}) =>
    Math.abs(dx * (sheet.y - first.sheet.y) - dy * (sheet.x - first.sheet.x)) / Math.sqrt(denom) * mmPerPoint > toleranceMm))
    throw new Error("Check the frame with a third grid control off the baseline.");
  const residualsMm = controls.map(({sheet, modelMm}, i) => {
    const p = at(sheet.x, sheet.y);
    const error = Math.hypot(p.x - modelMm.x, p.y - modelMm.y);
    if (error > toleranceMm) throw new Error(`Grid control ${i + 1} misses by ${fineLengthText(error, units)}. Check the scale and orientation of this plan.`);
    return error;
  });
  const kept: number[] = [];
  vectors.segments.forEach(([x, y, u, v], n) => { if (inside(x, y) && inside(u, v)) kept.push(n); });
  if (!kept.length) throw new Error("No complete linework in the plan window. Check the crop.");
  if (kept.length > 5000) throw new Error("Choose a smaller plan window with at most 5000 segments.");
  const segments = kept.map((n) => item(vectors.segments, n));
  const read = readPlanCore({ ...vectors, segments }, {
    mmPerPoint,
    ...(units ? { units } : {}),
    ...(frame.layers ? { layers: frame.layers } : {}),
    ...(frame.wallThicknessMm ? { wallThicknessMm: frame.wallThicknessMm } : {}),
    ...(frame.maxGapMm !== undefined ? { maxGapMm: frame.maxGapMm } : {}),
    ...(frame.assumedThicknessMm !== undefined ? { assumedThicknessMm: frame.assumedThicknessMm } : {}),
  }, kept);
  const fromSheet = (x: number, y: number) => {
    const q = at(x, y);
    return pt(q.x, q.y);
  };
  const project = (p: PlanReadPoint) => fromSheet(p.x / mmPerPoint, p.y / mmPerPoint);
  const labels = (vectors.texts ?? []).filter(t => inside(t.x,t.y) && t.text.trim()).map(t => ({text:t.text.trim(), at:fromSheet(t.x, t.y)}));
  const excludedSegments = vectors.segments.length - segments.length;
  const notes: PlanReadNote[] = [...read.notes];
  if (excludedSegments) notes.push({ reason: `${excludedSegments} segments outside or crossing the window were excluded. Check the plan edges.`, segmentIds: [] });
  if (!labels.length) notes.push({ reason: "No usable labels were read inside the plan window.", segmentIds: [] });
  return {
    mmPerPoint, residualsMm, excludedSegments, labels, notes,
    walls: read.walls.map(w => ({...w, start:project(w.start), end:project(w.end)})),
    doors: read.doors.map(d => ({...d, hinge:project(d.hinge), strike:project(d.strike), leafTip:project(d.leafTip)})),
  };
}
