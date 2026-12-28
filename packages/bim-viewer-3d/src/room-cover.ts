// SPDX-License-Identifier: Apache-2.0
/**
 * How much of a room's light reaches each bit of its floor: less under a table,
 * at the foot of a wall and between shelves. Worked out once for a room from
 * the shapes that stand in it, a little at a time, since a hall has many cells.
 */
import { CELL_M as SQUARE_M, cellKey } from "./collider-index";
import type { Solid } from "./native-geometry";

const MOST_SQUARES = 256;
/** A cell of the plan is this wide, metres. */
export const CELL_M = 0.125;
const SLIM_M = 0.2;
/** Looked at between two looks at the clock, under a millisecond. */
const TRIANGLES_AT_ONCE = 2048;
/** What hangs higher than this shades the whole room alike, so it isn't counted. */
export const HEAD_M = 2;
/** What is lower than this lies on the floor: a rug, a sill. */
const FLAT_M = 0.04;
/** From about this height on, a body gives back a good part of the light, as a wall does. */
const WALL_M = 1.8;
const WALL_GIVES = 0.5;
/** Under and behind lower things it is dark itself. */
const LOW_GIVES = 0.12;
/** Nothing over a cell: only this much of what stands beside it is darker for it, metres up from the floor. */
export const FOOT_M = 0.45;

/** Ways light comes to a floor, each bringing as much: around, and how many metres it rises for each across. */
const AROUND = 12;
const RISES = [2.24, 1, 0.447];
/** Cells away from the one that is asked about. */
const STEPS = [1, 2, 3, 4, 6, 8, 11, 14, 18, 24];
/** The farthest a way is followed, in cells. */
export const LOOK_CELLS = 24;
interface Step { readonly dx: number; readonly dz: number; readonly y: number }
const WAYS: readonly (readonly Step[])[] = Array.from({ length: AROUND }, (_, i) => ((i + 0.5) / AROUND) * 2 * Math.PI).flatMap((turn) => RISES.map((rise) =>
  STEPS.map((step) => ({ dx: Math.round(Math.cos(turn) * step), dz: Math.round(Math.sin(turn) * step), y: step * CELL_M * rise })).filter(({ y }) => y < HEAD_M)));

/** Cells of the plan, counted from the scene's origin. */
export interface CellRect {
  readonly x: number;
  readonly z: number;
  readonly w: number;
  readonly h: number;
}

/** Scene metres. */
export interface PlanBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** Holds the solid whichever way it is turned. A mesh isn't always drawn about its middle. */
export function planBox({ shape, center: [x, , z], size }: Solid): PlanBox {
  const half = Math.hypot(size[0], size[2]) / (shape === "mesh" ? 1 : 2);
  return { minX: x - half, maxX: x + half, minZ: z - half, maxZ: z + half };
}

export const apart = (a: PlanBox, b: PlanBox): boolean => a.maxX <= b.minX || a.minX >= b.maxX || a.maxZ <= b.minZ || a.minZ >= b.maxZ;

/** From its lowest to its highest, scene metres. */
function heightsOf({ shape, vertical, center, size }: Solid): readonly [number, number] {
  const half = shape === "mesh" ? size[1] : shape === "cylinder" && vertical ? size[0] / 2 : Math.max(size[1], size[0] * (shape === "box" ? 0 : 1)) / 2;
  return [center[1] - half, center[1] + half];
}

/** Whether it can stand in the light of a floor at this height. What is slim and hangs free, such as a pipe or a rail, takes next to none. */
export function standsOver(solid: Solid, floorY: number): boolean {
  const [low, high] = heightsOf(solid);
  return high > floorY + FLAT_M && low < floorY + HEAD_M && (low < floorY + FOOT_M || Math.min(solid.shape === "cylinder" && solid.vertical ? solid.size[1] : solid.size[0], solid.size[2]) > SLIM_M);
}

