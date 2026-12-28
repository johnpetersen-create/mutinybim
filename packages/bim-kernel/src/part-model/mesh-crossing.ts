import type { MeshFileMesh } from "./mesh-file";

/** Faces closer than this only touch, mm: the noise of a file's own numbers, not one face through another. */
const TOUCH_MM = 0.01;
/**
 * The most steps one mesh may take: a step is a triangle tried against a cell of the grid, or two triangles tried
 * against each other. Meshes a mesh file holds take far fewer; past this the mesh is "unchecked".
 */
export const MESH_CROSSING_STEPS = 15_000_000;

/** Steps left to share between several meshes (an import's), counted down by `meshCrossesItself`. */
export interface MeshCrossingBudget {
  left: number;
}

/**
 * Whether a closed mesh's faces pass through each other, or lie on each other. Closed and wound one way round
 * (`checkMesh`) says every edge has two faces; it doesn't say the surface keeps clear of itself, and one that doesn't
 * bounds no one solid. "unchecked": too fine a mesh to look through (`MESH_CROSSING_STEPS`); "no budget": `budget`
 * ran out before the look was done.
 *
 * Each face goes into the cells of a grid it passes through, and only faces sharing a cell are tried together.
 */
export function meshCrossesItself(mesh: MeshFileMesh, budget?: MeshCrossingBudget): boolean | "unchecked" | "no budget" {
  const t = Triangles.of(mesh);
  const n = t.count;
  let steps = 0;
  const step = (k: number): "unchecked" | "no budget" | null => {
    steps += k;
    if (budget) budget.left -= k;
    return steps > MESH_CROSSING_STEPS ? "unchecked" : budget && budget.left < 0 ? "no budget" : null;
  };
  const grid = Grid.over(t);
  const cellsOf: number[][] = [];
  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const cells: number[] = [];
    cellsOf.push(cells);
    // A sliver thinner than a touch meets nothing (`meet`): it goes in no cell.
    if (!t.flat[i]) continue;
    const tries = grid.cellsUnder(t, i, (key) => {
      cells.push(key);
      const m = members.get(key);
      if (m) m.push(i);
      else members.set(key, [i]);
    });
    const stop = step(tries);
    if (stop) return stop;
  }
  // Each pair once: the faces after `i` in its cells, marked as tried against `i`.
  const tried = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    for (const key of cellsOf[i] ?? []) {
      for (const j of members.get(key) ?? []) {
        if (j <= i || tried[j] === i) continue;
        tried[j] = i;
        const stop = step(1);
        if (stop) return stop;
        if (t.boxesApart(i, j)) continue;
        if (t.meet(i, j)) return true;
      }
    }
  }
  return false;
}

/** A mesh's triangles as numbers: corners, the box round each, and the plane each lies in. */
class Triangles {
  /** Nine numbers a triangle: its corners, x y z. */
  readonly c: Float64Array;
  /** Six a triangle: least x y z, then greatest. */
  readonly box: Float64Array;
  /** Four a triangle: its plane's unit normal, and that normal dotted with its first corner. */
  readonly plane: Float64Array;
  /** Whether a triangle has a plane: false for a sliver thinner than a touch (corners in one line), whose direction is only noise. */
  readonly flat: Uint8Array;

  private constructor(readonly count: number) {
    this.c = new Float64Array(count * 9);
    this.box = new Float64Array(count * 6);
    this.plane = new Float64Array(count * 4);
    this.flat = new Uint8Array(count);
  }

