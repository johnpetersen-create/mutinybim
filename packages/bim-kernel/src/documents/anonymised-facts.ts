// SPDX-License-Identifier: Apache-2.0
import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { kindRowOf } from "../kinds/rows";
import { modelLevels } from "../levels";
import { projectLayerSets } from "../materials/project";
import { withDefaultModelStatePacks } from "../packs/scope";
import { designMetricsEnergy, designMetricsOf } from "../qto/design-metrics";
import { isBuildingStoryLevel } from "../routing/levels-across";
import { elementsOfKind, isLiveElement } from "../store";
import type { BimElement, ModelState } from "../types";

/**
 * Local-only anonymised model fact sheet (#2299, first slice).
 *
 * Reads a complete model state and emits coarse banded summary facts with zero
 * geometry, coordinates, addresses, CRS, names, IDs, free-text fields, notes,
 * prices, or exact quantities. Runs a fail-closed re-identification check and
 * never transmits data anywhere.
 */

export const ANONYMISED_FACTS_SCHEMA = "mutinybim-anonymised-facts/1" as const;

export const ANONYMISED_REGIONS = [
  "US-Northeast",
  "US-Midwest",
  "US-South",
  "US-West",
  "EU-North",
  "EU-Central",
  "EU-South",
  "UK",
  "CA",
  "AU",
  "APAC",
] as const;
export type AnonymisedRegion = (typeof ANONYMISED_REGIONS)[number];

export const ANONYMISED_BUILDING_TYPES = [
  "office",
  "residential",
  "multifamily",
  "retail",
  "warehouse",
  "education",
  "healthcare",
  "civic",
  "mixed_use",
  "industrial",
  "hospitality",
  "other",
] as const;
export type AnonymisedBuildingType = (typeof ANONYMISED_BUILDING_TYPES)[number];
export type AnonymisedBuildingTypeOutput = AnonymisedBuildingType | "unspecified";

export const ANONYMISED_AREA_BANDS = [
  "<250_m2",
  "250_to_1000_m2",
  "1000_to_5000_m2",
  "5000_to_15000_m2",
  "15000_to_50000_m2",
  ">=50000_m2",
] as const;
export type AnonymisedAreaBand = (typeof ANONYMISED_AREA_BANDS)[number];

export const ANONYMISED_STOREY_BANDS = [
  "1",
  "2_to_3",
  "4_to_6",
  "7_to_12",
  "13_to_19",
  ">=20",
] as const;
export type AnonymisedStoreyBand = (typeof ANONYMISED_STOREY_BANDS)[number];

export const ANONYMISED_COUNT_BANDS = [
  "0",
  "1_to_9",
  "10_to_49",
  "50_to_199",
  "200_to_999",
  "1000_to_4999",
  ">=5000",
] as const;
export type AnonymisedCountBand = (typeof ANONYMISED_COUNT_BANDS)[number];

export const ANONYMISED_EUI_BANDS = [
  "<50_kwh_m2_yr",
  "50_to_100_kwh_m2_yr",
  "100_to_150_kwh_m2_yr",
  "150_to_250_kwh_m2_yr",
  "250_to_400_kwh_m2_yr",
  ">=400_kwh_m2_yr",
] as const;
export type AnonymisedEuiBand = (typeof ANONYMISED_EUI_BANDS)[number];

export type AnonymisedReidentificationRisk = "low" | "refused";

export interface AnonymisedFactsWithheldEntry {
  readonly field: string;
  readonly reason: string;
}

export interface AnonymisedFindingsCounts {
  readonly error: number;
  readonly warning: number;
  readonly info: number;
}

export interface AnonymisedFindingsSummary {
  readonly error: AnonymisedCountBand;
  readonly warning: AnonymisedCountBand;
  readonly info: AnonymisedCountBand;
}

export interface AnonymisedFactsOptions {
  /** Coarse macro-region allowlist tag (or null). Specific addresses, postal codes, or coordinates trigger refusal. */
  readonly region?: string | null;
  /** Coarse typology from the fixed allowlist. Omitted: inferred coarsely from occupancy/use tags or "unspecified". */
  readonly buildingType?: string;
  /** Optional site EUI (Measure of kind energy_use_intensity, bare kWh/m2.yr number, or null to omit). */
  readonly siteEui?: Measure | number | null;
  /** Include coarse banded counts of model findings by severity only (never element IDs or messages). */
  readonly includeFindingsSummary?: boolean;
}

