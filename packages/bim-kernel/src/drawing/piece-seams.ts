// SPDX-License-Identifier: Apache-2.0
import { dot3, p3, sub3, unit3 } from "../routing/geometry";
import type { RunPoint } from "../routing/types";
import type { ElementSolid, Piece } from "./solids";

/**
 * Where an element's convex pieces only meet flush. A wall is cut into blocks
 * at its openings and where its top or base bends (`hostSolidBlocks`); the
 * block's edge is a real line at a jamb or a slope break, and nothing at all
 * where the next block carries the same face on. Every drawing of a solid
 * (sections, elevations, saved 3D views) asks here which stretches of a
 * piece's edges to draw, so the answer doesn't depend on the viewing direction.
 *
 * Edges of one body on one world line are taken together, stretch by stretch.
 * Around the line each piece fills a wedge between its two faces. Wedges that
 * together fill a half turn are one flat face, and a full turn is inside the
 * body: neither is drawn. Anything else is a real corner.
 *
 * Only pieces of the same element and the same finish (`Piece.finish`) are one
 * body: two walls, or a frame and its glass, keep the line where they meet.
 */

/** Stretches of an edge to draw, as fractions from its start to its end. */
export type EdgeStretches = ReadonlyArray<readonly [number, number]>;

/**
 * What to draw of an edge of a piece. Slots, for rings of n points: 0..n-1
 * round ring 0, n..2n-1 round ring 1, 2n..3n-1 lengthwise from ring 0 to 1.
 */
export type PieceEdgeStretches = (piece: number, slot: number) => EdgeStretches;

const WHOLE: EdgeStretches = [[0, 1]];
const EVERY_EDGE: PieceEdgeStretches = () => WHOLE;

/** Edges this close (mm) lie on one line. */
const LINE_TOL_MM = 0.5;
/** Unit directions of edges on one line agree this well, per axis. */
const DIRECTION_TOL = 1e-4;
/** Shorter stretches (mm) are left with the one beside them. */
const MIN_STRETCH_MM = 0.5;
/** Faces that turn less than this at a line (0.2 degrees) are one flat face. */
const FLAT_RAD = (0.2 * Math.PI) / 180;

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);

function middle(points: readonly RunPoint[]): RunPoint {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const q of points) {
    x += q.x;
    y += q.y;
    z += q.z;
  }
  return p3(x / points.length, y / points.length, z / points.length);
}

interface Member {
  readonly piece: Piece;
  /** Its place in the solid's pieces. */
  readonly index: number;
}

interface SeamEdge extends Member {
  readonly slot: number;
  /** Unit direction, the same way round for every edge on a line. */
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  /** The line's nearest point to the body's first corner: with the direction, which line it is. */
  readonly fx: number;
  readonly fy: number;
  readonly fz: number;
  /** Where the edge starts and ends along the direction. */
  readonly from: number;
  readonly to: number;
  /** One number per line, so edges on one line sort together. */
  readonly key: number;
}

/** Uneven weights: lines that share an axis or a plane still get keys apart. A direction off by its tolerance moves the key as far as a line off by its own. */
const keyOf = (dx: number, dy: number, dz: number, fx: number, fy: number, fz: number): number =>
  fx * 0.6134 + fy * 0.4871 + fz * 0.6217 + ((dx * 0.7013 + dy * 0.2239 + dz * 0.4567) * LINE_TOL_MM) / DIRECTION_TOL;
/** Keys of one line are no further apart than this: each coordinate off by its own tolerance. */
const KEY_TOL = LINE_TOL_MM * (0.6134 + 0.4871 + 0.6217 + 0.7013 + 0.2239 + 0.4567);

const AXES: ReadonlyArray<readonly [(e: SeamEdge) => number, number]> = [
  [(e) => e.dx, DIRECTION_TOL],
  [(e) => e.dy, DIRECTION_TOL],
  [(e) => e.dz, DIRECTION_TOL],
  [(e) => e.fx, LINE_TOL_MM],
  [(e) => e.fy, LINE_TOL_MM],
  [(e) => e.fz, LINE_TOL_MM],
];

/** Which stretches of the solid's piece edges to draw: all of them, less the seams inside one flat face. */
export function pieceEdgeStretches(solid: ElementSolid): PieceEdgeStretches {
  // Runs and fittings, and bodies made of separate things (`drawsJoints`), draw their joints. A body with its own lines draws those.
  if (solid.role === "mep" || solid.joints || solid.outline || solid.pieces.length < 2) return EVERY_EDGE;
  const byFinish = new Map<string, Member[]>();
  let stride = 0;
  solid.pieces.forEach((piece, index) => {
    const n = piece.r0.length;
    if (n < 2 || piece.r1.length !== n) return;
    stride = Math.max(stride, 3 * n);
    const list = byFinish.get(piece.finish ?? "");
    if (list) list.push({ piece, index });
    else byFinish.set(piece.finish ?? "", [{ piece, index }]);
  });
  const cut = new Map<number, EdgeStretches>();
  for (const members of byFinish.values()) {
    if (members.length < 2) continue;
    for (const line of onOneLine(edgesOf(members))) {
      for (const [e, left] of cutLine(line)) cut.set(e.index * stride + e.slot, left);
    }
  }
  return cut.size === 0 ? EVERY_EDGE : (piece, slot) => cut.get(piece * stride + slot) ?? WHOLE;
}