  static of(mesh: MeshFileMesh): Triangles {
    const { positions, indices } = mesh;
    const t = new Triangles(Math.floor(indices.length / 3));
    for (let i = 0; i < t.count; i++) {
      for (let k = 0; k < 3; k++) {
        const v = indices[i * 3 + k] ?? 0;
        for (let a = 0; a < 3; a++) t.c[i * 9 + k * 3 + a] = positions[v * 3 + a] ?? 0;
      }
      const c = t.c, o = i * 9;
      for (let a = 0; a < 3; a++) {
        t.box[i * 6 + a] = Math.min(c[o + a] as number, c[o + 3 + a] as number, c[o + 6 + a] as number);
        t.box[i * 6 + 3 + a] = Math.max(c[o + a] as number, c[o + 3 + a] as number, c[o + 6 + a] as number);
      }
      const [ux, uy, uz] = [(c[o + 3] as number) - (c[o] as number), (c[o + 4] as number) - (c[o + 1] as number), (c[o + 5] as number) - (c[o + 2] as number)];
      const [vx, vy, vz] = [(c[o + 6] as number) - (c[o] as number), (c[o + 7] as number) - (c[o + 1] as number), (c[o + 8] as number) - (c[o + 2] as number)];
      const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const l = Math.hypot(nx, ny, nz);
      const longest = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(vx - ux, vy - uy, vz - uz));
      if (!(l > longest * TOUCH_MM)) continue;
      t.flat[i] = 1;
      t.plane.set([nx / l, ny / l, nz / l, (nx * (c[o] as number) + ny * (c[o + 1] as number) + nz * (c[o + 2] as number)) / l], i * 4);
    }
    return t;
  }

  /** Corner `k` (0 to 2, counting round) of triangle `i`, coordinate `a`. */
  at(i: number, k: number, a: number): number {
    return this.c[i * 9 + (k % 3) * 3 + a] as number;
  }

  /** How far corner `k` of triangle `i` is from the plane of triangle `j`. */
  off(i: number, k: number, j: number): number {
    const p = this.plane, q = j * 4;
    return this.at(i, k, 0) * (p[q] as number) + this.at(i, k, 1) * (p[q + 1] as number) + this.at(i, k, 2) * (p[q + 2] as number) - (p[q + 3] as number);
  }

  boxesApart(i: number, j: number): boolean {
    const b = this.box;
    for (let a = 0; a < 3; a++) if ((b[j * 6 + a] as number) > (b[i * 6 + 3 + a] as number) || (b[i * 6 + a] as number) > (b[j * 6 + 3 + a] as number)) return true;
    return false;
  }

  /** Whether two triangles meet in more than a shared corner, a shared edge or a touch. */
  meet(a: number, b: number): boolean {
    if (!this.flat[a] || !this.flat[b]) return false;
    const fromB = this.offs(a, b, this.fromB), fromA = this.offs(b, a, this.fromA);
    const flatB = Math.abs(fromB[0] as number) <= TOUCH_MM && Math.abs(fromB[1] as number) <= TOUCH_MM && Math.abs(fromB[2] as number) <= TOUCH_MM;
    if (flatB && Math.abs(fromA[0] as number) <= TOUCH_MM && Math.abs(fromA[1] as number) <= TOUCH_MM && Math.abs(fromA[2] as number) <= TOUCH_MM) return this.overlap(a, b);
    // Two planes meet in one line: the faces pass through each other where both reach along it, and one goes through to the far side.
    if (!crosses(fromB) && !crosses(fromA)) return false;
    const p = this.plane;
    const ax = p[a * 4] as number, ay = p[a * 4 + 1] as number, az = p[a * 4 + 2] as number;
    const bx = p[b * 4] as number, by = p[b * 4 + 1] as number, bz = p[b * 4 + 2] as number;
    const line = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx] as const;
    const l = Math.hypot(...line);
    if (!(l > 0)) return false;
    const ra = this.along(a, fromB, line, l), rb = this.along(b, fromA, line, l);
    return ra !== null && rb !== null && Math.min(ra[1], rb[1]) - Math.max(ra[0], rb[0]) > TOUCH_MM;
  }

  /** How far each corner of triangle `i` is from the plane of triangle `j`, written into `into`. */
  private offs(i: number, j: number, into: Float64Array): Float64Array {
    for (let k = 0; k < 3; k++) into[k] = this.off(i, k, j);
    return into;
  }

  private readonly fromA = new Float64Array(3);
  private readonly fromB = new Float64Array(3);

  /** The stretch of a line a triangle covers in the other's plane, mm along it: its corners in that plane, and where its edges go through. */
  private along(i: number, off: Float64Array, line: readonly [number, number, number], l: number): readonly [number, number] | null {
    let lo = Infinity, hi = -Infinity;
    const hit = (x: number, y: number, z: number) => {
      const s = (x * line[0] + y * line[1] + z * line[2]) / l;
      lo = Math.min(lo, s);
      hi = Math.max(hi, s);
    };
    for (let k = 0; k < 3; k++) {
      const d = off[k] as number, e = off[(k + 1) % 3] as number;
      const [px, py, pz] = [this.at(i, k, 0), this.at(i, k, 1), this.at(i, k, 2)];
      if (Math.abs(d) <= TOUCH_MM) {
        hit(px, py, pz);
        continue;
      }
      if (Math.abs(e) <= TOUCH_MM || d > 0 === e > 0) continue;
      const s = d / (d - e);
      hit(px + (this.at(i, k + 1, 0) - px) * s, py + (this.at(i, k + 1, 1) - py) * s, pz + (this.at(i, k + 1, 2) - pz) * s);
    }
    return lo <= hi ? [lo, hi] : null;
  }

  /** Whether two triangles in one plane (`a`'s) cover the same ground: their shadows overlap across every edge of both. */
  private overlap(a: number, b: number): boolean {
    const p = this.plane;
    const nx = p[a * 4] as number, ny = p[a * 4 + 1] as number, nz = p[a * 4 + 2] as number;
    for (let side = 0; side < 2; side++) {
      const t = side === 0 ? a : b;
      for (let k = 0; k < 3; k++) {
        const px = this.at(t, k, 0), py = this.at(t, k, 1), pz = this.at(t, k, 2);
        const ex = this.at(t, k + 1, 0) - px, ey = this.at(t, k + 1, 1) - py, ez = this.at(t, k + 1, 2) - pz;
        const cx = ny * ez - nz * ey, cy = nz * ex - nx * ez, cz = nx * ey - ny * ex;
        const l = Math.hypot(cx, cy, cz);
        if (!(l > 0)) continue;
        const reach = this.reach(a, px, py, pz, cx, cy, cz, l), lo = this.lo;
        const other = this.reach(b, px, py, pz, cx, cy, cz, l);
        if (!(Math.min(reach, other) - Math.max(lo, this.lo) > TOUCH_MM)) return false;
      }
    }
    return true;
  }

  /** Least of the last `reach`. */
  private lo = 0;

  /** How far triangle `s` reaches across a line through `p`, along `c` of length `l`: the greatest, with the least in `lo`. */
  private reach(s: number, px: number, py: number, pz: number, cx: number, cy: number, cz: number, l: number): number {
    let lo = Infinity, hi = -Infinity;
    for (let m = 0; m < 3; m++) {
      const r = ((this.at(s, m, 0) - px) * cx + (this.at(s, m, 1) - py) * cy + (this.at(s, m, 2) - pz) * cz) / l;
      if (r < lo) lo = r;
      if (r > hi) hi = r;
    }
    this.lo = lo;
    return hi;
  }
}

