import { concreteImport } from "./ifc-concrete";
import {
  CALC_POINT,
  CLASS_POINT,
  CLASS_SOLIDS_POINT,
  COMMAND_POINT,
  contribute,
  definePack,
  ELEMENT_KIND_POINT,
  IFC_IMPORT_RULE_POINT,
  IFC_RELATION_POINT,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  type Pack,
} from "@permitzip/bim-pack/runtime";
import { RC_CALCS, RC_PACK_READS } from "./calcs";
import { RC_LINT_RULES } from "./checks";
import { RC_COMMANDS } from "./commands";
import {
  RC_CLASS_SOLIDS,
  RC_CLASSES,
  RC_ELEMENT_KINDS,
  RC_IFC_IMPORT_RULES,
  RC_IFC_RELATIONS,
} from "./elements";
import { RC_MANIFEST } from "./ids";

/**
 * `@permitzip/bim-pack-rc`: standalone Reinforced Concrete & Rebar add-on pack
 * built strictly through MutinyBIM's versioned add-on contract (`@permitzip/bim-pack/runtime`).
 */
export const RC_PACK: Pack = definePack(RC_MANIFEST, [
  contribute(CLASS_POINT, RC_CLASSES),
  contribute(ELEMENT_KIND_POINT, RC_ELEMENT_KINDS),
  contribute(CLASS_SOLIDS_POINT, RC_CLASS_SOLIDS),
  contribute(IFC_IMPORT_RULE_POINT, [...RC_IFC_IMPORT_RULES, concreteImport]),
  contribute(IFC_RELATION_POINT, RC_IFC_RELATIONS),
  contribute(COMMAND_POINT, RC_COMMANDS),
  contribute(LINT_RULE_POINT, RC_LINT_RULES),
  contribute(CALC_POINT, RC_CALCS),
  contribute(PACK_READ_POINT, RC_PACK_READS),
]);
