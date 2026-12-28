import { convexFaceDistance3, firstSegmentGap3, geometryAt, type KeepPlane, type RunPoint } from "@permitzip/bim-kernel";
import type { ConcreteRegion } from "./concrete";

type Face = { corners: RunPoint[]; normal: RunPoint };
const dot = (a: RunPoint, b: RunPoint) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: RunPoint, b: RunPoint) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: RunPoint, b: RunPoint) => ({
  x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
});
const along = (a: RunPoint, v: RunPoint, t: number) => ({ x: a.x + v.x * t, y: a.y + v.y * t, z: a.z + v.z * t });
const tolerance = 1e-7;

function facesOf(r: ConcreteRegion): Face[] {
  const { minXMm: x0, maxXMm: x1, minYMm: y0, maxYMm: y1, baseZMm: z, topSlope: slope } = r;
  const low = [{ x: x0, y: y0, z }, { x: x1, y: y0, z }, { x: x1, y: y1, z }, { x: x0, y: y1, z }];
  const high = low.map(p => ({ ...p, z: slope
    ? (slope.axis === "x" ? p.x === x0 : p.y === y0) ? slope.startZMm : slope.endZMm
    : r.topZMm }));
  const sides = low.map((p, i) => {
    const j = (i + 1) % 4;
    return [p, geometryAt(low, j), geometryAt(high, j), geometryAt(high, i)];
  });
  return [low.slice().reverse(), high, ...sides].map(corners => {
    const n = cross(sub(geometryAt(corners, 1), geometryAt(corners, 0)), sub(geometryAt(corners, 2), geometryAt(corners, 0)));
    const len = Math.hypot(n.x, n.y, n.z);
    return { corners, normal: { x: n.x / len, y: n.y / len, z: n.z / len } };
  });
}

// Use the same containment allowance as concretePointCover. The normals of
// facesOf point outward, so reverse them when forming inward half-spaces.
export const HOST_TOLERANCE_MM = 1e-3;
const hostCells = new WeakMap<readonly ConcreteRegion[], KeepPlane[][]>();
export function concreteGap(regions: readonly ConcreteRegion[], a: RunPoint, b: RunPoint): RunPoint | null {
  let cells = hostCells.get(regions);
  if (!cells) {
    cells = regions.map(region => facesOf(region).map(({ normal, corners }) => ({
      normal: { x: -normal.x, y: -normal.y, z: -normal.z },
      constant: dot(normal, geometryAt(corners, 0)) + HOST_TOLERANCE_MM,
    })));
    hostCells.set(regions, cells);
  }
  return firstSegmentGap3(a, b, cells);
}

// Disjoint concrete regions can share part of a face. Split along each edge
// of the opposing face, keeping only the convex pieces outside its footprint.
function exposed(face: Face, neighbour: Face): Face[] {
  const { normal, corners } = neighbour;
  if (dot(normal, face.normal) > -1 + 1e-12 ||
      face.corners.some(p => Math.abs(dot(normal, sub(p, geometryAt(corners, 0)))) > tolerance)) return [face];
  const result: Face[] = [];
  let remaining = face.corners;
  for (let i = 0; i < corners.length; i++) {
    const origin = geometryAt(corners, i);
    const inward = cross(normal, sub(geometryAt(corners, (i + 1) % corners.length), origin));
    const inside: RunPoint[] = [], outside: RunPoint[] = [];
    for (let j = 0; j < remaining.length; j++) {
      const a = geometryAt(remaining, j), b = geometryAt(remaining, (j + 1) % remaining.length);
      const da = dot(inward, sub(a, origin)), db = dot(inward, sub(b, origin));
      if (da >= 0) inside.push(a);
      if (da <= 0) outside.push(a);
      if (da * db < 0) {
        const cut = along(a, sub(b, a), da / (da - db));
        inside.push(cut);
        outside.push(cut);
      }
    }
    if (outside.length >= 3) result.push({ normal: face.normal, corners: outside });
    if (inside.length < 3) break;
    remaining = inside;
  }
  return result;
}

// Region arrays are immutable model values. A host edit replaces the array.
// Build once per assembly, then reuse the exterior across bar segments.
const cache = new WeakMap<readonly ConcreteRegion[], ReturnType<typeof convexFaceDistance3>[]>();
export function nearestExterior(regions: readonly ConcreteRegion[], a: RunPoint, b: RunPoint, limit = Infinity) {
  let faces = cache.get(regions);
  if (!faces) {
    const all = regions.flatMap(facesOf);
    faces = all.flatMap(face => {
      let parts = [face];
      for (const other of all) {
        if (dot(other.normal, face.normal) < 0) parts = parts.flatMap(part => exposed(part, other));
      }
      return parts.map(({ corners, normal }) => convexFaceDistance3(corners, normal));
    });
    cache.set(regions, faces);
  }
  let point: RunPoint | undefined;
  let best = limit * limit;
  for (const face of faces) {
    const hit = face(a, b, best);
    if (hit) {
      point = hit.point;
      best = hit.distanceSquared;
    }
  }
  return point ? { point, distance: Math.sqrt(best) } : null;
}

export function exteriorDistance(regions: readonly ConcreteRegion[], p: RunPoint): number {
  return nearestExterior(regions, p, p)?.distance ?? Infinity;
}
