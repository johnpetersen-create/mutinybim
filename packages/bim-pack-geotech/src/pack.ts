import { CLASS_POINT, COMMAND_POINT, contribute, definePack, ELEMENT_KIND_POINT, LINT_RULE_POINT, PACK_READ_POINT, type Pack } from "@permitzip/bim-pack/runtime";
import { GEOTECH_LINT_RULES } from "./checks";
import { GEOTECH_COMMANDS } from "./commands";
import { GEOTECH_CLASSES, GEOTECH_ELEMENT_KINDS } from "./elements";
import { GEOTECH_MANIFEST } from "./ids";
import { GEOTECH_PACK_READS } from "./reads";

/** `@permitzip/bim-pack-geotech`: soil borings, on MutinyBIM's versioned add-on contract. */
export const GEOTECH_PACK: Pack = definePack(GEOTECH_MANIFEST, [
  contribute(CLASS_POINT, GEOTECH_CLASSES),
  contribute(ELEMENT_KIND_POINT, GEOTECH_ELEMENT_KINDS),
  contribute(COMMAND_POINT, GEOTECH_COMMANDS),
  contribute(LINT_RULE_POINT, GEOTECH_LINT_RULES),
  contribute(PACK_READ_POINT, GEOTECH_PACK_READS),
]);
