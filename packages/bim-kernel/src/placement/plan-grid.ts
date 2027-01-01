// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "../types";
import { areaConvexPieces, clipConvexHalfPlane, signedPolygonArea, type PlanPoint } from "./area-pieces";
import { polygonAreaAndCentroid } from "./geometric-math";

export interface PlanGridCell {
  /** Counter-clockwise boundary of the intersection, in millimetres. */
  readonly polygon: readonly Vec2[];
  readonly areaMm2: number;
  readonly centroid: Vec2;
}

// Work in local millimetres so the kernel's trapezoid split and moments use
// their native tolerances. Snap roundoff to the same plane on both sides.
function strip(piece: readonly PlanPoint[], axis: "x" | "y", lo: number, hi: number) {
  const snap = (p: PlanPoint) => {
    const v = p[axis];
    if (Math.abs(v-lo) <= 1e-6) return {...p,[axis]:lo};
    if (Math.abs(v-hi) <= 1e-6) return {...p,[axis]:hi};
    return p;
  };
  const above = clipConvexHalfPlane(piece.map(snap), p => p[axis]-lo);
  return clipConvexHalfPlane(above,p => hi-p[axis]);
}

/** Clip a simple plan outline to a caller-budgeted rectangular grid.
 * Pass increasing edge coordinates in mm with a row edge at each corner
 * y coordinate. Rows then intersect whole bands of the trapezoid map.
 * The result is x-fast, null outside the polygon. Refuse a cell split into
 * separate pieces to keep the gap intact. */
export function planGridCells(
  outline: readonly Vec2[], xs: readonly number[], ys: readonly number[],
): (PlanGridCell | null)[] {
  for (const edges of [xs,ys]) {
    if (edges.length < 2 || !edges.every((v,i) => Number.isFinite(v) && (!i || v > (edges[i-1] ?? NaN)))) {
      throw Error("Use finite, increasing plan grid edges.");
    }
  }
  if (outline.some(p => !Number.isFinite(p.x) || !ys.some(y => Math.abs(y-p.y) <= 1e-6))) {
    throw Error("Fit the plan grid rows to all outline corners.");
  }
  const pieces = areaConvexPieces(outline);
  const nx = xs.length-1;
  const cells = Array<PlanGridCell | null>(nx*(ys.length-1)).fill(null);
  let sum = 0;
  for (let j=1;j<ys.length;j++) {
    const y0 = ys[j-1], y1 = ys[j];
    if (y0 === undefined || y1 === undefined) throw Error("Check the grid rows.");
    for (const piece of pieces) {
      const row = strip(piece,"y",y0,y1);
      if (row.length < 3) continue;
      const left = Math.min(...row.map(p => p.x)), right = Math.max(...row.map(p => p.x));
      for (let i=1;i<xs.length;i++) {
        const x0 = xs[i-1], x1 = xs[i];
        if (x0 === undefined || x1 === undefined || left >= x1 || right <= x0) continue;
        const polygon = strip(row,"x",x0,x1);
        const {areaMm2,centroid} = polygonAreaAndCentroid(polygon);
        if (!centroid) continue;
        const id = (j-1)*nx+i-1;
        if (cells[id]) throw Error("Refine the grid where a recess divides a cell into separate regions.");
        sum += areaMm2;
        cells[id] = {polygon,areaMm2,centroid};
      }
    }
  }
  if (!sum || Math.abs(sum-Math.abs(signedPolygonArea(outline))) > sum*1e-8) {
    throw Error("Check the clipped grid against the plan outline.");
  }
  return cells;
}
