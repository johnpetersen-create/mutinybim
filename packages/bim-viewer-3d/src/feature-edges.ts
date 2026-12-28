import * as THREE from "three";

/** Ends this close along a line are one (m). */
const SAME_END_M = 0.002;
/** Faces turned from each other by more than this touch, and neither shows (the cosine between their normals). */
const OPPOSITE = -0.98;
/** Directions are matched to a hundredth. */
const DIRECTION_STEPS = 100;
/** Places are matched to 5 mm. */
const PLACE_STEPS = 200;

/** Numbers a line keeps: the point on it nearest the origin, and its direction. */
const LINE = 6;
/** Numbers a piece of edge keeps: where it starts and ends along its line, and its triangle's normal. */
const PIECE = 5;

/**
 * Every edge of a shape's triangles, by the endless line it lies on. All of it
 * is in flat arrays of the largest size it can need: a building has millions
 * of edges, and an object for each took most of a redraw.
 */
class EdgeLines {
  /** Lines in the order the triangles meet them. */
  count = 0;
  readonly lines: Float64Array;
  readonly pieces: Float64Array;
  /** The first piece on each line and the next one after each piece, as places in `pieces` counted from 1. */
  readonly first: Int32Array;
  readonly next: Int32Array;
  /** Whose each piece is, when the shape has several owners. */
  readonly owners: Int32Array | null;
  private readonly last: Int32Array;
  /** Each line's direction and place, rounded: edges with the same six are on one line. */
  private readonly keys: Int32Array;
  /** Lines by hash, counted from 1. */
  private readonly table: Int32Array;
  private used = 0;

  constructor(edges: number, owned: boolean) {
    this.owners = owned ? new Int32Array(edges) : null;
    this.lines = new Float64Array(edges * LINE);
    this.pieces = new Float64Array(edges * PIECE);
    this.first = new Int32Array(edges);
    this.last = new Int32Array(edges);
    this.next = new Int32Array(edges);
    this.keys = new Int32Array(edges * LINE);
    this.table = new Int32Array(2 ** Math.ceil(Math.log2(edges * 2 + 1)));
  }

  /** Put a triangle's edge from `a` to `b` on its line. */
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, nx: number, ny: number, nz: number, owner: number): void {
    let dx = bx - ax;
    let dy = by - ay;
    let dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return;
    dx /= len;
    dy /= len;
    dz /= len;
    // One sign per direction, so an edge walked either way is on the same line.
    if (dx < -1e-4 || (Math.abs(dx) <= 1e-4 && (dy < -1e-4 || (Math.abs(dy) <= 1e-4 && dz < 0)))) {
      dx = -dx;
      dy = -dy;
      dz = -dz;
    }
    const ta = ax * dx + ay * dy + az * dz;
    const tb = bx * dx + by * dy + bz * dz;
    const line = this.lineAt(ax - dx * ta, ay - dy * ta, az - dz * ta, dx, dy, dz);
    const at = this.used * PIECE;
    this.pieces[at] = Math.min(ta, tb);
    this.pieces[at + 1] = Math.max(ta, tb);
    this.pieces[at + 2] = nx;
    this.pieces[at + 3] = ny;
    this.pieces[at + 4] = nz;
    if (this.owners) this.owners[this.used] = owner;
    this.used++;
    const before = this.last[line] ?? 0;
    if (before === 0) this.first[line] = this.used;
    else this.next[before - 1] = this.used;
    this.last[line] = this.used;
  }

  private lineAt(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
    const { keys, table } = this;
    const kx = Math.round(dx * DIRECTION_STEPS) | 0, ky = Math.round(dy * DIRECTION_STEPS) | 0, kz = Math.round(dz * DIRECTION_STEPS) | 0;
    const px = Math.round(ox * PLACE_STEPS) | 0, py = Math.round(oy * PLACE_STEPS) | 0, pz = Math.round(oz * PLACE_STEPS) | 0;
    let hash = Math.imul(kx, 73856093) ^ Math.imul(ky, 19349663) ^ Math.imul(kz, 83492791);
    hash = Math.imul(hash ^ px, 0x9e3779b1);
    hash = Math.imul(hash ^ (hash >>> 15) ^ py, 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 15) ^ pz, 0xc2b2ae35);
    const mask = table.length - 1;
    let slot = (hash ^ (hash >>> 16)) & mask;
    for (let found = table[slot] ?? 0; found !== 0; found = table[slot] ?? 0) {
      const k = (found - 1) * LINE;
      if (keys[k] === kx && keys[k + 1] === ky && keys[k + 2] === kz && keys[k + 3] === px && keys[k + 4] === py && keys[k + 5] === pz) return found - 1;
      slot = (slot + 1) & mask;
    }
    const line = this.count++;
    table[slot] = this.count;
    const at = line * LINE;
    keys[at] = kx; keys[at + 1] = ky; keys[at + 2] = kz;
    keys[at + 3] = px; keys[at + 4] = py; keys[at + 5] = pz;
    const { lines } = this;
    lines[at] = ox; lines[at + 1] = oy; lines[at + 2] = oz;
    lines[at + 3] = dx; lines[at + 4] = dy; lines[at + 5] = dz;
    return line;
  }
}

