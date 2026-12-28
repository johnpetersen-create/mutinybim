import {
  CALC_POINT,
  CLASS_POINT,
  CLASS_SOLIDS_POINT,
  COMMAND_POINT,
  contribute,
  definePack,
  ELEMENT_KIND_POINT,
  IFC_IMPORT_RULE_POINT,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  type Pack,
} from "@permitzip/bim-pack/runtime";
import { RAIL_CALCS, RAIL_PACK_READS } from "./calcs";
import { RAIL_LINT_RULES } from "./checks";
import { RAIL_COMMANDS } from "./commands";
import { RAIL_CLASS_SOLIDS, RAIL_CLASSES, RAIL_ELEMENT_KINDS, RAIL_IFC_IMPORT_RULES } from "./elements";
import { RAIL_MANIFEST } from "./ids";

/**
 * `@permitzip/bim-pack-rail`: standalone Railway & Electrification add-on pack
 * built strictly through MutinyBIM's versioned add-on contract.
 */
export const RAIL_PACK: Pack = definePack(RAIL_MANIFEST, [
  contribute(CLASS_POINT, RAIL_CLASSES),
  contribute(ELEMENT_KIND_POINT, RAIL_ELEMENT_KINDS),
  contribute(CLASS_SOLIDS_POINT, RAIL_CLASS_SOLIDS),
  contribute(IFC_IMPORT_RULE_POINT, RAIL_IFC_IMPORT_RULES),
  contribute(COMMAND_POINT, RAIL_COMMANDS),
  contribute(LINT_RULE_POINT, RAIL_LINT_RULES),
  contribute(CALC_POINT, RAIL_CALCS),
  contribute(PACK_READ_POINT, RAIL_PACK_READS),
]);
