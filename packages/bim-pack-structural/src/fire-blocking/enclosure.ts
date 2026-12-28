// SPDX-License-Identifier: Apache-2.0
import { clipConvexHalfPlane, lengthText, pointInPolygon, type Vec2 } from "@permitzip/bim-kernel";
import { outlineGap } from "./concealed-spaces";
import { flightOutline, headroomUnder, stairFootprints, type StairShape } from "./stair-shape";
import type { FaceWall } from "./under-stair";

/**
 * Whether the space under a stair is closed in, read from the walls round it
 * (IRC 2021 R302.7 speaks of an "enclosed space under stairs that is accessed
 * by a door or access panel"). It walks the edge of the space, and names each
 * piece nothing closes: no wall there, a wall that stops short of the stair or
 * starts above the floor, an opening with no door in it, a window, a slot
 * between the stair and a wall beside it, and two walls whose ends don't meet.
 *
 * Plain geometry, mm, heights above the level the stair starts from. The code
 * gives no tolerance. GAP_MM is this check's own: a gap over it is reported.
 */
export const GAP_MM = 12.7;
/** How far off the stair's edge a wall may stand and still be the wall that closes it: as in under-stair.ts. */
const LOOK_MM = 152.4;
/** Less headroom than this is the wedge at the foot of the stair, which the stair itself closes. */
const LEAST_MM = 50;
const STEP_MM = 25;
/** Rounding in the drawing, not a gap. */
const SAME = 0.05;

export type EnclosureGapKind = "no_wall" | "short" | "raised" | "opening" | "window" | "slot" | "ends_apart";
export interface EnclosureGap {
  readonly kind: EnclosureGapKind;
  /** The side of the space it is on. */
  readonly side: "north" | "south" | "east" | "west";
  readonly lengthMm: number;
  /** The most that is missing: up the wall, or across a slot. */
  readonly missingMm: number;
  /** Null where the space runs on past the stair and has no height to read. */
  readonly areaMm2: number | null;
  /** The walls and the opening it is at. */
  readonly ids: readonly string[];
  readonly a: Vec2;
  readonly b: Vec2;
}
export interface UnderStairRegion {
  readonly outlines: readonly (readonly Vec2[])[];
  readonly gaps: readonly EnclosureGap[];
  readonly walls: readonly string[];
  /** Doors and panels into it. */
  readonly doors: readonly string[];
  readonly enclosed: boolean;
}
export const isPlainOpening = (type: string | undefined): boolean => type === "opening" || type === "cased_opening";

type Ring = readonly Vec2[];
const ccw = (r: Ring): Ring => (r.reduce((s, a, i) => { const b = r[(i + 1) % r.length] ?? a; return s + a.x * b.y - b.x * a.y; }, 0) < 0 ? [...r].reverse() : r);
/** The part of a convex ring inside another. */
export function clipTo(ring: Ring, by: Ring): readonly Vec2[] {
  const c = ccw(by);
  return c.reduce<readonly Vec2[]>((left, a, i) => { const b = c[(i + 1) % c.length] ?? a; return clipConvexHalfPlane(left, (p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)); }, ring);
}
const distTo = (p: Vec2, ring: Ring): number => (pointInPolygon(p, ring, 0.01) ? 0 : outlineGap([p, p, p], ring));
const compass = (n: Vec2): EnclosureGap["side"] => (Math.abs(n.x) > Math.abs(n.y) ? (n.x > 0 ? "east" : "west") : n.y > 0 ? "north" : "south");

