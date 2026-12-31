import { DEFAULT_UNIT_SYSTEM, fineLengthText, lengthText, type UnitSystem } from "../display-units";
import type { UnderlayVectorData } from "./types";

/**
 * Reading a plan's walls, doors and windows from its drawing vectors: the first
 * step of a vector-PDF or DWG/DXF sheet import (idea bank #4). It only reads.
 * It places nothing in the model and picks no wall, door or window type.
 *
 * The input is what `parseVectorPdf` or `parseCadFile` (DWG/DXF) returns: line
 * segments in sheet/CAD units, curves already flattened into short segments.
 * The caller gives the scale as millimetres of model per drawing unit.
 *
 * Every wall candidate says why it was read, and which source segments it
 * came from (`s<index>` into `vectors.segments`):
 *
 * - `paired`: two parallel faces a wall thickness apart that run alongside
 *   each other for longer than that thickness. Its centreline runs between
 *   them. Ends that stop short of a crossing wall are carried to that wall's
 *   centreline, so a room's walls meet at their corners. A wall broken by a
 *   door or window opening reads as one wall with the opening hosted on it.
 * - `gap_closed`: paired faces broken by a short gap with no opening in it,
 *   bridged. `gapMm` says how much was bridged.
 * - `single_face`: one line with no partner face whose two ends meet walls
 *   that were read. The line is taken as the centreline and the thickness is
 *   assumed.
 * - `layer_only`: one line with no partner face on a layer the caller named
 *   as a wall layer. The thickness is assumed.
 *
 * A door is a swing arc whose centre carries a straight leaf as long as the
 * arc's radius, ending at one end of the arc (`evidence: "swing_arc"`), or a
 * wall break occupied by segments on a caller-named door layer (`"wall_break"`).
 * When hosted on a wall, it reports `wallIndex`, `alongMm`, `hingeSide` and
 * `swingSide` matching wall-hosted door placement.
 *
 * A window is a wall break between collinear wall pieces that carries parallel
 * glazing/sill/frame segments between wall jambs (`evidence: "glazed_break"`)
 * or spanning linework on a window/glazing layer (`evidence: "layered_break"`).
 *
 * Anything that is not clearly a wall, door or window (a hatch, a swing arc
 * with no leaf, a bare wall break without swing or glazing lines, a lone line,
 * a door on no wall) goes in `notes` in plain words with its segment ids,
 * never dropped silently or guessed.
 */

export interface PlanReadPoint {
  readonly x: number;
  readonly y: number;
}

/** Why a wall candidate was read. */
export type PlanWallConfidence = "paired" | "single_face" | "gap_closed" | "layer_only";

/** How strong the drawing evidence is for a detected door or window. */
export type PlanOpeningConfidence = "high" | "medium";

/** What drawing evidence identified a door. */
export type PlanDoorEvidence = "swing_arc" | "wall_break";

/** What drawing evidence identified a window. */
export type PlanWindowEvidence = "glazed_break" | "layered_break";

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
  /** `D1`, `D2`... in reading order. */
  readonly id: string;
  /** Arc centre: where the leaf turns (or start jamb for `wall_break`). */
  readonly hinge: PlanReadPoint;
  /** The far side of the opening: the end of the swing arc the leaf does not reach (or end jamb for `wall_break`). */
  readonly strike: PlanReadPoint;
  /** The free end of the leaf as drawn (midpoint for `wall_break`). */
  readonly leafTip: PlanReadPoint;
  /** Leaf length (the arc's radius), or wall break span for `wall_break`. */
  readonly widthMm: number;
  /** How far the drawn leaf stands open, in degrees (0 for `wall_break`). */
  readonly swingDeg: number;
  /** Index into `walls` of the wall the opening is in, or null when it is on none. */
  readonly wallIndex: number | null;
  /** Distance from the wall's start to the middle of the opening, or null when it is on no wall. */
  readonly centerAlongWallMm: number | null;
  /** Host-wall placement coordinate (same as `centerAlongWallMm`), mm from `walls[wallIndex].start`, or null when unhosted. */
  readonly alongMm: number | null;
  /** Which jamb holds the hinge relative to `walls[wallIndex]` (`"left"` toward `start`, `"right"` toward `end`), or null when unhosted or undirected. */
  readonly hingeSide: "left" | "right" | null;
  /** Which face of `walls[wallIndex]` the leaf swings toward (`1` = wall left normal, `-1` = wall right normal), or null when unhosted or undirected. */
  readonly swingSide: 1 | -1 | null;
  readonly confidence: PlanOpeningConfidence;
  readonly evidence: PlanDoorEvidence;
  /** The swing arc's and the leaf's (or break's) source segments. */
  readonly segmentIds: readonly string[];
}

export interface PlanReadWindow {
  /** `WIN1`, `WIN2`... in reading order. */
  readonly id: string;
  /** Index into `walls` of the wall the window sits in. */
  readonly wallIndex: number;
  /** Distance from `walls[wallIndex].start` to the middle of the window, mm. */
  readonly alongMm: number;
  /** Opening width along the host wall between jambs, mm. */
  readonly widthMm: number;
  /** Middle of the window on the host wall's centreline, model mm. */
  readonly center: PlanReadPoint;
  /** First jamb point on the host wall's centreline (closer to `wall.start`), model mm. */
  readonly from: PlanReadPoint;
  /** Second jamb point on the host wall's centreline (closer to `wall.end`), model mm. */
  readonly to: PlanReadPoint;
  readonly confidence: PlanOpeningConfidence;
  readonly evidence: PlanWindowEvidence;
  /** The glazing, sill, frame and jamb source segments. */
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
  readonly windows: readonly PlanReadWindow[];
  /** What was seen but not read, in plain words. */
  readonly notes: readonly PlanReadNote[];
}

