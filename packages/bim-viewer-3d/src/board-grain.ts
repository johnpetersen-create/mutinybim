/**
 * How wood lies on a body made of boards. Pure: arrays in, arrays out.
 *
 * A stair, a rail or a bench is one mesh, but it was cut from many boards. The
 * boards are found in the triangles, as the pieces that hang together, so it
 * works for anything with a shape. Each board has its grain along its length
 * and starts at its own place in the picture.
 *
 * Grows with the triangles, once for each shape that is made.
 */

/** Triangles, in metres. */
export interface BoardShape {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly index: ArrayLike<number>;
}

/** What is wider than any board both ways (m) is a face with a finish on it, like a panelled wall. It keeps upright grain and its joints. */
const WIDEST_BOARD_M = 1.3;
/** Corners closer than this are one (1/m). */
const PER_METRE = 1e4;
/** A start can be anywhere on the largest tile, in tiles of the usual size. */
const SPREAD = 8;

/** A number from 0 to 1 that is always the same for the same two. */
export function chance(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x3c6ef372, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 2 ** 32;
}

/** Corner `i` of a list of threes. */
const at = (a: ArrayLike<number>, i: number): V => [a[i * 3] ?? 0, a[i * 3 + 1] ?? 0, a[i * 3 + 2] ?? 0];

/** Each triangle's piece, numbered from 0, and how many there are. Two boards that only touch stay two. */
export function piecesOf({ positions, index }: Pick<BoardShape, "positions" | "index">): { readonly piece: Uint32Array; readonly count: number } {
  const known = new Map<string, number>();
  const corner = Uint32Array.from({ length: positions.length / 3 }, (_, i) => {
    const key = at(positions, i).map((x) => Math.round(x * PER_METRE)).join();
    const same = known.get(key) ?? known.size;
    known.set(key, same);
    return same;
  });
  const triangles = Math.floor(index.length / 3);
  const up = Uint32Array.from({ length: triangles }, (_, t) => t);
  const top = (from: number) => {
    let t = from, next = up[t] ?? t;
    while (next !== t) {
      up[t] = up[next] ?? next;
      t = next;
      next = up[t] ?? t;
    }
    return t;
  };
  // An edge of one body has two triangles. One with more is where two bodies touch.
  const edges = new Map<number, { readonly first: number; second: number; more: boolean }>();
  for (let t = 0; t < triangles; t++) for (let k = 0; k < 3; k++) {
    const a = corner[index[t * 3 + k] ?? 0] ?? 0, b = corner[index[t * 3 + ((k + 1) % 3)] ?? 0] ?? 0;
    const key = Math.min(a, b) * known.size + Math.max(a, b);
    const edge = edges.get(key);
    if (!edge) edges.set(key, { first: t, second: -1, more: false });
    else if (edge.second < 0) edge.second = t;
    else edge.more = true;
  }
  for (const { first, second, more } of edges.values()) if (second >= 0 && !more) up[top(second)] = top(first);
  const numbers = new Map<number, number>();
  const piece = Uint32Array.from({ length: triangles }, (_, t) => {
    const number = numbers.get(top(t)) ?? numbers.size;
    numbers.set(top(t), number);
    return number;
  });
  return { piece, count: numbers.size };
}

type V = readonly [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a: V, by: number): V => [a[0] * by, a[1] * by, a[2] * by];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const long = (a: V) => Math.sqrt(dot(a, a));
const one = (a: V): V => times(a, 1 / (long(a) || 1));

