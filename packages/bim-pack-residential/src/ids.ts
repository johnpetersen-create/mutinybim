// SPDX-License-Identifier: Apache-2.0
import type { PackManifest } from "@permitzip/bim-pack/runtime";
import { GLAZED_LEAF_KEY } from "@permitzip/bim-pack-architecture";

/** Architecture kinds read through registered model records. */
export { RAILING_KIND as ARCH_RAILING_KIND, ROOF_KIND as ARCH_ROOF_KIND, STAIR_KIND as ARCH_STAIR_KIND } from "@permitzip/bim-pack-architecture";

export const RESIDENTIAL_PACK_ID = "residential" as const;

export const RESIDENTIAL_MANIFEST: PackManifest = {
  id: RESIDENTIAL_PACK_ID,
  name: "Residential Building",
  version: "0.1.0",
  kernel: "^1.45.0",
  requires: [{ id: "architecture", range: "*" }],
  description:
    "Reactive residential exterior envelope, decks/porches, interiors, roofing/foundation, energy/remodel scope, 11 project starters, unified residential takeoff manifest, and parameterized IRC 2021 screening checks.",
};

export const RESIDENTIAL_CODE_VOCABULARY_ID = "residential.irc_code" as const;
export const IRC_2021_PROVISION_SET_ID = "irc_2021_residential" as const;

export const RESIDENTIAL_VERIFY_NOTICE =
  "Default IRC 2021 screening values; verify local amendments for permit work.";

export const ENVELOPE_SCREENING_NOTICE =
  "Built-in screening values; verify against the product's installation instructions before permit or order work.";

export const CLADDING_SYSTEMS = [
  "lap_siding",
  "board_and_batten",
  "panel_siding",
] as const;

export type CladdingSystem = (typeof CLADDING_SYSTEMS)[number];

/** Shared parameter keys owned by the Architecture add-on (reused, never duplicated). */
export const ARCH_SHARED_PARAM = {
  loadBearing: "architecture.load_bearing",
  thermalTransmittance: "architecture.thermal_transmittance",
  rValue: "architecture.r_value",
  shgc: "architecture.shgc",
  isExternal: "architecture.is_external",
  glazedLeaf: GLAZED_LEAF_KEY,
  glazingAreaFraction: "architecture.glazing_area_fraction",
  glazingTempered: "architecture.glazing_tempered",
  glazingLaminated: "architecture.glazing_laminated",
} as const;

export const RESIDENTIAL_PARAM = {
  claddingSystem: "residential.cladding_system",
  claddingExposureMm: "residential.cladding_exposure_mm",
  claddingStockLengthMm: "residential.cladding_stock_length_mm",
  claddingPanelWidthMm: "residential.cladding_panel_width_mm",
  claddingPanelHeightMm: "residential.cladding_panel_height_mm",
  claddingBattenSpacingMm: "residential.cladding_batten_spacing_mm",
  claddingBattenWidthMm: "residential.cladding_batten_width_mm",
  claddingWastePct: "residential.cladding_waste_pct",
  claddingKerfMm: "residential.cladding_kerf_mm",

  wrbRollWidthMm: "residential.wrb_roll_width_mm",
  wrbRollLengthMm: "residential.wrb_roll_length_mm",
  wrbHorizontalLapMm: "residential.wrb_horizontal_lap_mm",
  wrbVerticalLapMm: "residential.wrb_vertical_lap_mm",
  wrbBandAllowanceMm: "residential.wrb_band_allowance_mm",

  casingWidthMm: "residential.casing_width_mm",
  casingStockLengthMm: "residential.casing_stock_length_mm",
  headFlashingOverhangMm: "residential.head_flashing_overhang_mm",
  headFlashingSpecified: "residential.head_flashing_specified",
  cornerBoardWidthMm: "residential.corner_board_width_mm",
  cornerBoardStockLengthMm: "residential.corner_board_stock_length_mm",

  soffitDepthMm: "residential.soffit_depth_mm",
  fasciaHeightMm: "residential.fascia_height_mm",
  fasciaStockLengthMm: "residential.fascia_stock_length_mm",
  friezeHeightMm: "residential.frieze_height_mm",

  isSleepingRoom: "residential.is_sleeping_room",
  isHabitable: "residential.is_habitable",
  hasMechanicalVentilation: "residential.has_mechanical_ventilation",
  isWetArea: "residential.is_wet_area",

  roomId: "residential.room_id",
  isEgressOpening: "residential.is_egress_opening",
  atGradeFloor: "residential.at_grade_floor",
  netClearAreaFt2: "residential.net_clear_area_ft2",
  netClearWidthMm: "residential.net_clear_width_mm",
  netClearHeightMm: "residential.net_clear_height_mm",
  safetyGlazingLabeled: "residential.safety_glazing_labeled",
  glazingApproach: "residential.glazing_approach",
  glazingApproachHeightMm: "residential.glazing_approach_height_mm",
  glazingApproachDistanceMm: "residential.glazing_approach_distance_mm",
  nearWetSurface: "residential.near_wet_surface",
  wetBottomHeightMm: "residential.wet_bottom_height_mm",
  operableVentFraction: "residential.operable_vent_fraction",
  adjacentDoorDistanceMm: "residential.adjacent_door_distance_mm",
} as const;

export const RESIDENTIAL_PARAM_SET = {
  cladding: "residential.cladding",
  wrb: "residential.wrb",
  exteriorTrim: "residential.exterior_trim",
  roofEdgeTrim: "residential.roof_edge_trim",
  codeInputs: "residential.code_inputs",
} as const;

export const RESIDENTIAL_READ = {
  envelopeTakeoff: "residential.envelope_takeoff",
} as const;

export const RESIDENTIAL_CALC = {
  claddingOrder: "residential.cladding_order",
  deckLedgerPrescriptive: "residential.deck_ledger_prescriptive",
} as const;

export const RESIDENTIAL_LINT = {
  exteriorOpeningBounds: "residential.exterior_opening_bounds",
  exteriorOpeningFlashing: "residential.exterior_opening_flashing",
  claddingIncomplete: "residential.cladding_incomplete",
  egressWindow: "residential.egress_window",
  safetyGlazing: "residential.safety_glazing",
  habitableGlazing: "residential.habitable_glazing",
} as const;

export const RESIDENTIAL_SCREENING_SHEET_ID = "residential.screening_sheet";

export const RESIDENTIAL_TAKEOFF_SHEET_ID = "residential.takeoff_sheet";