interface Body { readonly w: FaceWall; readonly len: number; readonly d: Vec2; readonly n: Vec2; readonly ring: Ring }
function bodyOf(w: FaceWall): Body | null {
  const len = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
  if (len < 1) return null;
  const d = { x: (w.end.x - w.start.x) / len, y: (w.end.y - w.start.y) / len };
  const n = { x: -d.y, y: d.x };
  const at = (s: number, v: number): Vec2 => ({ x: w.start.x + d.x * s + n.x * v, y: w.start.y + d.y * s + n.y * v });
  const h = w.thicknessMm / 2;
  return { w, len, d, n, ring: [at(0, -h), at(len, -h), at(len, h), at(0, h)] };
}
const stationOf = (b: Body, p: Vec2): number => Math.max(0, Math.min(b.len, (p.x - b.w.start.x) * b.d.x + (p.y - b.w.start.y) * b.d.y));
const heightsAt = (b: Body, p: Vec2): { readonly baseMm: number; readonly topMm: number } => b.w.spanAt?.(stationOf(b, p)) ?? { baseMm: 0, topMm: b.w.heightMm };

/** The stair's footprints cut where a wall crosses more than half its width, and half the height there: a closet at one end, open space at the other. */
function pieces(shape: StairShape, bodies: readonly Body[], size: string | null): Ring[] {
  const out: Ring[] = [];
  for (const f of shape.flights) {
    const cuts = bodies.flatMap((b): [number, number][] => {
      if (Math.abs(b.d.x * f.u.x + b.d.y * f.u.y) > 0.09) return [];
      const local = b.ring.map((p) => { const [x, y] = [p.x - f.start.x, p.y - f.start.y]; return { s: x * f.u.x + y * f.u.y, v: x * f.n.x + y * f.n.y }; });
      const [s0, s1] = [Math.min(...local.map((p) => p.s)), Math.max(...local.map((p) => p.s))];
      const wide = Math.min(f.widthMm / 2, Math.max(...local.map((p) => p.v))) - Math.max(-f.widthMm / 2, Math.min(...local.map((p) => p.v)));
      const mid = { x: f.start.x + (f.u.x * (s0 + s1)) / 2, y: f.start.y + (f.u.y * (s0 + s1)) / 2 };
      if (s1 <= 1 || s0 >= f.runMm - 1 || wide < f.widthMm / 2) return [];
      return heightsAt(b, mid).topMm * 2 >= (headroomUnder(shape, mid, size) ?? Infinity) ? [[s0, s1]] : [];
    }).sort((a, b) => a[0] - b[0]);
    let from = 0;
    for (const [s0, s1] of [...cuts, [f.runMm, f.runMm] as const]) { if (s0 - from > 1) out.push(flightOutline(f, from, s0)); from = Math.max(from, s1); }
  }
  return [...out, ...shape.landings.map((l) => l.outline)].map(ccw);
}

interface Edge { readonly p: Vec2; readonly u: Vec2; readonly out: Vec2; readonly len: number }
const edgesOf = (ring: Ring): Edge[] => ring.flatMap((p, i) => {
  const q = ring[(i + 1) % ring.length] ?? p;
  const len = Math.hypot(q.x - p.x, q.y - p.y);
  if (len < 1) return [];
  const u = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
  return [{ p, u, out: { x: u.y, y: -u.x }, len }];
});
const along = (e: Edge, t: number, off = 0): Vec2 => ({ x: e.p.x + e.u.x * t + e.out.x * off, y: e.p.y + e.u.y * t + e.out.y * off });

/** How much of an edge a wall stands along, or null. */
function covers(b: Body, e: Edge): readonly [number, number] | null {
  // From a wall under the stair's edge out to one a finish and a gap off it.
  const inner = -(b.w.thicknessMm + GAP_MM);
  const t0 = (p: Vec2) => (p.x - e.p.x) * e.u.x + (p.y - e.p.y) * e.u.y;
  const off = (p: Vec2) => (p.x - e.p.x) * e.out.x + (p.y - e.p.y) * e.out.y;
  let hit: readonly Vec2[] = b.ring;
  for (const side of [t0, (p: Vec2) => e.len - t0(p), (p: Vec2) => off(p) - inner, (p: Vec2) => LOOK_MM - off(p)]) hit = clipConvexHalfPlane(hit, side);
  if (hit.length < 3) return null;
  const t = hit.map(t0);
  const span = [Math.min(...t), Math.max(...t)] as const;
  return span[1] - span[0] > 0.5 ? span : null;
}

