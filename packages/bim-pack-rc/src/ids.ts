import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const RC_PACK_ID = "rc" as const;

export const RC_MANIFEST: PackManifest = {
  id: RC_PACK_ID,
  name: "Reinforced Concrete",
  version: "0.2.0",
  kernel: "^1.15.0",
  description:
    "Cast-in-place reinforced concrete structures, construction joints, penetrations, BS 8666 / ISO 3766 rebar sets, cover/clash/lap lint checks, and BBS takeoff (opt-in).",
};

export const RC_KIND = {
  concreteStructure: "rc.concrete_structure",
  constructionJoint: "rc.construction_joint",
  penetration: "rc.penetration",
  rebarSet: "rc.rebar_set",
} as const;

export type RcKindId = (typeof RC_KIND)[keyof typeof RC_KIND];

export const RC_CLASS = {
  concreteStructure: "rc.concrete_structure",
  constructionJoint: "rc.construction_joint",
  penetration: "rc.penetration",
  rebarSet: "rc.rebar_set",
} as const;

export type RcClassId = (typeof RC_CLASS)[keyof typeof RC_CLASS];

export const RC_COMMAND = {
  createConcreteStructure: "rc.create_concrete_structure",
  updateConcreteStructure: "rc.update_concrete_structure",
  placeConstructionJoint: "rc.place_construction_joint",
  moveConstructionJoint: "rc.move_construction_joint",
  placePenetration: "rc.place_penetration",
  updatePenetration: "rc.update_penetration",
  placeRebarSet: "rc.place_rebar_set",
  updateRebarSet: "rc.update_rebar_set",
  extendRebarSet: "rc.extend_rebar_set",
  moveRebarBars: "rc.move_rebar_bars",
  addRebarBars: "rc.add_rebar_bars",
  invertRebarLayout: "rc.invert_rebar_layout",
} as const;

export const RC_LINT = {
  minCover: "rc.min_cover",
  barOutsideConcrete: "rc.bar_outside_concrete",
  penetrationClash: "rc.penetration_clash",
  barClashCongestion: "rc.bar_clash_congestion",
  minBendRadius: "rc.min_bend_radius",
  lapLength: "rc.lap_length",
} as const;

export const RC_CALC = {
  steelConcreteRatio: "rc.steel_concrete_ratio",
  lapLengthCheck: "rc.lap_length_check",
} as const;

export const RC_READ = {
  rebarGeometry: "rc.rebar_geometry",
  bbsSchedule: "rc.bbs_schedule",
  structureSummary: "rc.structure_summary",
} as const;

export const RC_PARAM = {
  concreteGrade: "rc.concrete_grade",
  nominalCoverMm: "rc.nominal_cover_mm",
  translucent: "rc.translucent",
  barMark: "rc.bar_mark",
  shapeCode: "rc.shape_code",
  diameterMm: "rc.diameter_mm",
  steelGrade: "rc.steel_grade",
  barSurface: "rc.bar_surface",
  cutLengthMm: "rc.cut_length_mm",
  barCount: "rc.bar_count",
  spacingMm: "rc.spacing_mm",
  layer: "rc.layer",
  totalMassKg: "rc.total_mass_kg",
  kickerHeightMm: "rc.kicker_height_mm",
} as const;
