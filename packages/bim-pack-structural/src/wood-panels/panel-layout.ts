// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, clipConvexHalfPlane, pointInPolygon, signedPolygonArea, type Vec2 } from "@permitzip/bim-kernel";

/**
 * Panels laid on one flat face, and the fasteners that hold them.
 *
 * The face is drawn in its own axes: `v` runs along the supports (up a stud,
 * along a joist, up a rafter) and `u` runs across them. Panels stand on a grid
 * in those axes. Each panel is the part of the face its cell covers, so an
 * opening, a rake or an angled edge cuts it, and two parts that do not touch
 * are two pieces. Nothing here comes from an area divided by a sheet.
 *
 * Fasteners are places, not a rate: along each edge where the nail line is on
 * wood, and along each support in between. An edge with no wood behind it gets
 * none and is reported by its length.
 */

const SMALL = 0.05;
/** Pieces narrower or smaller than this are rounding, not wood. */
const SLIVER_MM = 1;

export interface FaceSupport { readonly key: string; readonly ring: readonly Vec2[] }
export interface PanelFace {
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly supports: readonly FaceSupport[];
}
export interface PanelGrid {
  /** The panel along its strength axis, and across it. */
  readonly lengthMm: number;
  readonly widthMm: number;
  /** Which way the strength axis runs: over the supports, or along them. */
  readonly strength: "across" | "along";
  /** How far every other row is moved along the strength axis. */
  readonly staggerMm: number;
  /** Moves the first panel's corner from the face's own low corner. */
  readonly originMm: readonly [number, number];
}
export interface PanelNailing {
  readonly edgeMm: number;
  readonly fieldMm: number;
  /** Round the face's own outline, where it differs from the other edges. */
  readonly boundaryMm: number | null;
  /** From a panel's edge to its nail line. */
  readonly insetMm: number;
  /** A line of nails in every ply of members that lie side by side; left false, one line for the group. */
  readonly everyPly: boolean;
}
export type EdgeKind = "joint" | "boundary" | "opening";
export interface PanelEdge { readonly kind: EdgeKind; readonly a: Vec2; readonly b: Vec2; /** Length whose nail line is on wood. */ readonly heldMm: number }
export interface LaidPanel {
  /** Row and place in the row, and a letter where one cell gives several pieces: "2.3", "2.3b". */
  readonly key: string;
  /** Convex parts that fill the piece once. */
  readonly parts: readonly (readonly Vec2[])[];
  /** Its extent along the strength axis, and across it: the least rectangle it can be cut from. */
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly min: Vec2;
  readonly max: Vec2;
  readonly areaMm2: number;
  /** A whole panel with nothing cut from it. */
  readonly whole: boolean;
  readonly edges: readonly PanelEdge[];
  readonly nails: { readonly edge: readonly Vec2[]; readonly boundary: readonly Vec2[]; readonly field: readonly Vec2[] };
}
export interface PanelLayout {
  readonly panels: readonly LaidPanel[];
  readonly grossMm2: number;
  readonly netMm2: number;
  /** Strips under a millimetre wide, where a face is that much more than whole panels. No panel is cut for them. */
  readonly sliverMm2: number;
  /** Panel joints with no wood behind them, each once. */
  readonly looseJointMm: number;
  /** Edges round the face and its openings with no wood behind them. */
  readonly looseEdgeMm: number;
}

