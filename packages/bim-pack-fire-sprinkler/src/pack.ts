// SPDX-License-Identifier: Apache-2.0
import {
  CLASS_POINT,
  FIELD_PROVIDER_POINT,
  LIBRARY_ROWS_POINT,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  PARAMETER_SET_POINT,
  PART_TYPE_POINT,
  SERVICE_LINE_CODE_POINT,
  SERVICE_POINT,
  TAG_STYLE_PRESET_POINT,
  contribute,
  definePack,
  type ErasedContribution,
  type Pack,
} from "@permitzip/bim-pack/runtime";
import { FIRE_SPRINKLER_LINT_RULES } from "./checks";
import { FIRE_SPRINKLER_PART_TYPES } from "./heads";
import { FIRE_SPRINKLER_MANIFEST } from "./ids";
import {
  FIRE_SPRINKLER_CLASSES,
  FIRE_SPRINKLER_FIELD_PROVIDER,
  FIRE_SPRINKLER_LIBRARY_ROWS,
  FIRE_SPRINKLER_PARAMETER_SETS,
  FIRE_SPRINKLER_TAG_PRESETS,
} from "./parameters";
import { FIRE_SPRINKLER_READS } from "./reads";
import { FIRE_SPRINKLER_SERVICE_LINE_CODES, FIRE_SPRINKLER_SERVICES } from "./services";

export const FIRE_SPRINKLER_CONTRIBUTIONS: readonly ErasedContribution[] = [
  contribute(CLASS_POINT, FIRE_SPRINKLER_CLASSES),
  contribute(SERVICE_POINT, FIRE_SPRINKLER_SERVICES),
  contribute(SERVICE_LINE_CODE_POINT, FIRE_SPRINKLER_SERVICE_LINE_CODES),
  contribute(PARAMETER_SET_POINT, FIRE_SPRINKLER_PARAMETER_SETS),
  contribute(PART_TYPE_POINT, FIRE_SPRINKLER_PART_TYPES),
  contribute(FIELD_PROVIDER_POINT, [{ id: "fire_sprinkler.fields", provider: FIRE_SPRINKLER_FIELD_PROVIDER, rank: 25 }]),
  contribute(LIBRARY_ROWS_POINT, FIRE_SPRINKLER_LIBRARY_ROWS),
  contribute(TAG_STYLE_PRESET_POINT, FIRE_SPRINKLER_TAG_PRESETS),
  contribute(LINT_RULE_POINT, FIRE_SPRINKLER_LINT_RULES),
  contribute(PACK_READ_POINT, FIRE_SPRINKLER_READS),
];

/**
 * `@permitzip/bim-pack-fire-sprinkler`: opt-in add-on pack for NFPA 13 fire sprinkler heads,
 * branch lines and mains on the shared pipe network, per-space hazard classifications, and
 * spacing/coverage coordination rules.
 */
export const FIRE_SPRINKLER_PACK: Pack = definePack(FIRE_SPRINKLER_MANIFEST, FIRE_SPRINKLER_CONTRIBUTIONS);
