// SPDX-License-Identifier: Apache-2.0
import { hostSolidBlocks, lineJoinsOf, tiltedZ, wallBodyProfile, type BimElement, type PhaseStanding, type Wall } from "@permitzip/bim-kernel";
import { loftConvex, p3, type Convex } from "@permitzip/bim-lint";

/** A wall with its ends joined and its openings cut out: what a sheet on it can lie on. */
export function wallBodies(elements: Readonly<Record<string, BimElement>>, wall: Wall, floorMm: number, standing: PhaseStanding | null = null): Convex[] {
  const blocks = hostSolidBlocks(elements, wall, wall.height, wallBodyProfile(wall), standing);
  if (blocks) {
    return blocks.map((b) => loftConvex(b.outline.map((q) => p3(q.x, q.y, floorMm + tiltedZ(b.z0, b.tilt0, q))), b.outline.map((q) => p3(q.x, q.y, floorMm + tiltedZ(b.z1, b.tilt1, q)))));
  }
  const outline = lineJoinsOf(elements, wall.id, undefined, standing)?.outline;
  return outline ? [loftConvex(outline.map((q) => p3(q.x, q.y, floorMm)), outline.map((q) => p3(q.x, q.y, floorMm + wall.height)))] : [];
}
