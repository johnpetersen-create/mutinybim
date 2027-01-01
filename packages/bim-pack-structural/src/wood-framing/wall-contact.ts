// SPDX-License-Identifier: Apache-2.0
import { durationRatingSource } from "@permitzip/bim-kernel/rated-routes";
import type { BimElement } from "@permitzip/bim-kernel";
import { wallCornerReach } from "./wall-corner";
import { framingSetsOfWall, wallFramingOf } from "./wall-framing-from-model";
import { framingSetsByWall } from "../wall-material";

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

/** Use the same effective parameter as the architecture schedule, preserving unresolved wording. */
export function statedRating(elements: Elements, host: BimElement): string | null {
  const source = durationRatingSource(elements, host, "arch.fire_resistance", "arch.fire_rating", 4);
  return source?.numeric ? source.raw + " hour" : source?.raw ?? null;
}
export const isRatedWall = (elements: Elements, wall: BimElement): boolean => wall.kind === "wall" && statedRating(elements, wall) !== null;
/** The one framing set that stands in this wall, worked out in full and still as it was saved. Its studs and plates then speak for the wall's solid. */
export function standingFramingOf(elements: Elements, wallId: string): BimElement | null {
  const [set, second] = framingSetsOfWall(elements, wallId);
  const read = set && !second ? wallFramingOf(elements, set) : null;
  return set && read?.complete === true && !read.stale ? set : null;
}