export interface ReadPlanOptions {
  /** Model millimetres per drawing unit: 25.4 / 72 x the scale denominator for PDF (17.639 at 1:50), or mm per CAD unit (1 for mm, 304.8 for ft). */
  readonly mmPerPoint: number;
  /** Thinnest and thickest wall to read. Default 50 to 600 mm. */
  readonly wallThicknessMm?: readonly [number, number];
  /** Narrowest and widest door leaf to read. Default 500 to 1500 mm. */
  readonly doorWidthMm?: readonly [number, number];
  /** Narrowest and widest window break to read. Default 300 to 5000 mm. */
  readonly windowWidthMm?: readonly [number, number];
  /** Longest break in a wall's faces with no opening that is bridged (`gap_closed`). Default 300 mm; 0 bridges none. */
  readonly maxGapMm?: number;
  /** Layer names whose lines may be walls. Absent: every layer (a vector PDF usually has one). Doors are read from any layer. */
  readonly layers?: readonly string[];
  /** Optional layer names whose linework inside a wall break identifies a door without a swing arc (`evidence: "wall_break"`). */
  readonly doorLayers?: readonly string[];
  /** Optional layer names whose linework inside a wall break identifies a window (`evidence: "layered_break"`). */
  readonly windowLayers?: readonly string[];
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
  const tol = Math.max(0.003 * c.r, 1);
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

/** Read walls, doors and windows from plan vectors at the given scale. */
export function readPlanFromVectors(vectors: UnderlayVectorData, options: ReadPlanOptions): PlanRead {
  return readPlanCore(vectors, options, vectors.segments.map((_, i) => i));
}

const WINDOW_LAYER_HINT = /(?:^|[^A-Z])(?:WIND(?:OW)?|GLAZ(?:ING)?|FENEST)/i;

interface FoundDoor {
  readonly hinge: PlanReadPoint;
  readonly strike: PlanReadPoint;
  readonly tip: PlanReadPoint;
  readonly r: number;
  readonly sweep: number;
  readonly evidence: PlanDoorEvidence;
  readonly ids: readonly number[];
}

interface FoundWindow {
  readonly from: PlanReadPoint;
  readonly to: PlanReadPoint;
  readonly widthMm: number;
  readonly confidence: PlanOpeningConfidence;
  readonly evidence: PlanWindowEvidence;
  readonly ids: readonly number[];
}

interface BreakPoolItem {
  readonly line: Line;
  readonly layerName: string;
  readonly source: "line" | "hatch" | "excluded" | "opening";
  readonly refIndex: number;
}

function readPlanCore(vectors: UnderlayVectorData, options: ReadPlanOptions, sourceIndex: readonly number[]): PlanRead {
  const k = options.mmPerPoint;
  if (!(k > 0) || !Number.isFinite(k)) throw new Error("Give the sheet scale as model millimetres per sheet point (17.639 at 1:50).");
  const [minT, maxT] = options.wallThicknessMm ?? [50, 600];
  const [minW, maxW] = options.doorWidthMm ?? [500, 1500];
  const [minWinW, maxWinW] = options.windowWidthMm ?? [300, 5000];
  const maxGap = options.maxGapMm ?? 300;
  if (![minT, maxT, minW, maxW, minWinW, maxWinW, maxGap].every(Number.isFinite) || minT <= 0 || maxT < minT || minW <= 0 || maxW < minW || minWinW <= 0 || maxWinW < minWinW || maxGap < 0)
    throw new Error("Give positive wall thickness, door width and window width ranges (smallest first) and a gap of 0 mm or more.");
  // PDF extraction rounds in sheet points. CAD source units are arbitrary, so compare
  // CAD geometry with millimetre-scale slack (accounting for 0.001-unit CAD coordinate rounding).
  const isCad = Boolean(vectors.cadUnit || vectors.sourceVersion?.startsWith("AC"));
  const slackScale = isCad ? 1 : k;
  const tol = Math.max(1, 0.25 * slackScale, isCad ? 0.002 * k : 0);
  const chainTol = 1e-6 + 0.002 * Math.max(slackScale, isCad ? k : 0);
  const notes: PlanReadNote[] = [];
  const units = options.units ?? DEFAULT_UNIT_SYSTEM;
  const where = (x: number, y: number) => `(${lengthText(x, units)}, ${lengthText(y, units)}) from the sheet origin`;
  const normLayers = (names?: readonly string[]) => (names?.length ? new Set(names.map((n) => n.trim().toUpperCase())) : null);
  const wallLayers = normLayers(options.layers);
  const doorLayers = normLayers(options.doorLayers);
  const windowLayers = normLayers(options.windowLayers);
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
    while (
      j < raw.length &&
      item(raw, j - 1).layer === item(raw, j).layer &&
      near(item(raw, j - 1).bx, item(raw, j - 1).by, item(raw, j).ax, item(raw, j).ay, chainTol)
    ) j++;
    const longestFrom = (start: number): { arc: Arc; e: number } | null => {
      let best: { arc: Arc; e: number } | null = null;
      for (let e = start + 4; e <= j; e++) {
        const arc = arcFromChain(raw.slice(start, e));
        if (!arc) break;
        best = { arc, e };
      }
      return best;
    };
    // A path may run straight into an arc (a jamb or leaf drawn on to its swing): take the longest arc,
    // and never let a tangent lead-in segment steal the start of a longer true arc at `s + 1`.
    let s = i;
    while (s < j) {
      const best = longestFrom(s);
      if (!best) {
        s++;
        continue;
      }
      const next = longestFrom(s + 1);
      if (next && next.e - (s + 1) > best.e - s) {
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
  const found: FoundDoor[] = [];
  const unmatchedArcs: Arc[] = [];
  for (const a of arcs) {
    const at = where(a.cx, a.cy);
    if (a.r < minW || a.r > maxW) {
      notes.push({ reason: `An arc of radius ${lengthText(a.r, units)} centred at ${at} is not read: its radius is outside the door widths read.`, segmentIds: sid(a.ids) });
      unmatchedArcs.push(a);
      continue;
    }
    if (a.sweepDeg < 45 || a.sweepDeg > 135) {
      notes.push({ reason: `A ${Math.round(a.sweepDeg)} degree arc centred at ${at} is not read as a door swing: a swing is drawn between 45 and 135 degrees.`, segmentIds: sid(a.ids) });
      unmatchedArcs.push(a);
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
      unmatchedArcs.push(a);
      continue;
    }
    leafUsed.add(match.leaf);
    found.push({ hinge: { x: a.cx, y: a.cy }, strike: match.strike, tip: match.tip, r: a.r, sweep: a.sweepDeg, evidence: "swing_arc", ids: [...a.ids, ...match.leaf.ids] });
  }

  // 3. Lines that may be walls: not a leaf, not held out on a named opening layer, and on a wall layer when named.
  const candidates: Array<Line & { readonly layer: number }> = [];
  const excludedLines: Array<Line & { readonly layer: number }> = [];
  const openingLayerLines: Array<Line & { readonly layer: number }> = [];
  for (const l of straight) {
    if (leafUsed.has(l)) continue;
    const lname = layerName(l.layer);
    const inWall = !wallLayers || wallLayers.has(lname);
    const inOpening = Boolean((doorLayers?.has(lname) || windowLayers?.has(lname)) && (!wallLayers || !wallLayers.has(lname)));
    if (inOpening) openingLayerLines.push(l);
    else if (!inWall) excludedLines.push(l);
    else candidates.push(l);
  }

  // 4. Hatching is set aside before pairing: its even lines would otherwise pair as thin walls.
  const hatches = findHatches(candidates, maxT, tol);
  const inHatch = new Set(hatches.flat());
  const hatchBoxes = hatches.map((members) => {
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, ids: [] as number[], lines: [] as Array<Line & { readonly layer: number }> };
    for (const m of members) {
      const l = item(candidates, m);
      box.minX = Math.min(box.minX, l.ax, l.bx);
      box.minY = Math.min(box.minY, l.ay, l.by);
      box.maxX = Math.max(box.maxX, l.ax, l.bx);
      box.maxY = Math.max(box.maxY, l.ay, l.by);
      box.ids.push(...l.ids);
      box.lines.push(l);
    }
    return box;
  });

  // 5. Walls: paired faces, corners joined.
  const lines = mergeCollinear(candidates.filter((_, n) => !inHatch.has(n)), tol);
  const paired = pairFaces(lines, minT, maxT);
  let pieces = paired.pieces;
  joinCorners(pieces, tol);
  pieces = pieces.map(orient);

  const opensOnto = (w: WallPiece, d: FoundDoor): { lo: number; hi: number } | null => {
    const wl = Math.hypot(w.ex - w.sx, w.ey - w.sy) || 1;
    const ux = (w.ex - w.sx) / wl;
    const uy = (w.ey - w.sy) / wl;
    const off = (p: PlanReadPoint) => Math.abs(-(p.x - w.sx) * uy + (p.y - w.sy) * ux);
    if (off(d.hinge) > w.t / 2 + tol || off(d.strike) > w.t / 2 + tol) return null;
    const a = (d.hinge.x - w.sx) * ux + (d.hinge.y - w.sy) * uy;
    const b = (d.strike.x - w.sx) * ux + (d.strike.y - w.sy) * uy;
    return { lo: Math.min(a, b), hi: Math.max(a, b) };
  };

  const arcAtBreak = (a: WallPiece, ux: number, uy: number, al: number, bs: number, arc: Arc): boolean => {
    const off = (x: number, y: number) => Math.abs(-(x - a.sx) * uy + (y - a.sy) * ux);
    if (off(arc.cx, arc.cy) > a.t / 2 + tol) return false;
    const along = (x: number, y: number) => (x - a.sx) * ux + (y - a.sy) * uy;
    const pts = [along(arc.cx, arc.cy), along(arc.p0.x, arc.p0.y), along(arc.p1.x, arc.p1.y)];
    return Math.min(...pts) <= al + tol && Math.max(...pts) >= bs - tol;
  };

  const hasCrossingOrBetween = (pIdx: number, qIdx: number, a: WallPiece, al: number, bs: number, ux: number, uy: number): boolean => {
    for (let r = 0; r < pieces.length; r++) {
      if (r === pIdx || r === qIdx) continue;
      const c = item(pieces, r);
      const as = (c.sx - a.sx) * ux + (c.sy - a.sy) * uy;
      const ae = (c.ex - a.sx) * ux + (c.ey - a.sy) * uy;
      const os = -(c.sx - a.sx) * uy + (c.sy - a.sy) * ux;
      const oe = -(c.ex - a.sx) * uy + (c.ey - a.sy) * ux;
      const cl = Math.hypot(c.ex - c.sx, c.ey - c.sy) || 1;
      if (Math.abs(os - oe) <= tol) {
        if (Math.abs((os + oe) / 2) <= (a.t + c.t) / 2 + tol && Math.max(as, ae) > al + tol && Math.min(as, ae) < bs - tol) {
          return true;
        }
        continue;
      }
      const u = -os / (oe - os);
      const uSlack = (c.t / 2 + tol) / cl;
      if (u < -uSlack || u > 1 + uSlack) continue;
      const hitAlong = as + u * (ae - as);
      if (hitAlong > al + tol && hitAlong < bs - tol) return true;
    }
    return false;
  };

  const consumedLine = new Set<number>();
  const consumedHatch = new Set<number>();
  const consumedExcluded = new Set<number>();
  const consumedOpening = new Set<number>();
  const foundWindows: FoundWindow[] = [];

  const markConsumed = (items: readonly BreakPoolItem[]) => {
    for (const it of items) {
      if (it.source === "line") consumedLine.add(it.refIndex);
      else if (it.source === "hatch") consumedHatch.add(it.refIndex);
      else if (it.source === "excluded") consumedExcluded.add(it.refIndex);
      else consumedOpening.add(it.refIndex);
    }
  };

  const collectBreakPool = (a: WallPiece, ux: number, uy: number, al: number, bs: number): BreakPoolItem[] => {
    const insideSeg = (l: Line): boolean => {
      const alongA = (l.ax - a.sx) * ux + (l.ay - a.sy) * uy;
      const alongB = (l.bx - a.sx) * ux + (l.by - a.sy) * uy;
      const offA = -(l.ax - a.sx) * uy + (l.ay - a.sy) * ux;
      const offB = -(l.bx - a.sx) * uy + (l.by - a.sy) * ux;
      return (
        Math.min(alongA, alongB) >= al - tol &&
        Math.max(alongA, alongB) <= bs + tol &&
        Math.abs(offA) <= a.t / 2 + tol &&
        Math.abs(offB) <= a.t / 2 + tol
      );
    };
    const pool: BreakPoolItem[] = [];
    lines.forEach((l, n) => {
      if (paired.used.has(n) || consumedLine.has(n)) return;
      if (insideSeg(l)) pool.push({ line: l, layerName: "", source: "line", refIndex: n });
    });
    hatchBoxes.forEach((box, h) => {
      if (consumedHatch.has(h) || !box.lines.length) return;
      if (box.lines.every(insideSeg)) {
        for (const l of box.lines) pool.push({ line: l, layerName: layerName(l.layer), source: "hatch", refIndex: h });
      }
    });
    excludedLines.forEach((l, n) => {
      if (consumedExcluded.has(n)) return;
      if (insideSeg(l)) pool.push({ line: l, layerName: layerName(l.layer), source: "excluded", refIndex: n });
    });
    openingLayerLines.forEach((l, n) => {
      if (consumedOpening.has(n)) return;
      if (insideSeg(l)) pool.push({ line: l, layerName: layerName(l.layer), source: "opening", refIndex: n });
    });
    return pool;
  };

  /** Inspect segments inside a wall break `[al, bs]` for window glazing/frame linework or named-layer doors. */
  const inspectBreakOpening = (
    a: WallPiece,
    b: WallPiece,
    ux: number,
    uy: number,
    al: number,
    bs: number,
    gap: number,
  ): { kind: "window"; win: FoundWindow; used: BreakPoolItem[] } | { kind: "door"; door: FoundDoor; used: BreakPoolItem[] } | null => {
    const pool = collectBreakPool(a, ux, uy, al, bs);
    if (!pool.length) return null;
    const jambAllow = Math.max(tol, Math.min(120, gap * 0.15));

    // Check caller-named door layer first (`evidence: "wall_break"`).
    if (doorLayers && gap >= minW - tol && gap <= maxW + tol) {
      const onDoorLayer = pool.filter((it) => it.layerName && doorLayers.has(it.layerName));
      if (onDoorLayer.length > 0) {
        const from = { x: a.ex, y: a.ey };
        const to = { x: b.sx, y: b.sy };
        const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        return {
          kind: "door",
          door: { hinge: from, strike: to, tip: mid, r: gap, sweep: 0, evidence: "wall_break", ids: onDoorLayer.flatMap((it) => it.line.ids) },
          used: onDoorLayer,
        };
      }
    }

    if (gap < minWinW - tol || gap > maxWinW + tol) return null;

    interface TrackSeg {
      readonly item: BreakPoolItem;
      readonly lo: number;
      readonly hi: number;
      readonly off: number;
    }
    const parallel: TrackSeg[] = [];
    const perp: BreakPoolItem[] = [];
    const other: BreakPoolItem[] = [];

    for (const it of pool) {
      const l = it.line;
      if (len(l) <= 1e-6) continue;
      const d = dir(l);
      const cross = Math.abs(d.ux * uy - d.uy * ux);
      const dot = Math.abs(d.ux * ux + d.uy * uy);
      if (cross <= 0.02) {
        const a0 = (l.ax - a.sx) * ux + (l.ay - a.sy) * uy;
        const a1 = (l.bx - a.sx) * ux + (l.by - a.sy) * uy;
        const o0 = -(l.ax - a.sx) * uy + (l.ay - a.sy) * ux;
        const o1 = -(l.bx - a.sx) * uy + (l.by - a.sy) * ux;
        parallel.push({ item: it, lo: Math.min(a0, a1), hi: Math.max(a0, a1), off: (o0 + o1) / 2 });
      } else if (dot <= 0.02) {
        perp.push(it);
      } else {
        other.push(it);
      }
    }
    if (!parallel.length) return null;

    // Group parallel segments by lateral offset into longitudinal tracks (glazing, sash, sill).
    parallel.sort((x, y) => x.off - y.off);
    const tracks: Array<{ offSum: number; count: number; segs: TrackSeg[] }> = [];
    for (const s of parallel) {
      const last = tracks[tracks.length - 1];
      if (last && Math.abs(s.off - last.offSum / last.count) <= tol) {
        last.offSum += s.off;
        last.count += 1;
        last.segs.push(s);
      } else {
        tracks.push({ offSum: s.off, count: 1, segs: [s] });
      }
    }

    const unionCovered = (segs: readonly TrackSeg[]): { minLo: number; maxHi: number; covered: number } => {
      const clipped = segs
        .map((s) => [Math.max(al, s.lo), Math.min(bs, s.hi)] as const)
        .filter(([lo, hi]) => hi > lo)
        .sort((x, y) => x[0] - y[0]);
      if (!clipped.length) return { minLo: Infinity, maxHi: -Infinity, covered: 0 };
      let covered = 0;
      let curLo = item(clipped, 0)[0];
      let curHi = item(clipped, 0)[1];
      for (let idx = 1; idx < clipped.length; idx++) {
        const [lo, hi] = item(clipped, idx);
        if (lo <= curHi + tol) curHi = Math.max(curHi, hi);
        else {
          covered += curHi - curLo;
          curLo = lo;
          curHi = hi;
        }
      }
      covered += curHi - curLo;
      return {
        minLo: Math.min(...segs.map((s) => s.lo)),
        maxHi: Math.max(...segs.map((s) => s.hi)),
        covered,
      };
    };

    const minCovered = Math.max(0.65 * gap, gap - 2 * jambAllow - tol);
    const spanning = tracks
      .map((t) => ({ off: t.offSum / t.count, segs: t.segs, span: unionCovered(t.segs) }))
      .filter((t) => t.span.minLo <= al + jambAllow && t.span.maxHi >= bs - jambAllow && t.span.covered >= minCovered);
    if (!spanning.length) return null;

    const interiorTracks = spanning.filter((t) => Math.abs(t.off) < a.t / 2 - tol);
    const faceTracks = spanning.filter((t) => Math.abs(t.off) >= a.t / 2 - tol);

    let hasStartJamb = false;
    let hasEndJamb = false;
    for (const it of perp) {
      const l = it.line;
      const alongMid = (((l.ax + l.bx) / 2) - a.sx) * ux + (((l.ay + l.by) / 2) - a.sy) * uy;
      if (len(l) < a.t * 0.45) continue;
      if (Math.abs(alongMid - al) <= jambAllow) hasStartJamb = true;
      if (Math.abs(alongMid - bs) <= jambAllow) hasEndJamb = true;
    }

    const isWindowLayer = (name: string): boolean => {
      if (!name) return false;
      if (windowLayers) return windowLayers.has(name);
      return Boolean(wallLayers && !wallLayers.has(name) && WINDOW_LAYER_HINT.test(name));
    };

    const spanningItems = spanning.flatMap((t) => t.segs.map((s) => s.item));
    const onWindowLayer = spanningItems.some((it) => isWindowLayer(it.layerName));
    const glazedEvidence =
      interiorTracks.length >= 2 ||
      (interiorTracks.length >= 1 && faceTracks.length >= 1) ||
      (interiorTracks.length >= 1 && hasStartJamb && hasEndJamb);

    if (!glazedEvidence && !onWindowLayer) return null;

    const evidence: PlanWindowEvidence = glazedEvidence ? "glazed_break" : "layered_break";
    const confidence: PlanOpeningConfidence = glazedEvidence || spanning.length >= 2 ? "high" : "medium";
    const used = [...spanningItems, ...perp, ...other.filter((it) => isWindowLayer(it.layerName))];
    return {
      kind: "window",
      win: {
        from: { x: a.ex, y: a.ey },
        to: { x: b.sx, y: b.sy },
        widthMm: gap,
        confidence,
        evidence,
        ids: used.flatMap((it) => it.line.ids),
      },
      used,
    };
  };

  // 6. Pieces either side of a door or window opening are one wall; either side of a short break with no opening,
  // one wall with the gap bridged. Pieces that only touch (a wall meeting another at a T) stay separate.
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let p = 0; p < pieces.length; p++) {
      const a = item(pieces, p);
      if (a.cutEnd) continue;
      const al = Math.hypot(a.ex - a.sx, a.ey - a.sy) || 1;
      const ux = (a.ex - a.sx) / al;
      const uy = (a.ey - a.sy) / al;
      const off = (x: number, y: number) => Math.abs(-(x - a.sx) * uy + (y - a.sy) * ux);
      let nearestQ = -1;
      let nearestBs = Infinity;
      for (let q = 0; q < pieces.length; q++) {
        if (p === q) continue;
        const b = item(pieces, q);
        if (b.cutStart || Math.abs(a.t - b.t) > tol) continue;
        if (off(b.sx, b.sy) > tol || off(b.ex, b.ey) > tol) continue;
        const bs = (b.sx - a.sx) * ux + (b.sy - a.sy) * uy;
        if (bs < al - tol || bs >= nearestBs) continue;
        nearestBs = bs;
        nearestQ = q;
      }
      if (nearestQ < 0) continue;
      const b = item(pieces, nearestQ);
      const bs = nearestBs;
      const gap = bs - al;
      if (hasCrossingOrBetween(p, nearestQ, a, al, bs, ux, uy)) continue;

      const door = found.some((d) => {
        const o = opensOnto(a, d);
        return o !== null && o.lo <= al + tol && o.hi >= bs - tol;
      });
      const hasUnmatchedArc = !door && unmatchedArcs.some((arc) => arcAtBreak(a, ux, uy, al, bs, arc));
      const opening = !door && !hasUnmatchedArc && gap > tol ? inspectBreakOpening(a, b, ux, uy, al, bs, gap) : null;
      const shortGap = !door && !opening && !hasUnmatchedArc && gap > tol && gap <= maxGap + tol;
      if (!door && !opening && !shortGap) continue;

      if (opening) {
        markConsumed(opening.used);
        if (opening.kind === "window") foundWindows.push(opening.win);
        else found.push(opening.door);
      }
      const confidence: PlanWallConfidence = shortGap || a.confidence === "gap_closed" || b.confidence === "gap_closed" ? "gap_closed" : "paired";
      pieces[p] = { sx: a.sx, sy: a.sy, ex: b.ex, ey: b.ey, cutStart: a.cutStart, cutEnd: b.cutEnd, t: a.t, confidence, gap: a.gap + b.gap + (shortGap ? gap : 0), ids: [...a.ids, ...b.ids] };
      pieces.splice(nearestQ, 1);
      merged = true;
      break outer;
    }
  }

