import {
  CLASS_CLEARANCES_POINT,
  CLASS_PLAN_GRAPHICS_POINT,
  CLASS_POINT,
  CLASS_SOLIDS_POINT,
  FIELD_PROVIDER_POINT,
  LIBRARY_ROWS_POINT,
  PACK_READ_POINT,
  PARAMETER_SET_POINT,
  STARTER_ELEMENT_TYPE_POINT,
  contribute,
  definePack,
  type ErasedContribution,
  type Pack,
} from "@permitzip/bim-pack/runtime";
import { OHDOOR_CLASS_SOLIDS } from "./bodies";
import { OHDOOR_CLASS_CLEARANCES } from "./clearances";
import { OHDOOR_PLAN_GRAPHICS } from "./graphics";
import { OHDOOR_MANIFEST } from "./ids";
import { OHDOOR_CLASSES, OHDOOR_PARAMETER_SET, OHDOOR_STARTER_TYPES } from "./parameters";
import { OHDOOR_FIELD_PROVIDER, OHDOOR_LIBRARY_ROWS, OHDOOR_READS } from "./schedules";

export const OHDOOR_CONTRIBUTIONS: readonly ErasedContribution[] = [
  contribute(CLASS_POINT, OHDOOR_CLASSES),
  contribute(PARAMETER_SET_POINT, [OHDOOR_PARAMETER_SET]),
  contribute(CLASS_SOLIDS_POINT, OHDOOR_CLASS_SOLIDS),
  contribute(CLASS_CLEARANCES_POINT, OHDOOR_CLASS_CLEARANCES),
  contribute(CLASS_PLAN_GRAPHICS_POINT, OHDOOR_PLAN_GRAPHICS),
  contribute(FIELD_PROVIDER_POINT, [{ id: "ohdoor.fields", provider: OHDOOR_FIELD_PROVIDER, rank: 20 }]),
  contribute(LIBRARY_ROWS_POINT, OHDOOR_LIBRARY_ROWS),
  contribute(STARTER_ELEMENT_TYPE_POINT, OHDOOR_STARTER_TYPES),
  contribute(PACK_READ_POINT, OHDOOR_READS),
];

/**
 * `@permitzip/bim-pack-ohdoor`: opt-in add-on pack for commercial and industrial
 * sectional (08 36 00) and rolling (08 33 00) overhead doors.
 */
export const OHDOOR_PACK: Pack = definePack(OHDOOR_MANIFEST, OHDOOR_CONTRIBUTIONS);
