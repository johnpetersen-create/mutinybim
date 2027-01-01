// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel/types";

export const FLOOR_WEIGHT_KEY = "struct.deck_self_weight";

/** The structural load path reads a slab as a deck only when its span is supplied. */
export function isOneWayFloor(element: BimElement): boolean {
  return element.kind === "slab" && element.placement?.kind === "area" && element.placement.spanDirectionDeg !== undefined;
}
