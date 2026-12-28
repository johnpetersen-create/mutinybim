// SPDX-License-Identifier: Apache-2.0
import { mountPoint } from "../part-mount";
import { partToWorld, type PartTypeDefinition } from "../parts";
import type { PartInstance } from "../types";
import { partMesh } from "./engine";
import { meshFileBodyOf } from "./mesh-file";

/** Where a vertical line runs inside a solid: from `lo` up to `hi`, mm. */
export interface LineSpan {
  readonly lo: number;
  readonly hi: number;
}

/** The solid spans, lowest first, of a vertical line at a plan point; null when the mesh gives no clear answer there. */
export type MeshLineReader = (x: number, y: number) => readonly LineSpan[] | null;

/** Triangles per grid cell, about: enough that a cell is cheap to read, few enough that the grid stays small. */
const PER_CELL = 4;

/**
 * The solid spans of a vertical line through a closed triangle mesh, its points already where they stand (mm).
 *
 * The triangles are binned once on a plan grid, so a point reads only the few over its cell. A line that meets an edge or
 * a corner exactly is counted once: each triangle is taken counter-clockwise in plan, and a point on its border is inside
 * only on its top or left edges, so two triangles that share an edge in plan never both count it, and the two faces of
 * a fold (one over the other, sharing the edge the same way round) count it both or neither. A face standing plumb has
 * no area in plan and is never met. A line through a closed mesh meets it an even number of times; an odd count is
 * asked again a hundredth of a millimetre aside, and then gives null, never a guess.
 */
export function meshLineReader(positions: ArrayLike<number>, indices: ArrayLike<number>): MeshLineReader {
  const n = Math.floor(indices.length / 3);
  // Each triangle once, nine numbers, its corners counter-clockwise in plan; plumb ones dropped.
  const tri: number[] = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let t = 0; t < n; t++) {
    const i = (indices[3 * t] ?? 0) * 3, j = (indices[3 * t + 1] ?? 0) * 3, k = (indices[3 * t + 2] ?? 0) * 3;
    let ax = positions[i] ?? 0, ay = positions[i + 1] ?? 0, az = positions[i + 2] ?? 0;
    let bx = positions[j] ?? 0, by = positions[j + 1] ?? 0, bz = positions[j + 2] ?? 0;
    const cx = positions[k] ?? 0, cy = positions[k + 1] ?? 0, cz = positions[k + 2] ?? 0;
    let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area === 0) continue;
    if (area < 0) {
      [ax, bx] = [bx, ax];
      [ay, by] = [by, ay];
      [az, bz] = [bz, az];
      area = -area;
    }
    tri.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    x0 = Math.min(x0, ax, bx, cx);
    y0 = Math.min(y0, ay, by, cy);
    x1 = Math.max(x1, ax, bx, cx);
    y1 = Math.max(y1, ay, by, cy);
  }
  const count = tri.length / 9;
  if (count === 0) return () => null;
  const w = Math.max(x1 - x0, 1e-6), h = Math.max(y1 - y0, 1e-6);
  const cell = Math.max(Math.sqrt((w * h * PER_CELL) / count), Math.max(w, h) / 1024);
  const nx = Math.max(1, Math.ceil(w / cell)), ny = Math.max(1, Math.ceil(h / cell));
  const cells: number[][] = Array.from({ length: nx * ny }, () => []);
  const col = (x: number) => Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / cell)));
  const row = (y: number) => Math.min(ny - 1, Math.max(0, Math.floor((y - y0) / cell)));
  for (let t = 0; t < count; t++) {
    const o = 9 * t;
    const xs = [num(tri, o), num(tri, o + 3), num(tri, o + 6)], ys = [num(tri, o + 1), num(tri, o + 4), num(tri, o + 7)];
    for (let r = row(Math.min(...ys)); r <= row(Math.max(...ys)); r++) for (let c = col(Math.min(...xs)); c <= col(Math.max(...xs)); c++) cells[r * nx + c]?.push(t);
  }
  const at = (x: number, y: number): LineSpan[] | null => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return [];
    const zs: number[] = [];
    for (const t of cells[row(y) * nx + col(x)] ?? []) {
      const z = crossing(tri, 9 * t, x, y);
      if (z !== null) zs.push(z);
    }
    if (zs.length % 2 !== 0) return null;
    zs.sort((a, b) => a - b);
    const out: LineSpan[] = [];
    for (let i = 0; i < zs.length; i += 2) {
      const lo = num(zs, i), hi = num(zs, i + 1);
      const last = out[out.length - 1];
      // Two solids of one mesh touching at a face are one span.
      if (last && lo <= last.hi) out[out.length - 1] = { lo: last.lo, hi: Math.max(last.hi, hi) };
      else if (hi > lo) out.push({ lo, hi });
    }
    return out;
  };
  // A line exactly through a vertex where faces meet at odd angles can still count unevenly; a hundredth of a millimetre
  // off it, it can't. Asked once more there, then no answer.
  return (x, y) => at(x, y) ?? at(x + 0.01, y + 0.0073);
}

