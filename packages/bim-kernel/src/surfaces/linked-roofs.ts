// SPDX-License-Identifier: Apache-2.0
import { OutlineGrid } from "../outline-grid";
import { isReferenceTriangle } from "../reference-contact";
import { containsPoint } from "../spaces/space-geometry";
import type { Vec2 } from "../types";
import type { LinkedSurfaceElement, LinkedSurfaceSource } from "./surfaces-at";

/** Plan grid cell, mm, as the other surface grids use. */
const GRID_MM = 5000;

// A host supplies immutable face arrays, so each is validated once, all of it.
const usable = new WeakMap<readonly number[], boolean>();

/** Whether an occurrence's faces can be measured: whole triangles, every number finite, none without area. */
export function linkedFacesUsable(xyz: readonly number[]): boolean {
  const known = usable.get(xyz);
  if (known !== undefined) return known;
  let ok = xyz.length > 0 && xyz.length % 9 === 0;
  for (let i = 0; ok && i < xyz.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = xyz.slice(i, i + 9);
    ok = ax !== undefined && ay !== undefined && az !== undefined && bx !== undefined && by !== undefined && bz !== undefined && cx !== undefined && cy !== undefined && cz !== undefined &&
      isReferenceTriangle([{ x: ax, y: ay, z: az }, { x: bx, y: by, z: bz }, { x: cx, y: cy, z: cz }]);
  }
  usable.set(xyz, ok);
  return ok;
}

/**
 * Lowest and highest faces at the placement point in world mm. Same projected triangle
 * test as linked point samples. Never assume a height for a vertical face,
 * an invalid occurrence, or a point outside the measured surface.
 */
export function linkedSpanAt(xyz: readonly number[], x: number, y: number): { bottom: number; top: number } | undefined {
  if (!linkedFacesUsable(xyz)) return undefined;
  let bottom = Infinity, top = -Infinity;
  for (let i = 0; i < xyz.length; i += 9) {
    const ax = xyz[i], ay = xyz[i + 1];
    const x1 = xyz[i + 3], y1 = xyz[i + 4];
    const x2 = xyz[i + 6], y2 = xyz[i + 7];
    if (ax === undefined || ay === undefined || x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return undefined;
    const bx = x1 - ax, by = y1 - ay;
    const cx = x2 - ax, cy = y2 - ay;
    const det = bx * cy - cx * by;
    if (Math.abs(det) < 1e-9) continue;
    const u = ((x - ax) * cy - (y - ay) * cx) / det;
    const v = (bx * (y - ay) - by * (x - ax)) / det;
    if (!(u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9)) continue;
    const az = xyz[i + 2], z1 = xyz[i + 5], z2 = xyz[i + 8];
    if (az === undefined || z1 === undefined || z2 === undefined) return undefined;
    const z = az + u * (z1 - az) + v * (z2 - az);
    bottom = Math.min(bottom, z);
    top = Math.max(top, z);
  }
  return top === -Infinity ? undefined : { bottom, top };
}

export function linkedTopAt(xyz: readonly number[], x: number, y: number): number | undefined {
  return linkedSpanAt(xyz, x, y)?.top;
}

export interface LinkedRoofFace {
  readonly outline: readonly Vec2[];
  readonly source: LinkedSurfaceSource;
  readonly element: LinkedSurfaceElement;
}

const roofsBySource = new WeakMap<LinkedSurfaceSource, OutlineGrid<LinkedRoofFace>>();

/**
 * A linked model's roofs whose plan outline holds the point. The source is read once into a plan grid of its roofs
 * alone, so a lookup never goes over the rest of a large linked model. The outline is a box or a convex hull: a roof
 * here can still have no surface at the point.
 */
export function linkedRoofsOver(source: LinkedSurfaceSource, point: Vec2): readonly LinkedRoofFace[] {
  let grid = roofsBySource.get(source);
  if (!grid) {
    const roofs: LinkedRoofFace[] = [];
    for (const element of source.elements) {
      if (element.kind !== "roof") continue;
      const [x0, y0, , x1, y1] = element.box;
      // Faces decide for themselves, so their box is enough to find them. An outline can be simplified.
      const hull = element.trianglesMm && linkedFacesUsable(element.trianglesMm) ? undefined : element.hull;
      const outline: Vec2[] = [];
      if (hull && hull.length >= 6) {
        for (let i = 0; i + 1 < hull.length; i += 2) outline.push({ x: hull[i] as number, y: hull[i + 1] as number });
      } else outline.push({ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 });
      roofs.push({ outline, source, element });
    }
    grid = new OutlineGrid(GRID_MM, containsPoint, roofs);
    roofsBySource.set(source, grid);
  }
  return grid.at(point);
}
