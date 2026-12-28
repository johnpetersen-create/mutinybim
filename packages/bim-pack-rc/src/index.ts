export {
  RC_PACK_ID, RC_MANIFEST, RC_KIND, type RcKindId, RC_CLASS, type RcClassId, RC_COMMAND, RC_LINT, RC_CALC,
  RC_READ, RC_PARAM,
} from "./ids";
export {
  REBAR_SHAPE_CODES, type RebarShapeCode, REBAR_LAYERS, type RebarLayer, REBAR_SURFACES, type RebarSurface,
  type RebarShapeDims, type RebarFrame, type RebarBarOverride, type ExtraRebarBar, type RebarSetSpec,
  type ExpandedRebarBar, minMandrelRadiusMm, centerlineFilletRadiusMm, computeBarMassKg, roundBs8666CutLengthMm,
  buildLocalShapeVertices, expandRebarSetBars, expandRebarSetPaths, type RebarCut, summarizeRebarSet,
} from "./shapes";
export {
  CONCRETE_REGION_ROLES, type ConcreteRegionRole, type ConcreteRegion, type ConcreteStructureSpec,
  type RcConstructionJointSpec, PENETRATION_SHAPES, type PenetrationShape, type RcPenetrationSpec,
  type ConcreteMesh, regionTopZAt, regionVolumeM3, penetrationVolumeM3, computeConcreteVolumeSummary,
  buildConcreteStructureMesh, signedMeshVolumeM3, regionSignedDepthMm, penetrationClearanceMm,
  concretePointCover, concreteStructurePlanOutline,
} from "./concrete";
export {
  type ConcreteStructureRecord, type ConstructionJointRecord, type PenetrationRecord, type RebarSetRecord,
  isConcreteStructureRecord, isConstructionJointRecord, isPenetrationRecord, isRebarSetRecord,
  decodeConcreteStructure, decodeConstructionJoint, decodePenetration, decodeRebarSet, penetrationsForHost,
  constructionJointsForHost, rebarSetsInModel, rebarPathsOf, concreteStructureRecord, constructionJointRecord,
  penetrationRecord, rebarSetRecord, RC_CLASSES, RC_ELEMENT_KINDS, RC_CLASS_SOLIDS, RC_IFC_IMPORT_RULES,
  RC_IFC_RELATIONS, isValidConcreteRegion,
} from "./elements";
export {
  createConcreteStructureSchema, updateConcreteStructureSchema, placeConstructionJointSchema,
  moveConstructionJointSchema, placePenetrationSchema, updatePenetrationSchema, placeRebarSetSchema,
  updateRebarSetSchema, extendRebarSetSchema, moveRebarBarsSchema, addRebarBarsSchema,
  invertRebarLayoutSchema, RC_COMMANDS, type RcCommand,
} from "./commands";
export {
  segmentDistance3dMm, RC_MIN_COVER_RULE, RC_BAR_OUTSIDE_CONCRETE_RULE, RC_PENETRATION_CLASH_RULE,
  RC_BAR_CLASH_CONGESTION_RULE, RC_MIN_BEND_RADIUS_RULE, RC_LAP_LENGTH_RULE, RC_LINT_RULES,
} from "./checks";
export {
  type BbsScheduleRow, type BbsScheduleResult, buildBbsSchedule, type StructureSummaryResult,
  buildStructureSummary, RC_PACK_READS, RC_STEEL_CONCRETE_RATIO_CALC, RC_LAP_LENGTH_CALC, RC_CALCS,
} from "./calcs";
export { rc, type RcScriptContext } from "./script-api";
import { RC_PACK } from "./pack";
export { RC_PACK };
/** The add-on, under the name a host's opt-in list loads it by (`MUTINYBIM_OPT_IN_ADDONS`). */
export const addOnPack = RC_PACK;