  // 6b. Remaining unbridged collinear wall breaks without a door swing, window glazing or unmatched arc: report honestly.
  const maxBreakReport = Math.max(maxW, maxWinW);
  for (let p = 0; p < pieces.length; p++) {
    const a = item(pieces, p);
    if (a.cutEnd) continue;
    const al = Math.hypot(a.ex - a.sx, a.ey - a.sy) || 1;
    const ux = (a.ex - a.sx) / al;
    const uy = (a.ey - a.sy) / al;
    const off = (x: number, y: number) => Math.abs(-(x - a.sx) * uy + (y - a.sy) * ux);
    let nearestQ = -1;
    let nearestBs = Infinity;
    for (let q = 0; q < pieces.length; q++) {
      if (p === q) continue;
      const b = item(pieces, q);
      if (b.cutStart || Math.abs(a.t - b.t) > tol) continue;
      if (off(b.sx, b.sy) > tol || off(b.ex, b.ey) > tol) continue;
      const bs = (b.sx - a.sx) * ux + (b.sy - a.sy) * uy;
      if (bs < al - tol || bs >= nearestBs) continue;
      nearestBs = bs;
      nearestQ = q;
    }
    if (nearestQ < 0) continue;
    const bs = nearestBs;
    const gap = bs - al;
    if (gap <= maxGap + tol || gap > maxBreakReport + tol) continue;
    if (hasCrossingOrBetween(p, nearestQ, a, al, bs, ux, uy)) continue;
    if (unmatchedArcs.some((arc) => arcAtBreak(a, ux, uy, al, bs, arc))) continue;
    const midX = a.ex + (gap / 2) * ux;
    const midY = a.ey + (gap / 2) * uy;
    const jambIds: number[] = [];
    lines.forEach((l, n) => {
      if (paired.used.has(n) || consumedLine.has(n) || len(l) > a.t + tol) return;
      const d = dir(l);
      if (Math.abs(d.ux * ux + d.uy * uy) > 0.05) return;
      const alongMid = (((l.ax + l.bx) / 2) - a.sx) * ux + (((l.ay + l.by) / 2) - a.sy) * uy;
      const offMid = Math.abs(-(((l.ax + l.bx) / 2) - a.sx) * uy + (((l.ay + l.by) / 2) - a.sy) * ux);
      if (offMid <= a.t / 2 + tol && (Math.abs(alongMid - al) <= tol || Math.abs(alongMid - bs) <= tol)) jambIds.push(...l.ids);
    });
    notes.push({
      reason: `A ${lengthText(gap, units)} wall break at ${where(midX, midY)} has no door swing or window glazing lines, so it was not read as a door or window.`,
      segmentIds: sid(jambIds),
    });
  }

