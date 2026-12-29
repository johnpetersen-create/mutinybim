// SPDX-License-Identifier: Apache-2.0
import type { RunPoint } from "../routing/types";

export type Point3 = RunPoint;

export interface Aabb3 {
  readonly min: Point3;
  readonly max: Point3;
}

/** Axis-aligned bounds in one pass, without materializing every vertex. */
export function aabbOf(points: Iterable<Point3>): Aabb3 {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    z0 = Math.min(z0, p.z);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
    z1 = Math.max(z1, p.z);
  }
  return { min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } };
}
