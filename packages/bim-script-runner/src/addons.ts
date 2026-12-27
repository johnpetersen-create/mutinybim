/**
 * The add-ons the sealed script child carries (bundled into
 * `script-child.cjs.bundle`) and how it installs the ones a run names. The child
 * starts with a bare kernel: no trade knows duct, pipe or wire until its
 * add-on is installed, so a run installs exactly the add-ons its slice names
 * (`ModelSlice.addOns`, the model's set as the host resolved it) and the
 * kernel decides each edit as the model server will.
 *
 * It carries the first-party trades (`@permitzip/bim-first-party`) plus the
 * opt-in add-ons the build lists (`opt-in.ts`, #447). An opt-in add-on's code
 * loads only when a run pins it, or when the build asks for the lookup catalog.
 */
import { FIRST_PARTY_ADDONS, registerCuratedVisualAssets } from "@permitzip/bim-first-party";
import type { Pack, PackSet } from "@permitzip/bim-kernel/packs";
import type { ScriptAddOn } from "@permitzip/bim-script";
import { REFERENCE_SOURCE, buildLookupCatalog, type LookupCatalog } from "@permitzip/bim-script/lookup";
import { installPinnedAddOns } from "./install-add-ons";
import { OPT_IN_ADDONS, type CarriedOptInAddOn } from "./opt-in-packs";

/** Installs the run's add-ons (`installPinnedAddOns`) from those this child carries. */
export async function installRunAddOns(addOns: readonly ScriptAddOn[], firstPartyCarried: readonly Pack[] = FIRST_PARTY_ADDONS, optInCarried: readonly CarriedOptInAddOn[] = OPT_IN_ADDONS): Promise<PackSet> {
  const packs = await installPinnedAddOns(addOns, firstPartyCarried, optInCarried);
  registerCuratedVisualAssets();
  return packs;
}

/** The reference's catalog, for the program that answers lookups (`build.ts`). */
export function lookupCatalog(): Promise<LookupCatalog> {
  return buildLookupCatalog(REFERENCE_SOURCE, FIRST_PARTY_ADDONS, OPT_IN_ADDONS);
}