export interface AnonymisedFactsPayload {
  readonly schema: typeof ANONYMISED_FACTS_SCHEMA;
  readonly buildingType: AnonymisedBuildingTypeOutput;
  readonly region: AnonymisedRegion | null;
  readonly grossAreaBand: AnonymisedAreaBand;
  readonly areaByUseBands: Readonly<Record<string, AnonymisedAreaBand>>;
  readonly storeyBand: AnonymisedStoreyBand;
  readonly assemblyTypeCountBand: AnonymisedCountBand;
  readonly assemblyCountsByCategory: Readonly<Record<string, AnonymisedCountBand>>;
  readonly elementCountBandsByClass: Readonly<Record<string, AnonymisedCountBand>>;
  readonly siteEuiBand: AnonymisedEuiBand | null;
  readonly findingsSummary?: AnonymisedFindingsSummary;
}

export interface AnonymisedFactsReport {
  readonly schema: typeof ANONYMISED_FACTS_SCHEMA;
  readonly reidentificationRisk: AnonymisedReidentificationRisk;
  readonly refusalReasons: readonly string[];
  readonly facts: AnonymisedFactsPayload | null;
  readonly json: string | null;
  readonly digest: string | null;
  readonly withheld: readonly AnonymisedFactsWithheldEntry[];
}

export const ANONYMISED_WITHHELD_CATEGORIES: readonly AnonymisedFactsWithheldEntry[] = [
  {
    field: "geometry_and_coordinates",
    reason: "All 2D/3D geometry, outlines, coordinates, bounding boxes, and elevations are excluded.",
  },
  {
    field: "names_and_identities",
    reason: "Project, model, client, author, firm, level, space, sheet, view, assembly, and element names are excluded.",
  },
  {
    field: "site_location_and_crs",
    reason: "Street addresses, postal codes, site parcels, georeferencing, survey benchmarks, and coordinate reference systems are excluded; only an optional coarse macro-region tag is kept.",
  },
  {
    field: "identifiers_and_links",
    reason: "Model IDs, revision numbers, element IDs, IFC GlobalIds, file digests, URLs, and external links are excluded.",
  },
  {
    field: "free_text_and_notes",
    reason: "Public notes, private notes, markup text, questions, descriptions, custom parameters, and unallowlisted use labels are excluded.",
  },
  {
    field: "pricing_and_cost_books",
    reason: "All unit costs, cost books, estimates, budgets, procurement records, and financial figures are excluded.",
  },
  {
    field: "exact_quantities",
    reason: "Exact floor areas, storey counts, element counts, assembly counts, finding counts, and exact energy use intensity values are replaced with coarse bands.",
  },
];

const REGION_SET: ReadonlySet<string> = new Set(ANONYMISED_REGIONS);
const BUILDING_TYPE_SET: ReadonlySet<string> = new Set(ANONYMISED_BUILDING_TYPES);

/** Minimum physical elements required before a model is considered non-stub. */
const MIN_PHYSICAL_ELEMENTS = 5;
const MEGAPROJECT_M2 = 50_000;
const SPECIALTY_LARGE_M2 = 10_000;
const HIGH_RISE_STOREYS = 20;
const SUPERTALL_STOREYS = 40;
const RARE_SPECIALTY_TYPES: ReadonlySet<string> = new Set(["healthcare", "civic"]);

/** Neutral physical kinds allowed to appear as coarse class keys. */
const ALLOWED_PHYSICAL_CLASSES: ReadonlySet<string> = new Set([
  "wall",
  "slab",
  "roof",
  "beam",
  "column",
  "footing",
  "opening",
  "stair",
  "railing",
  "ceiling",
  "space",
  "room",
  "part",
  "component",
  "run_segment",
  "run_fitting",
  "riser_segment",
  "load_point",
]);

/** Physical datum/helper kinds excluded from building-element counts. */
const EXCLUDED_DATUM_KINDS: ReadonlySet<string> = new Set([
  "level",
  "grid",
  "mounting_plane",
  "space_separator",
  "zone",
]);

