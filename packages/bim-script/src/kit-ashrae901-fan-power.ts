// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type Ashrae901FanSystemType = "constant_volume" | "variable_volume";
export type Ashrae901FanComplianceOption = "option1_nameplate_hp" | "option2_bhp";
export type Ashrae901FanPowerStandard = "ashrae_90_1_2022" | "iecc_2021";
export type Ashrae901FanRole = "supply" | "return" | "relief" | "exhaust" | "series_fan_powered_box";
export type Ashrae901FanDriveType = "direct" | "belt";
export type Ashrae901FanPowerStatus = "PASS" | "FAIL" | "NOT_CHECKED";

export type Ashrae901PressureDropAdjustmentKind =
  | "fully_ducted_return_or_exhaust"
  | "return_exhaust_airflow_control"
  | "exhaust_filters_scrubbers_particulate"
  | "particulate_filtration_merv9_12"
  | "particulate_filtration_merv13_15"
  | "particulate_filtration_merv16_hepa"
  | "carbon_gas_phase_filtration"
  | "biosafety_cabinet_or_fume_hood"
  | "energy_recovery_device"
  | "coil_runaround_loop"
  | "evaporative_humidifier_cooler"
  | "sound_attenuation_section"
  | "deduction_systems_without_central_heating"
  | "deduction_systems_without_central_cooling"
  | "deduction_systems_with_electric_resistance_heat";

export interface Ashrae901PressureDropAdjustmentSpec {
  readonly kind: Ashrae901PressureDropAdjustmentKind;
  readonly cfm_d?: number;
  readonly label?: string;
  readonly laboratory_high_plume?: boolean;
  readonly pressure_drop_inwg?: number;
  readonly clean_filter_pd_inwg?: number;
  readonly erv_effectiveness?: number;
  readonly airstreams?: 1 | 2;
}

export interface Ashrae901FanSpec {
  readonly name: string;
  readonly role: Ashrae901FanRole;
  readonly airflow_cfm: number;
  readonly total_static_pressure_inwg?: number;
  readonly bhp?: number;
  readonly nameplate_hp?: number;
  readonly fan_total_efficiency?: number;
  readonly drive_type?: Ashrae901FanDriveType;
  readonly drive_efficiency?: number;
  readonly motor_efficiency?: number;
  readonly has_vfd?: boolean;
  readonly vfd_efficiency?: number;
}

export interface Ashrae901FanPowerSpec {
  readonly system_name?: string;
  readonly standard?: Ashrae901FanPowerStandard;
  readonly system_type: Ashrae901FanSystemType;
  readonly compliance_option: Ashrae901FanComplianceOption;
  readonly design_supply_cfm: number;
  readonly pressure_drop_adjustments?: readonly Ashrae901PressureDropAdjustmentSpec[];
  readonly fans?: readonly Ashrae901FanSpec[];
}

export interface Ashrae901PressureDropAdjustmentRow {
  readonly index: number;
  readonly kind: Ashrae901PressureDropAdjustmentKind;
  readonly label: string;
  readonly pdPerAirstreamInWg: number;
  readonly airstreams: number;
  readonly effectivePdInWg: number;
  readonly cfmD: number;
  readonly cfmDDefaulted: boolean;
  readonly adjustmentBhp: number;
  readonly isDeduction: boolean;
  readonly basis: string;
}

export interface Ashrae901FanPowerFanRow {
  readonly index: number;
  readonly name: string;
  readonly role: Ashrae901FanRole;
  readonly airflowCfm: number;
  readonly totalStaticPressureInWg: number | null;
  readonly fanTotalEfficiency: number | null;
  readonly driveType: Ashrae901FanDriveType;
  readonly driveEfficiency: number;
  readonly driveEfficiencyDefaulted: boolean;
  readonly bhp: number | null;
  readonly bhpSource: "explicit" | "calculated" | "not_given";
  readonly nameplateHp: number | null;
  readonly motorEfficiency: number | null;
  readonly motorEfficiencySource: "explicit" | "nema_premium_default" | "fractional_default" | "not_applicable";
  readonly motorReferenceHp: number | null;
  readonly hasVfd: boolean;
  readonly vfdEfficiency: number;
  readonly electricalKw: number | null;
}

