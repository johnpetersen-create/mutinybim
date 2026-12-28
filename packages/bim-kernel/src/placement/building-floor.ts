// SPDX-License-Identifier: Apache-2.0
import type { Slab } from "../types";

/** A building surface can mark an inside face. Site paving cannot.
 * Older models marked site slabs by instance or type before partitioning. */
export function isBuildingSurfaceSlab(slab: Slab): boolean {
  return slab.outline.length >= 3
    && slab.partition?.discipline !== "civil"
    && !slab.id.startsWith("site-slab-")
    && !(typeof slab.typeId === "string" && slab.typeId.startsWith("type-slab-civil"));
}
