/**
 * `@permitzip/bim-first-party`: the MutinyBIM add-ons PermitZIP ships
 * (Electrical, Plumbing and gas, Mechanical, Fire protection), installed in every host (the
 * browser, the model server, the MCP routes, the agent worker, tests)
 * whatever the per-deployment add-on list says. One import, one call:
 * `installFirstPartyAddOns()`. Every model then opens with these packs under
 * whatever it pins.
 *
 * Round 6: each add-on is its trade's own package; the kernel carries none.
 */
import { registerFirstPartyVisualAssets } from "@permitzip/bim-kernel";
import { installFirstPartyPacks, type Pack } from "@permitzip/bim-kernel/packs";
import { ELECTRICAL_PACK as ELECTRICAL_ADDON } from "@permitzip/bim-pack-electrical/host";
import { MECHANICAL_PACK as MECHANICAL_ADDON } from "@permitzip/bim-pack-mechanical/host";
import { PLUMBING_GAS_PACK as PLUMBING_GAS_ADDON } from "@permitzip/bim-pack-plumbing/host";
import { ARCHITECTURE_PACK as ARCHITECTURE_ADDON } from "@permitzip/bim-pack-architecture";
import { STRUCTURAL_PACK as STRUCTURAL_ADDON, STRUCTURAL_VISUAL_ASSETS } from "@permitzip/bim-pack-structural";
import { CIVIL_PACK as CIVIL_ADDON } from "@permitzip/bim-pack-civil";
import { FIRE_PROTECTION_PACK as FIRE_PROTECTION_ADDON } from "./fire-protection";
import { curatedVisualAssetsForDomain } from "./curated-visual-assets";

export { ELECTRICAL_ADDON, MECHANICAL_ADDON, PLUMBING_GAS_ADDON, FIRE_PROTECTION_ADDON, ARCHITECTURE_ADDON, STRUCTURAL_ADDON, CIVIL_ADDON };
export { FIRE_PROTECTION_DISCIPLINES } from "./fire-protection";
export { fpSupplyCommand, type FpSupply } from "./fp-supply";
export { fpTeeCommand } from "./fp-tee";
export { fpDeviceType, type FpDeviceKind } from "@permitzip/bim-library";
export type { FpDevice } from "./fp-devices";
export { CURATED_VISUAL_ASSETS, CURATED_VISUAL_ASSET_ID, curatedVisualAssetsForDomain, type CuratedVisualAssetId } from "./curated-visual-assets";

const CURATED_VISUAL_ASSETS_BY_PACK = {
  electrical: curatedVisualAssetsForDomain("electrical"),
  plumbing_gas: curatedVisualAssetsForDomain("plumbing"),
  mechanical: curatedVisualAssetsForDomain("mechanical"),
  architecture: curatedVisualAssetsForDomain("architecture"),
  struct: STRUCTURAL_VISUAL_ASSETS,
  civil: curatedVisualAssetsForDomain("civil"),
} as const;

/** Register lazy first-party curated visual assets keyed by owning first-party pack ID. Idempotent. */
export function registerCuratedVisualAssets(): void {
  registerFirstPartyVisualAssets(CURATED_VISUAL_ASSETS_BY_PACK);
}

/** In first-party order: Settings › MutinyBIM library › Add-ons lists them so, and their rows join every point in this order. */
export const FIRST_PARTY_ADDONS: readonly Pack[] = [ELECTRICAL_ADDON, PLUMBING_GAS_ADDON, MECHANICAL_ADDON, FIRE_PROTECTION_ADDON, ARCHITECTURE_ADDON, STRUCTURAL_ADDON, CIVIL_ADDON];

/** Install the first-party add-ons in this process. Idempotent; refuses loudly a different pack for an id already installed. */
export function installFirstPartyAddOns(): void {
  installFirstPartyPacks(FIRST_PARTY_ADDONS);
  registerCuratedVisualAssets();
}