interface PieceRead { readonly ring: Ring; readonly gaps: EnclosureGap[]; readonly walls: Set<string>; readonly doors: Set<string>; readonly joins: Set<number> }

function readPiece(ring: Ring, k: number, all: readonly Ring[], shape: StairShape, bodies: readonly Body[], size: string | null, stated: boolean): PieceRead {
  const read: PieceRead = { ring, gaps: [], walls: new Set(), doors: new Set(), joins: new Set() };
  const feet = stairFootprints(shape);
  const high = (p: Vec2): number | null => headroomUnder(shape, p, size);
  const edges = edgesOf(ring);
  const atEnds: { readonly first: Body | null; readonly last: Body | null }[] = [];
  for (const e of edges) {
    const side = compass(e.out);
    const inside = (t: number) => high(along(e, Math.max(2, Math.min(e.len - 2, t)), -5));
    const spans = bodies.flatMap((b) => { const s = covers(b, e); return s ? [{ b, s }] : []; });
    const push = (kind: EnclosureGapKind, t0: number, t1: number, missingMm: number, areaMm2: number | null, ids: readonly string[]) => { read.gaps.push({ kind, side, lengthMm: t1 - t0, missingMm, areaMm2, ids, a: along(e, t0), b: along(e, t1) }); };
    // Where no wall stands: exact ends, from the walls' own corners.
    const marks = [0, ...spans.flatMap(({ s }) => s), e.len].map((t) => Math.max(0, Math.min(e.len, t))).sort((x, y) => x - y);
    for (let i = 1; i < marks.length; i++) {
      const [t0, t1] = [marks[i - 1] ?? 0, marks[i] ?? 0];
      const mid = (t0 + t1) / 2;
      // Under the tolerance it is no gap, and it doesn't open one space into the next either.
      if (t1 - t0 <= GAP_MM + SAME || spans.some(({ s }) => s[0] <= mid && s[1] >= mid)) continue;
      const n = Math.max(4, Math.ceil((t1 - t0) / STEP_MM));
      const ds = (t1 - t0) / n;
      let [from, to, area, tall, beyond] = [NaN, NaN, 0, 0, false];
      const close = () => { if (to - from > GAP_MM + SAME) push("no_wall", from, to, tall, beyond ? null : area, []); [from, to, area, tall, beyond] = [NaN, NaN, 0, 0, false]; };
      for (let j = 0; j < n; j++) {
        const t = t0 + (j + 0.5) * ds;
        // Open into another part of the same space, which has edges of its own. A stated outline has none.
        const next = stated ? -1 : all.findIndex((r, m) => m !== k && [5, 60, LOOK_MM].some((off) => { const q = along(e, t, off); return pointInPolygon(q, r) && (high(q) ?? 0) > LEAST_MM; }));
        const h = inside(t);
        if (next >= 0) { read.joins.add(next); close(); continue; }
        if (h !== null && h <= LEAST_MM) { close(); continue; }
        if (Number.isNaN(from)) from = t - ds / 2;
        to = t + ds / 2;
        if (h === null) beyond = true;
        else { area += h * ds; tall = Math.max(tall, h); }
      }
      close();
    }
    // Along each wall: up to the stair, down to the floor, and hard against the stair's edge.
    const cut = (t: number) => Math.max(0, Math.min(e.len, t));
    for (const [i, { b, s }] of spans.entries()) {
      const [t0, t1] = [cut(s[0]), cut(s[1])];
      if (t1 - t0 < 0.5) continue;
      const n = Math.max(2, Math.ceil((t1 - t0) / STEP_MM));
      const ds = (t1 - t0) / n;
      const runs = { short: { from: NaN, to: NaN, most: 0, area: 0 }, raised: { from: NaN, to: NaN, most: 0, area: 0 }, slot: { from: NaN, to: NaN, most: 0, area: 0 } };
      const end = (kind: keyof typeof runs) => { const r = runs[kind]; if (r.to - r.from > GAP_MM + SAME) push(kind, r.from, r.to, r.most, r.area, [b.w.id]); runs[kind] = { from: NaN, to: NaN, most: 0, area: 0 }; };
      const add = (kind: keyof typeof runs, t: number, miss: number) => { if (miss <= GAP_MM + SAME) { end(kind); return; } const r = runs[kind]; if (Number.isNaN(r.from)) r.from = t - ds / 2; r.to = t + ds / 2; r.most = Math.max(r.most, miss); r.area += miss * ds; };
      let faces = false;
      for (let j = 0; j < n; j++) {
        const t = t0 + (j + 0.5) * ds;
        const h = inside(t);
        // Another wall already stands here, nearer in the list: it answers.
        if ((h !== null && h <= LEAST_MM) || spans.slice(0, i).some((o) => o.s[0] <= t && o.s[1] >= t)) { end("short"); end("raised"); end("slot"); continue; }
        faces = true;
        const p = along(e, t);
        const v = (p.x - b.w.start.x) * b.n.x + (p.y - b.w.start.y) * b.n.y;
        // A level wall top under a slope touches it at its low side: the least headroom over its thickness is what it must reach.
        const over = [-0.5, 0, 0.5].map((k2) => { const v2 = k2 * b.w.thicknessMm - v; return high({ x: p.x + b.n.x * v2, y: p.y + b.n.y * v2 }); });
        const need = Math.min(...[h, ...over].filter((x): x is number => x !== null));
        const { baseMm, topMm } = heightsAt(b, p);
        add("short", t, Number.isFinite(need) ? need - topMm : 0);
        add("raised", t, Math.min(baseMm, Number.isFinite(need) ? need : baseMm));
        // The nearest of the wall to the stair, across the edge.
        const stand = Math.min(...[-0.5, 0.5].map((k2) => { const v2 = k2 * b.w.thicknessMm - v; const q = { x: p.x + b.n.x * v2, y: p.y + b.n.y * v2 }; return Math.min(...feet.map((r) => distTo(q, r))); }));
        add("slot", t, stand);
      }
      end("short"); end("raised"); end("slot");
      if (!faces) continue;
      read.walls.add(b.w.id);
      if (Math.abs(b.d.x * e.u.x + b.d.y * e.u.y) < 0.9) continue;
      for (const o of b.w.openings) {
        const c = { x: b.w.start.x + b.d.x * o.centerMm, y: b.w.start.y + b.d.y * o.centerMm };
        const t = (c.x - e.p.x) * e.u.x + (c.y - e.p.y) * e.u.y;
        const [from, to] = [cut(t - o.widthMm / 2), cut(t + o.widthMm / 2)];
        const h = inside((from + to) / 2);
        if (to - from <= GAP_MM || h === null || h <= Math.max(LEAST_MM, o.sillMm)) continue;
        if (isPlainOpening(o.type) || o.type === "window") {
          const m = Math.max(4, Math.ceil((to - from) / STEP_MM));
          const area = Array.from({ length: m }, (_, q) => Math.max(0, Math.min(inside(from + ((q + 0.5) * (to - from)) / m) ?? 0, o.sillMm + o.heightMm) - Math.max(0, o.sillMm))).reduce((x, y) => x + y, 0) * ((to - from) / m);
          push(o.type === "window" ? "window" : "opening", from, to, Math.min(h, o.sillMm + o.heightMm) - o.sillMm, area, [b.w.id, o.id]);
        } else read.doors.add(o.id);
      }
    }
    const reach = (t: number): Body | null => ((inside(t) ?? 0) > LEAST_MM ? spans.find(({ s }) => s[0] <= t + GAP_MM && s[1] >= t - GAP_MM)?.b ?? null : null);
    atEnds.push({ first: reach(0), last: reach(e.len) });
  }
  // Two walls that each run to a corner, and don't meet there.
  for (const [i, e] of edges.entries()) {
    const [a, b] = [atEnds[i]?.last, atEnds[(i + 1) % edges.length]?.first];
    if (!a || !b || a === b) continue;
    const gap = outlineGap(a.ring, b.ring);
    if (gap <= GAP_MM + SAME || bodies.some((c) => c !== a && c !== b && outlineGap(a.ring, c.ring) <= GAP_MM && outlineGap(b.ring, c.ring) <= GAP_MM)) continue;
    const h = high(along(e, e.len - 5, -5));
    const at = along(e, e.len);
    read.gaps.push({ kind: "ends_apart", side: compass(e.out), lengthMm: gap, missingMm: h ?? 0, areaMm2: h === null ? null : h * gap, ids: [a.w.id, b.w.id], a: at, b: at });
  }
  return read;
}

