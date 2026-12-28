import type { Vec2 } from "../types";
import { mergeHolesIntoRing } from "./cap-triangles";
import { pointInPolygon } from "./polygon-clip";
import { FaceIndex, INSET_MM, selectNth, type Face, type IndexedFace } from "./projection";

/**
 * The order to fill the faces of a shaded drawing in, so that what is nearer
 * always covers what is farther.
 *
 * No one depth per face can say this: a floor 40 m wide is nearer than a mat
 * at its front edge and farther at its back, and the mat lies on all of it.
 * So two faces are compared only where they overlap on paper, by the planes
 * they lie in. A face is cut only where two faces pass through each other, or
 * where several cover one another in a ring and no order would be right.
 *
 * Neighbouring triangles in one plane and one finish are first joined into one outline, so a
 * flat face prints as one fill with no seams. Faces in the same plane (a mat's
 * underside on the floor, two faces edge to edge) have no nearer one: the
 * smaller paints over the larger, then by owner id, so a drawing prints the
 * same every time.
 */

/** Depths closer than this are the same surface (mm). */
const SAME_DEPTH_MM = 1;
/** How far neighbouring triangles may lie off one another's plane and still be one flat face (mm). */
const FLAT_MM = 0.05;
/** Paper tolerance for the total overlap of two flats (mm). */
const SEEN_MM = 0.05;
/** Most cells along each side of the grid that finds faces wholly behind others. */
const COVER_CELLS = 1024;
/** Flats a node of the unpainted tree holds without being halved. */
const LEAF = 6;
/** Rings a flat may have before they are looked up by place. */
const FEW_RINGS = 8;
/** Numbers the tree packs per flat: its box, its plane and its farthest depth. */
const PACKED = 8;

/** What a drawing may spend before the rest of its faces are painted farthest first: comparisons and cuts, each a fixed part and a part per face. */
export interface PaintLimits {
  readonly comparisons: readonly [fixed: number, perFace: number];
  readonly cuts: readonly [fixed: number, perFace: number];
}
/** About four times what the largest Showcase drawing uses. */
export const PAINT_LIMITS: PaintLimits = { comparisons: [3_000_000, 1_200], cuts: [10_000, 1] };

/** One filled outline, and the face whose look it takes. */
export interface PaintedFace {
  readonly face: Face;
  readonly outline: readonly Vec2[];
}

export interface PaintOrder {
  /** First to last: each covers the ones before it. */
  readonly painted: readonly PaintedFace[];
  /** True when the limit was reached, so some faces may cover nearer ones. */
  readonly limited: boolean;
}

interface Pt {
  readonly u: number;
  readonly v: number;
}
type Ring = readonly Pt[];
interface Plane {
  readonly a: number;
  readonly b: number;
  readonly c: number;
}

type FlatRing = IndexedFace & { readonly poly: Ring };

/** One flat face, or a piece of one: convex rings in one plane. */
interface Flat extends Plane {
  readonly face: Face;
  /** Its place farthest first, the last tie-break. */
  rank: number;
  readonly rings: readonly Ring[];
  /** The rings by where they are, made the first time a face of many is compared. */
  index?: FaceIndex<FlatRing>;
  /** What it paints: `rings`, run slightly under the piece it was cut from so the cut leaves no seam. */
  readonly inked: readonly Ring[];
  readonly minU: number;
  readonly minV: number;
  readonly maxU: number;
  readonly maxV: number;
  /** Its farthest and nearest depth. */
  readonly far: number;
  readonly near: number;
  readonly area: number;
  state: "waiting" | "open" | "done";
  /** What replaced it when it was cut, farther piece first. */
  pieces?: readonly [Flat, Flat];
}

const depthAt = (p: Plane, q: Pt) => p.a * q.u + p.b * q.v + p.c;

function areaOf(ring: Ring): number {
  let sum = 0;
  let q = ring[ring.length - 1] as Pt;
  for (const r of ring) {
    sum += q.u * r.v - r.u * q.v;
    q = r;
  }
  return sum / 2;
}

