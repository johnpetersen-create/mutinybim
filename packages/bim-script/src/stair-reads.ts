// SPDX-License-Identifier: Apache-2.0
import { elementLevel, elementsOfKind, hostedIds, recordsOfKinds, slabCutKinds, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { asStair, stairGeometry, STAIR_KIND, type StairEnd } from "@permitzip/bim-pack-architecture";
import type { ModelSlice } from "./slice";

function boundSlabIds(stair: { readonly entrySlabId?: string; readonly arrivalSlabId?: string }): string[] {
  return [stair.entrySlabId, stair.arrivalSlabId].filter((id): id is string => !!id);
}

/**
 * Resolve both directions for both stair ends (lower entry and upper exit).
 * A slab-only edit can affect a stair based on another storey. For an implicit
 * top we need the story order, including intervening levels that could become
 * the next story after a height edit.
 */
export function stairArrivalDependencies(model: ModelState, subjects: readonly BimElement[]): readonly BimElement[] {
  const elements = model.elements;
  const cuts = withModelStatePacks(model, slabCutKinds);
  const slabs = new Set<string>();
  const levels = new Set<string>();
  const types = new Set<string>();
  const stairs = new Map<string, BimElement>();
  for (const el of subjects) {
    if (String(el.kind) === STAIR_KIND) stairs.set(el.id, el);
    if (el.kind === "slab") slabs.add(el.id);
    if (el.kind === "level") levels.add(el.id);
    if (el.kind === "element_type") types.add(el.id);
    if (cuts.includes(el.kind) && "hostId" in el && typeof el.hostId === "string") slabs.add(el.hostId);
  }
  if (slabs.size || levels.size || types.size) {
    const usesType = (el: BimElement | undefined) => el && "typeId" in el && typeof el.typeId === "string" && types.has(el.typeId);
    for (const el of recordsOfKinds(elements, [STAIR_KIND])) {
      const stair = asStair(el);
      const targets = stair ? boundSlabIds(stair) : [];
      if (!stair || !targets.length || stairs.has(el.id)) continue;
      const targetSlabs = targets.map(id => elements[id]);
      const readsLevel = levels.size && (!stair.topLevelId || levels.has(stair.levelId)
        || levels.has(stair.topLevelId)
        || targetSlabs.some(slab => slab && levels.has(elementLevel(elements, slab)?.id ?? "")));
      if (targets.some(id => slabs.has(id)) || readsLevel || usesType(el) || targetSlabs.some(usesType)) stairs.set(el.id, el);
    }
  }
  if (!stairs.size) return [];
  const deps = new Map<string, BimElement>();
  const add = (el: BimElement | undefined) => { if (el) deps.set(el.id, el); };
  let needStories = false;
  for (const el of stairs.values()) {
    const stair = asStair(el);
    if (!stair) continue;
    add(el);
    add(elements[stair.levelId]);
    if (stair.topLevelId) add(elements[stair.topLevelId]);
    else needStories = true;
    for (const id of boundSlabIds(stair)) slabs.add(id);
  }
  if (needStories) for (const level of elementsOfKind(elements, "level")) add(level);
  for (const id of slabs) {
    const slab = elements[id];
    if (slab?.kind !== "slab") continue;
    add(slab);
    add(elementLevel(elements, slab) ?? undefined);
    if (cuts.length) for (const child of hostedIds(elements, id)) {
      const cutter = elements[child];
      if (cutter && cuts.includes(cutter.kind)) add(cutter);
    }
  }
  return [...deps.values()];
}

/** Only a confirmed lookup or a deletion in the working copy proves absence. */
export function arrivalReadIssue(slice: ModelSlice | undefined, model: ModelState, el: BimElement, end?: string): string | undefined {
  if (!slice || slice.complete) return;
  const stair = asStair(el);
  if (!stair) return;
  const id = end === "entry" ? stair.entrySlabId : end === "exit" ? stair.arrivalSlabId : (stair.arrivalSlabId ?? stair.entrySlabId);
  if (!id) return;
  if (!stair.topLevelId && !slice.arrivalReads?.stories && !slice.reads.levels && !slice.reads.kinds?.includes("level")) {
    return "Read all levels to resolve the next story.";
  }
  if (model.elements[id] && slice.elements[id] && !slice.arrivalReads && slabCutKinds().length) {
    return "Read the stair with its slab and registered cutters, or use reads.all.";
  }
  if (!model.elements[id] && !slice.elements[id] && !slice.arrivalReads?.missingSlabs.includes(id)) {
    return "The named slab was not loaded. Read the stair and its slab again.";
  }
  return undefined;
}

/** After deleting/rehosting a cutter or changing story order, the old reader
 * may still have a defect even though the changed id is no longer a dependency.
 * Restrict this fallback to the affected stairs, never to the whole level.
 */
export function previousArrivalReaders(model: ModelState, before: ModelState["elements"], ids: ReadonlySet<string>): Set<string> {
  const priorSlabs = new Set<string>();
  const cuts = slabCutKinds();
  let levelsChanged = false;
  for (const id of ids) {
    const old = before[id];
    if (old?.kind === "level") levelsChanged = true;
    if (old && cuts.includes(old.kind) && "hostId" in old && typeof old.hostId === "string") priorSlabs.add(old.hostId);
  }
  const readers = new Set<string>();
  if (!levelsChanged && !priorSlabs.size) return readers;
  // A scoped preview may have fetched missing levels only after the edit.
  const priorLevels = new Map<string, BimElement>();
  if (levelsChanged) {
    for (const level of elementsOfKind(model.elements, "level")) if (!ids.has(level.id)) priorLevels.set(level.id, level);
    for (const id of ids) {
      const old = before[id];
      if (old?.kind === "level") priorLevels.set(id, old);
    }
  }
  const levels = Object.fromEntries(priorLevels);
  for (const el of recordsOfKinds(model.elements, [STAIR_KIND])) {
    const stair = asStair(el);
    const targets = stair ? boundSlabIds(stair) : [];
    if (!stair || !targets.length) continue;
    if (targets.some(id => priorSlabs.has(id))) readers.add(el.id);
    if (levelsChanged && !stair.topLevelId) {
      const prior = stairGeometry(stair, levels);
      if (prior && ids.has(prior.topLevelId)) readers.add(el.id);
    }
  }
  return readers;
}

export type { StairEnd };
