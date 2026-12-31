// SPDX-License-Identifier: Apache-2.0
export {
  DECK_ATTACHMENTS,
  DECK_PARAM,
  DECK_PARAM_SET_ID,
  DECK_PARAMETER_SETS,
  DECKING_MATERIALS,
  type DeckAttachment,
  type DeckingMaterial,
} from "./parameters";
export {
  DECK_CALCS,
  DECK_FOOTING_CALC_ID,
  DECK_FOOTING_SIZING_CALC,
  DECK_FOOTING_SIZING_EXAMPLE,
  deckFootingSizingInput,
  type DeckFootingSizingDetail,
  type DeckFootingSizingInput,
} from "./calcs";
export { ARCH_RAILING_KIND, ARCH_ROOF_KIND, ARCH_STAIR_KIND } from "../ids";
export type { StockSummary as DeckStockSummary } from "../shared";
export {
  computeDeckTakeoff,
  DECK_READS,
  DECK_TAKEOFF_READ,
  DECK_TAKEOFF_READ_ID,
  type DeckPlatformTakeoff,
  type DeckStairTakeoff,
  type DeckTakeoffDefaults,
  type DeckTakeoffResult,
} from "./takeoff";
export {
  DECK_GUARD_REQUIRED_RULE,
  DECK_LEDGER_FLASHING_RULE,
  DECK_LINT,
  DECK_RULES,
  DECK_STAIR_STRINGERS_RULE,
} from "./rules";