/** Where a side leaves the kept part, always worked out from its kept end. */
function crossing(inside: Pt, dIn: number, outside: Pt, dOut: number): Pt {
  const t = dIn / (dIn - dOut);
  return { u: inside.u + t * (outside.u - inside.u), v: inside.v + t * (outside.v - inside.v) };
}

/** The part of a convex ring where gu·u + gv·v + gc >= 0. An edge two rings share is cut at the same point in both. */
function clip(ring: Ring, gu: number, gv: number, gc: number): Pt[] {
  const out: Pt[] = [];
  if (ring.length === 0) return out;
  let p = ring[ring.length - 1] as Pt;
  let dp = gu * p.u + gv * p.v + gc;
  for (const q of ring) {
    const dq = gu * q.u + gv * q.v + gc;
    if (dp >= 0 && dq < 0) out.push(crossing(p, dp, q, dq));
    else if (dp < 0 && dq >= 0) out.push(crossing(q, dq, p, dp));
    if (dq >= 0) out.push(q);
    p = q;
    dp = dq;
  }
  return out;
}

/** A separating side rejects disjoint or just touching rings. A thin triangle
 * can be part of a visible flat, so there is no per-ring paper tolerance. */
function beyondASide(ring: Ring, other: Ring): boolean {
  let s = ring[ring.length - 1] as Pt;
  for (const e of ring) {
    const du = e.u - s.u;
    const dv = e.v - s.v;
    // A doubled corner makes a side with no direction, which nothing is beyond.
    if (du === 0 && dv === 0) continue;
    let beyond = true;
    for (const q of other) {
      if (du * (q.v - s.v) - dv * (q.u - s.u) > 0) {
        beyond = false;
        break;
      }
    }
    if (beyond) return true;
    s = e;
  }
  return false;
}

function flatOf(face: Face, rank: number, rings: readonly Ring[], plane: Plane, inked: readonly Ring[] = rings): Flat {
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  let far = Infinity;
  let near = -Infinity;
  let area = 0;
  for (const ring of rings) {
    area += Math.abs(areaOf(ring));
    for (const q of ring) {
      if (q.u < minU) minU = q.u;
      if (q.u > maxU) maxU = q.u;
      if (q.v < minV) minV = q.v;
      if (q.v > maxV) maxV = q.v;
      const d = depthAt(plane, q);
      if (d < far) far = d;
      if (d > near) near = d;
    }
  }
  return { face, rank, rings, inked, a: plane.a, b: plane.b, c: plane.c, minU, minV, maxU, maxV, far, near, area, state: "waiting" };
}

/**
 * The faces left once those wholly behind one nearer face are dropped. Each
 * cell of a grid keeps the nearest surface that covers all of the cell; a face
 * farther than that in every cell it touches can't be seen, and hides nothing
 * that a nearer one doesn't. A see-through face covers nothing.
 */