/** The way a board runs: its longest straight side, or its longest reach when its sides are all short, as on a turned leg. */
function grainOf(corners: readonly V[], sides: readonly V[], from: V): V {
  const farthest = (start: V) => {
    let far = start, best = 0;
    for (const c of corners) {
      const away = long(minus(c, start));
      if (away > best) [far, best] = [c, away];
    }
    return far;
  };
  const end = farthest(from), reach = minus(farthest(end), end), way = one(reach);
  let side: V | undefined, near: V | undefined;
  // Of two alike, the more upright one: a square panel stands as it did.
  const longer = (a: V, b: V | undefined) => !b || long(a) > 1.01 * long(b) || (long(a) > 0.99 * long(b) && Math.abs(a[1]) > Math.abs(b[1]) + 1e-6);
  for (const s of sides) {
    if (longer(s, side)) side = s;
    if (longer(s, near) && Math.abs(dot(s, way)) > 0.9 * long(s)) near = s;
  }
  return one(side && long(side) >= long(reach) / 2 ? side : (near ?? reach));
}

/**
 * A u and a v for each corner, `v` along the grain, in tiles of `tileMetres`
 * as `ensureBoxUVs` has them. `seed` tells one body from another of its shape.
 */
export function boardUVs(shape: BoardShape, seed: number, tileMetres = 1.5): Float32Array {
  const { positions, normals, index } = shape;
  const out = new Float32Array((positions.length / 3) * 2);
  const { piece, count } = piecesOf(shape);
  const boards: number[][] = Array.from({ length: count }, () => []);
  piece.forEach((number, t) => boards[number]?.push(t));
  boards.forEach((triangles, number) => {
    const used = [...new Set(triangles.flatMap((t) => [index[t * 3] ?? 0, index[t * 3 + 1] ?? 0, index[t * 3 + 2] ?? 0]))];
    const corners = used.map((i) => at(positions, i)), from = corners[0] ?? [0, 0, 0];
    const sides: V[] = [], faces: { readonly way: V; readonly area: number }[] = [];
    for (const t of triangles) {
      const [a, b, c] = [0, 1, 2].map((k) => at(positions, index[t * 3 + k] ?? 0)) as [V, V, V];
      const ab = minus(b, a), bc = minus(c, b), ca = minus(a, c), way = cross(ab, ca);
      faces.push({ way, area: long(way) });
      // The two sides at a square corner. The third runs across the board.
      for (const [x, y] of [[ab, bc], [bc, ca], [ca, ab]] as const) if (Math.abs(dot(x, y)) <= 0.02 * long(x) * long(y)) sides.push(x, y);
    }
    const grain = grainOf(corners, sides, from);
    let flat: V = Math.abs(grain[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], largest = 0;
    for (const { way, area } of faces) if (area > largest && Math.abs(dot(way, grain)) < 0.3 * area) [flat, largest] = [way, area];
    const thick = one(minus(flat, times(grain, dot(flat, grain)))), wide = cross(grain, thick);
    const span = (way: V) => {
      let lo = Infinity, hi = -Infinity;
      for (const c of corners) {
        lo = Math.min(lo, dot(c, way));
        hi = Math.max(hi, dot(c, way));
      }
      return hi - lo;
    };
    const board = Math.min(span(grain), Math.max(span(wide), span(thick))) <= WIDEST_BOARD_M;
    const startU = chance(seed, number * 2) * SPREAD, startV = chance(seed, number * 2 + 1) * SPREAD;
    for (const [k, i] of used.entries()) {
      const corner = corners[k] ?? from, normal = at(normals, i);
      if (!board) {
        const [x, y, z] = corner, [nx, ny, nz] = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])];
        const top = ny >= nx && ny >= nz;
        out[i * 2] = (!top && nx >= nz ? z : x) / tileMetres;
        out[i * 2 + 1] = (top ? z : y) / tileMetres;
        continue;
      }
      const alongGrain = Math.abs(dot(normal, grain)), alongThick = Math.abs(dot(normal, thick)), alongWide = Math.abs(dot(normal, wide));
      const away = minus(corner, from), end = alongGrain > alongThick && alongGrain > alongWide;
      out[i * 2] = dot(away, end || alongThick >= alongWide ? wide : thick) / tileMetres + startU;
      out[i * 2 + 1] = dot(away, end ? thick : grain) / tileMetres + startV;
    }
  });
  return out;
}