export interface Ashrae901FanPowerDetail {
  readonly systemName: string | null;
  readonly standard: Ashrae901FanPowerStandard;
  readonly systemType: Ashrae901FanSystemType;
  readonly complianceOption: Ashrae901FanComplianceOption;
  readonly designSupplyCfm: number;
  readonly baseFactor: number;
  readonly baseAllowableHp: number;
  readonly positiveCreditBhp: number;
  readonly deductionBhp: number;
  readonly computedAdjustmentABhp: number;
  readonly appliedAdjustmentABhp: number;
  readonly allowableHp: number;
  readonly adjustments: readonly Ashrae901PressureDropAdjustmentRow[];
  readonly fans: readonly Ashrae901FanPowerFanRow[];
  readonly totalBhp: number | null;
  readonly totalNameplateHp: number | null;
  readonly actualHp: number | null;
  readonly totalElectricalKw: number | null;
  readonly wPerCfm: number | null;
  readonly utilization: number | null;
  readonly marginHp: number | null;
  readonly passes: boolean | null;
  readonly status: Ashrae901FanPowerStatus;
  readonly smallSystemExempt: boolean | null;
}

export interface Ashrae901FanPowerResult {
  readonly calc: "mech.ashrae901_fan_power";
  readonly passes: boolean | null;
  readonly status: Ashrae901FanPowerStatus;
  readonly allowableHp: number;
  readonly actualHp: number | null;
  readonly utilization: number | null;
  readonly detail: Ashrae901FanPowerDetail;
  readonly calculation: RunResult;
}

export interface Ashrae901FanPowerBlockSpec extends Ashrae901FanPowerSpec {
  readonly mark?: string;
  readonly title?: string;
}