/**
 * The spaces under a stair, apart where a wall divides them. With an outline
 * stated, the one space it draws. A wall along the middle of a stair, or one
 * across a landing, doesn't divide it here: state the outline then.
 */
export function underStairRegions(shape: StairShape, walls: readonly FaceWall[], size: string | null, within?: readonly Vec2[]): UnderStairRegion[] {
  const bodies = walls.flatMap((w) => bodyOf(w) ?? []);
  const rings = within ? [ccw(within)] : pieces(shape, bodies, size);
  const reads = rings.map((r, k) => readPiece(r, k, rings, shape, bodies, size, within !== undefined));
  // Parts open to each other are one space.
  const group = rings.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : root(group[i] ?? i));
  for (const [i, r] of reads.entries()) for (const j of r.joins) group[root(j)] = root(i);
  return [...new Set(rings.map((_, i) => root(i)))].flatMap((g): UnderStairRegion[] => {
    const mine = reads.filter((_, i) => root(i) === g);
    const gaps = mine.flatMap((r) => r.gaps);
    const found = [...new Set(mine.flatMap((r) => [...r.walls]))].sort();
    // The wedge at the foot has neither walls nor gaps: nothing to say of it.
    if (!found.length && !gaps.length) return [];
    return [{ outlines: mine.map((r) => r.ring), gaps, walls: found, doors: [...new Set(mine.flatMap((r) => [...r.doors]))].sort(), enclosed: gaps.length === 0 }];
  });
}

