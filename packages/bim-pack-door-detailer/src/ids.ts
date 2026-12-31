/**
 * Every id the Door detailer add-on owns, in one place. Stored ids are frozen once a model holds them.
 */

export const PACK_ID = "door_detailer";
export const PACK_VERSION = "0.5.0";

/** The Openings add-on this one reads (its hardware sets), and the version range it was built against. */
export const OPENINGS_PACK_ID = "openings";
export const OPENINGS_RANGE = ">=0.8.0 <1.0.0";

/**
 * The detailing record: how one Openings hardware set is wired into a modelled opening. Its id is the hardware set's
 * id, exactly as saved, so a set has at most one detailing.
 */
export const DETAILING_TYPE = "door_detailer.detailing";
export const DETAILING_PREFIX = "door_detailer_dt";

/** Lint rules: one claim per finding. */
export const RULE_IDS = {
  /** The modelled opening breaks one of its checked properties; the finding names it and the shortest steps. */
  egressModel: "door_detailer.egress_model",
  /** A detailing names a modelled opening the door's hardware set can't be mapped to, so nothing was checked. */
  modelNotChecked: "door_detailer.model_not_checked",
  /**
   * STA-1 only: the stair side stays locked in a fire alarm or with power off, so someone in the stair can't get back
   * onto the floor. Its own claim, apart from egress_model: re-entry is a different duty from free egress.
   */
  fireReentry: "door_detailer.fire_reentry",
  /**
   * STR-1 and MOR-1: a normal exit raises the controller's forced-door alarm (NoFalseForcedDoorAlarm). A warning, apart
   * from egress_model's errors: the person still gets out, but the nuisance alarm trains staff to ignore real ones (#338).
   */
  forcedDoorAlarm: "door_detailer.forced_door_alarm",
} as const;

export type DoorDetailerRuleId = (typeof RULE_IDS)[keyof typeof RULE_IDS];
export const ALL_RULE_IDS: readonly DoorDetailerRuleId[] = Object.values(RULE_IDS);

/** The modelled openings this version can check. */
export const OPENING_IDS = ["STR-1", "MOR-1", "STA-1", "CLS-1", "MAG-1", "ELR-2"] as const;
export type OpeningId = (typeof OPENING_IDS)[number];
