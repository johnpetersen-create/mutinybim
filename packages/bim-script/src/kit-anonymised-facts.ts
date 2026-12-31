// SPDX-License-Identifier: Apache-2.0
import {
  ANONYMISED_AREA_BANDS,
  ANONYMISED_BUILDING_TYPES,
  ANONYMISED_COUNT_BANDS,
  ANONYMISED_EUI_BANDS,
  ANONYMISED_FACTS_SCHEMA,
  ANONYMISED_REGIONS,
  ANONYMISED_STOREY_BANDS,
  ANONYMISED_WITHHELD_CATEGORIES,
  buildAnonymisedFacts,
  type AnonymisedAreaBand,
  type AnonymisedBuildingType,
  type AnonymisedBuildingTypeOutput,
  type AnonymisedCountBand,
  type AnonymisedEuiBand,
  type AnonymisedFactsOptions,
  type AnonymisedFactsPayload,
  type AnonymisedFactsReport,
  type AnonymisedFactsWithheldEntry,
  type AnonymisedFindingsSummary,
  type AnonymisedRegion,
  type AnonymisedReidentificationRisk,
  type AnonymisedStoreyBand,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { evaluateClashReport } from "./kit-checks";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * Local-only anonymised model fact sheet (#2299, first slice).
 *
 * Strictly read-only and local: previews coarse banded model facts, lists every
 * withheld category, and runs a fail-closed re-identification risk check.
 * Never mutates the model and never transmits data anywhere.
 */

export {
  ANONYMISED_AREA_BANDS,
  ANONYMISED_BUILDING_TYPES,
  ANONYMISED_COUNT_BANDS,
  ANONYMISED_EUI_BANDS,
  ANONYMISED_FACTS_SCHEMA,
  ANONYMISED_REGIONS,
  ANONYMISED_STOREY_BANDS,
  ANONYMISED_WITHHELD_CATEGORIES,
  type AnonymisedAreaBand,
  type AnonymisedBuildingType,
  type AnonymisedBuildingTypeOutput,
  type AnonymisedCountBand,
  type AnonymisedEuiBand,
  type AnonymisedFactsOptions,
  type AnonymisedFactsPayload,
  type AnonymisedFactsReport,
  type AnonymisedFactsWithheldEntry,
  type AnonymisedFindingsSummary,
  type AnonymisedRegion,
  type AnonymisedReidentificationRisk,
  type AnonymisedStoreyBand,
};

const HELPER = "documents.anonymisedFacts";

const OPTIONS = knownOptionKeys<AnonymisedFactsOptions>({
  region: true,
  buildingType: true,
  siteEui: true,
  includeFindingsSummary: true,
});

function validateSiteEuiOption(siteEui: unknown): void {
  if (siteEui === undefined || siteEui === null) return;
  if (typeof siteEui === "number") {
    if (!Number.isFinite(siteEui) || siteEui < 0) {
      throw new ScriptRunError(`${HELPER}: siteEui number must be finite and >= 0 (kWh/m2.yr).`);
    }
    return;
  }
  if (
    typeof siteEui === "object" &&
    !Array.isArray(siteEui) &&
    "kind" in siteEui &&
    "value" in siteEui &&
    typeof (siteEui as { kind: unknown }).kind === "string" &&
    typeof (siteEui as { value: unknown }).value === "number"
  ) {
    const m = siteEui as { kind: string; value: number };
    if (m.kind !== "energy_use_intensity") {
      throw new ScriptRunError(
        `${HELPER}: siteEui Measure must have kind "energy_use_intensity" (e.g. units.of("energy_use_intensity", 120, "kWh/m2.yr") or "kBtu/ft2.yr").`,
      );
    }
    if (!Number.isFinite(m.value) || m.value < 0) {
      throw new ScriptRunError(`${HELPER}: siteEui Measure must have a finite non-negative value.`);
    }
    return;
  }
  throw new ScriptRunError(
    `${HELPER}: siteEui must be a Measure of kind "energy_use_intensity", a non-negative number (kWh/m2.yr), or null.`,
  );
}

/**
 * `documents.anonymisedFacts`: generate a deterministic, strictly local
 * anonymised model fact sheet with coarse bands, explicit withheld categories,
 * and a fail-closed re-identification risk check. Never sends data anywhere.
 * Requires a complete read (`reads: { all: true }`).
 */
export function anonymisedFactsRead(ctx: ScriptContext, options: AnonymisedFactsOptions = {}): AnonymisedFactsReport {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new ScriptRunError(
      `${HELPER}: options must be an object ({ region?, buildingType?, siteEui?, includeFindingsSummary? }).`,
    );
  }
  assertKnownOptions(options, OPTIONS, HELPER);
  if (options.region !== undefined && options.region !== null && typeof options.region !== "string") {
    throw new ScriptRunError(`${HELPER}: region must be a coarse macro-region string or null.`);
  }
  if (options.buildingType !== undefined && typeof options.buildingType !== "string") {
    throw new ScriptRunError(`${HELPER}: buildingType must be a coarse typology string.`);
  }
  validateSiteEuiOption(options.siteEui);
  if (options.includeFindingsSummary !== undefined && typeof options.includeFindingsSummary !== "boolean") {
    throw new ScriptRunError(`${HELPER}: includeFindingsSummary must be a boolean.`);
  }

  return onCompleteWorking(
    ctx,
    HELPER,
    (model) => {
      const findingsCounts = options.includeFindingsSummary
        ? evaluateClashReport(model, { scope: "all", detail: "summary" }).by_severity
        : undefined;
      return buildAnonymisedFacts(model, options, findingsCounts);
    },
    `${HELPER} measures gross area, storeys, and element counts across the whole model so rarity checks stay honest. Set reads: { all: true } and run the script again.`,
  );
}
