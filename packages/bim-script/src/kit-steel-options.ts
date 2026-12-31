// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  cfsDeckIndex, cfsFramingChange, cfsFramingKind, cfsKeptSearch, cfsSearchValues, cfsWallFramingIndex, compareCfsFraming, previewCfsFraming,
  type CfsFloorSearch, type CfsFramingComparison, type CfsFramingPreview, type CfsRoofSearch, type CfsSearchInput, type CfsWallSearch,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.optimizeSteelFraming / previewSteelFraming / applySteelFraming: the lightest framing of one steel wall,
 * floor or roof among the choices the engineer lists. Comparing and previewing change nothing. Applying is a call of its
 * own, for one combination by its id, and records no acceptance.
 */

export type SteelWallSearch = CfsWallSearch;
export type SteelFloorSearch = CfsFloorSearch;
export type SteelRoofSearch = CfsRoofSearch;
export type SteelFramingSearch = CfsSearchInput;
export type SteelFramingComparison = CfsFramingComparison;
export type SteelFramingPreview = CfsFramingPreview;

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
function setOf(ctx: ScriptContext, call: string, id: string): BimElement {
  const elements = elementsOf(ctx);
  const own = cfsFramingKind(elements[id]) ? id : cfsWallFramingIndex(elements).get(id)?.setIds[0] ?? cfsDeckIndex(elements).get(id)?.[0];
  return elements[own ?? ""] ?? fail(call, `there is no steel framing set ${id}, and no wall, floor or roof of that id framed in steel. Read components in the script's reads.`);
}
/** The search given, or the one kept on the set. */
function searchOf(call: string, el: BimElement, search: SteelFramingSearch | undefined): SteelFramingSearch {
  if (search) return search;
  const { kept, problems } = cfsKeptSearch(el);
  return (kept?.search as SteelFramingSearch | undefined) ?? fail(call, problems[0] ? `${el.id}: ${problems[0]}.` : `${el.id} keeps no search. Give one.`);
}

export const steelOptions = {
  /** Compare the framing that a search's choices make, by the weight of all its steel. Nothing changes. Leave search out to use the one kept on the set. */
  optimizeSteelFraming(ctx: ScriptContext, idOrHost: string, search?: SteelFramingSearch): SteelFramingComparison {
    const call = "structural.optimizeSteelFraming";
    const el = setOf(ctx, call, idOrHost);
    const r = compareCfsFraming(elementsOf(ctx), el, searchOf(call, el, search), unitsOf(ctx));
    return "refused" in r ? fail(call, r.refused) : r;
  },
  /** What putting one combination on the framing would change: sizes, members, weight, reactions, the worst check, and what is left to settle. Nothing changes. */
  previewSteelFraming(ctx: ScriptContext, idOrHost: string, id: string, search?: SteelFramingSearch): SteelFramingPreview {
    const call = "structural.previewSteelFraming";
    const el = setOf(ctx, call, idOrHost);
    const r = previewCfsFraming(elementsOf(ctx), el, searchOf(call, el, search), id, unitsOf(ctx));
    return "refused" in r ? fail(call, r.refused) : r;
  },
  /** Put one combination that passes on the framing. Refused when the framing or the search is no longer what basis was compared from. Records no acceptance, and an earlier one goes stale. keep stores the search, for the schedule of choices. It is stored anyway where the choice stands on something stated for the framing before it, so that the reason stays with the framing. It never takes the place of another kept search without keep. */
  applySteelFraming(ctx: ScriptContext, idOrHost: string, options: { readonly id: string; readonly basis: string; readonly search?: SteelFramingSearch; readonly keep?: boolean }): string {
    const call = "structural.applySteelFraming";
    assertKnownOptions(options, knownOptionKeys<typeof options>({ id: true, basis: true, search: true, keep: true }), call);
    const el = setOf(ctx, call, idOrHost);
    const r = cfsFramingChange(elementsOf(ctx), el, searchOf(call, el, options.search), options.id, options.basis, unitsOf(ctx));
    if ("refused" in r) return fail(call, r.refused);
    // The reason a stated strength holds is in the search. Keeping that over another search is the caller's to ask for.
    const other = options.search && !options.keep && r.carried.length ? cfsKeptSearch(el).kept : null;
    if (other && JSON.stringify(other.search) !== JSON.stringify(r.keep.search)) return fail(call, `${el.id} keeps another search for its schedule, and this choice stands on carries, whose reasons have to stay with the framing. Give keep: true to keep this search in its place.`);
    const kept = options.keep || r.carried.length ? cfsSearchValues(r.keep) : { values: {} };
    if ("refused" in kept) return fail(call, kept.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: { ...r.values, ...kept.values } });
    return el.id;
  },
  /** Keep a search on the framing for its schedule of choices, or null to drop it. Changes no framing. */
  keepSteelFramingSearch(ctx: ScriptContext, idOrHost: string, search: SteelFramingSearch | null): void {
    const call = "structural.keepSteelFramingSearch";
    const el = setOf(ctx, call, idOrHost);
    if (search) { const r = compareCfsFraming(elementsOf(ctx), el, search, unitsOf(ctx)); if ("refused" in r) fail(call, r.refused); }
    const kept = cfsSearchValues(search ? { search: { ...search } } : null);
    if ("refused" in kept) return fail(call, kept.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: kept.values });
  },
};
