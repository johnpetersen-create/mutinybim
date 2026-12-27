import { signedPolygonArea } from "../placement/area-pieces";
import type { HollowPrism } from "../part-model/engine";
import type { Vec2 } from "../types";
import { triangulateSimplePolygon } from "./polygon-clip";

/**
 * A simple outline pushed up from z0 to z1 as a closed mesh, faces turned out: its top and bottom triangulated, one
 * quad per side. Null when the triangles don't cover it exactly from its own corners (then the caller draws its hull).
 */
export function prismMesh(outline: readonly Vec2[], z0: number, z1: number): { positions: Float64Array; indices: Uint32Array } | null {
  const ring = signedPolygonArea(outline) < 0 ? [...outline].reverse() : [...outline];
  const n = ring.length;
  const at = new Map(ring.map((p, i) => [`${p.x},${p.y}`, i]));
  const tris = triangulateSimplePolygon(ring, true);
  if (tris.length !== n - 2) return null;
  const caps: Array<readonly [number, number, number]> = [];
  let covered = 0;
  for (const tri of tris) {
    const [p, q, r] = tri;
    const a = at.get(`${p.x},${p.y}`);
    const b = at.get(`${q.x},${q.y}`);
    const c = at.get(`${r.x},${r.y}`);
    if (a === undefined || b === undefined || c === undefined) return null;
    caps.push([a, b, c]);
    covered += signedPolygonArea(tri);
  }
  const area = signedPolygonArea(ring);
  if (!(z1 > z0 && area > 0) || Math.abs(covered - area) > 1e-6 * Math.max(1, area)) return null;
  const positions = new Float64Array(n * 6);
  ring.forEach((p, i) => {
    positions.set([p.x, p.y, z0], i * 3);
    positions.set([p.x, p.y, z1], (n + i) * 3);
  });
  return { positions, indices: prismIndices(n, caps) };
}

/** The two proven convex end rings of a translated loft in their local frame.
 * Use the actual displaced ends even when the sketch grid rounded a corner. */
export function convexPrismMesh([a, b]: HollowPrism): { positions: Float64Array; indices: Uint32Array } {
  const n = a.length;
  const positions = new Float64Array(6 * n);
  const caps: Array<readonly [number, number, number]> = [];
  const [a0, a1, a2] = a;
  const [b0] = b;
  if (!a0 || !a1 || !a2 || !b0) throw new Error("A prism needs an end ring of at least three corners.");
  // Orient the first ring toward the other end, including reflected features.
  const [x, y, z] = a0;
  const [ux, uy, uz] = a1;
  const [vx, vy, vz] = a2;
  const [dx, dy, dz] = b0;
  const span = (dx - x) * ((uy - y) * (vz - z) - (uz - z) * (vy - y))
    + (dy - y) * ((uz - z) * (vx - x) - (ux - x) * (vz - z))
    + (dz - z) * ((ux - x) * (vy - y) - (uy - y) * (vx - x));
  for (let i = 0; i < n; i++) {
    const j = span < 0 ? n - 1 - i : i;
    const near = a[j];
    const far = b[j];
    if (!near || !far) throw new Error("A prism's two end rings don't match corner for corner.");
    positions.set(near, i * 3);
    positions.set(far, (n + i) * 3);
    if (i >= 2) caps.push([0, i - 1, i]);
  }
  return { positions, indices: prismIndices(n, caps) };
}

function prismIndices(n: number, caps: ReadonlyArray<readonly [number, number, number]>): Uint32Array {
  const indices: number[] = [];
  for (const [a, b, c] of caps) {
    indices.push(a, c, b, n + a, n + b, n + c);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  return Uint32Array.from(indices);
}
