// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { cfsDeckIndex } from "./cfs/cfs-deck-settings";
import { floorSetsByFloor } from "./wood-floor/floor-framing-settings";
import { roofSetsByRoof } from "./wood-roof/roof-framing-settings";

/**
 * What each floor and roof is framed in. A floor or a roof takes one framing
 * set: a wood set and a steel set each refuse one the other already has,
 * whichever came first, and a model that ends up with both (an import, a copy,
 * a set pointed at another floor) frames neither and says so on both. Walls
 * have the same rule in `wall-material.ts`.
 */

type Elements = Readonly<Record<string, BimElement>>;
export type HostMaterial = "wood" | "steel";
export interface HostMaterialConflict { readonly material: HostMaterial; readonly setIds: readonly string[]; readonly words: string }

const memo = new WeakMap<object, ReadonlyMap<string, readonly string[]>>();
function woodSets(elements: Elements): ReadonlyMap<string, readonly string[]> {
  const hit = memo.get(elements);
  if (hit) return hit;
  const out = new Map([...floorSetsByFloor(elements), ...roofSetsByRoof(elements)].map(([id, list]) => [id, list.map((e) => e.id)] as const));
  memo.set(elements, out);
  return out;
}

/** The other material's framing already on this floor or roof, or null. */
export function otherHostMaterial(elements: Elements, hostId: string, mine: HostMaterial): HostMaterialConflict | null {
  const material: HostMaterial = mine === "wood" ? "steel" : "wood";
  const setIds = (material === "wood" ? woodSets(elements) : cfsDeckIndex(elements)).get(hostId) ?? [];
  if (!setIds.length) return null;
  return { material, setIds, words: `${elements[hostId]?.kind === "slab" ? "floor" : "roof"} ${hostId} is already framed in ${material} by ${setIds[0]}. Delete one of them: it takes one set of framing` };
}