/** The part of a convex ring inside a box. */
const inBox = (ring: readonly Vec2[], b: { min: Vec2; max: Vec2 }): readonly Vec2[] => [(p: Vec2) => p.x - b.min.x, (p: Vec2) => b.max.x - p.x, (p: Vec2) => p.y - b.min.y, (p: Vec2) => b.max.y - p.y].reduce<readonly Vec2[]>((r, side) => clipConvexHalfPlane(r, side), ring);
const at = (ring: readonly Vec2[], i: number): Vec2 => ring[((i % ring.length) + ring.length) % ring.length] ?? { x: 0, y: 0 };
const box = (rings: readonly (readonly Vec2[])[]) => {
  const xs = rings.flatMap((r) => r.map((p) => p.x)), ys = rings.flatMap((r) => r.map((p) => p.y));
  return { min: { x: Math.min(...xs), y: Math.min(...ys) }, max: { x: Math.max(...xs), y: Math.max(...ys) } };
};
const hits = (a: { min: Vec2; max: Vec2 }, b: { min: Vec2; max: Vec2 }, pad = 0) => a.min.x <= b.max.x + pad && b.min.x <= a.max.x + pad && a.min.y <= b.max.y + pad && b.min.y <= a.max.y + pad;
type Span = readonly [number, number];
const joinSpans = (list: readonly Span[]): Span[] => {
  const out: [number, number][] = [];
  for (const [a, b] of [...list].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + SMALL) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
};
const lessSpans = (whole: Span, cut: readonly Span[]): Span[] => {
  const out: Span[] = [];
  let from = whole[0];
  for (const [a, b] of joinSpans(cut)) { if (a > from + SMALL) out.push([from, Math.min(a, whole[1])]); from = Math.max(from, b); }
  if (whole[1] > from + SMALL) out.push([from, whole[1]]);
  return out.filter(([a, b]) => b > a + SMALL);
};
interface Line { readonly o: Vec2; readonly d: Vec2; readonly l: number }
const lineOf = (a: Vec2, b: Vec2): Line | null => { const l = Math.hypot(b.x - a.x, b.y - a.y); return l < SMALL ? null : { o: a, d: { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, l }; };
const along = (k: Line, p: Vec2) => (p.x - k.o.x) * k.d.x + (p.y - k.o.y) * k.d.y;
const off = (k: Line, p: Vec2) => -(p.x - k.o.x) * k.d.y + (p.y - k.o.y) * k.d.x;
const on = (k: Line, t: number, o = 0): Vec2 => ({ x: k.o.x + k.d.x * t - k.d.y * o, y: k.o.y + k.d.y * t + k.d.x * o });

/** Where a line runs inside a convex ring. */
function inside(k: Line, ring: readonly Vec2[], offset = 0): Span | null {
  const sign = Math.sign(signedPolygonArea(ring));
  let lo = -Infinity, hi = Infinity;
  const p = on(k, 0, offset);
  for (let i = 0; i < ring.length; i++) {
    const a = at(ring, i), b = at(ring, i + 1);
    const n = { x: -(b.y - a.y) * sign, y: (b.x - a.x) * sign };
    const l = Math.hypot(n.x, n.y);
    if (l < 1e-9) continue;
    const depth = ((p.x - a.x) * n.x + (p.y - a.y) * n.y) / l, rate = (k.d.x * n.x + k.d.y * n.y) / l;
    if (Math.abs(rate) < 1e-9) { if (depth < -1e-6) return null; continue; }
    const t = -depth / rate;
    if (rate > 0) lo = Math.max(lo, t); else hi = Math.min(hi, t);
  }
  return hi > lo + SMALL ? [lo, hi] : null;
}

/** Convex pieces that share more than a corner, together. */
function touching(pieces: readonly (readonly Vec2[])[]): (readonly Vec2[])[][] {
  const group = pieces.map((_, i) => i);
  const root = (i: number): number => { let r = i; while (group[r] !== r) r = group[r] ?? r; return r; };
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    if (root(i) === root(j)) continue;
    const p = pieces[i] ?? [], q = pieces[j] ?? [];
    if (p.some((a, m) => { const k = lineOf(a, at(p, m + 1)); return k && shared(k, q).some(([s, e]) => e - s > SLIVER_MM); })) group[root(j)] = root(i);
  }
  const out = new Map<number, (readonly Vec2[])[]>();
  pieces.forEach((p, i) => { const r = root(i); const had = out.get(r); if (had) had.push(p); else out.set(r, [p]); });
  return [...out.values()];
}
/** The spans of an edge that lie on another ring's edges. */
function shared(k: Line, ring: readonly Vec2[]): Span[] {
  return ring.flatMap((a, i): Span[] => {
    const b = at(ring, i + 1);
    if (Math.abs(off(k, a)) > SMALL || Math.abs(off(k, b)) > SMALL) return [];
    const s = Math.max(0, Math.min(along(k, a), along(k, b))), e = Math.min(k.l, Math.max(along(k, a), along(k, b)));
    return e > s + SMALL ? [[s, e]] : [];
  });
}

