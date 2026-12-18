import { signedPolygonArea } from "../placement/area-pieces";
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
  const caps: number[] = [];
  let covered = 0;
  for (const tri of tris) {
    const ids = tri.map((p) => at.get(`${p.x},${p.y}`));
    if (ids.some((i) => i === undefined)) return null;
    caps.push(...(ids as number[]));
    covered += signedPolygonArea(tri);
  }
  const area = signedPolygonArea(ring);
  if (!(z1 > z0 && area > 0) || Math.abs(covered - area) > 1e-6 * Math.max(1, area)) return null;
  const positions = new Float64Array(n * 6);
  ring.forEach((p, i) => {
    positions.set([p.x, p.y, z0], i * 3);
    positions.set([p.x, p.y, z1], (n + i) * 3);
  });
  const indices: number[] = [];
  for (let t = 0; t < caps.length; t += 3) {
    const [a, b, c] = [caps[t]!, caps[t + 1]!, caps[t + 2]!];
    indices.push(a, c, b, n + a, n + b, n + c);
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  return { positions, indices: Uint32Array.from(indices) };
}
