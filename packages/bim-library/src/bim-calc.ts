// SPDX-License-Identifier: Apache-2.0

import { derivedDemandProfileProblems, isDerivedDemandProfile, validateDemandProfile, type DemandProfile, type StoredDemandProfile } from "@permitzip/bim-calc";
import { demandProfileItemKeyIssues, type DemandProfileItem } from "./items/demand-profile";

/**
 * Demand-profile validation over `@permitzip/bim-calc`, so a library bundle's
 * `demand_profile` items are checked by the evaluator that will run them.
 * Kept out of the package index — mirroring `@permitzip/bim-library/bim-formula`
 * — so the core of `@permitzip/bim-library` stays free of runtime engine
 * dependencies and light on first-chunk browser imports.
 */

/** Plain-words problems with a stored demand profile (whole or derived); empty when valid. */
export function bimDemandProfileCheck(profile: Readonly<Record<string, unknown>>): string[] {
  if (isDerivedDemandProfile(profile as unknown as StoredDemandProfile)) {
    return derivedDemandProfileProblems(profile).map((problem) => `${problem}.`);
  }
  return validateDemandProfile(profile as unknown as DemandProfile);
}

/**
 * What is wrong with a `demand_profile` library item, in words; none when it
 * can be used. A derived profile's base is resolved where it is used (the base
 * may be a code profile an add-on registers), so only its shape is checked here.
 */
export function demandProfileItemIssues(item: DemandProfileItem): string[] {
  return [...demandProfileItemKeyIssues(item), ...bimDemandProfileCheck(item.profile).map((problem) => `its profile: ${problem}`)];
}