export function facesInSight(faces: readonly Face[], seeThrough: (face: Face) => boolean = () => false): readonly Face[] {
  if (faces.length < 64) return faces;
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const f of faces) {
    minU = Math.min(minU, f.minU);
    minV = Math.min(minV, f.minV);
    maxU = Math.max(maxU, f.maxU);
    maxV = Math.max(maxV, f.maxV);
  }
  // More faces, finer cells: the grid costs about as much as reading the faces.
  const N = Math.min(COVER_CELLS, Math.ceil(4 * Math.sqrt(faces.length)));
  const du = (maxU - minU) / N;
  const dv = (maxV - minV) / N;
  if (!(du > 0 && dv > 0 && Number.isFinite(du) && Number.isFinite(dv))) return faces;
  const cover = new Float64Array(N * N).fill(-Infinity);
  for (const f of faces) {
    if (f.maxU - f.minU < du || f.maxV - f.minV < dv || seeThrough(f)) continue;
    const drop = (Math.abs(f.a) * du + Math.abs(f.b) * dv) / 2;
    const lastRow = Math.min(N - 1, Math.floor((f.maxV - INSET_MM - minV) / dv) - 1);
    for (let row = Math.max(0, Math.ceil((f.minV + INSET_MM - minV) / dv)); row <= lastRow; row++) {
      // A convex outline covers one stretch of a row: where it spans both of the row's edges. It hides no line on its rim, so that doesn't count.
      const below = spanAt(f.poly, minV + row * dv - INSET_MM);
      const above = spanAt(f.poly, minV + (row + 1) * dv + INSET_MM);
      if (!below || !above) continue;
      const end = Math.min(N, Math.floor((Math.min(below[1], above[1]) - INSET_MM - minU) / du));
      for (let col = Math.max(0, Math.ceil((Math.max(below[0], above[0]) + INSET_MM - minU) / du)); col < end; col++) {
        const depth = f.a * (minU + (col + 0.5) * du) + f.b * (minV + (row + 0.5) * dv) + f.c - drop;
        if (depth > (cover[row * N + col] as number)) cover[row * N + col] = depth;
      }
    }
  }
  const cell = (x: number, lo: number, step: number) => Math.max(0, Math.min(N - 1, Math.floor((x - lo) / step)));
  return faces.filter((f) => {
    let near = -Infinity;
    for (const q of f.poly) near = Math.max(near, depthAt(f, q));
    const [c0, c1, r0, r1] = [cell(f.minU, minU, du), cell(f.maxU, minU, du), cell(f.minV, minV, dv), cell(f.maxV, minV, dv)];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) if ((cover[row * N + col] as number) < near + SAME_DEPTH_MM) return true;
    return false;
  });
}

/** Where the line at height `v` crosses a convex ring, left to right. */
function spanAt(ring: Ring, v: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  let s = ring[ring.length - 1] as Pt;
  for (const e of ring) {
    if (s.v === v) {
      lo = Math.min(lo, s.u);
      hi = Math.max(hi, s.u);
    } else if (s.v < v !== e.v < v && e.v !== v) {
      const u = s.u + ((v - s.v) / (e.v - s.v)) * (e.u - s.u);
      lo = Math.min(lo, u);
      hi = Math.max(hi, u);
    }
    s = e;
  }
  return lo <= hi ? [lo, hi] : null;
}

const cornerKey = (q: Pt) => `${Math.round(q.u * 100)},${Math.round(q.v * 100)}`;

/** A mesh's triangles joined where they share an edge and a plane. A convex piece has no two faces in one plane, so only meshes (`piece` below zero) have any to join. */
function flatsOf(faces: readonly Face[]): Flat[] {
  const out: Flat[] = [];
  const meshes = new Map<string, Face[]>();
  for (const f of faces) {
    if (f.piece >= 0) {
      out.push(flatOf(f, out.length, [f.poly], f));
      continue;
    }
    // One plane takes the light one way, so this leaves few faces to match in each group.
    const key = `${f.light.toFixed(4)}|${f.owner}|${f.surface?.group ?? ""}|${f.surface?.materialId ?? ""}`;
    const group = meshes.get(key);
    if (group) group.push(f);
    else meshes.set(key, [f]);
  }
  for (const group of meshes.values()) {
    for (const joined of joinInPlane(group)) {
      const widest = joined.reduce((best, f) => (areaOf(f.poly) > areaOf(best.poly) ? f : best));
      out.push(flatOf(widest, out.length, joined.map((f) => f.poly), widest));
    }
  }
  return out;
}

function joinInPlane(faces: readonly Face[]): Iterable<readonly Face[]> {
  if (faces.length === 1) return [faces];
  const parent = faces.map((_, i) => i);
  const rootOf = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] = parent[parent[r] as number] as number;
    return r;
  };
  const fits = (plane: Face, f: Face) => f.poly.every((q) => Math.abs(depthAt(plane, q) - q.near) < FLAT_MM);
  const sides = new Map<string, number>();
  faces.forEach((f, i) => {
    const keys = f.poly.map(cornerKey);
    keys.forEach((from, k) => {
      const to = keys[(k + 1) % keys.length] as string;
      const mate = sides.get(`${to}|${from}`);
      if (mate !== undefined && fits(faces[mate] as Face, f) && fits(f, faces[mate] as Face)) parent[rootOf(i)] = rootOf(mate);
      sides.set(`${from}|${to}`, i);
    });
  });
  const groups = new Map<number, Face[]>();
  faces.forEach((f, i) => {
    const r = rootOf(i);
    const g = groups.get(r);
    if (g) g.push(f);
    else groups.set(r, [f]);
  });
  return groups.values();
}

