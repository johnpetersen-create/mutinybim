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
 * loads only when a run pins it.
 */
import { FIRST_PARTY_ADDONS, registerCuratedVisualAssets } from "@permitzip/bim-first-party";
import { PackSet, firstPartyPackName, installFirstPartyPacks, isFirstPartyPackId, type Pack } from "@permitzip/bim-kernel/packs";
import type { ScriptAddOn } from "@permitzip/bim-script";
import { OPT_IN_ADDONS, type CarriedOptInAddOn } from "./opt-in-packs";

function words(addOn: ScriptAddOn): string {
  const name = isFirstPartyPackId(addOn.id) ? firstPartyPackName(addOn.id) : null;
  return name ? `${name} (${addOn.id}) ${addOn.version}` : `${addOn.id} ${addOn.version}`;
}

function errorWords(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Loads one pinned opt-in add-on; a problem in words when it throws or isn't the add-on the build read. */
async function loadOptIn(addOn: ScriptAddOn, entry: CarriedOptInAddOn): Promise<Pack | string> {
  let pack: unknown;
  try {
    pack = await entry.load();
  } catch (err: unknown) {
    return `${words(addOn)} (its package ${entry.package} failed to load: ${errorWords(err)})`;
  }
  const manifest = (pack as Partial<Pack> | undefined)?.manifest;
  if (manifest?.id !== entry.id || manifest.version !== entry.version || manifest.firstParty === true) return `${words(addOn)} (its package ${entry.package} no longer exports that add-on as addOnPack)`;
  return pack as Pack;
}

/**
 * Installs the run's first-party add-ons in this process and returns the
 * run's own set (its other add-ons, each loaded now). Throws, naming each
 * one, when the slice names an add-on or a version this child doesn't carry,
 * or one that fails to load: a run never goes ahead with an add-on silently
 * left out. Opt-in add-ons the slice doesn't name are never loaded.
 */
export async function installRunAddOns(addOns: readonly ScriptAddOn[], firstPartyCarried: readonly Pack[] = FIRST_PARTY_ADDONS, optInCarried: readonly CarriedOptInAddOn[] = OPT_IN_ADDONS): Promise<PackSet> {
  const problems: string[] = [];
  const firstParty: Pack[] = [];
  const own: Pack[] = [];
  for (const addOn of addOns) {
    const first = firstPartyCarried.find((p) => p.manifest.id === addOn.id);
    const optIn = first ? undefined : optInCarried.find((a) => a.id === addOn.id);
    const version = first?.manifest.version ?? optIn?.version;
    if (version === undefined) problems.push(`${words(addOn)} (this script machine doesn't carry it)`);
    else if (version !== addOn.version) problems.push(`${words(addOn)} (this script machine carries ${version}; it needs the current development image)`);
    else if (first) firstParty.push(first);
    else if (optIn) {
      const loaded = await loadOptIn(addOn, optIn);
      if (typeof loaded === "string") problems.push(loaded);
      else if (!own.includes(loaded)) own.push(loaded);
    }
  }
  if (problems.length > 0) throw new Error(`This model uses add-ons the script machine can't load, so the script wasn't run: ${problems.join("; ")}.`);
  installFirstPartyPacks(firstParty);
  registerCuratedVisualAssets();
  return PackSet.create(own);
}
