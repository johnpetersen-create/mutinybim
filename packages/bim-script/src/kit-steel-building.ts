// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  cfsBuildingChange, cfsBuildingValues, cfsKeptBuilding, cfsKeptSearch, cfsSearchValues, cfsSetsOnPath, compareCfsBuilding, gravityTransferSets, isGravityTransfer, previewCfsBuilding,
  type CfsBuildingComparison, type CfsBuildingPreview, type CfsBuildingSearch, type CfsKeptBuilding,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.steelSetsOnPath / optimizeSteelBuilding / previewSteelBuilding / applySteelBuilding: steel roofs, floors
 * and the walls under them, chosen together along a gravity path. Comparing and previewing change nothing. Applying is
 * a call of its own, for one configuration by its id, and records no acceptance.
 */

export type SteelBuildingSearch = CfsBuildingSearch;
export type SteelBuildingComparison = CfsBuildingComparison;
export type SteelBuildingPreview = CfsBuildingPreview;
export type SteelSetOnPath = ReturnType<typeof cfsSetsOnPath>[number];

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
function pathOf(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  if (el && isGravityTransfer(el)) return el;
  const had = gravityTransferSets(elementsOf(ctx)).map((p) => p.id);
  return fail(call, `there is no gravity transfer set ${id}. ${had.length ? `There is ${had.slice(0, 6).join(", ")}.` : "Make one with structural.gravityTransfer, and read components."}`);
}
/** The search given, or the one kept on the path. */
function searchOf(call: string, path: BimElement, search: SteelBuildingSearch | undefined): SteelBuildingSearch | CfsKeptBuilding["search"] {
  if (search) return search;
  const { kept, problems } = cfsKeptBuilding(path);
  return kept?.search ?? fail(call, problems[0] ? `${path.id}: ${problems[0]}.` : `${path.id} keeps no search. Give one.`);
}

export const steelBuilding = {
  /** The steel framing a gravity path passes, from the top down: what carries what, and which walls take their loads from the path. */
  steelSetsOnPath(ctx: ScriptContext, path: string): readonly SteelSetOnPath[] {
    return cfsSetsOnPath(elementsOf(ctx), pathOf(ctx, "structural.steelSetsOnPath", path));
  },
  /** Compare steel framing of several sets chosen together, each wall checked under what is chosen over it, by the weight of all their steel. Nothing changes. Leave search out to use the one kept on the path. */
  optimizeSteelBuilding(ctx: ScriptContext, path: string, search?: SteelBuildingSearch): SteelBuildingComparison {
    const call = "structural.optimizeSteelBuilding";
    const el = pathOf(ctx, call, path);
    const r = compareCfsBuilding(elementsOf(ctx), el, searchOf(call, el, search), unitsOf(ctx));
    return "refused" in r ? fail(call, r.refused) : r;
  },
  /** What putting one configuration on would change in each set, in the loads each wall gets and in what reaches the supports, and what is left to settle. Nothing changes. */
  previewSteelBuilding(ctx: ScriptContext, path: string, id: string, search?: SteelBuildingSearch): SteelBuildingPreview {
    const call = "structural.previewSteelBuilding";
    const el = pathOf(ctx, call, path);
    const r = previewCfsBuilding(elementsOf(ctx), el, searchOf(call, el, search), id, unitsOf(ctx));
    return "refused" in r ? fail(call, r.refused) : r;
  },
  /** Put one configuration that passes on every set it changes, together. Refused when the path, anything on it or the search is no longer what basis was compared from. Records no acceptance, and earlier ones go stale. keep stores the search on the path, for its schedule. Returns the sets changed. */
  applySteelBuilding(ctx: ScriptContext, path: string, options: { readonly id: string; readonly basis: string; readonly search?: SteelBuildingSearch; readonly keep?: boolean }): readonly string[] {
    const call = "structural.applySteelBuilding";
    assertKnownOptions(options, knownOptionKeys<typeof options>({ id: true, basis: true, search: true, keep: true }), call);
    const elements = elementsOf(ctx);
    const el = pathOf(ctx, call, path);
    const search = searchOf(call, el, options.search);
    const r = cfsBuildingChange(elements, el, search, options.id, options.basis, unitsOf(ctx));
    if ("refused" in r) return fail(call, r.refused);
    const had = cfsKeptBuilding(el).kept;
    // What a set had before the first change made from this path stays what it had first.
    const first = Object.fromEntries(r.sets.map(({ set, keep: { search: _, ...now } }) => [set, had?.first?.[set] ?? now]));
    const stored = options.keep || (had && !options.search) ? cfsBuildingValues({ search: { ...search }, first: { ...had?.first, ...first } }) : null;
    if (stored && "refused" in stored) return fail(call, stored.refused);
    // The reason a stated strength holds is in the set's own search, and stays with the set.
    const edits = r.sets.map((s) => {
      const target = elements[s.set] ?? fail(call, `${s.set} is not in the model.`);
      const other = s.carried.length ? cfsKeptSearch(target).kept : null;
      if (other && JSON.stringify(other.search) !== JSON.stringify(s.keep.search)) return fail(call, `${s.set} keeps another search for its own schedule, and this choice stands on carries, whose reasons have to stay with the framing. Drop that search first with structural.keepSteelFramingSearch(ctx, "${s.set}", null).`);
      const kept = s.carried.length ? cfsSearchValues(s.keep) : { values: {} };
      return "refused" in kept ? fail(call, `${s.set}: ${kept.refused}`) : { id: target.id, values: { ...s.values, ...kept.values } };
    });
    for (const e of edits) ctx.edit({ type: "set_element_values", elementIds: [e.id], values: e.values });
    if (stored) ctx.edit({ type: "set_element_values", elementIds: [el.id], values: stored.values });
    return edits.map((e) => e.id);
  },
  /** Keep a search on the path for its schedule, or null to drop it. Changes no framing. */
  keepSteelBuildingSearch(ctx: ScriptContext, path: string, search: SteelBuildingSearch | null): void {
    const call = "structural.keepSteelBuildingSearch";
    const el = pathOf(ctx, call, path);
    if (search) { const r = compareCfsBuilding(elementsOf(ctx), el, search, unitsOf(ctx)); if ("refused" in r) fail(call, r.refused); }
    const kept = cfsBuildingValues(search ? { search: { ...search } } : null);
    if ("refused" in kept) return fail(call, kept.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: kept.values });
  },
};