interface Support { readonly key: string; readonly ring: readonly Vec2[]; readonly box: ReturnType<typeof box>; readonly line: Line; readonly halfMm: number }
/** A support's long centre line and half its width. */
function supportOf(s: FaceSupport): Support | null {
  let best: { k: Line; lo: number; hi: number; s: number; e: number } | null = null;
  for (let i = 0; i < s.ring.length; i++) {
    const k = lineOf(at(s.ring, i), at(s.ring, i + 1));
    if (!k) continue;
    const os = s.ring.map((p) => off(k, p)), ts = s.ring.map((p) => along(k, p));
    const run = { k, lo: Math.min(...os), hi: Math.max(...os), s: Math.min(...ts), e: Math.max(...ts) };
    if (!best || run.e - run.s > best.e - best.s) best = run;
  }
  if (!best) return null;
  const mid = (best.lo + best.hi) / 2;
  const line = lineOf(on(best.k, best.s, mid), on(best.k, best.e, mid));
  return line && { key: s.key, ring: s.ring, box: box([s.ring]), line, halfMm: (best.hi - best.lo) / 2 };
}
/** Members side by side as one: the lines of nails they take. */
function supportLines(all: readonly Support[], everyPly: boolean): { readonly line: Line; readonly halfMm: number }[] {
  const out: { line: Line; halfMm: number; lo: number; hi: number }[] = [];
  for (const s of all) {
    const twin = out.find((o) => {
      const [a, b] = [off(o.line, s.line.o), off(o.line, on(s.line, s.line.l))];
      if (Math.abs(a - b) > 1 || Math.min(along(o.line, s.line.o), along(o.line, on(s.line, s.line.l))) > o.line.l - 1 || Math.max(along(o.line, s.line.o), along(o.line, on(s.line, s.line.l))) < 1) return false;
      const gap = Math.abs((a + b) / 2) - o.halfMm - s.halfMm;
      return everyPly ? Math.abs((a + b) / 2) < 1 : gap < 1;
    });
    if (!twin) { out.push({ line: s.line, halfMm: s.halfMm, lo: -s.halfMm, hi: s.halfMm }); continue; }
    const o = (off(twin.line, s.line.o) + off(twin.line, on(s.line, s.line.l))) / 2;
    const ts = [0, twin.line.l, along(twin.line, s.line.o), along(twin.line, on(s.line, s.line.l))];
    const lo = Math.min(-twin.halfMm, o - s.halfMm), hi = Math.max(twin.halfMm, o + s.halfMm);
    const mid = (lo + hi) / 2;
    const line = lineOf(on(twin.line, Math.min(...ts), mid), on(twin.line, Math.max(...ts), mid));
    if (line) { twin.line = line; twin.halfMm = (hi - lo) / 2; }
  }
  return out;
}

/** Evenly spaced from one end to the other, no farther apart than `every`. */
function places(k: Line, [s, e]: Span, every: number, offset = 0): Vec2[] {
  const n = Math.max(1, Math.ceil((e - s) / every - 1e-6));
  return Array.from({ length: n + 1 }, (_, i) => on(k, s + ((e - s) * i) / n, offset));
}

