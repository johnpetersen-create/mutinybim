import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const RAIL_PACK_ID = "rail" as const;

export const RAIL_MANIFEST: PackManifest = {
  id: RAIL_PACK_ID,
  name: "Railway & Electrification",
  version: "0.2.0",
  kernel: "^1.15.0",
  description:
    "IFC 4.3 railways: canted track corridors, sleepers, ballast, turnouts, OLE masts & staggered catenary wires, ETCS signaling/balises, and kinematic clearance checks (opt-in).",
};

export const RAIL_KIND = {
  sleeper: "rail.sleeper",
  trackCorridor: "rail.track_corridor",
  turnout: "rail.turnout",
  oleStructure: "rail.ole_structure",
  oleWire: "rail.ole_wire",
  signalingAsset: "rail.signaling_asset",
  clearanceEnvelope: "rail.clearance_envelope",
} as const;

export const RAIL_CLASS = {
  trackCorridor: "rail.track_corridor",
  trackElement: "rail.track_element",
  turnout: "rail.turnout",
  oleStructure: "rail.ole_structure",
  oleContactWire: "rail.ole_contact_wire",
  oleCatenaryWire: "rail.ole_catenary_wire",
  signal: "rail.signal",
  sensor: "rail.sensor",
  commsAppliance: "rail.comms_appliance",
  clearanceEnvelope: "rail.clearance_envelope",
} as const;

export const RAIL_COMMAND = {
  createTrackCorridor: "rail.create_track_corridor",
  placeTurnout: "rail.place_turnout",
  placeOleStructure: "rail.place_ole_structure",
  createOleWireSpan: "rail.create_ole_wire_span",
  placeSignalingAsset: "rail.place_signaling_asset",
  moveSignalingAsset: "rail.move_signaling_asset",
  createClearanceEnvelope: "rail.create_clearance_envelope",
} as const;

export const RAIL_LINT = {
  kinematicClearance: "rail.kinematic_clearance",
  cantDeficiency: "rail.cant_deficiency",
  oleStaggerHeight: "rail.ole_stagger_height",
  uniclassAssetData: "rail.uniclass_asset_data",
} as const;

export const RAIL_CALC = {
  cantEquilibrium: "rail.cant_equilibrium",
} as const;

export const RAIL_READ = {
  summary: "rail.summary",
  trackSchedule: "rail.track_schedule",
  oleSchedule: "rail.ole_schedule",
  showcaseCommands: "rail.showcase_commands",
} as const;

export const RAIL_PARAM = {
  gaugeMm: "rail.gauge_mm",
  trackForm: "rail.track_form",
  startDistanceMm: "rail.start_distance_mm",
  endDistanceMm: "rail.end_distance_mm",
  sleeperSpacingMm: "rail.sleeper_spacing_mm",
  designSpeedKmh: "rail.design_speed_kmh",
  railProfile: "rail.rail_profile",
  trackLengthM: "rail.track_length_m",
  railSteelKg: "rail.rail_steel_kg",
  sleeperCount: "rail.sleeper_count",
  ballastDepthMm: "rail.ballast_depth_mm",
  ballastTopWidthMm: "rail.ballast_top_width_mm",
  ballastSlopeRatio: "rail.ballast_slope_ratio",
  maxCantDeficiencyMm: "rail.max_cant_deficiency_mm",
  ballastVolumeM3: "rail.ballast_volume_m3",
  wireLengthM: "rail.wire_length_m",
  contactHeightMm: "rail.contact_height_mm",
  systemHeightMm: "rail.system_height_mm",
  staggerMm: "rail.stagger_mm",
  maxStaggerMm: "rail.max_stagger_mm",
  minContactHeightMm: "rail.min_contact_height_mm",
  maxContactHeightMm: "rail.max_contact_height_mm",
  mastSpacingMm: "rail.mast_spacing_mm",
  dropperSpacingMm: "rail.dropper_spacing_mm",
  catenarySagMm: "rail.catenary_sag_mm",
  envelopeName: "rail.envelope_name",
  gaugeStandard: "rail.gauge_standard",
  halfWidthMm: "rail.half_width_mm",
  heightMm: "rail.height_mm",
  bogieCentersMm: "rail.bogie_centers_mm",
  lateralMarginMm: "rail.lateral_margin_mm",
  verticalMarginMm: "rail.vertical_margin_mm",
  stepMm: "rail.step_mm",
  turnoutType: "rail.turnout_type",
  hand: "rail.hand",
  frogRatio: "rail.frog_ratio",
  divergingRadiusMm: "rail.diverging_radius_mm",
  lengthMm: "rail.length_mm",
  switchBladeLengthMm: "rail.switch_blade_length_mm",
  maxDivergingSpeedKmh: "rail.max_diverging_speed_kmh",
  structureType: "rail.structure_type",
  voltageKv: "rail.voltage_kv",
  mastHeightMm: "rail.mast_height_mm",
  cantileverArmMm: "rail.cantilever_arm_mm",
  foundationType: "rail.foundation_type",
  aspectOrModel: "rail.aspect_or_model",
  signalingCategory: "rail.signaling_category",
  assetId: "rail.asset_id",
  uniclassCode: "rail.uniclass_code",
} as const;
