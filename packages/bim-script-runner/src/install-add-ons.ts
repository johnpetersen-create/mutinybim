/**
 * Installs the add-ons a run or a lookup names, from those the process
 * carries. A run passes whole add-ons (`addons.ts`); a lookup passes the
 * catalog's rows (`lookup-child.ts`). Both refuse in the same words.
 */
import { PackSet, firstPartyPackName, installFirstPartyPacks, isFirstPartyPackId, type Pack } from "@permitzip/bim-kernel/packs";
import type { ScriptAddOn } from "@permitzip/bim-script";
import type { CarriedOptInAddOn } from "./opt-in-packs";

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
export async function installPinnedAddOns(addOns: readonly ScriptAddOn[], firstPartyCarried: readonly Pack[], optInCarried: readonly CarriedOptInAddOn[]): Promise<PackSet> {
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
  return PackSet.create(own);
}