export function layPanels(face: PanelFace, grid: PanelGrid, nailing: PanelNailing | null): PanelLayout {
  const region = areaConvexPieces(face.outline, face.holes).filter((p) => Math.abs(signedPolygonArea(p)) > SLIVER_MM);
  const grossMm2 = Math.abs(signedPolygonArea(face.outline));
  if (region.length === 0) return { panels: [], grossMm2, netMm2: 0, sliverMm2: 0, looseJointMm: 0, looseEdgeMm: 0 };
  const boxes = region.map((r) => box([r]));
  const all = box(region);
  // Rows stack across the strength axis; places in a row follow it.
  const acrossSupports = grid.strength === "across";
  const low = acrossSupports ? { p: all.min.x + grid.originMm[0], r: all.min.y + grid.originMm[1] } : { p: all.min.y + grid.originMm[1], r: all.min.x + grid.originMm[0] };
  const high = acrossSupports ? { p: all.max.x, r: all.max.y } : { p: all.max.y, r: all.max.x };
  const start = acrossSupports ? { p: all.min.x, r: all.min.y } : { p: all.min.y, r: all.min.x };
  const supports = face.supports.flatMap((s) => supportOf(s) ?? []);
  const inRegion = (p: Vec2) => region.some((r, i) => { const b = boxes[i]; return b && p.x >= b.min.x - SMALL && p.x <= b.max.x + SMALL && p.y >= b.min.y - SMALL && p.y <= b.max.y + SMALL && pointInPolygon(p, r); });
  const panels: LaidPanel[] = [];
  let looseJoint = 0, looseEdge = 0, sliver = 0;
  const firstRow = Math.floor((start.r - low.r) / grid.widthMm + 1e-6);
  const lastRow = Math.ceil((high.r - low.r) / grid.widthMm - 1e-6);
  for (let row = firstRow; row < lastRow; row++) {
    const shift = Math.abs(row % 2) === 1 ? grid.staggerMm % grid.lengthMm : 0;
    const p0 = low.p - (shift > 0 ? grid.lengthMm - shift : 0);
    let place = 0;
    for (let i = Math.floor((start.p - p0) / grid.lengthMm + 1e-6); p0 + i * grid.lengthMm < high.p - SMALL; i++) {
      const [a, b, c, d] = [p0 + i * grid.lengthMm, p0 + (i + 1) * grid.lengthMm, low.r + row * grid.widthMm, low.r + (row + 1) * grid.widthMm];
      const cell: Vec2[] = acrossSupports ? [{ x: a, y: c }, { x: b, y: c }, { x: b, y: d }, { x: a, y: d }] : [{ x: c, y: a }, { x: d, y: a }, { x: d, y: b }, { x: c, y: b }];
      const cb = box([cell]);
      const clipped = region.flatMap((r, k) => { const rb = boxes[k]; return rb && hits(rb, cb) ? [inBox(r, cb)] : []; }).filter((r) => r.length >= 3 && Math.abs(signedPolygonArea(r)) > SLIVER_MM);
      if (clipped.length === 0) continue;
      place += 1;
      touching(clipped).forEach((parts, n) => {
        const b2 = box(parts);
        const area = parts.reduce((s, r) => s + Math.abs(signedPolygonArea(r)), 0);
        const [du, dv] = [b2.max.x - b2.min.x, b2.max.y - b2.min.y];
        if (Math.min(du, dv) < SLIVER_MM) { sliver += area; return; }
        const near = supports.filter((s) => hits(s.box, b2, 1));
        const { edges, nails } = hold(parts, near, inRegion, face.outline, nailing);
        for (const e of edges) { const loose = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) - e.heldMm; if (e.kind === "joint") looseJoint += loose / 2; else looseEdge += loose; }
        panels.push({
          key: `${row - firstRow + 1}.${place}${n ? String.fromCharCode(97 + n) : ""}`, parts, min: b2.min, max: b2.max, lengthMm: acrossSupports ? du : dv, widthMm: acrossSupports ? dv : du,
          areaMm2: area, whole: Math.abs(area - grid.lengthMm * grid.widthMm) < 1, edges, nails,
        });
      });
    }
  }
  return { panels, grossMm2, netMm2: panels.reduce((s, p) => s + p.areaMm2, 0), sliverMm2: sliver, looseJointMm: looseJoint, looseEdgeMm: looseEdge };
}

