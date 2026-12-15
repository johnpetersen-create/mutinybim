/** `bim-pack-openings`: an unofficial, opt-in MutinyBIM add-on for door hardware, built on the add-on contract. */
export * from "./ids";
export { OPENINGS_PACK, OPENINGS_CONTRIBUTIONS } from "./pack";
import { OPENINGS_PACK } from "./pack";
/** The add-on, under the name a host's opt-in list loads it by (`MUTINYBIM_OPT_IN_ADDONS`, #447). */
export const addOnPack = OPENINGS_PACK;
export { OPENINGS_READS, OPENINGS_READ_IDS, type OpeningsReadId } from "./reads";
export { RATING_TABLE_ROWS, RATING_TABLE_ROW, RATING_TABLE_SCHEMA, minDoorRating, type RatingTableEntry, type TableLookup } from "./rating-table";
export { RATING_RULES } from "./rules/rating";
export { CLOSING_RULES } from "./rules/closing";
export { HARDWARE_RULES } from "./rules/hardware";
export { OPENINGS_PARAMETER_SET, LIBRARY_PARAMETER_SET } from "./parameters";
export { HARDWARE_SET_ROW, HARDWARE_SET_SCHEMA, HARDWARE_SET_SAVE_SCHEMA, hardwareSetContradiction, CLOSING_DEVICES, LATCHING, HOLD_OPEN, PAIR_HARDWARE, HANDED, ELECTRIFIED_LOCKS, EGRESS_SIDES, MECHANICAL_LOCKS, CLOSING_LEAVES, RESTRAINT_RELEASES, RESTRAINTS_MAX, type HardwareSetEntry } from "./hardware-sets";
export { DOOR_SCHEDULE, HARDWARE_SET_FORM, HARDWARE_SET_TEMPLATE } from "./schedules";
export { CLOSURE_KINDS, CLOSURE_SCHEDULE_COLUMNS, closureLabelOf, type ClosureKind, type ClosureRating, type ClosureRatingLabel, type ClosureScheduleColumn } from "./closure-label";
export { ratingState, isUnratedLike, fireResistanceRow, type RatingState } from "./ratings";
export { doorOf, doorName, resolveSet, withRecord, doorOperation, doorHanding, readHanding, OPERATION_KEY, type Door, type SetState, type DoorOperation, type HandingState } from "./door-facts";
export { clip, quoted, hoursText, MAX_MESSAGE } from "./text";
export { EXIT_RULES } from "./rules/exit";
export { EXIT_PARAMETER_SET, EXIT_TABLE_ROW, EXIT_TABLE_SCHEMA, EGRESS_DIRECTIONS, exitRow, occupantLoad, egressDirection, exitDesignation, isExitDoor, doorSwing, type ExitTableEntry, type ExitLookup, type LoadState, type EgressState, type DesignationState, type SwingState, type EgressDirection } from "./exit";
export { EGRESS_RULES } from "./rules/egress";
export { LOCK_STATES, isLocked, blockedStates, whenBlocked, mechanicalBlock, passiveOperations, type LockState, type PassiveOperations, type MechanicalBlock } from "./egress";
export { LIBRARY_RULES, usesLibrary, openingInputOf } from "./rules/library";
export * from "./tiers";
export * from "./library";
export { openingsShowcaseCommands, OPENINGS_SHOWCASE_SHEET, OPENINGS_SHOWCASE_DOORS, OPENINGS_SHOWCASE_TABLE_IDS, type ShowcaseOptions } from "./showcase";
export { accessGaps, type AccessGaps, type AccessDoor, type UnclearDoor, type AccessLevelInput } from "./access";
export { openings, OPENINGS_SCRIPT_ENTRIES, type OpeningsScriptEntry, type OpeningsScriptName, type LibraryHit } from "./script-api";
export { type DoorRatingSelection, type DoorReadingMethod, type DoorRatingHandoverRow } from "./rating-handover";
