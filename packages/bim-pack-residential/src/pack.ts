// SPDX-License-Identifier: Apache-2.0
import {
  CALC_POINT,
  contribute,
  definePack,
  LINT_RULE_POINT,
  PACK_READ_POINT,
  PARAMETER_SET_POINT,
  PROVISION_SET_POINT,
  type Pack,
} from "@permitzip/bim-pack/runtime";
import { CLADDING_ORDER_CALC } from "./calcs/cladding-order";
import { DECK_LEDGER_CALC } from "./calcs/deck-ledger";
import { DECK_CALCS, DECK_PARAMETER_SETS, DECK_READS, DECK_RULES, DECK_TAKEOFF_READ_ID } from "./decks";
import {
  ENERGY_REMODEL_CALCS,
  ENERGY_REMODEL_PARAMETER_SETS,
  ENERGY_REMODEL_PROVISIONS,
  ENERGY_REMODEL_READ_ID,
  ENERGY_REMODEL_READS,
  ENERGY_REMODEL_RULES,
  ENERGY_UA_AUDIT_READ_ID,
} from "./energy-remodel";
import { RESIDENTIAL_MANIFEST, RESIDENTIAL_READ } from "./ids";
import { INTERIOR_CALCS, INTERIOR_PARAMETER_SETS, INTERIOR_READ_ID, INTERIOR_READS, INTERIOR_RULES } from "./interiors";
import { RESIDENTIAL_PARAMETER_SETS } from "./parameters";
import { RESIDENTIAL_PROVISION_SETS } from "./provisions/irc-2021";
import { RESIDENTIAL_PACK_READS } from "./reads";
import {
  ROOF_FOUNDATION_CALCS,
  ROOF_FOUNDATION_PARAMETER_SETS,
  ROOF_FOUNDATION_READ,
  ROOF_FOUNDATION_READS,
  ROOF_FOUNDATION_RULES,
} from "./roofing-foundation";
import { ENVELOPE_LINT_RULES } from "./rules/envelope-rules";
import { IRC_LINT_RULES } from "./rules/irc-rules";
import { RESIDENTIAL_SHOWCASE_READ_ID } from "./showcase";
import {
  MASTER_TAKEOFF_READ_ID,
  PROJECT_STARTERS_READ_ID,
  STARTERS_TAKEOFF_CALCS,
  STARTERS_TAKEOFF_READS,
} from "./starters-takeoff";

/** All add-on read IDs contributed by `bim-pack-residential`, in README order. */
export const RESIDENTIAL_READ_IDS = [
  RESIDENTIAL_READ.envelopeTakeoff,
  DECK_TAKEOFF_READ_ID,
  INTERIOR_READ_ID,
  ROOF_FOUNDATION_READ.roofingAndFoundationTakeoff,
  ENERGY_REMODEL_READ_ID,
  ENERGY_UA_AUDIT_READ_ID,
  PROJECT_STARTERS_READ_ID,
  MASTER_TAKEOFF_READ_ID,
  RESIDENTIAL_SHOWCASE_READ_ID,
] as const;

/**
 * `bim-pack-residential`: opt-in Residential Building add-on pack
 * integrating all six residential slices strictly through MutinyBIM's
 * versioned add-on contract.
 */
export const RESIDENTIAL_PACK: Pack = definePack(RESIDENTIAL_MANIFEST, [
  contribute(PARAMETER_SET_POINT, [
    ...RESIDENTIAL_PARAMETER_SETS,
    ...DECK_PARAMETER_SETS,
    ...INTERIOR_PARAMETER_SETS,
    ...ROOF_FOUNDATION_PARAMETER_SETS,
    ...ENERGY_REMODEL_PARAMETER_SETS,
  ]),
  contribute(PROVISION_SET_POINT, [
    ...RESIDENTIAL_PROVISION_SETS,
    ...ENERGY_REMODEL_PROVISIONS,
  ]),
  contribute(PACK_READ_POINT, [
    ...RESIDENTIAL_PACK_READS,
    ...DECK_READS,
    ...INTERIOR_READS,
    ...ROOF_FOUNDATION_READS,
    ...ENERGY_REMODEL_READS,
    ...STARTERS_TAKEOFF_READS,
  ]),
  contribute(CALC_POINT, [
    CLADDING_ORDER_CALC,
    DECK_LEDGER_CALC,
    ...DECK_CALCS,
    ...INTERIOR_CALCS,
    ...ROOF_FOUNDATION_CALCS,
    ...ENERGY_REMODEL_CALCS,
    ...STARTERS_TAKEOFF_CALCS,
  ]),
  contribute(LINT_RULE_POINT, [
    ...ENVELOPE_LINT_RULES,
    ...IRC_LINT_RULES,
    ...DECK_RULES,
    ...INTERIOR_RULES,
    ...ROOF_FOUNDATION_RULES,
    ...ENERGY_REMODEL_RULES,
  ]),
]);