/** The stretches of a line where faces meet at an angle or one ends, as start and end along it. */
function stretches({ first, next, pieces }: EdgeLines, line: number, cosThreshold: number, show: (from: number, to: number) => void): void {
  const head = first[line] ?? 0;
  const second = next[head - 1] ?? 0;
  // Nearly every line is one edge between two triangles.
  if (second !== 0 && next[second - 1] === 0) {
    const a = (head - 1) * PIECE, b = (second - 1) * PIECE;
    const a0 = pieces[a] ?? 0, a1 = pieces[a + 1] ?? 0, b0 = pieces[b] ?? 0, b1 = pieces[b + 1] ?? 0;
    if (Math.abs(a0 - b0) <= SAME_END_M && Math.abs(a1 - b1) <= SAME_END_M && a1 - a0 > 2 * SAME_END_M && b1 - b0 > 2 * SAME_END_M) {
      const dot = (pieces[a + 2] ?? 0) * (pieces[b + 2] ?? 0) + (pieces[a + 3] ?? 0) * (pieces[b + 3] ?? 0) + (pieces[a + 4] ?? 0) * (pieces[b + 4] ?? 0);
      if (dot >= OPPOSITE && dot <= cosThreshold) show(Math.min(a0, b0), Math.min(a1, b1));
      return;
    }
  }
  const all: (readonly [from: number, to: number, normal: readonly [number, number, number]])[] = [];
  for (let piece = head; piece !== 0; piece = next[piece - 1] ?? 0) {
    const p = (piece - 1) * PIECE;
    all.push([pieces[p] ?? 0, pieces[p + 1] ?? 0, [pieces[p + 2] ?? 0, pieces[p + 3] ?? 0, pieces[p + 4] ?? 0]]);
  }
  const breaks: number[] = [];
  for (const end of all.flatMap(([from, to]) => [from, to]).sort((u, v) => u - v)) {
    const last = breaks.at(-1);
    if (last === undefined || end - last > SAME_END_M) breaks.push(end);
  }
  for (let k = 0; k + 1 < breaks.length; k++) {
    const from = breaks[k] ?? 0, to = breaks[k + 1] ?? 0;
    const mid = (from + to) * 0.5;
    const normals: ((typeof all)[number][2] | null)[] = [];
    for (const [start, end, normal] of all) if (start <= mid && end >= mid) normals.push(normal);
    // Two that touch back to back, such as a lintel's end against the pier beside it, are inside the wall.
    normals.forEach((n, i) => {
      if (!n) return;
      const back = normals.findIndex((m, j) => j > i && m !== null && n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < OPPOSITE);
      if (back >= 0) normals[i] = normals[back] = null;
    });
    const open = normals.filter((n) => n !== null);
    if (open.length === 1 || open.some((n, i) => open.some((m, j) => j > i && n[0] * m[0] + n[1] * m[1] + n[2] * m[2] <= cosThreshold))) show(from, to);
  }
}

