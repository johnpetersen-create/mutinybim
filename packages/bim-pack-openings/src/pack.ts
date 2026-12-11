/**
 * The Openings add-on: door hardware sets, a door hardware schedule and checks on doors, built only through
 * the add-on contract. It needs the Architecture add-on (doors, door operation and handing, the
 * "fire_resistance" rating kind).
 */
import { CATALOG_ENTRY_POINT, FORM_SCHEDULE_POINT, LIBRARY_ROWS_POINT, LINT_RULE_POINT, PACK_READ_POINT, PARAMETER_SET_POINT, contribute, definePack, type ErasedContribution, type Pack } from "@permitzip/bim-pack/runtime";
import { EXIT_PARAMETER_SET, EXIT_TABLE_ROW } from "./exit";
import { HARDWARE_SET_ROW } from "./hardware-sets";
import { PACK_ID, PACK_VERSION } from "./ids";
import { LIBRARY_PARAMETER_SET, OPENINGS_PARAMETER_SET } from "./parameters";
import { RATING_TABLE_ROWS } from "./rating-table";
import { OPENINGS_READS } from "./reads";
import { CLOSING_RULES } from "./rules/closing";
import { EGRESS_RULES } from "./rules/egress";
import { EXIT_RULES } from "./rules/exit";
import { HARDWARE_RULES } from "./rules/hardware";
import { LIBRARY_RULES } from "./rules/library";
import { RATING_RULES } from "./rules/rating";
import { SWING_RULES } from "./rules/swing";
import { DOOR_SCHEDULE, HARDWARE_SET_FORM } from "./schedules";

export const OPENINGS_CONTRIBUTIONS: readonly ErasedContribution[] = [
  contribute(PARAMETER_SET_POINT, [OPENINGS_PARAMETER_SET, EXIT_PARAMETER_SET, LIBRARY_PARAMETER_SET]),
  contribute(CATALOG_ENTRY_POINT, [HARDWARE_SET_ROW, ...RATING_TABLE_ROWS, EXIT_TABLE_ROW]),
  contribute(LIBRARY_ROWS_POINT, [DOOR_SCHEDULE]),
  contribute(FORM_SCHEDULE_POINT, [HARDWARE_SET_FORM]),
  contribute(LINT_RULE_POINT, [...RATING_RULES, ...CLOSING_RULES, ...HARDWARE_RULES, ...EXIT_RULES, ...EGRESS_RULES, ...LIBRARY_RULES, ...SWING_RULES]),
  // Batch 20 (#447): the script entry points as add-on reads, for ctx.read in a sealed script.
  contribute(PACK_READ_POINT, OPENINGS_READS),
];

export const OPENINGS_PACK: Pack = definePack(
  {
    id: PACK_ID,
    name: "Openings",
    version: PACK_VERSION,
    kernel: "^1.14.0",
    description: "Door hardware sets, a door hardware schedule, an opening library and checks on doors (unofficial, opt-in).",
    requires: [{ id: "architecture", range: "^1.0.0" }],
  },
  OPENINGS_CONTRIBUTIONS,
);
