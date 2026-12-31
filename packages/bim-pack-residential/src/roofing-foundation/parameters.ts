// SPDX-License-Identifier: Apache-2.0
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";

export { ARCH_ROOF_KIND } from "../ids";
export const ROOF_FOUNDATION_VERIFY_NOTICE =
  "Default IRC 2021 screening values; verify local amendments for permit work.";

export const ROOFING_KINDS = [
  "architectural_shingle",
  "standing_seam_metal",
  "membrane",
] as const;

export type RoofingKind = (typeof ROOFING_KINDS)[number];

export const FOUNDATION_SPACE_KINDS = [
  "crawlspace",
  "slab_on_grade",
  "basement",
  "flatwork",
] as const;

export type FoundationSpaceKind = (typeof FOUNDATION_SPACE_KINDS)[number];

export const ROOF_FOUNDATION_PARAM_SET = {
  roofingPackage: "residential.roofing_package",
  foundationFlatwork: "residential.foundation_flatwork",
} as const;

export const ROOF_FOUNDATION_READ = {
  roofingAndFoundationTakeoff: "residential.roofing_and_foundation_takeoff",
} as const;

export const ROOF_FOUNDATION_CALC = {
  crawlspaceVentilationR408: "residential.crawlspace_ventilation_r408",
} as const;

export const ROOF_FOUNDATION_LINT = {
  crawlspaceVentilation: "residential.crawlspace_ventilation",
  sillAnchorSpacing: "residential.sill_anchor_spacing",
} as const;

export const ROOF_FOUNDATION_PARAM = {
  roofingKind: "residential.roofing_kind",
  shingleBundlesPerSquare: "residential.shingle_bundles_per_square",
  standingSeamCoverageWidthMm: "residential.standing_seam_coverage_width_mm",
  roofingWastePct: "residential.roofing_waste_pct",
  underlaymentRollWidthMm: "residential.underlayment_roll_width_mm",
  underlaymentRollLengthMm: "residential.underlayment_roll_length_mm",
  underlaymentLapMm: "residential.underlayment_lap_mm",
  iceWaterEaveCourses: "residential.ice_water_eave_courses",
  dripEdgeStockLengthMm: "residential.drip_edge_stock_length_mm",
  dripEdgeLapMm: "residential.drip_edge_lap_mm",
  ridgeVentEnabled: "residential.ridge_vent_enabled",
  skylightFlashingKits: "residential.skylight_flashing_kits",

  foundationSpaceKind: "residential.foundation_space_kind",
  vaporBarrierRollAreaFt2: "residential.vapor_barrier_roll_area_ft2",
  vaporBarrierLapMm: "residential.vapor_barrier_lap_mm",
  vaporBarrierStemTurnupMm: "residential.vapor_barrier_stem_turnup_mm",
  crawlVentNetFreeAreaIn2: "residential.crawl_vent_net_free_area_in2",
  crawlHasClass1VaporRetarder: "residential.crawl_has_class1_vapor_retarder",
  crawlVentCountInstalled: "residential.crawl_vent_count_installed",

  sillAnchorSpacingMm: "residential.sill_anchor_spacing_mm",
  sillAnchorEndOffsetMm: "residential.sill_anchor_end_offset_mm",
  sillSealerRollLengthMm: "residential.sill_sealer_roll_length_mm",

  continuousRebarRuns: "residential.continuous_rebar_runs",
  rebarStockLengthMm: "residential.rebar_stock_length_mm",
  rebarLapSpliceMm: "residential.rebar_lap_splice_mm",

  perimeterDrainPipeStockMm: "residential.perimeter_drain_pipe_stock_mm",
  flatworkBaseGravelDepthMm: "residential.flatwork_base_gravel_depth_mm",
  flatworkControlJointSpacingMm: "residential.flatwork_control_joint_spacing_mm",
} as const;

const ROOF_CLASSES = ["arch.roof"] as const;
const FOUNDATION_CLASSES = ["arch.slab", "arch.wall", "arch.component"] as const;

