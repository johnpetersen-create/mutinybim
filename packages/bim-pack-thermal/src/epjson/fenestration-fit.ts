// SPDX-License-Identifier: Apache-2.0

import type { Vec3 } from "@permitzip/bim-kernel";

/** A side of a sub-surface moved by more than this (mm) counts as cut to fit. */
const FIT_TOL_MM = 1;
/** A sub-surface farther than this (mm) from its base surface's plane is left as it is. */
const PLANE_TOL_MM = 5;

/** The part of a door or window that EnergyPlus can take on its base surface. */
export type SubSurfaceFit =
  | { readonly kind: "inside"; readonly verticesMm: readonly Vec3[] }
  | { readonly kind: "clipped"; readonly verticesMm: readonly Vec3[]; readonly areaM2: number }
  | { readonly kind: "outside" };

interface UZ {
  readonly u: number;
  readonly z: number;
}

/** Lowest top and highest bottom of a wall face over [lo, hi]: where a vertical line meets its outline. */
function verticalBand(base: readonly UZ[], lo: number, hi: number): { readonly bottom: number; readonly top: number } | null {
  const stations = [lo, hi, ...base.map((p) => p.u).filter((u) => u > lo && u < hi)];
  const last = base.at(-1);
  if (!last) return null;
  let bottom = -Infinity;
  let top = Infinity;
  for (const u of stations) {
    let zMin = Infinity;
    let zMax = -Infinity;
    let previous = last;
    for (const q of base) {
      const p = previous;
      previous = q;
      const uLo = Math.min(p.u, q.u);
      const uHi = Math.max(p.u, q.u);
      if (u < uLo - FIT_TOL_MM / 10 || u > uHi + FIT_TOL_MM / 10) continue;
      if (uHi - uLo < 1e-6) {
        zMin = Math.min(zMin, p.z, q.z);
        zMax = Math.max(zMax, p.z, q.z);
        continue;
      }
      const t = Math.max(0, Math.min(1, (u - p.u) / (q.u - p.u)));
      const z = p.z + (q.z - p.z) * t;
      zMin = Math.min(zMin, z);
      zMax = Math.max(zMax, z);
    }
    if (zMin > zMax) return null;
    bottom = Math.max(bottom, zMin);
    top = Math.min(top, zMax);
  }
  return { bottom, top };
}

/**
 * Fit a rectangular door or window to its vertical base wall surface, which
 * EnergyPlus requires to contain it. The rectangle (sill along the wall, then
 * head) is cut to the widest band of the wall it can fill: its ends to the
 * wall's ends, its head to the lowest point of the wall's top over its width
 * (a room's ceiling, a sloped roof), its sill to the highest point of the
 * bottom. Vertex order, and so the outward winding, is kept.
 *
 * Returns `inside` when it already fits (within 1 mm), `clipped` with the new
 * vertices and area, or `outside` when no part of it is on the surface. A
 * sub-surface that is not a vertical rectangle in the base's plane, or a base
 * that is not a vertical wall, is returned `inside` as it is.
 */
export function fitSubSurfaceToBase(baseMm: readonly Vec3[], subMm: readonly Vec3[]): SubSurfaceFit {
  const asIs: SubSurfaceFit = { kind: "inside", verticesMm: subMm };
  if (subMm.length !== 4 || baseMm.length < 3) return asIs;
  const [s0, s1, s2, s3] = subMm as readonly [Vec3, Vec3, Vec3, Vec3];
  const dx = s1[0] - s0[0];
  const dy = s1[1] - s0[1];
  const width = Math.hypot(dx, dy);
  if (width < FIT_TOL_MM) return asIs;
  const ax = dx / width;
  const ay = dy / width;
  // A vertical rectangle: sill s0 -> s1 level, head s2 / s3 straight above them.
  const isRect =
    Math.abs(s1[2] - s0[2]) < FIT_TOL_MM &&
    Math.abs(s2[2] - s3[2]) < FIT_TOL_MM &&
    Math.hypot(s2[0] - s1[0], s2[1] - s1[1]) < FIT_TOL_MM &&
    Math.hypot(s3[0] - s0[0], s3[1] - s0[1]) < FIT_TOL_MM;
  if (!isRect) return asIs;
  // The base must be a vertical face in the same plane: every vertex on the sill's line in plan.
  for (const p of baseMm) {
    if (Math.abs(-(p[0] - s0[0]) * ay + (p[1] - s0[1]) * ax) > PLANE_TOL_MM) return asIs;
  }
  const base: UZ[] = baseMm.map((p) => ({ u: (p[0] - s0[0]) * ax + (p[1] - s0[1]) * ay, z: p[2] }));
  const bMin = Math.min(...base.map((p) => p.u));
  const bMax = Math.max(...base.map((p) => p.u));
  if (bMax - bMin < FIT_TOL_MM) return asIs;

  const zSill = Math.min(s0[2], s2[2]);
  const zHead = Math.max(s0[2], s2[2]);
  const lo = Math.max(0, bMin);
  const hi = Math.min(width, bMax);
  if (hi - lo < FIT_TOL_MM) return { kind: "outside" };
  const band = verticalBand(base, lo, hi);
  if (!band) return { kind: "outside" };
  const sill = Math.max(zSill, band.bottom);
  const head = Math.min(zHead, band.top);
  if (head - sill < FIT_TOL_MM) return { kind: "outside" };
  if (lo < FIT_TOL_MM && hi > width - FIT_TOL_MM && sill - zSill < FIT_TOL_MM && zHead - head < FIT_TOL_MM) return asIs;

  const at = (u: number, z: number): Vec3 => [s0[0] + ax * u, s0[1] + ay * u, z];
  return {
    kind: "clipped",
    verticesMm: [at(lo, sill), at(hi, sill), at(hi, head), at(lo, head)],
    areaM2: ((hi - lo) * (head - sill)) / 1e6,
  };
}

/** How far in from its base's edge a skylight's corner is written, mm. */
const EDGE_INSET_MM = 2;

/**
 * A roof opening's corners, with any on an edge of its base moved in by
 * `EDGE_INSET_MM`. A skylight across a ridge has a side on the edge of both
 * slopes. With the sun low over one of them, EnergyPlus 26.1 then reports that
 * the base does not surround it.
 */
export function offBaseEdges(baseMm: readonly Vec3[], subMm: readonly Vec3[]): readonly Vec3[] {
  const mean = (k: 0 | 1 | 2): number => subMm.reduce((sum, v) => sum + v[k], 0) / subMm.length;
  const middle: Vec3 = [mean(0), mean(1), mean(2)];
  const away = (v: Vec3, a: Vec3, b: Vec3): number => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const av = [v[0] - a[0], v[1] - a[1], v[2] - a[2]] as const;
    const t = Math.max(0, Math.min(1, (av[0] * ab[0] + av[1] * ab[1] + av[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1)));
    return Math.hypot(av[0] - ab[0] * t, av[1] - ab[1] * t, av[2] - ab[2] * t);
  };
  return subMm.map((v) => {
    if (!baseMm.some((a, i) => away(v, a, baseMm[(i + 1) % baseMm.length] as Vec3) < EDGE_INSET_MM / 2)) return v;
    const reach = Math.hypot(v[0] - middle[0], v[1] - middle[1], v[2] - middle[2]);
    const t = reach > 0 ? Math.min(1, (EDGE_INSET_MM * Math.SQRT2) / reach) : 0;
    return [v[0] + (middle[0] - v[0]) * t, v[1] + (middle[1] - v[1]) * t, v[2] + (middle[2] - v[2]) * t];
  });
}