function edgesOf(members: readonly Member[]): SeamEdge[] {
  const origin = members[0]?.piece.r0[0] ?? p3(0, 0, 0);
  const out: SeamEdge[] = [];
  const add = ({ piece, index }: Member, slot: number, a: RunPoint, b: RunPoint) => {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let dz = b.z - a.z;
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (length < MIN_STRETCH_MM) return;
    const lead = Math.abs(dx) > DIRECTION_TOL * length ? dx : Math.abs(dy) > DIRECTION_TOL * length ? dy : dz;
    const along = lead < 0 ? -length : length;
    dx /= along;
    dy /= along;
    dz /= along;
    const ax = a.x - origin.x;
    const ay = a.y - origin.y;
    const az = a.z - origin.z;
    const from = ax * dx + ay * dy + az * dz;
    const fx = ax - dx * from;
    const fy = ay - dy * from;
    const fz = az - dz * from;
    out.push({ piece, index, slot, dx, dy, dz, fx, fy, fz, from, to: from + along, key: keyOf(dx, dy, dz, fx, fy, fz) });
  };
  for (const m of members) {
    const { piece } = m;
    const n = piece.r0.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (piece.edge0) add(m, i, piece.r0[i] as RunPoint, piece.r0[j] as RunPoint);
      if (piece.edge1) add(m, n + i, piece.r1[i] as RunPoint, piece.r1[j] as RunPoint);
      // A sampled curve's lengthwise edges are only ever its silhouette.
      if (!piece.smooth) add(m, 2 * n + i, piece.r0[i] as RunPoint, piece.r1[i] as RunPoint);
    }
  }
  return out;
}

/** Edges in groups that share a line. One sort brings a line's edges together, so no pair is compared with every other. */
function onOneLine(edges: SeamEdge[]): SeamEdge[][] {
  const out: SeamEdge[][] = [];
  for (const near of splitBy(edges, (e) => e.key, KEY_TOL)) {
    const [first] = near;
    if (first && near.every((e) => sameLine(e, first))) {
      out.push(near);
      continue;
    }
    // Two lines can share a key by chance: part them by each coordinate, which leaves a true line whole.
    let groups = [near];
    for (const [value, tol] of AXES) groups = groups.flatMap((g) => splitBy(g, value, tol));
    out.push(...groups);
  }
  return out;
}

const sameLine = (a: SeamEdge, b: SeamEdge): boolean =>
  Math.abs(a.dx - b.dx) <= DIRECTION_TOL && Math.abs(a.dy - b.dy) <= DIRECTION_TOL && Math.abs(a.dz - b.dz) <= DIRECTION_TOL &&
  Math.abs(a.fx - b.fx) <= LINE_TOL_MM && Math.abs(a.fy - b.fy) <= LINE_TOL_MM && Math.abs(a.fz - b.fz) <= LINE_TOL_MM;

/** Nearby lines can form a chain. Only the edges present on this stretch must fit within one tolerance. */
function shareLine(active: readonly SeamEdge[]): boolean {
  if (active.length === 2 && active[0] && active[1]) return sameLine(active[0], active[1]);
  for (const [value, tol] of AXES) {
    let min = Infinity;
    let max = -Infinity;
    for (const e of active) {
      const v = value(e);
      min = Math.min(min, v);
      max = Math.max(max, v);
      if (max - min > tol) return false;
    }
  }
  return true;
}

/** The groups of two or more left by sorting on a value and parting wherever it jumps by more than `tol`. */
function splitBy(edges: SeamEdge[], value: (e: SeamEdge) => number, tol: number): SeamEdge[][] {
  edges.sort((a, b) => value(a) - value(b));
  const out: SeamEdge[][] = [];
  let start = 0;
  for (let i = 1; i <= edges.length; i++) {
    const here = edges[i];
    if (here && value(here) - value(edges[i - 1] as SeamEdge) <= tol) continue;
    if (i - start > 1) out.push(edges.slice(start, i));
    start = i;
  }
  return out;
}

const lo = (e: SeamEdge): number => Math.min(e.from, e.to);
const hi = (e: SeamEdge): number => Math.max(e.from, e.to);

