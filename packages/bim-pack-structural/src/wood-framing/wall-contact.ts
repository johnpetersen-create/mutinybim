// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { wallCornerReach } from "./wall-corner";
import { framingSetsByWall } from "../wall-material";
import { wallFramingOf } from "./wall-framing-from-model";

type Elements = Readonly<Record<string, BimElement>>;

/** What floor and roof framing may touch in the walls near it. */
export interface WallContact {
  /** Whether this wall's own framing is worked out in full: its studs and plates are then checked, not the wall's solid. */
  readonly framed: (wallId: string) => boolean;
  /** Listed walls, the walls that make square corners with them, and the framing of both: what a seat cut sits down over. */
  readonly bearings: ReadonlySet<string>;
}

export function wallContactOf(elements: Elements, supports: readonly string[]): WallContact {
  const byWall = framingSetsByWall(elements);
  const walls = new Set<string>();
  for (const id of supports) {
    const wall = elements[id];
    if (wall?.kind !== "wall") continue;
    walls.add(id);
    for (const met of wallCornerReach(elements, wall).met) walls.add(met);
  }
  return {
    framed: (wallId) => {
      const [set, second] = byWall.get(wallId) ?? [];
      return set !== undefined && !second && wallFramingOf(elements, set)?.complete === true;
    },
    bearings: new Set([...walls, ...[...walls].flatMap((id) => (byWall.get(id) ?? []).map((s) => s.id))]),
  };
}

/** What to do about a girder, a post or a rafter that runs into a framed wall's studs or plates. */
export const FRAMED_WALL_HINT = "open the wall's studs and plates for it (post or stud pack under it, tie across the plates), or stop it short";