/**
 * Architectural feature-edge extractor: like `THREE.EdgesGeometry`, but also splits
 * collinear edges at T-junction breakpoints and cancels opposing coplanar faces where
 * abutting sub-prisms touch (such as full-height wall piers meeting shorter door lintels
 * or window sills). Eliminates unnatural vertical seam lines above/below openings while
 * preserving every real opening jamb, sill, head, and corner edge.
 */
export function cleanEdgesGeometry(geometry: THREE.BufferGeometry, thresholdDeg = 30): THREE.BufferGeometry {
  return edgesOf(geometry, thresholdDeg).geometry;
}

/** A line of the outline that more than one owner's faces meet at. */
export const SHARED_EDGE = -1;

/** The same outline for a shape of several owners (`triangleOwner`), and whose each line is. */
export function ownedEdgesGeometry(geometry: THREE.BufferGeometry, triangleOwner: ArrayLike<number>, thresholdDeg = 30): { readonly geometry: THREE.BufferGeometry; readonly owners: Int32Array } {
  const { geometry: lines, owners } = edgesOf(geometry, thresholdDeg, triangleOwner);
  return { geometry: lines, owners: Int32Array.from(owners) };
}

/** Whose faces meet along a stretch of a line. */
function ownerAlong({ first, next, pieces, owners }: EdgeLines, line: number, from: number, to: number): number {
  let owner: number | undefined;
  const mid = (from + to) / 2;
  for (let piece = first[line] ?? 0; piece !== 0; piece = next[piece - 1] ?? 0) {
    const p = (piece - 1) * PIECE;
    if ((pieces[p] ?? 0) > mid || (pieces[p + 1] ?? 0) < mid) continue;
    const own = owners?.[piece - 1] ?? 0;
    if (owner !== undefined && owner !== own) return SHARED_EDGE;
    owner = own;
  }
  return owner ?? SHARED_EDGE;
}

function edgesOf(geometry: THREE.BufferGeometry, thresholdDeg: number, owners?: ArrayLike<number>): { readonly geometry: THREE.BufferGeometry; readonly owners: readonly number[] } {
  const pos = geometry.getAttribute("position");
  if (!pos) return { geometry: new THREE.BufferGeometry(), owners: [] };
  const idx = geometry.getIndex();
  const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
  const edges = new EdgeLines(triCount * 3, owners !== undefined);
  for (let t = 0; t < triCount; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3;
    const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len < 1e-10) continue;
    nx /= len;
    ny /= len;
    nz /= len;
    const owner = owners?.[t] ?? 0;
    edges.add(ax, ay, az, bx, by, bz, nx, ny, nz, owner);
    edges.add(bx, by, bz, cx, cy, cz, nx, ny, nz, owner);
    edges.add(cx, cy, cz, ax, ay, az, nx, ny, nz, owner);
  }
  const out: number[] = [], whose: number[] = [];
  const cosThreshold = Math.cos((thresholdDeg * Math.PI) / 180);
  for (let line = 0; line < edges.count; line++) {
    stretches(edges, line, cosThreshold, (from, to) => {
      const at = line * LINE, { lines } = edges;
      const ox = lines[at] ?? 0, oy = lines[at + 1] ?? 0, oz = lines[at + 2] ?? 0;
      const dx = lines[at + 3] ?? 0, dy = lines[at + 4] ?? 0, dz = lines[at + 5] ?? 0;
      out.push(ox + dx * from, oy + dy * from, oz + dz * from, ox + dx * to, oy + dy * to, oz + dz * to);
      if (owners) whose.push(ownerAlong(edges, line, from, to));
    });
  }
  return { geometry: new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(out, 3)), owners: whose };
}
