export {
  OHDOOR_PACK_ID,
  OHDOOR_PACK_VERSION,
  OHDOOR_MANIFEST,
  OHDOOR_CLASS,
  type OhdoorClassId,
  SECTIONAL_LIFT_TYPES,
  type SectionalLiftType,
  SPRING_MOUNTS,
  type SpringMount,
  SECTIONAL_OPERATORS,
  type SectionalOperator,
  ROLLING_OPERATORS,
  type RollingOperator,
  OPERATOR_SIDES,
  type OperatorSide,
  OPERATOR_PHASES,
  type OperatorPhase,
  OHDOOR_PARAM,
  OHDOOR_READ,
  OHDOOR_DEFAULT_BASIS,
} from "./ids";
export { OHDOOR_CLASSES, OHDOOR_PARAMETER_SET, OHDOOR_STARTER_TYPES } from "./parameters";
export {
  openingFrameOf,
  framePoint,
  frameRectCCW,
  resolveSectionalSpec,
  resolveRollingSpec,
  type OpeningFrame,
  type OperatorElectricalSpec,
  type ResolvedSectionalSpec,
  type ResolvedRollingSpec,
} from "./door-spec";
export { OHDOOR_CLASS_SOLIDS } from "./bodies";
export { OHDOOR_CLASS_CLEARANCES } from "./clearances";
export { OHDOOR_PLAN_GRAPHICS } from "./graphics";
export {
  ohdoorSectionalCommands,
  ohdoorRollingCommands,
  type SectionalDoorCommandInput,
  type RollingDoorCommandInput,
} from "./commands";
export {
  OHDOOR_FIELD_PROVIDER,
  OHDOOR_SCHEDULE,
  OHDOOR_LIBRARY_ROWS,
  OHDOOR_READS,
  buildOhdoorSchedule,
  buildOhdoorShowcaseCommands,
  type OhdoorScheduleRow,
} from "./schedules";
import { OHDOOR_PACK } from "./pack";
export { OHDOOR_PACK, OHDOOR_CONTRIBUTIONS } from "./pack";

/** The add-on, under the name a host's opt-in list loads it by (`MUTINYBIM_OPT_IN_ADDONS`). */
export const addOnPack = OHDOOR_PACK;
