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
import { BRIDGE_CALCS, BRIDGE_PACK_READS } from "./calcs";
import { BRIDGE_LINT_RULES } from "./checks";
import { BRIDGE_COMMANDS } from "./commands";
import { BRIDGE_CLASS_SOLIDS, BRIDGE_CLASSES, BRIDGE_ELEMENT_KINDS, BRIDGE_IFC_IMPORT_RULES } from "./elements";
import { BRIDGE_MANIFEST } from "./ids";

/**
 * `@permitzip/bim-pack-bridge`: standalone Bridges & Viaducts add-on pack built
 * strictly through MutinyBIM's versioned add-on contract (`@permitzip/bim-pack/runtime`).
 */
export const BRIDGE_PACK: Pack = definePack(BRIDGE_MANIFEST, [
  contribute(CLASS_POINT, BRIDGE_CLASSES),
  contribute(ELEMENT_KIND_POINT, BRIDGE_ELEMENT_KINDS),
  contribute(CLASS_SOLIDS_POINT, BRIDGE_CLASS_SOLIDS),
  contribute(IFC_IMPORT_RULE_POINT, BRIDGE_IFC_IMPORT_RULES),
  contribute(COMMAND_POINT, BRIDGE_COMMANDS),
  contribute(LINT_RULE_POINT, BRIDGE_LINT_RULES),
  contribute(CALC_POINT, BRIDGE_CALCS),
  contribute(PACK_READ_POINT, BRIDGE_PACK_READS),
]);
