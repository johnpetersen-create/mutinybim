/** `bim-pack-door-detailer`: an unofficial, opt-in MutinyBIM add-on that checks wired door hardware against TLC-checked models. */
export * from "./ids";
export { DOOR_DETAILER_PACK, DOOR_DETAILER_CONTRIBUTIONS, DOOR_DETAILER_RULES } from "./pack";
import { DOOR_DETAILER_PACK } from "./pack";
/** The add-on, under the name a host's opt-in list loads it by (`MUTINYBIM_OPT_IN_ADDONS`, #447). */
export const addOnPack = DOOR_DETAILER_PACK;
export { DETAILING_ROW, DETAILING_SCHEMA, EXIT_SWITCH_INPUTS, OUTSIDE_PLATES, POWER_TRANSFERS, FIRE_RELAY_CUTS, PUSH_BUTTON_CUTS, SENSOR_RELAY_MODES, CARD_DURING_LOCKDOWN, LOCKDOWN_AFTER_RESTART, MECHANICAL_DOGGING, DETAILING_DEFAULTS, DEFAULT_TIMERS, MAG1_DEFAULT_TIMERS, ELR2_DEFAULT_TIMERS, MAX_SENSOR_HOLD_TICKS, MAX_PUSH_BUTTON_HOLD_TICKS, MAX_RETRACTION_TICKS, TIMER_FIELDS, MIN_TICKS, MAX_TICKS, type DetailingEntry } from "./detailing";
export { checkDoor, constantsFor, detailingOf, modelVerdict, str1ConstantsFor, str1Verdict, type DoorCheck, type ModelVerdict } from "./check-door";
export { EGRESS_MODEL_RULES } from "./rules/egress-model";
export { FIRE_REENTRY_RULES } from "./rules/fire-reentry";
export { FORCED_DOOR_ALARM_RULES } from "./rules/forced-door-alarm";
export { FIRE_REENTRY_PROPERTIES, FORCED_DOOR_ALARM_PROPERTIES, whereText } from "./rules/finding";
export { explore, enabled, stateKey, StateBudgetExceeded, type Spec, type State, type Value, type Action, type Invariant, type ActionProperty, type Step, type Violation, type Exploration, type ExploreOptions } from "./explore";
export { canonicalize, canonicalFromDot, canonicalFromExploration, serializeGraph, decodeState, parseTlcState, parseTlcValue, GRAPH_FORMAT, GRAPH_FILE_LIMIT_BYTES, type CanonicalGraph, type Canonicalized } from "./canonical-graph";
export { str1Spec, checkStr1Constants, STR1_DESIGN, STR1_VARIABLES, STR1_DESIGN_INVARIANTS, STR1_DESIGN_PROPERTIES, type Str1Constants, type Str1State, type Str1Property, type Str1Options } from "./models/str1";
export { mor1Spec, checkMor1Constants, MOR1_DESIGN, MOR1_VARIABLES, MOR1_DESIGN_INVARIANTS, MOR1_DESIGN_PROPERTIES, MOR1_SWITCHES, type Mor1Constants, type Mor1State } from "./models/mor1";
export { sta1Spec, checkSta1Constants, STA1_DESIGN, STA1_VARIABLES, STA1_DESIGN_INVARIANTS, STA1_DESIGN_PROPERTIES, STA1_SWITCHES, type Sta1Constants, type Sta1State } from "./models/sta1";
export { cls1Spec, checkCls1Constants, CLS1_DESIGN, CLS1_VARIABLES, CLS1_DESIGN_INVARIANTS, CLS1_DESIGN_PROPERTIES, CLS1_SWITCHES, type Cls1Constants, type Cls1State } from "./models/cls1";
export { mag1Spec, checkMag1Constants, MAG1_DESIGN, MAG1_VARIABLES, MAG1_DESIGN_INVARIANTS, MAG1_DESIGN_PROPERTIES, MAG1_SWITCHES, MAG1_TIMERS, type Mag1Constants, type Mag1State } from "./models/mag1";
export { elr2Spec, checkElr2Constants, ELR2_DESIGN, ELR2_VARIABLES, ELR2_DESIGN_INVARIANTS, ELR2_DESIGN_PROPERTIES, ELR2_SWITCHES, ELR2_TIMERS, type Elr2Constants, type Elr2State } from "./models/elr2";
export { LEVERS, type Lever, type ModelOptions, type PanelState, type PanelTimers } from "./models/common";
export { MODEL_IDS, OPENING_MODELS, type ModelId, type ModelConstants, type OpeningModel } from "./models";
export { PROPERTY_MEANING, PROPERTY_MEANINGS, STEP_WORDS, meaningOf, stepWords } from "./words";
export { DOOR_DETAILER_READS } from "./reads";
export { doorDetailerShowcaseCommands, DETAILER_SHOWCASE_DOORS, type DetailerShowcaseOptions } from "./showcase";