/** A gap in words. `area` prints an area, `len` a length. */
export function gapText(g: EnclosureGap, area: (mm2: number) => string, len: (mm: number) => string = (mm) => lengthText(mm, "imperial")): string {
  const where = `on the ${g.side} side`;
  const size = g.areaMm2 === null ? "not measured, past the stair" : area(g.areaMm2);
  switch (g.kind) {
    case "no_wall": return `no wall for ${len(g.lengthMm)} ${where}, ${size}`;
    case "short": return `wall ${g.ids[0]} ${where} stops up to ${len(g.missingMm)} short of the stair over ${len(g.lengthMm)}, ${size}`;
    case "raised": return `wall ${g.ids[0]} ${where} starts ${len(g.missingMm)} above the floor over ${len(g.lengthMm)}, ${size}`;
    case "opening": return `opening ${g.ids[1]} in wall ${g.ids[0]} has no door in it, ${size}`;
    case "window": return `window ${g.ids[1]} in wall ${g.ids[0]} is not gypsum board, ${size}`;
    case "slot": return `wall ${g.ids[0]} ${where} stands ${len(g.missingMm)} off the stair over ${len(g.lengthMm)}, ${size}`;
    default: return `walls ${g.ids.join(" and ")} end ${len(g.lengthMm)} apart ${where}, ${size}`;
  }
}
