import { wallBaseAtMm, type BimElement } from "@permitzip/bim-kernel";
import { wallHeightsAt } from "../shapes";
import type { Aabb } from "./convex";

/** A wall's base at its midpoint, from its indexed box, which starts at the wall's lowest base. */
export function middleBase(wall: Extract<BimElement, { kind: "wall" }>, box: Aabb): number {
  return wallHeightsAt(wall, { box }, Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) / 2).baseMm;
}

/** The base a hosted cut's heights are measured from. `wallBase` is the wall's
 * base at its midpoint. Preserve its world level and use the same station as
 * the kernel for each cut. */
export function voidBase(wall: Extract<BimElement, { kind: "wall" }>, wallBase: number, length: number, profile: readonly { x: number }[]): number {
  let lo = Infinity, hi = -Infinity;
  for (const p of profile) {
    lo = Math.min(lo, p.x);
    hi = Math.max(hi, p.x);
  }
  return wallBase - wallBaseAtMm(wall, length / 2) + wallBaseAtMm(wall, (lo + hi) / 2);
}

/** An open void's extent on the wall face, in the host's frame. */
export function voidBox(v: { readonly profile: readonly { x: number; y: number }[] }): { x0: number; x1: number; y0: number; y1: number } {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of v.profile) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  return { x0, x1, y0, y1 };
}