/** Walk one line end to end and say, for each edge on it that loses a stretch to a seam, what is left. */
function cutLine(line: readonly SeamEdge[]): Array<[SeamEdge, EdgeStretches]> {
  const byStart = [...line].sort((a, b) => lo(a) - lo(b));
  // Edges end to end (the foot of one block after another) share no stretch: nothing to do.
  let reach = -Infinity;
  if (!byStart.some((e) => {
    const overlaps = reach - lo(e) > MIN_STRETCH_MM;
    reach = Math.max(reach, hi(e));
    return overlaps;
  })) return [];
  const stops: number[] = [];
  for (const t of line.flatMap((e) => [e.from, e.to]).sort((a, b) => a - b)) {
    if (t - (stops[stops.length - 1] ?? -Infinity) > MIN_STRETCH_MM) stops.push(t);
  }
  const seams = new Map<SeamEdge, Array<[number, number]>>();
  const wedges = new Map<SeamEdge, Wedge>();
  const wedgeOf = (e: SeamEdge): Wedge => {
    let w = wedges.get(e);
    if (!w) wedges.set(e, (w = wedgeAt(e, line[0] ?? e)));
    return w;
  };
  let active: SeamEdge[] = [];
  let next = 0;
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i] as number;
    const b = stops[i + 1] as number;
    const mid = (a + b) / 2;
    for (let e = byStart[next]; e && lo(e) <= mid; e = byStart[++next]) active.push(e);
    active = active.filter((e) => hi(e) >= mid);
    if (active.length < 2 || !shareLine(active) || !isFlat(active.map(wedgeOf))) continue;
    for (const e of active) {
      const list = seams.get(e) ?? [];
      const last = list[list.length - 1];
      if (last && last[1] === a) last[1] = b;
      else list.push([a, b]);
      seams.set(e, list);
    }
  }
  return [...seams].map(([e, gone]) => {
    const left: Array<[number, number]> = [];
    let at = lo(e);
    for (const [a, b] of [...gone, [hi(e), hi(e)] as const]) {
      if (a - at > MIN_STRETCH_MM) left.push([at, a]);
      at = Math.max(at, b);
    }
    const span = e.to - e.from;
    return [e, left.map(([a, b]) => {
      const t0 = (a - e.from) / span;
      const t1 = (b - e.from) / span;
      return t0 < t1 ? [t0, t1] as const : [t1, t0] as const;
    })];
  });
}

/** The part of a full turn round a line that a piece fills: where it starts, and how wide it is. */
type Wedge = readonly [from: number, width: number];

const TURN = 2 * Math.PI;

/** The wedge between the two faces of its piece that meet at the edge, turning about `line`. */
function wedgeAt(e: SeamEdge, line: SeamEdge): Wedge {
  const { piece } = e;
  const n = piece.r0.length;
  const i = e.slot % n;
  const j = (i + 1) % n;
  const h = (i - 1 + n) % n;
  const [ring, far] = e.slot < n ? [piece.r0, piece.r1] : [piece.r1, piece.r0];
  const side = (from: number, to: number) => [piece.r0[from], piece.r0[to], piece.r1[from], piece.r1[to]] as RunPoint[];
  const at = (e.slot < 2 * n ? ring[i] : piece.r0[i]) as RunPoint;
  // Any two axes square to the line do, as long as every edge on it uses the same ones.
  const d = p3(line.dx, line.dy, line.dz);
  const across = unit3(cross3(d, Math.abs(d.z) < 0.9 ? p3(0, 0, 1) : p3(1, 0, 0)));
  const up = cross3(d, across);
  const toward = (face: readonly RunPoint[]): number | null => {
    const into = sub3(middle(face), at);
    const u = dot3(into, across);
    const v = dot3(into, up);
    return Math.hypot(u, v) < 1e-3 ? null : Math.atan2(v, u);
  };
  const a = toward(e.slot < 2 * n ? ring : side(h, i)) ?? 0;
  // Where a block tapers to nothing its two rings meet in one edge, with no side face between them.
  const b = toward(side(i, j)) ?? toward(far) ?? a;
  // A piece is convex, so it fills the shorter way round from one face to the other.
  const ab = (b - a + 2 * TURN) % TURN;
  return ab <= Math.PI ? [(a + TURN) % TURN, ab] : [(b + TURN) % TURN, TURN - ab];
}

/** Whether wedges round one line add up to a half turn (one flat face) or a full one (inside the body). */
function isFlat(wedges: Wedge[]): boolean {
  wedges.sort((p, q) => p[0] - q[0]);
  // The gaps left between them, going once round from where the first begins.
  const start = wedges[0]?.[0] ?? 0;
  let filledTo = start;
  for (const [from, width] of wedges) filledTo = Math.max(filledTo, from + width - TURN);
  let gaps = 0;
  let gap = 0;
  for (const [from, width] of [...wedges, [start + TURN, 0] as const]) {
    if (from - filledTo > FLAT_RAD) {
      gaps += 1;
      gap = from - filledTo;
    }
    filledTo = Math.max(filledTo, from + width);
  }
  return gaps === 0 || (gaps === 1 && Math.abs(gap - Math.PI) <= FLAT_RAD);
}
