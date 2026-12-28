// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import { cfsWallFramingIndex } from "./cfs/cfs-wall-settings";
import { masonryWallIndex } from "./masonry/masonry-wall-settings";
import { isWallFraming, readFramingSettings } from "./wood-framing/wall-framing-settings";

/**
 * What each wall is structured in. A wall takes one material: a wood set, a
 * steel set and a masonry set each refuse a wall another one already has,
 * whichever came first, and a model that ends up with two (an import, a copy, a
 * set pointed at another wall) frames neither and says so on both. A building
 * mixes materials wall by wall.
 */

type Elements = Readonly<Record<string, BimElement>>;
export type WallMaterial = "wood" | "steel" | "masonry";
const NAMES: Readonly<Record<WallMaterial, string>> = { wood: "framed in wood", steel: "framed in steel", masonry: "built in masonry" };

/** Every wood framing set in the model by the wall it frames. A wall framed twice keeps both: a finding says so. */
export function framingSetsByWall(elements: Elements): Map<string, BimElement[]> {
  const out = new Map<string, BimElement[]>();
  // The kind index, reused across revisions: a pass over every element on each edit is 50-160 ms at 250k.
  for (const el of elementsOfKind(elements, "component")) {
    if (!isWallFraming(el)) continue;
    const wallId = readFramingSettings(el).wallId;
    if (!wallId) continue;
    const list = out.get(wallId);
    if (list) list.push(el);
    else out.set(wallId, [el]);
  }
  for (const list of out.values()) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

const woodMemo = new WeakMap<object, Map<string, BimElement[]>>();
function woodSets(elements: Elements): Map<string, BimElement[]> {
  let hit = woodMemo.get(elements);
  if (!hit) { hit = framingSetsByWall(elements); woodMemo.set(elements, hit); }
  return hit;
}

export interface WallMaterialConflict { readonly material: WallMaterial; readonly setIds: readonly string[]; readonly words: string }

/** The other material already on this wall, or null. */
export function otherWallMaterial(elements: Elements, wallId: string, mine: WallMaterial): WallMaterialConflict | null {
  const all: readonly (readonly [WallMaterial, readonly string[]])[] = [
    ["wood", (woodSets(elements).get(wallId) ?? []).map((e) => e.id)],
    ["steel", cfsWallFramingIndex(elements).get(wallId)?.setIds ?? []],
    ["masonry", (masonryWallIndex(elements).get(wallId) ?? []).map((e) => e.id)],
  ];
  for (const [material, setIds] of all) {
    if (material !== mine && setIds.length) return { material, setIds, words: `wall ${wallId} is already ${NAMES[material]} by ${setIds[0]}. Delete one of them: a wall takes one structural material` };
  }
  return null;
}