function hold(parts: readonly (readonly Vec2[])[], supports: readonly Support[], inRegion: (p: Vec2) => boolean, outline: readonly Vec2[], n: PanelNailing | null): Pick<LaidPanel, "edges" | "nails"> {
  const inset = n?.insetMm ?? 9.525;
  const edges: PanelEdge[] = [];
  const out = { edge: [] as Vec2[], boundary: [] as Vec2[], field: [] as Vec2[] };
  const taken: Vec2[] = [];
  const add = (list: Vec2[], p: Vec2) => { if (taken.some((q) => Math.abs(q.x - p.x) < inset * 1.5 && Math.abs(q.y - p.y) < inset * 1.5)) return; taken.push(p); list.push(p); };
  const lines: { readonly k: Line; readonly out: number }[] = [];
  // Every edge of the piece itself: what its parts do not share.
  for (const ring of parts) {
    const inward = Math.sign(signedPolygonArea(ring)) || 1;
    for (let i = 0; i < ring.length; i++) {
      const k = lineOf(at(ring, i), at(ring, i + 1));
      if (!k) continue;
      const own = lessSpans([0, k.l], parts.filter((r) => r !== ring).flatMap((r) => shared(k, r)));
      for (const span of own) {
        const mid = on(k, (span[0] + span[1]) / 2, -inward * 2 * SMALL);
        const kind: EdgeKind = inRegion(mid) ? "joint" : pointInPolygon(mid, outline) ? "opening" : "boundary";
        const trimmed: Span = [span[0] + Math.min(inset, (span[1] - span[0]) / 4), span[1] - Math.min(inset, (span[1] - span[0]) / 4)];
        const under = (r: Span) => joinSpans(supports.flatMap((s): Span[] => { const hit = inside(k, s.ring, inward * inset); return hit && Math.min(hit[1], r[1]) > Math.max(hit[0], r[0]) + SMALL ? [[Math.max(hit[0], r[0]), Math.min(hit[1], r[1])]] : []; }));
        const wood = under(trimmed);
        const held = under(span).reduce((s, [a, b]) => s + b - a, 0);
        const full = held >= span[1] - span[0] - 2 * inset - 1;
        edges.push({ kind, a: on(k, span[0]), b: on(k, span[1]), heldMm: full ? span[1] - span[0] : held });
        lines.push({ k, out: inward });
        if (!n) continue;
        const every = kind === "boundary" && n.boundaryMm !== null ? n.boundaryMm : n.edgeMm;
        // Wood under only a stud's width of a long edge is a crossing: the support's own line puts the nail there.
        for (const w of wood) if (w[1] - w[0] > 60 || w[1] - w[0] > 0.9 * (trimmed[1] - trimmed[0])) for (const p of places(k, w, every, inward * inset)) add(kind === "boundary" && n.boundaryMm !== null ? out.boundary : out.edge, p);
      }
    }
  }
  if (n) for (const { line, halfMm } of supportLines(supports, n.everyPly)) {
    // A member the piece's own edge is nailed to needs no second line beside it.
    const spans = joinSpans(parts.flatMap((r): Span[] => { const hit = inside(line, r); return hit && Math.min(hit[1], line.l) > Math.max(hit[0], 0) ? [[Math.max(hit[0], 0), Math.min(hit[1], line.l)]] : []; }));
    const beside = edges.flatMap((e): Span[] => {
      const k = lineOf(e.a, e.b);
      if (!k || e.heldMm < 1 || Math.abs(off(line, e.a) - off(line, e.b)) > 1 || Math.abs(off(line, e.a)) > halfMm + inset) return [];
      const [s, t] = [along(line, e.a), along(line, e.b)];
      return [[Math.min(s, t), Math.max(s, t)]];
    });
    for (const w of spans) for (const [s, e] of lessSpans(w, beside)) { if (e - s < 2 * inset) continue; for (const p of places(line, [s + inset, e - inset], n.fieldMm)) add(out.field, p); }
  }
  return { edges, nails: out };
}