/** Farthest first: the order to try flats in, and the one to fall back to. */
const fartherFirst = (x: Flat, y: Flat) => x.far - y.far || x.near - y.near || (x.face.owner < y.face.owner ? -1 : x.face.owner > y.face.owner ? 1 : x.rank - y.rank);

/** Whether any corner of the rings is where one plane, less another, is in front or level. */
function reaches(rings: readonly Ring[], da: number, db: number, dc: number): boolean {
  for (const ring of rings) for (const q of ring) if (da * q.u + db * q.v + dc > -SAME_DEPTH_MM) return true;
  return false;
}

/**
 * The flats still to paint, in a tree of boxes that each know how far their
 * flats reach. A flat that spans much of a node stays on it: sent down, one
 * floor as wide as the site would stretch every box it landed in.
 */
class Unpainted {
  /** Per node: its box, and the farthest depth of what it still holds. */
  private readonly boxes: number[] = [];
  private readonly children: Array<readonly [number, number] | null> = [];
  private readonly parents: number[] = [];
  /** Per node, the ranks of the flats kept on it, farthest first, so a lookup stops at the first one too near. */
  private readonly kept: number[][] = [];
  /** By rank: the flat, its node, and its box, plane and farthest depth side by side, since a lookup reads those of far more flats than it returns. */
  private readonly flats: Flat[] = [];
  private readonly nodeOf: number[] = [];
  private packed: Float64Array;

  /** How many flats lookups have read, a measure of the work done. */
  read = 0;

  /** `flats` in order of rank, from 0. */
  constructor(flats: readonly Flat[]) {
    this.packed = new Float64Array(PACKED * (flats.length + 64));
    for (const f of flats) this.pack(f);
    const ranks = Uint32Array.from(flats, (_, i) => i);
    this.build(ranks, 0, ranks.length, -1, Float64Array.from(flats, (f) => f.minU + f.maxU), Float64Array.from(flats, (f) => f.minV + f.maxV));
  }

  private pack(f: Flat): void {
    const at = PACKED * this.flats.length;
    if (at === this.packed.length) {
      const wider = new Float64Array(2 * at);
      wider.set(this.packed);
      this.packed = wider;
    }
    this.flats.push(f);
    this.packed.set([f.minU, f.minV, f.maxU, f.maxV, f.a, f.b, f.c, f.far], at);
  }

  /** One node over `ranks[from..to)`, halved across the wider spread of its middles. */
  private build(ranks: Uint32Array, from: number, to: number, parent: number, midU: Float64Array, midV: Float64Array): number {
    const id = this.kept.length;
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    let far = Infinity;
    let loU = Infinity;
    let hiU = -Infinity;
    let loV = Infinity;
    let hiV = -Infinity;
    for (let i = from; i < to; i++) {
      const rank = ranks[i] as number;
      const f = this.flats[rank] as Flat;
      if (f.minU < minU) minU = f.minU;
      if (f.minV < minV) minV = f.minV;
      if (f.maxU > maxU) maxU = f.maxU;
      if (f.maxV > maxV) maxV = f.maxV;
      if (f.far < far) far = f.far;
      loU = Math.min(loU, midU[rank] as number);
      hiU = Math.max(hiU, midU[rank] as number);
      loV = Math.min(loV, midV[rank] as number);
      hiV = Math.max(hiV, midV[rank] as number);
    }
    this.boxes.push(minU, minV, maxU, maxV, far);
    this.children.push(null);
    this.parents.push(parent);
    let rest = from;
    if (to - from <= LEAF) rest = to;
    else {
      for (let i = from; i < to; i++) {
        const f = this.flats[ranks[i] as number] as Flat;
        if (f.maxU - f.minU <= (maxU - minU) / 2 && f.maxV - f.minV <= (maxV - minV) / 2) continue;
        const rank = ranks[i] as number;
        ranks[i] = ranks[rest] as number;
        ranks[rest++] = rank;
      }
    }
    // Ranks run farthest first.
    this.kept.push(Array.from(ranks.subarray(from, rest).sort()));
    for (let i = from; i < rest; i++) this.nodeOf[ranks[i] as number] = id;
    if (to - rest > 0) {
      const half = (rest + to) >> 1;
      if (to - rest > 1) selectNth(ranks, hiU - loU >= hiV - loV ? midU : midV, rest, to - 1, half);
      this.children[id] = [this.build(ranks, rest, half, id, midU, midV), this.build(ranks, half, to, id, midU, midV)];
    }
    return id;
  }