/** Specific-location cues (digits/postal codes, commas, street suffixes, coordinate symbols). */
const SPECIFIC_LOCATION_RE = /\d|,|°|\b(?:st|street|ave|avenue|rd|road|blvd|boulevard|ln|lane|dr|drive|way|pl|place|ct|court|suite|ste|apt|po\s+box|zip)\b/i;

/** Coarse mapping from modeled occupancy/use tags to fixed allowlist typologies (never echoes raw tags). */
const USE_MAP: readonly (readonly [RegExp, AnonymisedBuildingType])[] = [
  [/^(?:office|business|b|b-?1|b-?2|workplace|studio|coworking)$/i, "office"],
  [/^(?:residential|single[_ -]?family|dwelling|house|r-?3|r-?4)$/i, "residential"],
  [/^(?:multifamily|multi[_ -]?family|apartment|apartments|condo|condominium|r-?2)$/i, "multifamily"],
  [/^(?:retail|mercantile|store|shop|commercial[_ -]?retail|m)$/i, "retail"],
  [/^(?:warehouse|storage|logistics|distribution|s-?1|s-?2)$/i, "warehouse"],
  [/^(?:education|educational|school|classroom|university|college|e)$/i, "education"],
  [/^(?:healthcare|health[_ -]?care|hospital|clinic|medical|i-?2)$/i, "healthcare"],
  [/^(?:civic|assembly|library|museum|courthouse|government|municipal|a-?[1-5])$/i, "civic"],
  [/^(?:industrial|factory|manufacturing|workshop|f-?[12])$/i, "industrial"],
  [/^(?:hospitality|hotel|motel|lodging|hostel|r-?1)$/i, "hospitality"],
  [/^(?:mixed[_ -]?use)$/i, "mixed_use"],
];

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function bandAreaM2(areaM2: number): AnonymisedAreaBand {
  if (areaM2 < 250) return "<250_m2";
  if (areaM2 < 1000) return "250_to_1000_m2";
  if (areaM2 < 5000) return "1000_to_5000_m2";
  if (areaM2 < 15000) return "5000_to_15000_m2";
  if (areaM2 < 50000) return "15000_to_50000_m2";
  return ">=50000_m2";
}

export function bandStoreys(storeys: number): AnonymisedStoreyBand {
  if (storeys <= 1) return "1";
  if (storeys <= 3) return "2_to_3";
  if (storeys <= 6) return "4_to_6";
  if (storeys <= 12) return "7_to_12";
  if (storeys <= 19) return "13_to_19";
  return ">=20";
}

export function bandCount(count: number): AnonymisedCountBand {
  if (count <= 0) return "0";
  if (count <= 9) return "1_to_9";
  if (count <= 49) return "10_to_49";
  if (count <= 199) return "50_to_199";
  if (count <= 999) return "200_to_999";
  if (count <= 4999) return "1000_to_4999";
  return ">=5000";
}

export function bandEuiKwhPerM2Yr(euiKwhPerM2Yr: number): AnonymisedEuiBand {
  if (euiKwhPerM2Yr < 50) return "<50_kwh_m2_yr";
  if (euiKwhPerM2Yr < 100) return "50_to_100_kwh_m2_yr";
  if (euiKwhPerM2Yr < 150) return "100_to_150_kwh_m2_yr";
  if (euiKwhPerM2Yr < 250) return "150_to_250_kwh_m2_yr";
  if (euiKwhPerM2Yr < 400) return "250_to_400_kwh_m2_yr";
  return ">=400_kwh_m2_yr";
}

function normalizeUseCategory(rawUse: string): AnonymisedBuildingType {
  const trimmed = rawUse.trim();
  for (const [pattern, mapped] of USE_MAP) {
    if (pattern.test(trimmed)) return mapped;
  }
  return "other";
}

function normalizePhysicalClass(kind: string): string | null {
  if (EXCLUDED_DATUM_KINDS.has(kind)) return null;
  const row = kindRowOf(kind);
  if (row && row.nature !== "physical") return null;
  if (ALLOWED_PHYSICAL_CLASSES.has(kind)) return kind;
  const dot = kind.lastIndexOf(".");
  if (dot >= 0) {
    const tail = kind.slice(dot + 1);
    if (ALLOWED_PHYSICAL_CLASSES.has(tail)) return tail;
  }
  // Only count registered physical kinds under the neutral catch-all; skip unknown metadata/records.
  return row?.nature === "physical" ? "other_physical" : null;
}

