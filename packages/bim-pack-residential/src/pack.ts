// SPDX-License-Identifier: Apache-2.0
import { CALC_SHEET_POINT } from "@permitzip/bim-kernel/calc-sheets";
import {
  BLOCK_DEPENDENCY_POINT,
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
import { DECK_CALCS, DECK_PARAMETER_SETS, DECK_READS, DECK_TAKEOFF_READ_ID } from "./decks";
import {
  ENERGY_REMODEL_CALCS,
  ENERGY_REMODEL_PARAMETER_SETS,
  ENERGY_REMODEL_PROVISIONS,
  ENERGY_REMODEL_READ_ID,
  ENERGY_REMODEL_READS,
  ENERGY_UA_AUDIT_READ_ID,
} from "./energy-remodel";
import { RESIDENTIAL_MANIFEST, RESIDENTIAL_READ } from "./ids";
import { INTERIOR_CALCS, INTERIOR_PARAMETER_SETS, INTERIOR_READ_ID, INTERIOR_READS } from "./interiors";
import { RESIDENTIAL_PARAMETER_SETS } from "./parameters";
import { RESIDENTIAL_PROVISION_SETS } from "./provisions/irc-2021";
import { RESIDENTIAL_PACK_READS } from "./reads";
import {
  ROOF_FOUNDATION_CALCS,
  ROOF_FOUNDATION_PARAMETER_SETS,
  ROOF_FOUNDATION_READ,
  ROOF_FOUNDATION_READS,
} from "./roofing-foundation";
import { RESIDENTIAL_RULES, RESIDENTIAL_SCREENING_BLOCK_DEPENDENCY, RESIDENTIAL_SCREENING_SHEET } from "./screening-sheet";
import { RESIDENTIAL_TAKEOFF_BLOCK_DEPENDENCY, RESIDENTIAL_TAKEOFF_SHEET } from "./takeoff-sheet";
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
  contribute(LINT_RULE_POINT, RESIDENTIAL_RULES),
  contribute(CALC_SHEET_POINT, [RESIDENTIAL_TAKEOFF_SHEET, RESIDENTIAL_SCREENING_SHEET]),
  contribute(BLOCK_DEPENDENCY_POINT, [RESIDENTIAL_TAKEOFF_BLOCK_DEPENDENCY, RESIDENTIAL_SCREENING_BLOCK_DEPENDENCY]),
]);
