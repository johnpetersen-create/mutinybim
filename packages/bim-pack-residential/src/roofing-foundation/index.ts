// SPDX-License-Identifier: Apache-2.0
export {
  ARCH_ROOF_KIND,
  FOUNDATION_SPACE_KINDS,
  ROOF_FOUNDATION_CALC,
  ROOF_FOUNDATION_LINT,
  ROOF_FOUNDATION_PARAM,
  ROOF_FOUNDATION_PARAM_SET,
  ROOF_FOUNDATION_PARAMETER_SETS,
  ROOF_FOUNDATION_READ,
  ROOF_FOUNDATION_VERIFY_NOTICE,
  ROOFING_KINDS,
  type FoundationSpaceKind,
  type RoofingKind,
} from "./parameters";
export {
  computeCrawlspaceVentilationR408,
  CRAWLSPACE_VENTILATION_EXAMPLE,
  CRAWLSPACE_VENTILATION_R408_CALC,
  crawlspaceVentilationInput,
  ROOF_FOUNDATION_CALCS,
  type CrawlspaceVentilationInput,
  type CrawlspaceVentilationResult,
} from "./calcs";
export {
  computeRoofingAndFoundationTakeoff,
  installedVentCountFromComponents,
  IRC_MAX_SILL_ANCHOR_END_OFFSET_MM,
  IRC_MAX_SILL_ANCHOR_SPACING_MM,
  MM3_PER_CY,
  ROOF_FOUNDATION_READS,
  ROOFING_AND_FOUNDATION_TAKEOFF_READ,
  roofingFoundationInputSchema,
  type CrawlspaceTakeoff,
  type FlatworkTakeoff,
  type FoundationHardwareTakeoff,
  type RoofingAndFoundationTakeoff,
  type RoofingFoundationDefaults,
  type RoofPackageTakeoff,
} from "./takeoff";
export {
  CRAWLSPACE_VENTILATION_RULE,
  ROOF_FOUNDATION_RULES,
  SILL_ANCHOR_SPACING_RULE,
} from "./rules";
