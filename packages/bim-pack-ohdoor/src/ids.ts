import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const OHDOOR_PACK_ID = "ohdoor" as const;
export const OHDOOR_PACK_VERSION = "0.1.0" as const;

export const OHDOOR_MANIFEST: PackManifest = {
  id: OHDOOR_PACK_ID,
  name: "Overhead Doors",
  version: OHDOOR_PACK_VERSION,
  kernel: "^1.47.0",
  description:
    "Commercial and industrial sectional (08 36 00) and rolling (08 33 00) overhead doors with 3D tracks, hood, torsion shaft, operator, generic planning clearance zones, schedules and operator electrical loads (opt-in).",
  requires: [{ id: "architecture", range: "^1.0.0" }],
};

export const OHDOOR_CLASS = {
  sectional: "ohdoor.sectional",
  rolling: "ohdoor.rolling",
} as const;

export type OhdoorClassId = (typeof OHDOOR_CLASS)[keyof typeof OHDOOR_CLASS];

export const SECTIONAL_LIFT_TYPES = ["standard", "high_lift", "vertical_lift", "follow_roof"] as const;
export type SectionalLiftType = (typeof SECTIONAL_LIFT_TYPES)[number];

export const SPRING_MOUNTS = ["front_header", "rear_torsion"] as const;
export type SpringMount = (typeof SPRING_MOUNTS)[number];

export const SECTIONAL_OPERATORS = ["manual", "trolley", "jackshaft"] as const;
export type SectionalOperator = (typeof SECTIONAL_OPERATORS)[number];

export const ROLLING_OPERATORS = ["manual", "jackshaft", "chain_hoist"] as const;
export type RollingOperator = (typeof ROLLING_OPERATORS)[number];

export const OPERATOR_SIDES = ["left", "right"] as const;
export type OperatorSide = (typeof OPERATOR_SIDES)[number];

export const OPERATOR_PHASES = ["1", "3"] as const;
export type OperatorPhase = (typeof OPERATOR_PHASES)[number];

export const OHDOOR_PARAM = {
  liftType: "ohdoor.lift_type",
  trackSizeMm: "ohdoor.track_size_mm",
  trackRadiusMm: "ohdoor.track_radius_mm",
  highLiftMm: "ohdoor.high_lift_mm",
  roofPitchDeg: "ohdoor.roof_pitch_deg",
  sectionCount: "ohdoor.section_count",
  springMount: "ohdoor.spring_mount",
  operator: "ohdoor.operator",
  operatorSide: "ohdoor.operator_side",
  hoodHeightMm: "ohdoor.hood_height_mm",
  hoodDepthMm: "ohdoor.hood_depth_mm",
  guideWidthMm: "ohdoor.guide_width_mm",
  guideDepthMm: "ohdoor.guide_depth_mm",
  slatHeightMm: "ohdoor.curtain_slat_height_mm",
  headroomMm: "ohdoor.headroom_mm",
  backroomMm: "ohdoor.backroom_mm",
  sideroomLeftMm: "ohdoor.sideroom_left_mm",
  sideroomRightMm: "ohdoor.sideroom_right_mm",
  operatorServiceMm: "ohdoor.operator_service_mm",
  operatorVoltageV: "ohdoor.operator_voltage_v",
  operatorPhase: "ohdoor.operator_phase",
  operatorHp: "ohdoor.operator_hp",
  operatorVa: "ohdoor.operator_va",
  planningBasis: "ohdoor.planning_basis",
} as const;

export const OHDOOR_READ = {
  schedule: "ohdoor.schedule",
  showcaseCommands: "ohdoor.showcase_commands",
} as const;

/** Generic planning disclaimer applied to all default clearances and dimensions in this add-on. */
export const OHDOOR_DEFAULT_BASIS = "Generic planning default — verify against project and manufacturer submittal";
