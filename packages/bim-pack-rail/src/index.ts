export {
  RAIL_PACK_ID, RAIL_MANIFEST, RAIL_KIND, RAIL_CLASS, RAIL_COMMAND, RAIL_LINT, RAIL_CALC, RAIL_READ,
  RAIL_PARAM,
} from "./ids";
export {
  type RailAssetMetadata, type RailLinearPlacementSpec, type RailStoredMesh, type RailProfileCode,
  type TrackFormKind, type RailTrackCorridorSpec, type RailSleeperRecord, decodeRailSleeper,
  type RailTrackCorridorRecord, type RailTurnoutSpec, type RailTurnoutRecord, type RailOleStructureSpec,
  type RailOleStructureRecord, DROPPER_RADIUS_MM, oleWireLengthM, type RailOleWireSpec, type RailOleWireRecord,
  signalingCategorySchema, type SignalingAssetCategory, signalingClass, type RailSignalingAssetSpec,
  type RailSignalingAssetRecord, type RailClearanceEnvelopeSpec, type RailClearanceEnvelopeRecord,
  RAIL_MASS_KG_PER_M, trackQuantities, findAlignmentSpec, decodeRailTrackCorridor, decodeRailTurnout,
  decodeRailOleStructure, decodeRailOleWire, decodeRailSignalingAsset, decodeRailClearanceEnvelope,
  computeCurveVersineMm, kinematicGaugeSection, buildKinematicGaugePolygon, clearanceSettings,
  buildClearanceMesh, RAIL_CLASSES, RAIL_ELEMENT_KINDS, RAIL_CLASS_SOLIDS, RAIL_IFC_IMPORT_RULES,
} from "./elements";
export {
  RAIL_COMMANDS,
} from "./commands";
export {
  RAIL_LINT_RULES,
} from "./checks";
export {
  type RailSummary, type RailTrackScheduleRow, type RailOleScheduleRow, buildRailSummary,
  buildRailTrackSchedule, buildRailOleSchedule, RAIL_CALCS, RAIL_PACK_READS,
} from "./calcs";
export { railShowcaseCommands, RAIL_SHOWCASE_ELEMENTS, type RailShowcaseOptions } from "./showcase";
export { railKit } from "./script-api";
import { RAIL_PACK } from "./pack";
export { RAIL_PACK };
/** The add-on, under the name a host's opt-in list loads it by (`MUTINYBIM_OPT_IN_ADDONS`). */
export const addOnPack = RAIL_PACK;