  /** Take a flat out, and put its pieces, which lie inside its box and take the next ranks, in its place. */
  replace(flat: Flat, pieces: readonly Flat[]): void {
    const id = this.nodeOf[flat.rank] as number;
    const kept = this.kept[id] as number[];
    kept.splice(kept.indexOf(flat.rank), 1);
    for (const piece of pieces) {
      this.pack(piece);
      this.nodeOf[piece.rank] = id;
      const at = kept.findIndex((rank) => (this.flats[rank] as Flat).far > piece.far);
      kept.splice(at < 0 ? kept.length : at, 0, piece.rank);
    }
    for (let n = id; n >= 0; n = this.parents[n] as number) {
      const first = (this.kept[n] as number[])[0];
      const kids = this.children[n];
      let far = first === undefined ? Infinity : (this.flats[first] as Flat).far;
      if (kids) far = Math.min(far, this.boxes[5 * kids[0] + 4] as number, this.boxes[5 * kids[1] + 4] as number);
      this.boxes[5 * n + 4] = far;
    }
  }

  /** Whether, over the two boxes, `p`'s plane comes in front of the packed one's anywhere. Faces in one plane count, to be told apart when compared. */
  private boxMayBeCovered(p: Flat, at: number): boolean {
    const n = this.packed;
    const u0 = Math.max(p.minU, n[at] as number);
    const v0 = Math.max(p.minV, n[at + 1] as number);
    const u1 = Math.min(p.maxU, n[at + 2] as number);
    const v1 = Math.min(p.maxV, n[at + 3] as number);
    if (u0 >= u1 || v0 >= v1) return false;
    const da = p.a - (n[at + 4] as number);
    const db = p.b - (n[at + 5] as number);
    return da * (da > 0 ? u1 : u0) + db * (db > 0 ? v1 : v0) + p.c - (n[at + 6] as number) > -SAME_DEPTH_MM;
  }

  /** Unpainted flats that may have to go under `p`, going by their boxes and planes, farthest first. */
  under(p: Flat): Flat[] {
    const out: Flat[] = [];
    const stack = [0];
    const b = this.boxes;
    while (stack.length > 0) {
      const id = stack.pop() as number;
      const k = 5 * id;
      const u0 = Math.max(p.minU, b[k] as number);
      const v0 = Math.max(p.minV, b[k + 1] as number);
      const u1 = Math.min(p.maxU, b[k + 2] as number);
      const v1 = Math.min(p.maxV, b[k + 3] as number);
      if (u0 >= u1 || v0 >= v1) continue;
      // The nearest p's plane comes over this node: what is nearer still can't go under it.
      const nearest = p.a * (p.a > 0 ? u1 : u0) + p.b * (p.b > 0 ? v1 : v0) + p.c + SAME_DEPTH_MM;
      if ((b[k + 4] as number) >= nearest) continue;
      const kids = this.children[id];
      if (kids) stack.push(kids[1], kids[0]);
      for (const rank of this.kept[id] as number[]) {
        this.read++;
        if ((this.packed[PACKED * rank + 7] as number) >= nearest) break;
        if (rank === p.rank || !this.boxMayBeCovered(p, PACKED * rank)) continue;
        out.push(this.flats[rank] as Flat);
      }
    }
    return out.sort((x, y) => x.far - y.far || x.rank - y.rank);
  }
}

