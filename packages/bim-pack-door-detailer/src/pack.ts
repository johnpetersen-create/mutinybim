/**
 * The Door detailer add-on: wires an Openings hardware set into a modelled electrified opening (STR-1, MOR-1, STA-1,
 * CLS-1, MAG-1 or ELR-2) and checks every reachable state of it. It reads the Openings add-on's hardware sets and never
 * edits them.
 * Its TLA+ models live in formal/, checked by TLC; the rules run TypeScript ports whose state graphs a test holds
 * equal to TLC's for every committed config (formal/README.md).
 */
import { CATALOG_ENTRY_POINT, LINT_RULE_POINT, PACK_READ_POINT, contribute, definePack, type ErasedContribution, type Pack, type RuleDef } from "@permitzip/bim-pack/runtime";
import { DETAILING_ROW } from "./detailing";
import { OPENINGS_PACK_ID, OPENINGS_RANGE, PACK_ID, PACK_VERSION } from "./ids";
import { DOOR_DETAILER_READS } from "./reads";
import { EGRESS_MODEL_RULES } from "./rules/egress-model";
import { FIRE_REENTRY_RULES } from "./rules/fire-reentry";
import { FORCED_DOOR_ALARM_RULES } from "./rules/forced-door-alarm";

/** Every lint rule, in ALL_RULE_IDS order. */
export const DOOR_DETAILER_RULES: readonly RuleDef[] = [...EGRESS_MODEL_RULES, ...FIRE_REENTRY_RULES, ...FORCED_DOOR_ALARM_RULES];

export const DOOR_DETAILER_CONTRIBUTIONS: readonly ErasedContribution[] = [
  contribute(CATALOG_ENTRY_POINT, [DETAILING_ROW]),
  contribute(LINT_RULE_POINT, [...DOOR_DETAILER_RULES]),
  contribute(PACK_READ_POINT, DOOR_DETAILER_READS),
];

export const DOOR_DETAILER_PACK: Pack = definePack(
  {
    id: PACK_ID,
    name: "Door detailer",
    version: PACK_VERSION,
    kernel: "^1.14.0",
    description: "Wires Openings hardware sets into modelled electrified openings and checks every reachable state (unofficial, opt-in; design intent only).",
    requires: [{ id: OPENINGS_PACK_ID, range: OPENINGS_RANGE }],
  },
  DOOR_DETAILER_CONTRIBUTIONS,
);
