import { SUPPORT_CLASSES, SUPPORT_KINDS } from "./supports";
import { CALC_SHEET_POINT } from "@permitzip/bim-kernel/calc-sheets";
import { CLASS_POINT, ELEMENT_KIND_POINT, CALC_POINT, CHART_SOURCE_POINT, CHART_SPACE_POINT, PACK_READ_POINT, contribute, definePack, type Pack } from "@permitzip/bim-pack/runtime";
import { FABRIC_FORCE_DENSITY_CALC } from "./calcs";
import { FABRIC_SAIL_TO_GROUND_CALC } from "./ground-calc";
import { FABRIC_MANIFEST } from "./ids";
import { FABRIC_SAIL_TO_GROUND_SHEET } from "./ground-sheet";
import { FABRIC_SAIL_LINES, FABRIC_SAIL_VIEW } from "./sail-lines";
import { FABRIC_CABLE_NET_SHEET } from "./sheet";
import { FABRIC_PACK_READS } from "./showcase";

export const FABRIC_CALCS = [FABRIC_FORCE_DENSITY_CALC, FABRIC_SAIL_TO_GROUND_CALC] as const;

/**
 * `@permitzip/bim-pack-fabric`: opt-in Tensile Fabric (cable-net form-finding)
 * add-on pack built strictly on MutinyBIM's versioned add-on contract.
 *
 * Implements the linear Force Density Method (Schek 1974) for pin-jointed
 * cable nets in tension. Not a fabric membrane solver; does not model wind,
 * material stretch, or cutting patterns.
 */
export const FABRIC_PACK: Pack = definePack(FABRIC_MANIFEST, [
  contribute(CLASS_POINT, SUPPORT_CLASSES),
  contribute(ELEMENT_KIND_POINT, SUPPORT_KINDS),
  contribute(CALC_POINT, FABRIC_CALCS),
  contribute(CALC_SHEET_POINT, [FABRIC_CABLE_NET_SHEET, FABRIC_SAIL_TO_GROUND_SHEET]),
  contribute(CHART_SOURCE_POINT, [FABRIC_SAIL_LINES]),
  contribute(CHART_SPACE_POINT, [FABRIC_SAIL_VIEW]),
  contribute(PACK_READ_POINT, FABRIC_PACK_READS),
]);