function normalizeAssemblyCategory(forKinds: readonly string[] | undefined): string {
  const first = forKinds?.[0];
  if (!first) return "general";
  if (ALLOWED_PHYSICAL_CLASSES.has(first)) return first;
  const dot = first.lastIndexOf(".");
  if (dot >= 0) {
    const tail = first.slice(dot + 1);
    if (ALLOWED_PHYSICAL_CLASSES.has(tail)) return tail;
  }
  return "general";
}

function isMeasureValue(v: unknown): v is Measure {
  return (
    v !== null &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    "kind" in v &&
    "value" in v &&
    typeof (v as { kind: unknown }).kind === "string" &&
    typeof (v as { value: unknown }).value === "number"
  );
}

/** Convert an energy-use-intensity reading (number + unit text) to kWh/m2.yr, or null if unsupported. */
function convertRecordedEuiToKwhPerM2Yr(value: number, unit: string): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  const normalized = unit.trim().toLowerCase().replace(/\s+/g, "");
  if (
    normalized === "kwh/m2.yr" ||
    normalized === "kwh/(m2*yr)" ||
    normalized === "kwh/(m2·yr)" ||
    normalized === "kwh/m2/yr" ||
    normalized === "kwh/m²·yr" ||
    normalized === "kwh/(m²·yr)"
  ) {
    return value;
  }
  if (
    normalized === "kbtu/ft2.yr" ||
    normalized === "kbtu/(ft2*yr)" ||
    normalized === "kbtu/(ft2·yr)" ||
    normalized === "kbtu/ft2/yr" ||
    normalized === "kbtu/sf/yr" ||
    normalized === "kbtu/ft²·yr" ||
    normalized === "kbtu/(ft²·yr)"
  ) {
    // 1 kBtu/(ft2*yr) = 3.15459075 kWh/(m2*yr)
    return value * 3.15459075;
  }
  if (normalized === "j/m2.yr" || normalized === "j/(m2*yr)") {
    return value / 3.6e6;
  }
  return null;
}

function resolveSiteEuiKwhPerM2Yr(
  model: Pick<ModelState, "elements">,
  option: Measure | number | null | undefined,
): number | null {
  if (option === null) return null;
  if (typeof option === "number") return option;
  if (isMeasureValue(option)) return measureIn(option, "kWh/m2.yr");
  const recorded = designMetricsEnergy(model);
  if (recorded.state === "recorded" && recorded.freshness === "current" && recorded.siteEui) {
    return convertRecordedEuiToKwhPerM2Yr(recorded.siteEui.value, recorded.siteEui.unit);
  }
  return null;
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => cmp(a, b));
    return Object.fromEntries(entries.map(([k, v]) => [k, sortDeep(v)]));
  }
  return value;
}

function canonicalPrettyJson(payload: AnonymisedFactsPayload): string {
  return JSON.stringify(sortDeep(payload), null, 2);
}

function countStoreys(
  model: Pick<ModelState, "elements" | "connections">,
  measuredLevelCount: number,
  grossAreaM2: number,
): number {
  const storyLevels = modelLevels(model).filter((lvl) => isBuildingStoryLevel(lvl));
  if (storyLevels.length > 0) return storyLevels.length;
  if (measuredLevelCount > 0) return measuredLevelCount;
  return grossAreaM2 > 0 ? 1 : 0;
}

function inferBuildingType(useAreasM2: ReadonlyMap<string, number>): AnonymisedBuildingTypeOutput {
  let taggedTotal = 0;
  const known: [AnonymisedBuildingType, number][] = [];
  for (const [key, areaM2] of useAreasM2) {
    if (key === "untagged" || key === "other" || areaM2 <= 0) continue;
    taggedTotal += areaM2;
    known.push([key as AnonymisedBuildingType, areaM2]);
  }
  if (known.length === 0 || taggedTotal <= 0) return "unspecified";
  if (known.some(([k]) => k === "mixed_use")) return "mixed_use";
  const significant = known.filter(([, a]) => a / taggedTotal >= 0.15);
  if (significant.length >= 2) return "mixed_use";
  known.sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
  return known[0]?.[0] ?? "unspecified";
}