export interface CutPiece { readonly key: string; readonly lengthMm: number; readonly widthMm: number }
export interface PlacedPiece extends CutPiece { readonly atMm: readonly [number, number] }
export interface CutSheet { readonly pieces: readonly PlacedPiece[]; /** Rectangles left over, largest first. */ readonly offcuts: readonly { readonly lengthMm: number; readonly widthMm: number }[] }

/**
 * Pieces cut from whole panels with straight cuts right across what is left
 * (a table or track saw). A piece keeps its strength axis: none is turned. The
 * largest goes first, into the leftover it fits closest.
 */
export function cutPanels(pieces: readonly CutPiece[], panel: { readonly lengthMm: number; readonly widthMm: number }, kerfMm: number): { readonly sheets: readonly CutSheet[]; /** No plan uses fewer. */ readonly least: number } {
  interface Free { x: number; y: number; l: number; w: number }
  const sheets: { pieces: PlacedPiece[]; free: Free[] }[] = [];
  const order = [...pieces].sort((a, b) => b.lengthMm * b.widthMm - a.lengthMm * a.widthMm || b.lengthMm - a.lengthMm || (a.key < b.key ? -1 : 1));
  for (const p of order) {
    let best: { sheet: (typeof sheets)[number]; free: Free; waste: number } | null = null;
    for (const sheet of sheets) for (const f of sheet.free) {
      if (p.lengthMm > f.l + SMALL || p.widthMm > f.w + SMALL) continue;
      const waste = f.l * f.w - p.lengthMm * p.widthMm;
      if (!best || waste < best.waste) best = { sheet, free: f, waste };
    }
    if (!best) { const free = { x: 0, y: 0, l: panel.lengthMm, w: panel.widthMm }; const sheet = { pieces: [], free: [free] }; sheets.push(sheet); best = { sheet, free, waste: 0 }; }
    const { sheet, free: f } = best;
    sheet.pieces.push({ ...p, atMm: [f.x, f.y] });
    sheet.free.splice(sheet.free.indexOf(f), 1);
    const l = f.l - p.lengthMm - kerfMm, w = f.w - p.widthMm - kerfMm;
    // Cut so the larger leftover stays whole.
    const [endFull, sideFull] = l * f.w >= w * f.l ? [true, false] : [false, true];
    if (l > SLIVER_MM) sheet.free.push({ x: f.x + p.lengthMm + kerfMm, y: f.y, l, w: endFull ? f.w : p.widthMm });
    if (w > SLIVER_MM) sheet.free.push({ x: f.x, y: f.y + p.widthMm + kerfMm, l: sideFull ? f.l : p.lengthMm, w });
  }
  const area = pieces.reduce((s, p) => s + p.lengthMm * p.widthMm, 0) / (panel.lengthMm * panel.widthMm);
  const big = pieces.filter((p) => p.lengthMm > panel.lengthMm / 2 && p.widthMm > panel.widthMm / 2).length;
  return { sheets: sheets.map((s) => ({ pieces: s.pieces, offcuts: s.free.map((f) => ({ lengthMm: f.l, widthMm: f.w })).sort((a, b) => b.lengthMm * b.widthMm - a.lengthMm * a.widthMm) })), least: Math.max(big, Math.ceil(area - 1e-6)) };
}