type Box = Pick<Face, "minU" | "minV" | "maxU" | "maxV">;

function boxOf(ring: Ring): Box {
  const us = ring.map((q) => q.u);
  const vs = ring.map((q) => q.v);
  return { minU: Math.min(...us), minV: Math.min(...vs), maxU: Math.max(...us), maxV: Math.max(...vs) };
}

/** The rings of a flat whose boxes overlap `box`, or all of them when they are few. */
function ringsOver(flat: Flat, box: Box): readonly Ring[] {
  if (flat.rings.length <= FEW_RINGS) return flat.rings;
  if (!flat.index) {
    flat.index = new FaceIndex<FlatRing>();
    for (const poly of flat.rings) flat.index.add({ ...boxOf(poly), a: flat.a, b: flat.b, c: flat.c, poly });
  }
  const out: Ring[] = [];
  flat.index.over(box, -Infinity, (ring) => {
    out.push(ring.poly);
    return false;
  });
  return out;
}

/** Whether `q` has to be painted before `p`: "tie" when they share a plane and `q` goes under, "crosses" when each is in front of the other somewhere. */
function mustGoUnder(p: Flat, q: Flat, gap: number, charge: (count: number) => boolean): "no" | "yes" | "tie" | "crosses" {
  const [da, db, dc] = [p.a - q.a, p.b - q.b, p.c - q.c];
  // Nearly every pair is settled here: one face lies wholly on one side of the other's plane.
  if (!reaches(p.rings, da, db, dc) || !reaches(q.rings, da, db, dc)) return "no";
  // Compare the accumulated area on paper.
  const visible = 4 * gap * gap;
  const least = Math.min(visible, 0.25 * p.area, 0.25 * q.area);
  let inFront = 0;
  let behind = 0;
  let level = 0;
  for (const x of ringsOver(p, q)) {
    const under = q.rings.length > FEW_RINGS ? ringsOver(q, boxOf(x)) : q.rings;
    // Charge a ring's pairs before comparing them, even those a separating side rejects.
    if (!charge(Math.max(1, under.length))) return "no";
    for (const y of under) {
      if (beyondASide(x, y) || beyondASide(y, x)) continue;
      const both = overlapOf(x, y);
      if (both.length < 3) continue;
      let lo = Infinity;
      let hi = -Infinity;
      for (const g of both) {
        const d = da * g.u + db * g.v + dc;
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
      if (hi <= SAME_DEPTH_MM && lo >= -SAME_DEPTH_MM) level += areaOf(both);
      else if (lo >= -SAME_DEPTH_MM) inFront += areaOf(both);
      else if (hi <= SAME_DEPTH_MM) behind += areaOf(both);
      else {
        inFront += ringArea(clip(both, da, db, dc));
        behind += ringArea(clip(both, -da, -db, -dc));
      }
    }
  }
  if (inFront < least && behind < least) return level >= least && liesUnder(q, p) ? "tie" : "no";
  if (inFront >= visible && behind >= visible) return "crosses";
  return inFront >= behind ? "yes" : "no";
}

const ringArea = (ring: Ring) => (ring.length < 3 ? 0 : areaOf(ring));

/** The overlap of two convex rings, both counter-clockwise. */
function overlapOf(x: Ring, y: Ring): Ring {
  let out = x;
  let s = y[y.length - 1] as Pt;
  for (const e of y) {
    const du = e.u - s.u;
    const dv = e.v - s.v;
    out = clip(out, -dv, du, dv * s.u - du * s.v);
    if (out.length < 3) return out;
    s = e;
  }
  return out;
}

/** In one plane, which goes under: the larger, then the lower owner id, then the one that came first. */
function liesUnder(p: Flat, q: Flat): boolean {
  if (Math.abs(p.area - q.area) > 1) return p.area > q.area;
  if (p.face.owner !== q.face.owner) return p.face.owner < q.face.owner;
  return p.rank < q.rank;
}

/** `p` cut where it passes through `plane`: what is behind it, then what is in front. Null when either would be too small to see. */
function cutAt(p: Flat, plane: Plane, gap: number, nextRank: () => number): [Flat, Flat] | null {
  const [gu, gv, gc] = [p.a - plane.a, p.b - plane.b, p.c - plane.c];
  const len = Math.hypot(gu, gv);
  if (!(len > 1e-12)) return null;
  const [nu, nv, nc] = [gu / len, gv / len, gc / len];
  const back = p.rings.map((r) => clip(r, -nu, -nv, -nc)).filter((r) => ringArea(r) > 1e-3);
  const front = p.rings.map((r) => clip(r, nu, nv, nc)).filter((r) => ringArea(r) > 1e-3);
  const sum = (rings: readonly Ring[]) => rings.reduce((s, r) => s + areaOf(r), 0);
  if (sum(back) < 4 * gap * gap || sum(front) < 4 * gap * gap) return null;
  // The part in front paints over the part behind, so that one may run under it.
  const backInk = p.inked.map((r) => clip(r, -nu, -nv, -nc + gap)).filter((r) => ringArea(r) > 1e-3);
  const frontInk = p.inked.map((r) => clip(r, nu, nv, nc)).filter((r) => ringArea(r) > 1e-3);
  return [flatOf(p.face, nextRank(), back, p, backInk), flatOf(p.face, nextRank(), front, p, frontInk)];
}

/** A flat being placed: everything in `todo` that must go under it is painted first. */
interface Step {
  readonly flat: Flat;
  readonly todo: Flat[];
  next: number;
  /** It was reached only because it shares a plane with the step below, which can wait or not. */
  readonly byTie: boolean;
}

/**
 * Faces in the order to fill them, farthest first, for a drawing at
 * 1:`scale`. Give it `facesInSight`: it has less to compare.
 */
export function paintOrder(faces: readonly Face[], scale: number, limits: PaintLimits = PAINT_LIMITS): PaintOrder {
  const gap = Math.max(0.5, SEEN_MM * scale);
  const flats = flatsOf(faces).sort(fartherFirst);
  flats.forEach((f, i) => (f.rank = i));
  const unpainted = new Unpainted(flats);
  const order: Flat[] = [];
  const allowed = ([fixed, perFace]: readonly [number, number]) => fixed + perFace * flats.length;
  const mostComparisons = allowed(limits.comparisons);
  const mostCuts = allowed(limits.cuts);
  let comparisons = 0;
  let cuts = 0;
  let limited = false;
  const charge = (count: number) => {
    comparisons += count;
    if (comparisons + unpainted.read > mostComparisons) limited = true;
    return !limited;
  };
  let rank = flats.length;
  const steps: Step[] = [];
  /** What is left to start on, farthest last. */
  const waiting = flats.slice().reverse();

  const start = (flat: Flat, byTie: boolean) => {
    flat.state = "open";
    steps.push({ flat, todo: unpainted.under(flat), next: 0, byTie });
  };
  /** Give up the steps above `depth`; their flats wait to be reached again. */
  const backTo = (depth: number) => {
    while (steps.length > depth) (steps.pop() as Step).flat.state = "waiting";
  };
  const addNext = (pieces: readonly Flat[]) => {
    const step = steps[steps.length - 1];
    if (step) step.todo.splice(step.next, 0, ...pieces);
  };
  /** Cut `flat` by `plane`, if that is allowed and does anything. The caller has already left its step. */
  const pieceOut = (flat: Flat, plane: Plane, leave: () => void): boolean => {
    if (!charge(1)) return false;
    const pieces = cutAt(flat, plane, gap, () => rank++);
    if (!pieces) return false;
    if (cuts >= mostCuts) {
      limited = true;
      return false;
    }
    cuts++;
    leave();
    flat.state = "done";
    flat.pieces = pieces;
    unpainted.replace(flat, pieces);
    waiting.push(pieces[1], pieces[0]);
    addNext(pieces);
    return true;
  };

  while (!limited) {
    const step = steps[steps.length - 1];
    if (!step) {
      const flat = waiting.pop();
      if (!flat) break;
      if (flat.state === "waiting") start(flat, false);
      continue;
    }
    const p = step.flat;
    const q = step.todo[step.next++];
    if (!q) {
      steps.pop();
      p.state = "done";
      unpainted.replace(p, []);
      order.push(p);
      continue;
    }
    if (q.state === "done") {
      if (q.pieces) addNext(q.pieces);
      continue;
    }
    if (!charge(1)) break;
    const under = mustGoUnder(p, q, gap, charge);
    if (under === "no") continue;
    const at = q.state === "open" ? steps.findIndex((s) => s.flat === q) : -1;
    if (under === "crosses") {
      if (pieceOut(p, q, () => backTo(steps.length - 1)) || limited) continue;
      if (pieceOut(q, p, () => at >= 0 && backTo(at)) || limited) continue;
    }
    if (at < 0) {
      start(q, under === "tie");
      continue;
    }
    // A ring: q waits, through the steps above it, for p. Same-plane faces have no true order, so give one of those up first.
    if (under === "tie") continue;
    let tie = steps.length - 1;
    while (tie > at && !(steps[tie] as Step).byTie) tie--;
    if (tie > at) {
      backTo(tie);
      continue;
    }
    // Otherwise cut one of the ring where it passes through the plane of another.
    const ring = steps.slice(at).map((s) => s.flat);
    cutting: for (let i = ring.length - 1; i >= 0; i--) {
      for (const other of ring) {
        if (other === ring[i]) continue;
        if (pieceOut(ring[i] as Flat, other, () => backTo(at + i)) || limited) break cutting;
      }
    }
  }
  if (limited) {
    const rest = new Set<Flat>();
    for (const f of [...steps.map((s) => s.flat), ...waiting]) if (f.state !== "done") rest.add(f);
    order.push(...[...rest].sort(fartherFirst));
  }
  return { painted: order.flatMap((f) => outlinesOf(f.inked).map((outline) => ({ face: f.face, outline }))), limited };
}

const xy = (ring: Ring): Vec2[] => ring.map((q) => ({ x: q.u, y: q.v }));

/** Rings that meet edge to edge as the fewest outlines: shared edges go, and holes are bridged into the outline round them. */
function outlinesOf(rings: readonly Ring[]): Vec2[][] {
  const apiece = () => rings.map(xy);
  if (rings.length === 1) return apiece();
  const sides = new Map<string, { readonly to: string; readonly at: Pt }>();
  for (const ring of rings) {
    const keys = ring.map(cornerKey);
    ring.forEach((at, i) => {
      const from = keys[i] as string;
      const to = keys[(i + 1) % keys.length] as string;
      if (from !== to && !sides.delete(`${to}|${from}`)) sides.set(`${from}|${to}`, { to, at });
    });
  }
  const next = new Map<string, { readonly to: string; readonly at: Pt }>();
  for (const [key, side] of sides) {
    const from = key.slice(0, key.indexOf("|"));
    // Two outlines touch at this corner, so which way to go is unclear.
    if (next.has(from)) return apiece();
    next.set(from, side);
  }
  const loops: Pt[][] = [];
  while (next.size > 0) {
    const first = next.keys().next().value as string;
    const loop: Pt[] = [];
    let corner = first;
    do {
      const side = next.get(corner);
      if (!side) return apiece();
      next.delete(corner);
      loop.push(side.at);
      corner = side.to;
    } while (corner !== first);
    loops.push(loop);
  }
  const outer = loops.filter((l) => areaOf(l) > 0).map(xy);
  const holes = loops.filter((l) => areaOf(l) < 0).map(xy);
  if (holes.length === 0) return outer;
  const merged = outer.map((o) => mergeHolesIntoRing(o, holes.filter((h) => outer.length === 1 || pointInPolygon(h[0] as Vec2, o))));
  return merged.every((r) => r.length >= 3) ? merged : apiece();
}