function countAssemblies(elements: Readonly<Record<string, BimElement>>): {
  readonly total: number;
  readonly byCategory: Readonly<Record<string, AnonymisedCountBand>>;
} {
  const counts = new Map<string, number>();
  let total = 0;

  for (const el of elementsOfKind(elements, "element_type")) {
    if (!isLiveElement(el)) continue;
    total++;
    const category = normalizeAssemblyCategory(el.forKinds);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }

  let partTypes = 0;
  for (const el of elementsOfKind(elements, "part_type")) {
    if (!isLiveElement(el)) continue;
    partTypes++;
    total++;
  }
  if (partTypes > 0) counts.set("part_type", (counts.get("part_type") ?? 0) + partTypes);

  const layerSets = projectLayerSets({ elements }).length;
  if (layerSets > 0) {
    total += layerSets;
    counts.set("layer_set", (counts.get("layer_set") ?? 0) + layerSets);
  }

  const byCategory = Object.fromEntries(
    [...counts.entries()].sort((a, b) => cmp(a[0], b[0])).map(([k, n]) => [k, bandCount(n)]),
  );
  return { total, byCategory };
}

/**
 * Build a deterministic, local-only anonymised model fact sheet with fail-closed
 * re-identification checks. Never transmits data and never mutates the model.
 */