/** The squares a solid is listed in. Null: it is over too many, and is asked every time. */
function squaresOf(solid: Solid): readonly (number | null)[] {
  const { minX, maxX, minZ, maxZ } = planBox(solid), keys: number[] = [];
  const x0 = Math.floor(minX / SQUARE_M), x1 = Math.floor(maxX / SQUARE_M), z0 = Math.floor(minZ / SQUARE_M), z1 = Math.floor(maxZ / SQUARE_M);
  if (!((x1 - x0 + 1) * (z1 - z0 + 1) <= MOST_SQUARES)) return [null];
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) keys.push(cellKey(x, z));
  return keys;
}

/** Solids by where they are on plan, to ask what stands in a room without going through them all. */
export class StandingSolids {
  private readonly squares = new Map<number, Set<Solid>>();
  private readonly broad = new Set<Solid>();

  add(solid: Solid): void {
    for (const key of squaresOf(solid)) {
      if (key === null) this.broad.add(solid);
      else {
        let square = this.squares.get(key);
        if (!square) this.squares.set(key, square = new Set());
        square.add(solid);
      }
    }
  }

  delete(solid: Solid): void {
    for (const key of squaresOf(solid)) {
      const square = key === null ? this.broad : this.squares.get(key);
      square?.delete(solid);
      if (key !== null && square?.size === 0) this.squares.delete(key);
    }
  }

  /** What can stand in the light of a floor at `floorY` in these bounds, each once. */
  within(bounds: PlanBox, floorY: number): Solid[] {
    const found = new Set<Solid>();
    const look = (solid: Solid) => { if (standsOver(solid, floorY) && !apart(planBox(solid), bounds)) found.add(solid); };
    this.broad.forEach(look);
    for (let x = Math.floor(bounds.minX / SQUARE_M); x <= Math.floor(bounds.maxX / SQUARE_M); x++) {
      for (let z = Math.floor(bounds.minZ / SQUARE_M); z <= Math.floor(bounds.maxZ / SQUARE_M); z++) this.squares.get(cellKey(x, z))?.forEach(look);
    }
    return [...found];
  }
}

/** The lowest and the highest of what stands in each cell, metres over the floor. Nothing there: low is over high. */
class Standing {
  readonly low: Float32Array;
  readonly high: Float32Array;
  private readonly bounds: PlanBox;

  constructor(private readonly rect: CellRect, private readonly floorY: number) {
    this.low = new Float32Array(rect.w * rect.h).fill(Infinity);
    this.high = new Float32Array(rect.w * rect.h).fill(-Infinity);
    this.bounds = { minX: rect.x * CELL_M, maxX: (rect.x + rect.w) * CELL_M, minZ: rect.z * CELL_M, maxZ: (rect.z + rect.h) * CELL_M };
  }

  /** Something fills a cell from `low` to `high`, scene metres. */
  private mark(cx: number, cz: number, low: number, high: number): void {
    const { rect, floorY } = this, from = low - floorY, to = high - floorY;
    if (cx < 0 || cz < 0 || cx >= rect.w || cz >= rect.h || to <= FLAT_M || from >= HEAD_M) return;
    const at = cz * rect.w + cx;
    if (from < (this.low[at] as number)) this.low[at] = Math.max(0, from);
    if (to > (this.high[at] as number)) this.high[at] = to;
  }

