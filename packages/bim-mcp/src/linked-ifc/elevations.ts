// SPDX-License-Identifier: Apache-2.0
import type { LinkedPointSample } from "@permitzip/bim-script";
import { vertexOffset } from "./faces";

export type Probe = Pick<LinkedPointSample, "xMm" | "yMm">;
export type Column = { hits: Pick<LinkedPointSample["hits"][number], "globalId" | "ifcClass" | "zMm">[]; partial: boolean };

/** Vertical lines against indexed, world-mm fragment triangles. Keep each
 * occurrence separate, including coincident faces from different elements. */
export class Elevations {
  readonly columns: Column[];
  // Fragment ids distinguish separate occurrences even in a file that repeats a GlobalId.
  // Index only accepted hits, and keep the worker-local ids out of the public readback.
  private readonly probes: { readonly point: Probe; readonly column: Column; readonly byOccurrence: Map<number, Column["hits"][number]> }[];
  private remaining = 1_000_000;

  constructor(points: readonly Probe[]) {
    this.probes = points.map((point) => ({ point, column: { hits: [], partial: false }, byOccurrence: new Map<number, Column["hits"][number]>() }));
    this.columns = this.probes.map(({ column }) => column);
  }

  incomplete() {
    for (const column of this.columns) column.partial = true;
  }

  add(localId: number, globalId: string, ifcClass: string, xyz: Float64Array, indices?: ArrayLike<number>) {
    const n = indices?.length ?? xyz.length / 3;
    if (!n || xyz.length % 3 || n % 3 || (this.remaining -= n / 3) < 0) return this.incomplete();
    for (let i = 0; i < n; i += 3) {
      const a = vertexOffset(xyz, indices, i), b = vertexOffset(xyz, indices, i + 1), c = vertexOffset(xyz, indices, i + 2);
      if (a === undefined || b === undefined || c === undefined) return this.incomplete();
      const x = xyz[a] ?? NaN, y = xyz[a + 1] ?? NaN, z = xyz[a + 2] ?? NaN;
      const bx = (xyz[b] ?? NaN) - x, by = (xyz[b + 1] ?? NaN) - y, bz = xyz[b + 2] ?? NaN;
      const cx = (xyz[c] ?? NaN) - x, cy = (xyz[c + 1] ?? NaN) - y, cz = xyz[c + 2] ?? NaN;
      const det = bx * cy - cx * by;
      if (!Number.isFinite(det) || !Number.isFinite(z + bz + cz)) return this.incomplete();
      if (Math.abs(det) < 1e-9) continue; // Vertical faces have no elevation over a plan area.
      for (const { point: { xMm, yMm }, column, byOccurrence } of this.probes) {
        const u = ((xMm - x) * cy - (yMm - y) * cx) / det;
        const v = (bx * (yMm - y) - by * (xMm - x)) / det;
        if (!(u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9)) continue;
        const elevation = z + u * (bz - z) + v * (cz - z);
        let hit = byOccurrence.get(localId);
        if (!hit) {
          if (column.hits.length >= 16) { column.partial = true; continue; }
          hit = { globalId, ifcClass, zMm: [] };
          byOccurrence.set(localId, hit);
          column.hits.push(hit);
        }
        // Both triangles sharing an edge can return the same intersection.
        if (hit.zMm.some(existing => Math.abs(existing - elevation) < 0.01)) continue;
        if (hit.zMm.length >= 8) { column.partial = true; continue; }
        hit.zMm.push(elevation);
        hit.zMm.sort((l, r) => l - r);
      }
    }
  }
}
