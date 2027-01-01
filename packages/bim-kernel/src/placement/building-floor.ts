// SPDX-License-Identifier: Apache-2.0
import type { Slab } from "../types";
import { hasSurfaceArea } from "./area-pieces";

/** A building surface can mark an inside face. Site paving cannot.
 * Older models marked site slabs by instance or type before partitioning. */
export function isBuildingSlab(slab: Slab): boolean {
  return slab.partition?.discipline !== "civil"
    && !slab.id.startsWith("site-slab-")
    && !(typeof slab.typeId === "string" && slab.typeId.startsWith("type-slab-civil"));
}

export function isBuildingSurfaceSlab(slab: Slab): boolean {
  return isBuildingSlab(slab) && hasSurfaceArea(slab.outline);
}