export const ROOF_FOUNDATION_PARAMETER_SETS: readonly PackParameterSet[] = [
  {
    id: ROOF_FOUNDATION_PARAM_SET.roofingPackage,
    label: "Roofing package and accessories",
    parameters: [
      {
        key: ROOF_FOUNDATION_PARAM.roofingKind,
        label: "Roofing system",
        classes: ROOF_CLASSES,
        valueType: "choice",
        choices: [...ROOFING_KINDS],
        group: "Roofing package",
        description: "Primary steep-slope or low-slope roof covering system.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.shingleBundlesPerSquare,
        label: "Shingle bundles per square",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "dimensionless",
        unit: "1",
        group: "Roofing package",
        description: "Bundle count covering 100 sq ft of sloped roof area (typical architectural shingle: 3).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.standingSeamCoverageWidthMm,
        label: "Standing-seam panel coverage width",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Roofing package",
        description: "Exposed coverage width of each standing-seam metal roof panel between seams.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.roofingWastePct,
        label: "Roofing waste allowance",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "dimensionless",
        unit: "%",
        group: "Roofing package",
        description: "Extra percentage added to sloped roofing quantities for order takeoff.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.underlaymentRollWidthMm,
        label: "Underlayment roll width",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Roofing package",
        description: "Full roll width of synthetic underlayment before horizontal course lap.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.underlaymentRollLengthMm,
        label: "Underlayment roll length",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Roofing package",
        description: "Usable length of one synthetic underlayment roll.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.underlaymentLapMm,
        label: "Underlayment course lap",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Roofing package",
        description: "Horizontal overlap between adjacent courses of synthetic underlayment.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.iceWaterEaveCourses,
        label: "Ice-and-water eave courses",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Roofing package",
        description: "Number of ice-and-water shield membrane courses run along eaves (in addition to valleys).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.dripEdgeStockLengthMm,
        label: "Drip-edge stock length",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Roofing package",
        description: "Stock stick length for eave and rake drip-edge flashing.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.dripEdgeLapMm,
        label: "Drip-edge end lap",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Roofing package",
        description: "Overlap consumed at each end splice of drip-edge and valley flashing sticks.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.ridgeVentEnabled,
        label: "Ridge vent enabled",
        classes: ROOF_CLASSES,
        valueType: "boolean",
        group: "Roofing package",
        description: "Whether continuous ridge vent is included along ridge edges.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.skylightFlashingKits,
        label: "Skylight curb flashing kits",
        classes: ROOF_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Roofing package",
        description: "Optional override count for skylight or roof-opening curb flashing kits; derived from roof holes and hosted voids when omitted.",
      },
    ],
  },
  {
    id: ROOF_FOUNDATION_PARAM_SET.foundationFlatwork,
    label: "Foundation, crawlspace hardware and flatwork",
    parameters: [
      {
        key: ROOF_FOUNDATION_PARAM.foundationSpaceKind,
        label: "Foundation or flatwork type",
        classes: FOUNDATION_CLASSES,
        valueType: "choice",
        choices: [...FOUNDATION_SPACE_KINDS],
        group: "Foundation and flatwork",
        description: "Identifies crawlspace, slab-on-grade, basement, or exterior flatwork elements for takeoff and screening.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.vaporBarrierRollAreaFt2,
        label: "Vapor barrier roll area",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "area",
        unit: "ft2",
        group: "Foundation and flatwork",
        description: "Total gross area per roll of ground-cover vapor retarder polyethylene.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.vaporBarrierLapMm,
        label: "Vapor barrier seam lap",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Overlap width between adjacent vapor retarder sheets at seams.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.vaporBarrierStemTurnupMm,
        label: "Vapor barrier stem-wall turn-up",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Vertical turn-up height of crawlspace vapor retarder along the perimeter stem wall.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.crawlVentNetFreeAreaIn2,
        label: "Crawlspace vent net free area",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "area",
        unit: "in2",
        group: "Foundation and flatwork",
        description: "Net free ventilating area provided by one foundation vent unit.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.crawlHasClass1VaporRetarder,
        label: "Class I vapor retarder ground cover",
        classes: FOUNDATION_CLASSES,
        valueType: "boolean",
        group: "Foundation and flatwork",
        description: "When true, switches IRC R408 under-floor ventilation screening from 1:150 (R408.1) to 1:1500 (R408.2).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.crawlVentCountInstalled,
        label: "Installed crawlspace vent count",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Foundation and flatwork",
        description: "Number of foundation vents installed around the crawlspace perimeter.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.sillAnchorSpacingMm,
        label: "Sill anchor bolt spacing (o.c.)",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Maximum on-center spacing of sill plate anchor bolts (IRC R403.1.6 screening max: 1828.8 mm / 6 ft).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.sillAnchorEndOffsetMm,
        label: "Sill anchor end offset",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Distance from wall ends or plate joints to first anchor bolt (IRC R403.1.6 screening max: 304.8 mm / 12 in.).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.sillSealerRollLengthMm,
        label: "Sill sealer roll length",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Linear length of one sill sealer foam gasket roll.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.continuousRebarRuns,
        label: "Continuous rebar runs",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Foundation and flatwork",
        description: "Total continuous horizontal reinforcing bar runs around the foundation perimeter (e.g. 2 footing + 1 stem = 3).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.rebarStockLengthMm,
        label: "Rebar stock length",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Stock stick length of reinforcing bar (e.g. 6096 mm / 20 ft).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.rebarLapSpliceMm,
        label: "Rebar lap splice length",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Overlap length consumed at each continuous reinforcing bar splice (e.g. 610 mm / 24 in. for #4 bar).",
      },
      {
        key: ROOF_FOUNDATION_PARAM.perimeterDrainPipeStockMm,
        label: "Perimeter drain pipe stock length",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Stick length of perforated foundation perimeter drain pipe.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.flatworkBaseGravelDepthMm,
        label: "Flatwork compacted base depth",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "Compacted crushed-aggregate base thickness beneath exterior concrete flatwork.",
      },
      {
        key: ROOF_FOUNDATION_PARAM.flatworkControlJointSpacingMm,
        label: "Flatwork control joint spacing",
        classes: FOUNDATION_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Foundation and flatwork",
        description: "On-center grid spacing for exterior concrete flatwork sawcut control joints.",
      },
    ],
  },
];