export interface Ashrae901FanPowerBlockOptions {
  readonly template: "mech.ashrae901_fan_power";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<Ashrae901FanPowerSpec>({
  system_name: true,
  standard: true,
  system_type: true,
  compliance_option: true,
  design_supply_cfm: true,
  pressure_drop_adjustments: true,
  fans: true,
});

const BLOCK_OPTIONS = knownOptionKeys<Ashrae901FanPowerBlockSpec>({
  system_name: true,
  standard: true,
  system_type: true,
  compliance_option: true,
  design_supply_cfm: true,
  pressure_drop_adjustments: true,
  fans: true,
  mark: true,
  title: true,
});

const ADJ_KEYS = knownOptionKeys<Ashrae901PressureDropAdjustmentSpec>({
  kind: true,
  cfm_d: true,
  label: true,
  laboratory_high_plume: true,
  pressure_drop_inwg: true,
  clean_filter_pd_inwg: true,
  erv_effectiveness: true,
  airstreams: true,
});

const FAN_KEYS = knownOptionKeys<Ashrae901FanSpec>({
  name: true,
  role: true,
  airflow_cfm: true,
  total_static_pressure_inwg: true,
  bhp: true,
  nameplate_hp: true,
  fan_total_efficiency: true,
  drive_type: true,
  drive_efficiency: true,
  motor_efficiency: true,
  has_vfd: true,
  vfd_efficiency: true,
});

function validateNested(spec: Ashrae901FanPowerSpec, label: string): void {
  if (spec.pressure_drop_adjustments !== undefined) {
    if (!Array.isArray(spec.pressure_drop_adjustments)) {
      throw new ScriptRunError(`${label}: pressure_drop_adjustments must be an array.`);
    }
    spec.pressure_drop_adjustments.forEach((adj, idx) => {
      assertKnownOptions(adj, ADJ_KEYS, `${label}.pressure_drop_adjustments[${idx}]`);
    });
  }
  if (spec.fans !== undefined) {
    if (!Array.isArray(spec.fans)) {
      throw new ScriptRunError(`${label}: fans must be an array.`);
    }
    spec.fans.forEach((fan, idx) => {
      assertKnownOptions(fan, FAN_KEYS, `${label}.fans[${idx}]`);
    });
  }
}

function encodeJsonPieces(key: string, payload: unknown): Record<string, string> {
  const encoded = JSON.stringify(payload);
  if (encoded.length <= CALC_OPTION_LENGTH) return { [key]: encoded };
  return optionPieces(`${key}_`, encoded);
}

/**
 * Run ASHRAE 90.1-2022 §6.5.3.1 / IECC 2021 §C403.8.1 fan system power
 * limitation and pressure drop allowance (`mech.ashrae901_fan_power`).
 * Read-only: edits nothing in the model.
 */
export function ashrae901FanPower(ctx: ScriptContext, spec: Ashrae901FanPowerSpec): Ashrae901FanPowerResult {
  const label = "mechanical.ashrae901FanPower";
  assertKnownOptions(spec, ALLOWED_OPTIONS, label);
  validateNested(spec, label);

  const inputs: Record<string, unknown> = {
    ...(spec.system_name !== undefined ? { system_name: spec.system_name } : {}),
    ...(spec.standard !== undefined ? { standard: spec.standard } : {}),
    system_type: spec.system_type,
    compliance_option: spec.compliance_option,
    design_supply_cfm: spec.design_supply_cfm,
    ...(spec.pressure_drop_adjustments !== undefined ? { pressure_drop_adjustments: spec.pressure_drop_adjustments } : {}),
    ...(spec.fans !== undefined ? { fans: spec.fans } : {}),
  };

  const calculation = ctx.calc({ calc: "mech.ashrae901_fan_power", inputs });
  if (!calculation.ok) {
    throw new ScriptRunError(`${label}: ${calculation.reason}`);
  }
  const detail = calculation.run.detail as Ashrae901FanPowerDetail;
  return {
    calc: "mech.ashrae901_fan_power",
    passes: detail.passes,
    status: detail.status,
    allowableHp: detail.allowableHp,
    actualHp: detail.actualHp,
    utilization: detail.utilization,
    detail,
    calculation,
  };
}

/**
 * Build live calculation sheet block options for `mech.ashrae901_fan_power` to
 * pass directly to `documents.placeCalcBlock`. Chunks `adjustments_json` and
 * `fans_json` when longer than `CALC_OPTION_LENGTH`.
 */
export function ashrae901FanPowerBlock(spec: Ashrae901FanPowerBlockSpec): Ashrae901FanPowerBlockOptions {
  const label = "mechanical.ashrae901FanPowerBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, label);
  validateNested(spec, label);

  const options: Record<string, string | number> = {
    ...(spec.system_name !== undefined ? { system_name: spec.system_name } : {}),
    ...(spec.standard !== undefined ? { standard: spec.standard } : {}),
    system_type: spec.system_type,
    compliance_option: spec.compliance_option,
    design_supply_cfm: spec.design_supply_cfm,
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  if (spec.pressure_drop_adjustments && spec.pressure_drop_adjustments.length > 0) {
    Object.assign(options, encodeJsonPieces("adjustments_json", spec.pressure_drop_adjustments));
  }
  if (spec.fans && spec.fans.length > 0) {
    Object.assign(options, encodeJsonPieces("fans_json", spec.fans));
  }

  const stdLabel = spec.standard === "iecc_2021" ? "IECC 2021 C403.8.1" : "ASHRAE 90.1-2022 6.5.3.1";
  const suffix = spec.mark?.trim() || spec.system_name?.trim();
  const title = spec.title?.trim() || `Fan system power limitation (${stdLabel})${suffix ? ` - ${suffix}` : ""}`;

  return {
    template: "mech.ashrae901_fan_power",
    title,
    options,
  };
}

export const ashrae901FanPowerKit = {
  ashrae901FanPower,
  ashrae901FanPowerBlock,
};
