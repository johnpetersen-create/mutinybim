// SPDX-License-Identifier: Apache-2.0
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { ENVELOPE_THERMAL_CHECK_RULE } from "./energy";
import { IRC_EXTRA_LINT_RULES } from "./irc-extra-rules";
import { REMODEL_BEARING_CUT_IN_RULE } from "./remodel";

export {
  ENERGY_ENVELOPE_VOCABULARY_ID,
  ENERGY_REMODEL_CALC_ID,
  ENERGY_REMODEL_LINT,
  ENERGY_REMODEL_PARAM,
  ENERGY_REMODEL_PARAM_SET_ID,
  ENERGY_REMODEL_PARAMETER_SETS,
  ENERGY_REMODEL_READ_ID,
  ENERGY_SCREENING_NOTICE,
  ENERGY_SCREENING_PROVISION_SET_ID,
  ENERGY_UA_AUDIT_READ_ID,
  OCCUPANCY_SCOPES,
  WALL_THERMAL_TYPES,
  type OccupancyScope,
  type WallThermalType,
} from "./parameters";

export {
  auditRecordedUaTradeoff,
  computeEnergyEnvelopeFingerprint,
  ENERGY_REMODEL_CALCS,
  ENERGY_REMODEL_PROVISIONS,
  ENERGY_UA_AUDIT_READ,
  ENERGY_UA_CLIMATE_ZONE_KEY,
  ENERGY_UA_FINGERPRINT_KEY,
  ENERGY_UA_PASS_DETERMINATION_KEY,
  ENERGY_UA_PROVISION_SET_KEY,
  ENERGY_UA_TRADEOFF_CALC,
  ENERGY_UA_TRADEOFF_EXAMPLE,
  energyUaDeterminationInputs,
  energyUaTradeoffInput,
  ENVELOPE_THERMAL_CHECK_RULE,
  extractModelEnergyUaInput,
  RESIDENTIAL_ENERGY_PROVISION_SET,
  resolveEnergyThresholds,
  type EnergyThresholds,
  type EnergyUaAuditReadResult,
  type EnergyUaTradeoffDetail,
  type EnergyUaTradeoffInput,
  type UaLineBreakdown,
  type UaTradeoffAudit,
} from "./energy";

export {
  GARAGE_DWELLING_SEPARATION_RULE,
  IRC_EXTRA_LINT_RULES,
  IRC_STAIR_AND_GUARD_RULE,
  PROPERTY_LINE_SEPARATION_RULE,
} from "./irc-extra-rules";

export {
  computeRemodelScope,
  ENERGY_REMODEL_READS,
  REMODEL_BEARING_CUT_IN_RULE,
  REMODEL_SCOPE_READ,
  type CutInTieIn,
  type DemolitionScopeSummary,
  type HazmatScreeningSummary,
  type RemodelScopeReport,
  type RoofTieIn,
  type TieInsScopeSummary,
  type WallAbutmentTieIn,
} from "./remodel";

export const ENERGY_REMODEL_RULES: readonly RuleDef[] = [
  ENVELOPE_THERMAL_CHECK_RULE,
  ...IRC_EXTRA_LINT_RULES,
  REMODEL_BEARING_CUT_IN_RULE,
];