  const remainingExcludedIds: number[] = [];
  excludedLines.forEach((l, n) => {
    if (!consumedExcluded.has(n)) remainingExcludedIds.push(...l.ids);
  });
  if (remainingExcludedIds.length) notes.push({
    reason: `${remainingExcludedIds.length} lines on layers not named as wall layers were not read as walls.`,
    segmentIds: sid(remainingExcludedIds),
  });
  const remainingOpeningIds: number[] = [];
  openingLayerLines.forEach((l, n) => {
    if (!consumedOpening.has(n)) remainingOpeningIds.push(...l.ids);
  });
  if (remainingOpeningIds.length) notes.push({
    reason: `${remainingOpeningIds.length} lines on named door or window layers did not span a wall break and were not read.`,
    segmentIds: sid(remainingOpeningIds),
  });

  // 7. Lines no pair used: a wall end or jamb joins its wall's sources; a long line meeting walls at both ends is a
  // single-face wall; one on a named wall layer is a layer-only wall; anything else is a note.
  const activeHatches = hatchBoxes.filter((_, h) => !consumedHatch.has(h));
  const reach = (x: number, y: number) => pieces.find((w) => distToPiece(w, x, y) <= w.t + tol);
  const middle = [...pieces.map((w) => w.t)].sort((a, b) => a - b)[Math.floor(pieces.length / 2)];
  const assumed = options.assumedThicknessMm ?? middle ?? minT;
  if (!(assumed > 0) || !Number.isFinite(assumed)) throw new Error("Give the assumed thickness of a single-face wall in mm, more than 0.");
  const inBox = (l: Line) => activeHatches.find((b) => [[l.ax, l.ay], [l.bx, l.by]].every(([x = NaN, y = NaN]) =>
    x >= b.minX - tol && x <= b.maxX + tol && y >= b.minY - tol && y <= b.maxY + tol));
  const lone: PlanReadNote[] = [];
  const shortIds: number[] = [];
  const singles: WallPiece[] = [];
  lines.forEach((l, n) => {
    if (paired.used.has(n) || consumedLine.has(n)) return;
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
  activeHatches.forEach((b) => notes.push({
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

  const rawDoors = found.map((d) => {
    let host: { index: number; center: number; hingeSide: "left" | "right" | null; swingSide: 1 | -1 | null } | null = null;
    pieces.forEach((w, index) => {
      if (host || w.confidence === "single_face" || w.confidence === "layer_only") return;
      const o = opensOnto(w, d);
      const wl = Math.hypot(w.ex - w.sx, w.ey - w.sy) || 1;
      if (o && o.lo >= -tol && o.hi <= wl + tol) {
        let hingeSide: "left" | "right" | null = null;
        let swingSide: 1 | -1 | null = null;
        if (d.evidence === "swing_arc") {
          const ux = (w.ex - w.sx) / wl;
          const uy = (w.ey - w.sy) / wl;
          const hingeAlong = (d.hinge.x - w.sx) * ux + (d.hinge.y - w.sy) * uy;
          const strikeAlong = (d.strike.x - w.sx) * ux + (d.strike.y - w.sy) * uy;
          hingeSide = hingeAlong <= strikeAlong ? "left" : "right";
          const cross = ux * (d.tip.y - d.hinge.y) - uy * (d.tip.x - d.hinge.x);
          swingSide = cross >= 0 ? 1 : -1;
        }
        host = { index, center: (o.lo + o.hi) / 2, hingeSide, swingSide };
      }
    });
    const h = host as { index: number; center: number; hingeSide: "left" | "right" | null; swingSide: 1 | -1 | null } | null;
    if (!h) notes.push({ reason: `The door hinged at ${where(d.hinge.x, d.hinge.y)} opens onto no wall that was read; check the wall lines around it.`, segmentIds: sid(d.ids) });
    const along = h ? r1(h.center) : null;
    return {
      hinge: pt(d.hinge.x, d.hinge.y),
      strike: pt(d.strike.x, d.strike.y),
      leafTip: pt(d.tip.x, d.tip.y),
      widthMm: r1(d.r),
      swingDeg: r1(d.sweep),
      wallIndex: h ? h.index : null,
      centerAlongWallMm: along,
      alongMm: along,
      hingeSide: h ? h.hingeSide : null,
      swingSide: h ? h.swingSide : null,
      confidence: (h && d.evidence === "swing_arc" ? "high" : "medium") as PlanOpeningConfidence,
      evidence: d.evidence,
      segmentIds: sid(d.ids),
    };
  });
  rawDoors.sort((a, b) =>
    (a.wallIndex ?? Infinity) - (b.wallIndex ?? Infinity) ||
    (a.alongMm ?? Infinity) - (b.alongMm ?? Infinity) ||
    a.hinge.x - b.hinge.x ||
    a.hinge.y - b.hinge.y,
  );
  const doors: PlanReadDoor[] = rawDoors.map((d, n) => ({ id: `D${n + 1}`, ...d }));

  const rawWindows: Array<Omit<PlanReadWindow, "id">> = [];
  for (const win of foundWindows) {
    let hostIndex = -1;
    let hostLo = 0;
    let hostHi = 0;
    let hostFrom: PlanReadPoint = win.from;
    let hostTo: PlanReadPoint = win.to;
    pieces.forEach((w, index) => {
      if (hostIndex >= 0 || w.confidence === "single_face" || w.confidence === "layer_only") return;
      const wl = Math.hypot(w.ex - w.sx, w.ey - w.sy) || 1;
      const ux = (w.ex - w.sx) / wl;
      const uy = (w.ey - w.sy) / wl;
      const off = (p: PlanReadPoint) => Math.abs(-(p.x - w.sx) * uy + (p.y - w.sy) * ux);
      if (off(win.from) > tol || off(win.to) > tol) return;
      const a0 = (win.from.x - w.sx) * ux + (win.from.y - w.sy) * uy;
      const a1 = (win.to.x - w.sx) * ux + (win.to.y - w.sy) * uy;
      const lo = Math.min(a0, a1);
      const hi = Math.max(a0, a1);
      if (lo >= -tol && hi <= wl + tol) {
        hostIndex = index;
        hostLo = lo;
        hostHi = hi;
        hostFrom = a0 <= a1 ? win.from : win.to;
        hostTo = a0 <= a1 ? win.to : win.from;
      }
    });
    if (hostIndex < 0) continue;
    rawWindows.push({
      wallIndex: hostIndex,
      alongMm: r1((hostLo + hostHi) / 2),
      widthMm: r1(hostHi - hostLo),
      center: pt((hostFrom.x + hostTo.x) / 2, (hostFrom.y + hostTo.y) / 2),
      from: pt(hostFrom.x, hostFrom.y),
      to: pt(hostTo.x, hostTo.y),
      confidence: win.confidence,
      evidence: win.evidence,
      segmentIds: sid(win.ids),
    });
  }
  rawWindows.sort((a, b) => a.wallIndex - b.wallIndex || a.alongMm - b.alongMm || a.center.x - b.center.x || a.center.y - b.center.y);
  const windows: PlanReadWindow[] = rawWindows.map((w, n) => ({ id: `WIN${n + 1}`, ...w }));

  return { walls, doors, windows, notes };
}

export interface PlanCrop {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface PlanControl {
  readonly sheet: PlanReadPoint;
  readonly modelMm: PlanReadPoint;
}

/** Drawing coordinates are sheet points (PDF) or CAD units (DWG/DXF), with Y up. Model coordinates are mm.
 * The first two controls set the scale and bearing. The others independently check them. */
export interface PlanFrame {
  readonly crop: PlanCrop;
  readonly controls: readonly PlanControl[];
  readonly toleranceMm: number;
  /** Layer names whose lines may be walls. Absent: every layer. */
  readonly layers?: readonly string[];
  /** Optional layer names whose linework inside a wall break identifies a door without a swing arc (`wall_break`). */
  readonly doorLayers?: readonly string[];
  /** Optional layer names whose linework inside a wall break identifies a window (`layered_break`). */
  readonly windowLayers?: readonly string[];
  /** Thinnest and thickest wall to read, mm. Default 50 to 600. */
  readonly wallThicknessMm?: readonly [number, number];
  /** Narrowest and widest door leaf to read, mm. Default 500 to 1500. */
  readonly doorWidthMm?: readonly [number, number];
  /** Narrowest and widest window break to read, mm. Default 300 to 5000. */
  readonly windowWidthMm?: readonly [number, number];
  /** Longest break with no opening bridged as `gap_closed`, mm. Default 300; 0 bridges none. */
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

export interface RegisteredLevelPlan extends RegisteredPlan {
  readonly underlayId: string;
  readonly levelId: string;
}

/** Register a single plan window without guessing the page scale or importing insets.
 * Wall, door and window coordinates are in the checked frame. Notes retain sheet-relative distances. */
export function readRegisteredPlan(vectors: UnderlayVectorData, frame: PlanFrame, units?: UnitSystem): RegisteredPlan {
  return registerPlanVectors(vectors, frame, units, true);
}

/** Shared registration core used by `readRegisteredPlan` (fail on residual) and `readPlanSet` (report per-level residual). */
export function registerPlanVectors(
  vectors: UnderlayVectorData,
  frame: PlanFrame,
  units: UnitSystem | undefined,
  throwOnResidual: boolean,
): RegisteredPlan {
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
    if (throwOnResidual && error > toleranceMm) throw new Error(`Grid control ${i + 1} misses by ${fineLengthText(error, units)}. Check the scale and orientation of this plan.`);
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
    ...(frame.doorLayers ? { doorLayers: frame.doorLayers } : {}),
    ...(frame.windowLayers ? { windowLayers: frame.windowLayers } : {}),
    ...(frame.wallThicknessMm ? { wallThicknessMm: frame.wallThicknessMm } : {}),
    ...(frame.doorWidthMm ? { doorWidthMm: frame.doorWidthMm } : {}),
    ...(frame.windowWidthMm ? { windowWidthMm: frame.windowWidthMm } : {}),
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
    windows: read.windows.map(w => ({...w, center:project(w.center), from:project(w.from), to:project(w.to)})),
  };
}