/** Whether a triangle has corners on both sides of a plane; `off` is each corner from it. */
function crosses(off: Float64Array): boolean {
  const [a, b, c] = [off[0] as number, off[1] as number, off[2] as number];
  return (a > TOUCH_MM || b > TOUCH_MM || c > TOUCH_MM) && (a < -TOUCH_MM || b < -TOUCH_MM || c < -TOUCH_MM);
}

/** Cubes of one size over a mesh's box, about as many as it has triangles, and never more than `MAX_CELLS` a side. */
class Grid {
  private static readonly MAX_CELLS = 256;

  private constructor(private readonly min: readonly number[], private readonly size: number, private readonly cells: readonly number[]) {}

  static over(t: Triangles): Grid {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < t.count; i++) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a] as number, t.box[i * 6 + a] as number);
        max[a] = Math.max(max[a] as number, t.box[i * 6 + 3 + a] as number);
      }
    }
    const extent = [0, 1, 2].map((a) => Math.max(0, (max[a] as number) - (min[a] as number)));
    const longest = Math.max(...extent, TOUCH_MM);
    const side = Math.min(Grid.MAX_CELLS, Math.max(1, Math.ceil(2 * Math.cbrt(t.count))));
    const size = longest / side;
    return new Grid(min.map((m) => (Number.isFinite(m) ? m : 0)), size, extent.map((e) => Math.min(Grid.MAX_CELLS, Math.max(1, Math.ceil(e / size)))));
  }

  cell(v: number, a: number): number {
    return Math.min((this.cells[a] as number) - 1, Math.max(0, Math.floor((v - (this.min[a] as number)) / this.size)));
  }

  /** The first and last cell, each way, that a triangle's box (grown by a touch) reaches. */
  span(t: Triangles, i: number): readonly [readonly number[], readonly number[]] {
    return [[0, 1, 2].map((a) => this.cell((t.box[i * 6 + a] as number) - TOUCH_MM, a)), [0, 1, 2].map((a) => this.cell((t.box[i * 6 + 3 + a] as number) + TOUCH_MM, a))];
  }

  /**
   * Calls `visit` with each cell triangle `i` passes through, and says how many cells it tried. Row by row across the
   * triangle's shadow on the plane it faces most, then in each column only the cells its plane passes through.
   */
  cellsUnder(t: Triangles, i: number, visit: (key: number) => void): number {
    const p = t.plane;
    const n = [p[i * 4] as number, p[i * 4 + 1] as number, p[i * 4 + 2] as number];
    const d = [0, 1, 2].reduce((best, a) => (Math.abs(n[a] as number) > Math.abs(n[best] as number) ? a : best), 0);
    const [u, v] = d === 0 ? [1, 2] : d === 1 ? [0, 2] : [0, 1];
    const [lo, hi] = this.span(t, i);
    const nu = n[u] as number, nv = n[v] as number, nd = n[d] as number, plane = p[i * 4 + 3] as number;
    const size = this.size, min = this.min;
    let tries = 0;
    const cell = [0, 0, 0];
    for (let cu = lo[u] as number; cu <= (hi[u] as number); cu++) {
      const u0 = (min[u] as number) + cu * size - TOUCH_MM, u1 = (min[u] as number) + (cu + 1) * size + TOUCH_MM;
      // The triangle's shadow across this row: corners inside it, and where its edges cross the row's two sides.
      let vlo = Infinity, vhi = -Infinity;
      for (let k = 0; k < 3; k++) {
        const pu = t.at(i, k, u), pv = t.at(i, k, v), qu = t.at(i, k + 1, u), qv = t.at(i, k + 1, v);
        if (pu >= u0 && pu <= u1) {
          vlo = Math.min(vlo, pv);
          vhi = Math.max(vhi, pv);
        }
        for (const edge of [u0, u1]) {
          if ((pu < edge) === (qu < edge) || pu === qu) continue;
          const w = pv + ((qv - pv) * (edge - pu)) / (qu - pu);
          vlo = Math.min(vlo, w);
          vhi = Math.max(vhi, w);
        }
      }
      if (!(vlo <= vhi)) continue;
      const from = Math.max(lo[v] as number, this.cell(vlo - TOUCH_MM, v)), to = Math.min(hi[v] as number, this.cell(vhi + TOUCH_MM, v));
      for (let cv = from; cv <= to; cv++) {
        const v0 = (min[v] as number) + cv * size - TOUCH_MM, v1 = (min[v] as number) + (cv + 1) * size + TOUCH_MM;
        // Where the plane is over this column: highest and lowest at its corners.
        const at = (uu: number, vv: number) => (plane - nu * uu - nv * vv) / nd;
        const ds = [at(u0, v0), at(u0, v1), at(u1, v0), at(u1, v1)];
        const grow = TOUCH_MM / Math.abs(nd);
        const dFrom = Math.max(lo[d] as number, this.cell(Math.min(...ds) - grow, d)), dTo = Math.min(hi[d] as number, this.cell(Math.max(...ds) + grow, d));
        for (let cd = dFrom; cd <= dTo; cd++) {
          tries++;
          cell[u] = cu;
          cell[v] = cv;
          cell[d] = cd;
          if (this.cellMeets(t, i, cell[0] as number, cell[1] as number, cell[2] as number)) visit(this.key(cell[0] as number, cell[1] as number, cell[2] as number));
        }
      }
    }
    return tries;
  }

  key(x: number, y: number, z: number): number {
    return (x * (this.cells[1] as number) + y) * (this.cells[2] as number) + z;
  }

  /** Whether triangle `i` passes through a cell grown by a touch: no axis of the thirteen that part a box from a triangle parts them. */
  cellMeets(t: Triangles, i: number, x: number, y: number, z: number): boolean {
    const h = this.size / 2 + TOUCH_MM;
    const c = t.c, o = i * 9;
    const cx = (this.min[0] as number) + (x + 0.5) * this.size, cy = (this.min[1] as number) + (y + 0.5) * this.size, cz = (this.min[2] as number) + (z + 0.5) * this.size;
    const v0x = (c[o] as number) - cx, v0y = (c[o + 1] as number) - cy, v0z = (c[o + 2] as number) - cz;
    const v1x = (c[o + 3] as number) - cx, v1y = (c[o + 4] as number) - cy, v1z = (c[o + 5] as number) - cz;
    const v2x = (c[o + 6] as number) - cx, v2y = (c[o + 7] as number) - cy, v2z = (c[o + 8] as number) - cz;
    // The box's own three faces are its span, already met; then the triangle's plane, then each edge across each box edge.
    const p = t.plane;
    if (parts(h, p[i * 4] as number, p[i * 4 + 1] as number, p[i * 4 + 2] as number, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z)) return false;
    const edges = [v1x - v0x, v1y - v0y, v1z - v0z, v2x - v1x, v2y - v1y, v2z - v1z, v0x - v2x, v0y - v2y, v0z - v2z];
    for (let k = 0; k < 9; k += 3) {
      const ex = edges[k] as number, ey = edges[k + 1] as number, ez = edges[k + 2] as number;
      if (parts(h, 0, -ez, ey, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z)) return false;
      if (parts(h, ez, 0, -ex, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z)) return false;
      if (parts(h, -ey, ex, 0, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z)) return false;
    }
    return true;
  }
}

/** Whether an axis parts a cube of half-side `h` at the origin from a triangle (corners `v`): their shadows on it keep apart. */
function parts(h: number, ax: number, ay: number, az: number, v0x: number, v0y: number, v0z: number, v1x: number, v1y: number, v1z: number, v2x: number, v2y: number, v2z: number): boolean {
  const r = h * (Math.abs(ax) + Math.abs(ay) + Math.abs(az));
  const s0 = v0x * ax + v0y * ay + v0z * az, s1 = v1x * ax + v1y * ay + v1z * az, s2 = v2x * ax + v2y * ay + v2z * az;
  return Math.min(s0, s1, s2) > r || Math.max(s0, s1, s2) < -r;
}
