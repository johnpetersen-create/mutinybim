// SPDX-License-Identifier: Apache-2.0
import { lineMeetingsOf, type BimElement } from "@permitzip/bim-kernel";

/**
 * How far a wall's plates run on past each end of its centreline: at a square
 * corner, to the other wall's outside face. `met` lists the walls that make
 * the corners, so a reader can follow them. A tee, a skewed corner and a free
 * end run on by nothing.
 */
export function wallCornerReach(elements: Readonly<Record<string, BimElement>>, wall: BimElement & { kind: "wall" }): { readonly start: number; readonly end: number; readonly met: readonly string[] } {
  const [dx, dy] = [wall.end.x - wall.start.x, wall.end.y - wall.start.y];
  const reach = { start: 0, end: 0 };
  const met: string[] = [];
  for (const m of lineMeetingsOf(elements, wall.id)?.atEnds ?? []) {
    const other = elements[m.otherId];
    if (other?.kind !== "wall" || m.otherEnd === null) continue;
    const [ox, oy] = [other.end.x - other.start.x, other.end.y - other.start.y];
    if (Math.abs(dx * ox + dy * oy) > 0.01 * Math.hypot(ox, oy) * Math.hypot(dx, dy)) continue;
    met.push(m.otherId);
    reach[m.end] = Math.max(reach[m.end], other.thickness / 2);
  }
  return { ...reach, met };
}