/** The number at `i`; every index read here is in range. */
function num(list: readonly number[], i: number): number {
  return list[i] ?? 0;
}

/** Whether a border edge from (ax, ay) to (bx, by) of a counter-clockwise triangle is a top or left edge, which owns its points. */
function owns(ax: number, ay: number, bx: number, by: number): boolean {
  return (ay === by && bx < ax) || by < ay;
}

/**
 * Which side of the edge from p to q the point is on (positive: left). Worked from the edge's lower corner (by x, then
 * y) whichever way it runs, so the two triangles that share an edge get exactly opposite numbers, never both a hair in.
 */
function side(px: number, py: number, qx: number, qy: number, x: number, y: number): number {
  if (px < qx || (px === qx && py < qy)) return (qx - px) * (y - py) - (qy - py) * (x - px);
  return -((px - qx) * (y - qy) - (py - qy) * (x - qx));
}

/** The height where the vertical line at (x, y) meets the triangle at `o`, or null when it misses (top-left rule on its border). */
function crossing(tri: readonly number[], o: number, x: number, y: number): number | null {
  const ax = num(tri, o), ay = num(tri, o + 1), az = num(tri, o + 2);
  const bx = num(tri, o + 3), by = num(tri, o + 4), bz = num(tri, o + 5);
  const cx = num(tri, o + 6), cy = num(tri, o + 7), cz = num(tri, o + 8);
  const w0 = side(bx, by, cx, cy, x, y);
  const w1 = side(cx, cy, ax, ay, x, y);
  const w2 = side(ax, ay, bx, by, x, y);
  if (w0 < 0 || w1 < 0 || w2 < 0) return null;
  if (w0 === 0 && !owns(bx, by, cx, cy)) return null;
  if (w1 === 0 && !owns(cx, cy, ax, ay)) return null;
  if (w2 === 0 && !owns(ax, ay, bx, by)) return null;
  const sum = w0 + w1 + w2;
  return (w0 * az + w1 * bz + w2 * cz) / sum;
}

/**
 * Placements kept per loaded file: two parts of one file in one place share a reader, and a part dragged about leaves
 * only its last few. The oldest goes first; the file going drops them all.
 */
export const PLACED_MESH_LINES_KEPT = 8;
const placedReaders = new WeakMap<object, Map<string, MeshLineReader>>();
let placedBuilt = 0;

/** How many placed readers have been built since the process started, whichever file. For tests. */
export function placedMeshLinesBuilt(): number {
  return placedBuilt;
}

/** How many placements of `def`'s loaded file have a reader kept (0 when none or not loaded). For tests. */
export function placedMeshLinesKept(def: PartTypeDefinition, values: PartInstance["values"]): number {
  try {
    return placedReaders.get(partMesh(def, values, "medium"))?.size ?? 0;
  } catch {
    // not skipped: a file not loaded has none kept
    return 0;
  }
}

/**
 * A part whose whole shape is one loaded mesh file, read along vertical lines where it stands: its file's triangles put
 * through its mount, plan turn and position, `baseZ` its level's height plus its offset. Null for any other part, or a file
 * not loaded for the model being read (`modelInForce`). Needs only the file, not the geometry engine.
 */
export function placedMeshLine(def: PartTypeDefinition, part: Pick<PartInstance, "position" | "rotationDeg" | "mount" | "values">, baseZ: number): MeshLineReader | null {
  if (!meshFileBodyOf(def)) return null;
  let mesh;
  try {
    mesh = partMesh(def, part.values, "medium");
  } catch {
    // not skipped: a file that isn't loaded gives no reading, and the caller reads the part as it reads one with no body
    return null;
  }
  const key = `${part.mount ?? ""}|${part.rotationDeg}|${part.position.x}|${part.position.y}|${baseZ}`;
  let byPlace = placedReaders.get(mesh);
  if (!byPlace) placedReaders.set(mesh, (byPlace = new Map<string, MeshLineReader>()));
  const known = byPlace.get(key);
  if (known) {
    // Used again: last to go.
    byPlace.delete(key);
    byPlace.set(key, known);
    return known;
  }
  const src = mesh.positions;
  const placed = new Float64Array(src.length);
  for (let i = 0; i + 2 < src.length; i += 3) {
    const [mx, my, mz] = mountPoint(part.mount, [src[i] ?? 0, src[i + 1] ?? 0, src[i + 2] ?? 0]);
    const q = partToWorld(part, { x: mx, y: my });
    placed[i] = q.x;
    placed[i + 1] = q.y;
    placed[i + 2] = baseZ + mz;
  }
  const reader = meshLineReader(placed, mesh.indices);
  placedBuilt++;
  if (byPlace.size >= PLACED_MESH_LINES_KEPT) {
    const oldest = byPlace.keys().next();
    if (!oldest.done) byPlace.delete(oldest.value);
  }
  byPlace.set(key, reader);
  return reader;
}
