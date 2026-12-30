// SPDX-License-Identifier: Apache-2.0
import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const FIRE_SPRINKLER_PACK_ID = "fire_sprinkler" as const;
export const FIRE_SPRINKLER_PACK_VERSION = "0.1.0" as const;

export const FIRE_SPRINKLER_MANIFEST: PackManifest = {
  id: FIRE_SPRINKLER_PACK_ID,
  name: "Fire Sprinkler",
  version: FIRE_SPRINKLER_PACK_VERSION,
  kernel: "^1.47.0",
  description:
    "NFPA 13 fire sprinkler heads, wet/dry/pre-action/deluge branch lines and mains on the shared pipe network, per-space occupancy hazard classifications, and spacing/coverage coordination rules (opt-in).",
  requires: [
    { id: "fire_protection", range: "^1.0.0" },
    { id: "architecture", range: "^1.0.0" },
  ],
};

export const FIRE_SPRINKLER_CLASS = {
  head: "fire_sprinkler.head",
} as const;

export type FireSprinklerClassId = (typeof FIRE_SPRINKLER_CLASS)[keyof typeof FIRE_SPRINKLER_CLASS];

/** Fire sprinkler service system kinds: two first-party services plus two add-on services. */
export const FIRE_SPRINKLER_SERVICE = {
  wet: "fire_protection_wet",
  dry: "fire_protection_dry",
  preaction: "fire_sprinkler.preaction",
  deluge: "fire_sprinkler.deluge",
} as const;

export type FireSprinklerServiceId = (typeof FIRE_SPRINKLER_SERVICE)[keyof typeof FIRE_SPRINKLER_SERVICE];

export const ALL_FIRE_SPRINKLER_SERVICES: readonly FireSprinklerServiceId[] = [
  FIRE_SPRINKLER_SERVICE.wet,
  FIRE_SPRINKLER_SERVICE.dry,
  FIRE_SPRINKLER_SERVICE.preaction,
  FIRE_SPRINKLER_SERVICE.deluge,
];

export const SPRINKLER_HEAD_TYPES = ["pendent", "upright", "sidewall", "concealed"] as const;
export type SprinklerHeadType = (typeof SPRINKLER_HEAD_TYPES)[number];

export const SPRINKLER_RESPONSE_TYPES = ["standard", "quick", "esfr"] as const;
export type SprinklerResponseType = (typeof SPRINKLER_RESPONSE_TYPES)[number];

export const SPRINKLER_COVERAGE_TYPES = ["standard", "extended"] as const;
export type SprinklerCoverageType = (typeof SPRINKLER_COVERAGE_TYPES)[number];

export const SPRINKLER_TEMPERATURE_CLASSES = ["ordinary", "intermediate", "high", "extra_high"] as const;
export type SprinklerTemperatureClass = (typeof SPRINKLER_TEMPERATURE_CLASSES)[number];

export const SPRINKLER_PIPE_ROLES = ["branch_line", "cross_main", "feed_main", "riser", "armover"] as const;
export type SprinklerPipeRole = (typeof SPRINKLER_PIPE_ROLES)[number];

export const HAZARD_CLASSES = [
  "light",
  "ordinary_1",
  "ordinary_2",
  "extra_1",
  "extra_2",
  "unprotected_exempt",
] as const;
export type HazardClass = (typeof HAZARD_CLASSES)[number];

export const CEILING_CONSTRUCTIONS = ["unobstructed", "obstructed"] as const;
export type CeilingConstruction = (typeof CEILING_CONSTRUCTIONS)[number];

export const FIRE_SPRINKLER_PARAM = {
  // Sprinkler head parameters (on fire_sprinkler.head)
  headType: "fire_sprinkler.head_type",
  kFactor: "fire_sprinkler.k_factor",
  temperatureRatingF: "fire_sprinkler.temperature_rating_f",
  temperatureClass: "fire_sprinkler.temperature_class",
  responseType: "fire_sprinkler.response_type",
  coverageType: "fire_sprinkler.coverage_type",
  listedMaxAreaFt2: "fire_sprinkler.listed_max_area_ft2",
  listedMaxSpacingFt: "fire_sprinkler.listed_max_spacing_ft",
  minPressurePsi: "fire_sprinkler.min_pressure_psi",
  dryListed: "fire_sprinkler.dry_listed",
  basisNote: "fire_sprinkler.basis_note",

  // Shared pipe network parameters (on mep.pipe)
  pipeRole: "fire_sprinkler.pipe_role",
  hazenWilliamsC: "fire_sprinkler.hazen_williams_c",

  // Space/Room hazard classification parameters (on arch.room, gen.space)
  hazardClass: "fire_sprinkler.hazard_class",
  ceilingConstruction: "fire_sprinkler.ceiling_construction",
  designDensityGpmFt2: "fire_sprinkler.design_density_gpm_ft2",
  remoteAreaFt2: "fire_sprinkler.remote_area_ft2",
  protectionRequired: "fire_sprinkler.protection_required",
  hazardBasis: "fire_sprinkler.hazard_basis",
} as const;

export const FIRE_SPRINKLER_LINT = {
  maxHeadSpacing: "fire_sprinkler.max_head_spacing",
  minHeadSpacing: "fire_sprinkler.min_head_spacing",
  wallDistance: "fire_sprinkler.wall_distance",
  maxCoverageArea: "fire_sprinkler.max_coverage_area",
  unprotectedSpace: "fire_sprinkler.unprotected_space",
  missingHazardClass: "fire_sprinkler.missing_hazard_class",
  unratedHead: "fire_sprinkler.unrated_head",
  pipeNetworkSizing: "fire_sprinkler.pipe_network_sizing",
} as const;

export type FireSprinklerLintRuleId = (typeof FIRE_SPRINKLER_LINT)[keyof typeof FIRE_SPRINKLER_LINT];

export const ALL_FIRE_SPRINKLER_LINT_RULES: readonly FireSprinklerLintRuleId[] = [
  FIRE_SPRINKLER_LINT.maxHeadSpacing,
  FIRE_SPRINKLER_LINT.minHeadSpacing,
  FIRE_SPRINKLER_LINT.wallDistance,
  FIRE_SPRINKLER_LINT.maxCoverageArea,
  FIRE_SPRINKLER_LINT.unprotectedSpace,
  FIRE_SPRINKLER_LINT.missingHazardClass,
  FIRE_SPRINKLER_LINT.unratedHead,
  FIRE_SPRINKLER_LINT.pipeNetworkSizing,
];

export const FIRE_SPRINKLER_READ = {
  hazardSummary: "fire_sprinkler.hazard_summary",
  headSchedule: "fire_sprinkler.head_schedule",
  networkSummary: "fire_sprinkler.network_summary",
  coverageReport: "fire_sprinkler.coverage_report",
  showcaseCommands: "fire_sprinkler.showcase_commands",
} as const;

export type FireSprinklerReadId = (typeof FIRE_SPRINKLER_READ)[keyof typeof FIRE_SPRINKLER_READ];

export const FIRE_SPRINKLER_READ_IDS: readonly FireSprinklerReadId[] = [
  FIRE_SPRINKLER_READ.hazardSummary,
  FIRE_SPRINKLER_READ.headSchedule,
  FIRE_SPRINKLER_READ.networkSummary,
  FIRE_SPRINKLER_READ.coverageReport,
  FIRE_SPRINKLER_READ.showcaseCommands,
];

export const FIRE_SPRINKLER_DEFAULT_BASIS =
  "NFPA 13 (2022) screening default — verify against governing edition, hydraulic calculation, and manufacturer listing";