export function buildAnonymisedFacts(
  model: Pick<ModelState, "modelId" | "revision" | "elements" | "connections" | "settings">,
  options: AnonymisedFactsOptions = {},
  findingsCounts?: AnonymisedFindingsCounts,
): AnonymisedFactsReport {
  return withDefaultModelStatePacks(model, () => {
    const refusalReasons: string[] = [];

    // 1. Validate region against coarse macro-region allowlist (never echo rejected text).
    let region: AnonymisedRegion | null = null;
    if (options.region !== undefined && options.region !== null) {
      const trimmed = options.region.trim();
      if (REGION_SET.has(trimmed)) {
        region = trimmed as AnonymisedRegion;
      } else if (SPECIFIC_LOCATION_RE.test(trimmed)) {
        refusalReasons.push(
          `Region appears specific (contains digits, street/postal markers, commas, or coordinates). Use null or a coarse macro-region allowlist tag (${ANONYMISED_REGIONS.join(", ")}).`,
        );
      } else {
        refusalReasons.push(
          `Region is not in the coarse macro-region allowlist. Use null or one of: ${ANONYMISED_REGIONS.join(", ")}.`,
        );
      }
    }

    // 2. Validate buildingType against coarse typology allowlist (never echo rejected text).
    let explicitBuildingType: AnonymisedBuildingType | null = null;
    if (options.buildingType !== undefined) {
      const trimmed = options.buildingType.trim();
      if (BUILDING_TYPE_SET.has(trimmed)) {
        explicitBuildingType = trimmed as AnonymisedBuildingType;
      } else {
        refusalReasons.push(
          `buildingType is not in the coarse typology allowlist. Omit it or use one of: ${ANONYMISED_BUILDING_TYPES.join(", ")}.`,
        );
      }
    }

    // 3. Extract coarse model metrics from indexed kernel reads.
    const metrics = designMetricsOf(model.elements);
    const grossAreaM2 = measureIn(metrics.grossArea.total, "m2");

    const physicalByClass = new Map<string, number>();
    let totalPhysicalElements = 0;
    for (const [kind, count] of Object.entries(metrics.counts.byKind)) {
      if (count <= 0) continue;
      const cls = normalizePhysicalClass(kind);
      if (!cls) continue;
      totalPhysicalElements += count;
      physicalByClass.set(cls, (physicalByClass.get(cls) ?? 0) + count);
    }

    const useAreasM2 = new Map<string, number>();
    for (const line of metrics.grossArea.byUse) {
      const areaM2 = measureIn(line.area, "m2");
      if (areaM2 <= 0) continue;
      const coarseUse = normalizeUseCategory(line.use);
      useAreasM2.set(coarseUse, (useAreasM2.get(coarseUse) ?? 0) + areaM2);
    }
    const untaggedAreaM2 = measureIn(metrics.grossArea.untagged.area, "m2");
    if (untaggedAreaM2 > 0) {
      useAreasM2.set("untagged", (useAreasM2.get("untagged") ?? 0) + untaggedAreaM2);
    }

    const buildingType: AnonymisedBuildingTypeOutput = explicitBuildingType ?? inferBuildingType(useAreasM2);
    const measuredLevelCount = metrics.grossArea.byLevel.filter((row) => measureIn(row.area, "m2") > 0).length;
    const storeys = countStoreys(model, measuredLevelCount, grossAreaM2);

    // 4. Fail-closed re-identification checks.
    if (grossAreaM2 <= 0) {
      refusalReasons.push(
        "Model has zero measurable floor area; stub or empty models are refused to avoid emitting misleading or trivial fingerprints.",
      );
    }
    if (totalPhysicalElements < MIN_PHYSICAL_ELEMENTS) {
      refusalReasons.push(
        `Model has fewer than ${MIN_PHYSICAL_ELEMENTS} physical building elements; stub or incomplete models are refused.`,
      );
    }
    if (storeys >= SUPERTALL_STOREYS) {
      refusalReasons.push(
        `Model has ${SUPERTALL_STOREYS} or more storeys; supertall buildings carry high global re-identification risk and are refused.`,
      );
    }
    if (region !== null) {
      if (grossAreaM2 >= MEGAPROJECT_M2) {
        refusalReasons.push(
          `Gross floor area is >= ${MEGAPROJECT_M2.toLocaleString("en-US")} m2 paired with a region; megaprojects in a named region carry high re-identification risk. Omit region or pass region: null.`,
        );
      }
      if (storeys >= HIGH_RISE_STOREYS) {
        refusalReasons.push(
          `Storey count is >= ${HIGH_RISE_STOREYS} paired with a region; high-rise buildings in a named region carry high re-identification risk. Omit region or pass region: null.`,
        );
      }
      if (RARE_SPECIALTY_TYPES.has(buildingType) && grossAreaM2 >= SPECIALTY_LARGE_M2) {
        refusalReasons.push(
          `Large specialty typology (${buildingType}, >= ${SPECIALTY_LARGE_M2.toLocaleString("en-US")} m2) paired with a region carries high re-identification risk. Omit region or pass region: null.`,
        );
      }
    }

    if (refusalReasons.length > 0) {
      return {
        schema: ANONYMISED_FACTS_SCHEMA,
        reidentificationRisk: "refused",
        refusalReasons,
        facts: null,
        json: null,
        digest: null,
        withheld: ANONYMISED_WITHHELD_CATEGORIES,
      };
    }

    // 5. Build strictly anonymised banded payload.
    const areaByUseBands = Object.fromEntries(
      [...useAreasM2.entries()].sort((a, b) => cmp(a[0], b[0])).map(([use, areaM2]) => [use, bandAreaM2(areaM2)]),
    );
    const elementCountBandsByClass = Object.fromEntries(
      [...physicalByClass.entries()].sort((a, b) => cmp(a[0], b[0])).map(([cls, n]) => [cls, bandCount(n)]),
    );
    const assemblies = countAssemblies(model.elements);
    const euiKwhPerM2Yr = resolveSiteEuiKwhPerM2Yr(model, options.siteEui);
    const siteEuiBand = euiKwhPerM2Yr !== null ? bandEuiKwhPerM2Yr(euiKwhPerM2Yr) : null;

    const findingsSummary: AnonymisedFindingsSummary | undefined = findingsCounts
      ? {
          error: bandCount(findingsCounts.error),
          warning: bandCount(findingsCounts.warning),
          info: bandCount(findingsCounts.info),
        }
      : undefined;

    const facts: AnonymisedFactsPayload = {
      schema: ANONYMISED_FACTS_SCHEMA,
      buildingType,
      region,
      grossAreaBand: bandAreaM2(grossAreaM2),
      areaByUseBands,
      storeyBand: bandStoreys(storeys),
      assemblyTypeCountBand: bandCount(assemblies.total),
      assemblyCountsByCategory: assemblies.byCategory,
      elementCountBandsByClass,
      siteEuiBand,
      ...(findingsSummary ? { findingsSummary } : {}),
    };

    const json = canonicalPrettyJson(facts);
    const digest = sha384Digest(utf8Bytes(json));

    return {
      schema: ANONYMISED_FACTS_SCHEMA,
      reidentificationRisk: "low",
      refusalReasons: [],
      facts,
      json,
      digest,
      withheld: ANONYMISED_WITHHELD_CATEGORIES,
    };
  });
}
