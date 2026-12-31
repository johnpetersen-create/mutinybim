export { FABRIC_PACK_ID, FABRIC_MANIFEST, FABRIC_CALC, FABRIC_CHART_SOURCE, FABRIC_CHART_SPACE, FABRIC_SHEET, FABRIC_READ } from "./ids";
export {
  solveCableNet,
  checkEquilibrium,
  checkPlanarity,
  type Vec3,
  type CableBranchInput,
  type CableNetInput,
  type SolveCableNetOptions,
  type EquilibriumCheckResult,
  type PlanarityCheckResult,
  type CableNetBranchResult,
  type CableNetLocalFrame,
  type CableNetSolution,
  type CableNetErrorCode,
  type CableNetResult,
} from "./solver";
export { FABRIC_FORCE_DENSITY_CALC, forceDensityInputSchema } from "./calcs";
export { FABRIC_SAIL_TO_GROUND_CALC, sailToGroundInputSchema } from "./ground-calc";
export { fourCornerNet, type FourCornerNetSpec } from "./four-corner-net";
export {
  carryMast,
  footingReaction,
  sailToGround,
  type FootingReaction,
  type GroundForce,
  type MastInput,
  type MastResult,
  type SailToGround,
  type SailToGroundInput,
  type SailToGroundResult,
  type StayResult,
} from "./ground";
export { FABRIC_SHOWCASE_SAIL } from "./sail-case";
export {
  FABRIC_SHEET_ID,
  FABRIC_CABLE_NET_SHEET,
  cableNetSheetOptions,
  cableNetInputFromSheet,
  cableNetCalcSheetSpec,
  type CableNetDisplayMode,
  type CableNetSheetOptions,
} from "./sheet";
export { FABRIC_SAIL_TO_GROUND_SHEET, sailSheetOptions } from "./ground-sheet";
export { FABRIC_SAIL_LINES, FABRIC_SAIL_VIEW, traceNet } from "./sail-lines";
export { FABRIC_SAIL_IDS, FABRIC_SAIL_SHEET_NUMBER, sailShowcaseCommands } from "./sail-showcase";
export {
  FABRIC_SHOWCASE_SHEET_NUMBER,
  FABRIC_SHOWCASE_IDS,
  FABRIC_SHOWCASE_SADDLE_INPUT,
  FABRIC_SHOWCASE_FLAT_INPUT,
  fabricShowcaseCommands,
  FABRIC_PACK_READS,
  type FabricShowcaseOptions,
} from "./showcase";
import { FABRIC_CALCS, FABRIC_PACK } from "./pack";
export { FABRIC_CALCS, FABRIC_PACK };

/** The add-on, under the name a host's opt-in list loads it by (`MUTINYBIM_OPT_IN_ADDONS`). */
export const addOnPack = FABRIC_PACK;
