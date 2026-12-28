import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const BRIDGE_PACK_ID = "bridge" as const;

export const BRIDGE_MANIFEST: PackManifest = {
  id: BRIDGE_PACK_ID,
  name: "Bridges & Viaducts",
  version: "0.2.0",
  kernel: "^1.15.0",
  description:
    "IFC 4.3 bridges and viaducts: 3D alignments, hollow/haunched box-girder and composite decks, skewed/battered substructure, deep piles, bearings, PT tendons, and geotechnical strata (opt-in).",
};

export const BRIDGE_KIND = {
  alignment: "bridge.alignment",
  deckSegment: "bridge.deck_segment",
  substructure: "bridge.substructure",
  pile: "bridge.pile",
  bearing: "bridge.bearing",
  tendon: "bridge.tendon",
  accessory: "bridge.accessory",
  geotechStratum: "bridge.geotech_stratum",
} as const;

export type BridgeKindId = (typeof BRIDGE_KIND)[keyof typeof BRIDGE_KIND];

export const BRIDGE_CLASS = {
  alignment: "bridge.alignment",
  deckSegment: "bridge.deck_segment",
  substructure: "bridge.substructure",
  pile: "bridge.pile",
  bearing: "bridge.bearing",
  tendon: "bridge.tendon",
  accessory: "bridge.accessory",
  geotechStratum: "bridge.geotech_stratum",
  // Additional IFC 4.3 bridge-infrastructure classes routed onto bridge kinds:
  pavement: "bridge.pavement",
  course: "bridge.course",
  kerb: "bridge.kerb",
  covering: "bridge.covering",
  member: "bridge.member",
  fastener: "bridge.fastener",
  railing: "bridge.railing",
  sign: "bridge.sign",
  earthworks: "bridge.earthworks",
  builtElement: "bridge.built_element",
  assembly: "bridge.assembly",
} as const;

export type BridgeClassId = (typeof BRIDGE_CLASS)[keyof typeof BRIDGE_CLASS];

export const BRIDGE_COMMAND = {
  createAlignment: "bridge.create_alignment",
  createDeckSegment: "bridge.create_deck_segment",
  createCompositeGirder: "bridge.create_composite_girder",
  placeSubstructure: "bridge.place_substructure",
  placePile: "bridge.place_pile",
  updatePileAsBuilt: "bridge.update_pile_asbuilt",
  placeBearing: "bridge.place_bearing",
  updateBearing: "bridge.update_bearing",
  placeTendon: "bridge.place_tendon",
} as const;

export const BRIDGE_LINT = {
  uniclassAssetData: "bridge.uniclass_asset_data",
  pileRockSocket: "bridge.pile_rock_socket",
  tendonMinRadius: "bridge.tendon_min_radius",
  tendonCurvature: "bridge.tendon_curvature",
  bearingSeatingLevel: "bridge.bearing_seating_level",
  deckClearance: "bridge.deck_clearance",
  precamberSoffit: "bridge.precamber_soffit",
} as const;

export const BRIDGE_CALC = {
  superstructureVolume: "bridge.superstructure_volume",
  tendonSteelMass: "bridge.tendon_steel_mass",
} as const;

export const BRIDGE_READ = {
  bridgeSummary: "bridge.summary",
  pileSchedule: "bridge.pile_schedule",
  bearingSchedule: "bridge.bearing_schedule",
  showcaseCommands: "bridge.showcase_commands",
} as const;

export const BRIDGE_PARAM = {
  assetId: "bridge.asset_id",
  uniclassCode: "bridge.uniclass_code",
  bridgePart: "bridge.part_role",
  concreteGrade: "bridge.concrete_grade",
  designLifeYears: "bridge.design_life_years",
  volumeM3: "bridge.volume_m3",
  volumeWithheld: "bridge.volume_withheld",
  pileMark: "bridge.pile_mark",
  pileType: "bridge.pile_type",
  pileMaxEccentricityMm: "bridge.pile_max_eccentricity_mm",
  pileRockheadMm: "bridge.pile_rockhead_mm",
  pileRequiredSocketMm: "bridge.pile_required_socket_mm",
  pileDiameterMm: "bridge.pile_diameter_mm",
  pileCutOffMm: "bridge.pile_cutoff_mm",
  pileDesignToeMm: "bridge.pile_design_toe_mm",
  pileActualToeMm: "bridge.pile_actual_toe_mm",
  pileEccentricityMm: "bridge.pile_eccentricity_mm",
  bearingType: "bridge.bearing_type",
  bearingDof: "bridge.bearing_dof",
  bearingMark: "bridge.bearing_mark",
  bearingSeatingMm: "bridge.bearing_seating_mm",
  bearingPresetMm: "bridge.bearing_preset_mm",
  bearingLoadKn: "bridge.bearing_load_kn",
  bearingMaxMovementMm: "bridge.bearing_max_movement_mm",
  tendonDiameterMm: "bridge.tendon_diameter_mm",
  tendonJackingForceKn: "bridge.tendon_jacking_force_kn",
  tendonMinRadiusMm: "bridge.tendon_min_radius_mm",
  tendonMassKg: "bridge.tendon_mass_kg",
  minClearanceMm: "bridge.min_clearance_mm",
  soffitElevationMm: "bridge.soffit_elevation_mm",
} as const;
