import type { Convex, P3 } from "@permitzip/bim-lint";

const { max, min, hypot } = Math;
const INF = Number.POSITIVE_INFINITY;

/** The most poses looked at for one pair. Past it nothing more is found, and nothing is proven clear. */
const MAX_POSES = 512;
/** A stretch shorter than this is looked at no closer. */
const NEAR_MM = 1e-3;

/** How far `a` is in `b`, and the way out of it: the shortest push, however thin either is. Negative while apart. `overlapMm` is the width they share, as `poseContact` has it. */
export function depthOf({ points: ap, normals: an, edges: ae }: Convex, { points: bp, normals: bn, edges: be }: Convex): { readonly mm: number; readonly overlapMm: number; readonly out: P3 } {
  let overlapMm = INF, mm = INF, x = 0, y = 0, z = 0;
  const test = (vx: number, vy: number, vz: number) => {
    const size = hypot(vx, vy, vz);
    if (!size) return;
    const nx = vx / size, ny = vy / size, nz = vz / size;
    let a0 = INF, a1 = -INF, b0 = INF, b1 = -INF;
    for (const p of ap) { const d = p.x * nx + p.y * ny + p.z * nz; a0 = min(a0, d); a1 = max(a1, d); }
    for (const p of bp) { const d = p.x * nx + p.y * ny + p.z * nz; b0 = min(b0, d); b1 = max(b1, d); }
    overlapMm = min(overlapMm, min(a1, b1) - max(a0, b0));
    if (b1 - a0 < mm) { mm = b1 - a0; x = nx; y = ny; z = nz; }
    if (a1 - b0 < mm) { mm = a1 - b0; x = -nx; y = -ny; z = -nz; }
  };
  for (const n of an) test(n.x, n.y, n.z);
  for (const n of bn) test(n.x, n.y, n.z);
  for (const u of ae) for (const v of be) test(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x);
  return { mm, overlapMm, out: { x, y, z } };
}

/** The lowest a solid comes along a direction. */
export const lowest = (c: Convex, n: P3) => { let low = INF; for (const p of c.points) low = min(low, p.x * n.x + p.y * n.y + p.z * n.z); return low; };

/** A smooth way of a solid: how far any corner goes, and the most a corner's way, by its place in the list, bows from its chord, seen along a direction. Over part of the way it bows by the square. */
export interface Way { readonly poseAt: (share: number) => Convex; readonly goesMm: number; readonly bowMm: (along: P3, corner: number) => number }

/**
 * Where a solid on its way first goes deeper than `limitMm` into one that stands still: the last share it was seen no
 * deeper, and the next one it is, within `nearMm`. Null when it is never found to. Without `nearMm`, the first it comes on.
 * Seen along one fixed way out, each corner stays between where it is at both ends of a stretch, but for its bow. When
 * that leaves it no deeper all along, the stretch is done, however near it slides. Otherwise it is halved.
 * `gaveUp` is called when null means it stopped looking, not that it never goes.
 */
export function goesDeeper({ poseAt, goesMm, bowMm }: Way, still: Convex, limitMm: number, from = 0, nearMm?: number, gaveUp?: () => void): readonly [number, number] | null {
  let poses = 0;
  /** `deep`: it is too deep at the end of the stretch. */
  const visit = (lo: number, a: Convex, hi: number, b: Convex, deep: boolean): readonly [number, number] | null => {
    if ((deep && nearMm === undefined) || (hi - lo) * goesMm <= (nearMm ?? NEAR_MM) || poses++ >= MAX_POSES) return deep ? [lo, hi] : null;
    const mid = (lo + hi) / 2, m = poseAt(mid), { mm, out } = depthOf(m, still);
    const here = lowest(m, out), part = (hi - lo) ** 2 / 4;
    // `still` ends `mm` further on this way out.
    const stays = (end: Convex) => m.points.every((p, i) => {
      const q = end.points[i] ?? p, low = min(p.x * out.x + p.y * out.y + p.z * out.z, q.x * out.x + q.y * out.y + q.z * out.z);
      return mm + here - low + bowMm(out, i) * part <= limitMm;
    });
    return (stays(a) ? null : visit(lo, a, mid, m, mm > limitMm)) ?? (stays(b) ? null : visit(mid, m, hi, b, deep));
  };
  const last = poseAt(1);
  const found = visit(from, poseAt(from), 1, last, depthOf(last, still).mm > limitMm);
  if (!found && poses > MAX_POSES) gaveUp?.();
  return found;
}

/** Pressed in less than this, two faces only touch. Tires and boxes stand on floors and slide along walls. */
const TOUCH_MM = 0.01;
/** In something by more than this already: it was put there, so it may drive out. */
export const INSIDE_MM = 1;
/** How far short of the contact it stops. */
const SHORT_MM = 0.001;
/** Deeper by less than this is only rounding. */
const ROUNDING_MM = 1e-6;

/** The share of a way after which it goes into the solid. Null when it doesn't. `deeper` looks for it deeper than this on the way from a share on, and `meets` finds where they first touch. */
export function goesIn({ mm: parked, overlapMm }: ReturnType<typeof depthOf>, lengthMm: number, deeper: (thanMm: number, from: number) => boolean, meets: () => number | null): number | null {
  if (overlapMm > INSIDE_MM) return null;
  // Touching already: it may slide along or drive away, but go no deeper.
  if (parked > -SHORT_MM * 2) return deeper(Math.max(TOUCH_MM, parked + ROUNDING_MM), 0) ? 0 : null;
  const met = meets();
  return met === null || !deeper(TOUCH_MM, met) ? null : Math.max(0, met - SHORT_MM / lengthMm);
}
