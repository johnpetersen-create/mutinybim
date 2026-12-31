import { add3, dot3, len3, scale3, sub3, unit3 } from "./geometry";
import type { RunPoint } from "./types";

/** Straight, square-ended cylinder. Unit axis, half-length and outside radius in model millimetres. */
export interface RunCylinder {
  readonly mid: RunPoint;
  readonly along: RunPoint;
  readonly half: number;
  readonly r: number;
}

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/**
 * How deep two round, square-ended runs overlap, mm: the least width they share seen along any direction, 0 or less
 * when they are apart. Tried along the directions that decide it for most pairs, then narrowed from the best of them.
 * With a finite threshold, stops as soon as any separating direction proves the overlap is at most that deep.
 */
export function barrelOverlapMm(a: RunCylinder, b: RunCylinder, enough = -Infinity): number {
  const d = sub3(b.mid, a.mid);
  const reach = (c: typeof a, n: RunPoint): number => {
    const k = Math.min(1, Math.abs(dot3(c.along, n)));
    return c.half * k + c.r * Math.sqrt(1 - k * k);
  };
  const at = (n: RunPoint): number => reach(a, n) + reach(b, n) - Math.abs(dot3(d, n));
  const w = cross3(a.along, b.along);
  const tries = [a.along, b.along, w, cross3(a.along, w), cross3(b.along, w), d, cross3(a.along, cross3(a.along, d)), cross3(b.along, cross3(b.along, d)), add3(a.along, b.along), sub3(a.along, b.along)]
    .filter((n) => len3(n) > 1e-6).map(unit3).map((n) => ({ n, mm: at(n) })).sort((x, y) => x.mm - y.mm);
  let least = Infinity;
  for (const start of tries.slice(0, 4)) {
    let best = start;
    for (let step = 0.3; step > 1e-5; ) {
      if (Math.min(least, best.mm) <= enough) return Math.min(least, best.mm);
      const side = unit3(cross3(best.n, Math.abs(best.n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }));
      const up = cross3(best.n, side);
      const from = best;
      for (let i = 0; i < 8; i++) {
        const n = unit3(add3(from.n, add3(scale3(side, step * Math.cos((i * Math.PI) / 4)), scale3(up, step * Math.sin((i * Math.PI) / 4)))));
        const mm = at(n);
        if (mm < best.mm) best = { n, mm };
      }
      if (best === from) step /= 2;
    }
    least = Math.min(least, best.mm);
  }
  return least;
}