  *add(solid: Solid): Generator<void, void> {
    if (solid.shape === "mesh") {
      if (solid.mesh) yield* this.addMesh(solid, solid.mesh);
      return;
    }
    const { rect } = this, { center: [x, , z], size, yaw, pitch, vertical } = solid;
    const cos = Math.cos(yaw), sin = Math.sin(yaw), upright = solid.shape === "cylinder" && vertical;
    // One thinner than a cell still fills the one it stands in.
    const halfX = Math.max((upright ? size[2] : size[0]) / 2, CELL_M / 2), halfZ = Math.max(size[2] / 2, CELL_M / 2);
    const rise = upright ? 0 : Math.tan(pitch ?? 0), half = (upright ? size[0] : size[1]) / 2;
    const box = planBox(solid);
    const x0 = Math.max(0, Math.floor(box.minX / CELL_M) - rect.x), x1 = Math.min(rect.w - 1, Math.floor(box.maxX / CELL_M) - rect.x);
    const z0 = Math.max(0, Math.floor(box.minZ / CELL_M) - rect.z), z1 = Math.min(rect.h - 1, Math.floor(box.maxZ / CELL_M) - rect.z);
    for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
      const dx = (rect.x + cx + 0.5) * CELL_M - x, dz = (rect.z + cz + 0.5) * CELL_M - z;
      // Turned back by the yaw about the scene's up axis.
      const along = dx * cos - dz * sin, across = dx * sin + dz * cos;
      if (Math.abs(along) > halfX || Math.abs(across) > halfZ) continue;
      const y = solid.center[1] + along * rise;
      this.mark(cx, cz, y - half, y + half);
    }
  }

  private *addMesh({ center: [x, y, z], yaw }: Solid, { positions, indices }: NonNullable<Solid["mesh"]>): Generator<void, void> {
    const cos = Math.cos(yaw), sin = Math.sin(yaw), { bounds, floorY } = this;
    const px = [0, 0, 0], py = [0, 0, 0], pz = [0, 0, 0];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      if (i > 0 && i % (3 * TRIANGLES_AT_ONCE) === 0) yield;
      for (let k = 0; k < 3; k++) {
        const at = (indices[i + k] as number) * 3, lx = positions[at] as number, lz = positions[at + 2] as number;
        px[k] = x + lx * cos + lz * sin;
        py[k] = y + (positions[at + 1] as number);
        pz[k] = z - lx * sin + lz * cos;
      }
      if (Math.max(...py) <= floorY + FLAT_M || Math.min(...py) >= floorY + HEAD_M) continue;
      if (apart({ minX: Math.min(...px), maxX: Math.max(...px) + 1e-6, minZ: Math.min(...pz), maxZ: Math.max(...pz) + 1e-6 }, bounds)) continue;
      this.addTriangle(px, py, pz);
    }
  }

  /** Goes along the longest side on plan, and at each step across to the other two: a wall standing on edge is a line of short steps up. */
  private addTriangle(px: readonly number[], py: readonly number[], pz: readonly number[]): void {
    const { rect } = this;
    let from = 0, longest = -1;
    for (let k = 0; k < 3; k++) {
      const n = (k + 1) % 3, long = Math.hypot((px[n] as number) - (px[k] as number), (pz[n] as number) - (pz[k] as number));
      if (long > longest) {
        longest = long;
        from = k;
      }
    }
    const a = from, b = (from + 1) % 3, c = (from + 2) % 3;
    const [ax, ay, az] = [px[a] as number, py[a] as number, pz[a] as number], [bx, by, bz] = [px[b] as number, py[b] as number, pz[b] as number], [cx, cy, cz] = [px[c] as number, py[c] as number, pz[c] as number];
    // How far along the long side the third corner is.
    const at = longest > 0 ? Math.min(1, Math.max(0, ((cx - ax) * (bx - ax) + (cz - az) * (bz - az)) / longest ** 2)) : 0;
    const steps = Math.min(4096, Math.ceil(longest / (CELL_M * 0.7)) || 1);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, near = t <= at, s = near ? (at > 0 ? t / at : 1) : (1 - t) / (1 - at);
      const [ox, oy, oz] = near ? [ax, ay, az] : [bx, by, bz];
      const ex = ax + (bx - ax) * t, ey = ay + (by - ay) * t, ez = az + (bz - az) * t;
      const fx = ox + (cx - ox) * s, fy = oy + (cy - oy) * s, fz = oz + (cz - oz) * s;
      const across = Math.min(4096, Math.ceil(Math.hypot(fx - ex, fz - ez) / (CELL_M * 0.7)) || 1);
      for (let j = 0; j < across; j++) {
        const u = j / across, v = (j + 1) / across, y0 = ey + (fy - ey) * u, y1 = ey + (fy - ey) * v, m = (u + v) / 2;
        this.mark(Math.floor((ex + (fx - ex) * m) / CELL_M) - rect.x, Math.floor((ez + (fz - ez) * m) / CELL_M) - rect.z, Math.min(y0, y1), Math.max(y0, y1));
      }
    }
  }
}

export interface FloorCover {
  /** How open each cell is, 0 to 255. */
  readonly open: Uint8Array;
  /** Up to which height that counts, centimetres. Over `FOOT_M` there is something right over the cell, and that is its underside. */
  readonly reach: Uint8Array;
}

/** The bounds in which something can take light from the cells of `rect`. */
export const lookBox = ({ x, z, w, h }: CellRect): PlanBox => ({
  minX: (x - LOOK_CELLS) * CELL_M, maxX: (x + w + LOOK_CELLS) * CELL_M, minZ: (z - LOOK_CELLS) * CELL_M, maxZ: (z + h + LOOK_CELLS) * CELL_M,
});

/** How open the cells of `rect` are to a room's light. `solids`: what is within `lookBox`. Yields now and then, for the caller to go on later. */
export function* floorCover(rect: CellRect, floorY: number, solids: readonly Solid[]): Generator<void, FloorCover> {
  const wide: CellRect = { x: rect.x - LOOK_CELLS, z: rect.z - LOOK_CELLS, w: rect.w + 2 * LOOK_CELLS, h: rect.h + 2 * LOOK_CELLS };
  const standing = new Standing(wide, floorY), { low, high } = standing;
  for (const solid of solids) {
    yield* standing.add(solid);
    yield;
  }
  const raw = new Float32Array(rect.w * rect.h), reach = new Uint8Array(rect.w * rect.h);
  for (let cz = 0; cz < rect.h; cz++) {
    for (let cx = 0; cx < rect.w; cx++) {
      const here = (cz + LOOK_CELLS) * wide.w + cx + LOOK_CELLS, at = cz * rect.w + cx, over = low[here] as number;
      let light = 0;
      for (const way of WAYS) light += along(way, over <= FLAT_M ? Infinity : over, here, wide.w, low, high);
      raw[at] = light / WAYS.length;
      reach[at] = Math.round(100 * (over > FOOT_M && over < HEAD_M ? over : FOOT_M));
    }
    yield;
  }
  return { open: smoothed(raw, rect), reach };
}

/** The light that comes this way: all of it, or what the first thing in the way gives back. */
function along(way: readonly Step[], over: number, here: number, w: number, low: Float32Array, high: Float32Array): number {
  let before = 0;
  for (const { dx, dz, y } of way) {
    // Up against what is right overhead.
    if (over <= y) return LOW_GIVES;
    const at = here + dz * w + dx, top = high[at] as number;
    if ((low[at] as number) <= y && top >= before) return top >= WALL_M ? WALL_GIVES : LOW_GIVES;
    before = y;
  }
  return 1;
}

/** Each cell with its neighbours, so no single way shows as a line. */
function smoothed(raw: Float32Array, { w, h }: CellRect): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
    let sum = 0, n = 0;
    for (let dz = Math.max(0, z - 1); dz <= Math.min(h - 1, z + 1); dz++) for (let dx = Math.max(0, x - 1); dx <= Math.min(w - 1, x + 1); dx++) {
      sum += raw[dz * w + dx] as number;
      n++;
    }
    out[z * w + x] = Math.round((255 * sum) / n);
  }
  return out;
}

/** What is known of a floor, laid over another part of the plan. New cells are open. */
export function carried(cover: FloorCover, from: CellRect, to: CellRect): FloorCover {
  const open = new Uint8Array(to.w * to.h).fill(255), reach = new Uint8Array(to.w * to.h).fill(Math.round(FOOT_M * 100));
  const x0 = Math.max(from.x, to.x), x1 = Math.min(from.x + from.w, to.x + to.w);
  for (let z = Math.max(from.z, to.z); x0 < x1 && z < Math.min(from.z + from.h, to.z + to.h); z++) {
    const at = (z - from.z) * from.w - from.x, into = (z - to.z) * to.w + x0 - to.x;
    open.set(cover.open.subarray(at + x0, at + x1), into);
    reach.set(cover.reach.subarray(at + x0, at + x1), into);
  }
  return { open, reach };
}
