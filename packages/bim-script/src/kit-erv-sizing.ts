// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type ErvDeviceType =
  | "enthalpy_wheel"
  | "enthalpy_core"
  | "sensible_plate"
  | "heat_pipe"
  | "runaround_loop";

export type AshraeClimateZone =
  | "0A" | "0B"
  | "1A" | "1B"
  | "2A" | "2B"
  | "3A" | "3B" | "3C"
  | "4A" | "4B" | "4C"
  | "5A" | "5B" | "5C"
  | "6A" | "6B"
  | "7" | "8";

export type ErvCodeComplianceStatus = "PASS" | "FAIL" | "NOT_REQUIRED" | "NOT_EVALUATED";
export type ErvOverallStatus = ErvCodeComplianceStatus;

export interface ErvSeasonConditionSpec {
  readonly oa_db_f: number;
  readonly oa_wb_f?: number;
  readonly oa_rh_pct?: number;
  readonly ea_db_f: number;
  readonly ea_wb_f?: number;
  readonly ea_rh_pct?: number;
}

export interface ErvPsychrometricSizingSpec {
  readonly mark?: string;
  readonly device_type: ErvDeviceType;
  readonly oa_cfm: number;
  readonly ea_cfm?: number;
  readonly supply_cfm?: number;
  readonly elevation_ft?: number;
  readonly sensible_effectiveness: number;
  readonly latent_effectiveness?: number;
  readonly eatr_pct?: number;
  readonly oacf?: number;
  readonly cooling?: ErvSeasonConditionSpec;
  readonly heating?: ErvSeasonConditionSpec;
  readonly climate_zone?: AshraeClimateZone;
  readonly operating_hours_per_year?: number;
  readonly min_err_override?: number;
  readonly frost_threshold_f?: number;
  readonly oa_pd_inwg?: number;
  readonly ea_pd_inwg?: number;
  readonly fan_efficiency?: number;
  readonly motor_efficiency?: number;
}

export interface ErvAirStateIp {
  readonly db_f: number;
  readonly wb_f: number;
  readonly dp_f: number;
  readonly rh_pct: number;
  readonly w_lb_lb: number;
  readonly w_gr_lb: number;
  readonly h_btu_lb: number;
  readonly rho_da_lb_ft3: number;
  readonly rho_moist_lb_ft3: number;
  readonly v_ft3_lb: number;
}

export interface ErvSeasonResult {
  readonly season: "cooling" | "heating";
  readonly oa: ErvAirStateIp;
  readonly ea: ErvAirStateIp;
  readonly sa: ErvAirStateIp;
  readonly la: ErvAirStateIp;
  readonly oa_mass_lb_hr: number;
  readonly ea_mass_lb_hr: number;
  readonly mass_flow_ratio_cmin_cmax: number;
  readonly sensible_factor_ip: number;
  readonly total_factor_ip: number;
  readonly err_apparent: number;
  readonly err_net: number;
  readonly sensible_mbh: number;
  readonly latent_mbh: number;
  readonly total_mbh: number;
  readonly total_tons: number;
  readonly total_kw_th: number;
  readonly unrecovered_oa_mbh: number;
  readonly coil_load_reduction_pct: number | null;
  readonly exhaust_condensate_lb_hr: number;
}

export interface ErvFrostResult {
  readonly evaluated: boolean;
  readonly frost_threshold_f: number;
  readonly la_db_f: number | null;
  readonly ea_dp_f: number | null;
  readonly exhaust_condensation: boolean;
  readonly frost_risk: boolean;
  readonly frost_free_oa_db_f: number | null;
  readonly preheat_mbh: number;
  readonly mitigation_options: readonly string[];
}

export interface ErvCodeCheckResult {
  readonly evaluated: boolean;
  readonly climate_zone: AshraeClimateZone | null;
  readonly operating_hours_per_year: number;
  readonly table: "Table 6.5.6.1-1" | "Table 6.5.6.1-2" | null;
  readonly oa_fraction_pct: number;
  readonly oa_band_label: string | null;
  readonly threshold_cfm: number | null;
  readonly recovery_required: boolean | null;
  readonly required_min_err: number | null;
  readonly governing_err: number;
  readonly governing_season: "cooling" | "heating";
  readonly status: ErvCodeComplianceStatus;
}

export interface ErvFanBalanceResult {
  readonly oa_pd_inwg: number;
  readonly ea_pd_inwg: number;
  readonly fan_efficiency: number;
  readonly motor_efficiency: number;
  readonly oa_fan_penalty_kw: number;
  readonly ea_fan_penalty_kw: number;
  readonly fan_penalty_kw: number;
  readonly peak_recovered_kw_th: number;
  readonly peak_recovered_tons: number;
  readonly recovery_cop: number;
}

export interface ErvPsychrometricSizingDetail {
  readonly mark: string | null;
  readonly device_type: ErvDeviceType;
  readonly device_label: string;
  readonly oa_cfm: number;
  readonly ea_cfm: number;
  readonly supply_cfm: number;
  readonly oa_fraction_pct: number;
  readonly net_oa_cfm: number;
  readonly intake_oa_cfm: number;
  readonly elevation_ft: number;
  readonly barometric_pressure_psia: number;
  readonly barometric_pressure_pa: number;
  readonly sensible_effectiveness: number;
  readonly latent_effectiveness: number;
  readonly eatr_pct: number;
  readonly oacf: number;
  readonly cooling: ErvSeasonResult | null;
  readonly heating: ErvSeasonResult | null;
  readonly frost: ErvFrostResult;
  readonly code_check: ErvCodeCheckResult;
  readonly fan_balance: ErvFanBalanceResult;
  readonly status: ErvOverallStatus;
  readonly failed_checks: readonly string[];
}

export interface ErvPsychrometricSizingResult {
  readonly calc: "mech.erv_psychrometric_sizing";
  readonly status: ErvOverallStatus;
  readonly detail: ErvPsychrometricSizingDetail;
  readonly calculation: RunResult;
}

export interface ErvPsychrometricBlockResult {
  readonly template: "mech.erv_psychrometric_sizing";
  readonly options: Readonly<Record<string, string | number>>;
}

const ERV_CALC_ID = "mech.erv_psychrometric_sizing" as const;

const ALLOWED_OPTIONS = knownOptionKeys<ErvPsychrometricSizingSpec>({
  mark: true,
  device_type: true,
  oa_cfm: true,
  ea_cfm: true,
  supply_cfm: true,
  elevation_ft: true,
  sensible_effectiveness: true,
  latent_effectiveness: true,
  eatr_pct: true,
  oacf: true,
  cooling: true,
  heating: true,
  climate_zone: true,
  operating_hours_per_year: true,
  min_err_override: true,
  frost_threshold_f: true,
  oa_pd_inwg: true,
  ea_pd_inwg: true,
  fan_efficiency: true,
  motor_efficiency: true,
});

const SEASON_ALLOWED_OPTIONS = knownOptionKeys<ErvSeasonConditionSpec>({
  oa_db_f: true,
  oa_wb_f: true,
  oa_rh_pct: true,
  ea_db_f: true,
  ea_wb_f: true,
  ea_rh_pct: true,
});

const VALID_DEVICES = new Set<string>([
  "enthalpy_wheel",
  "enthalpy_core",
  "sensible_plate",
  "heat_pipe",
  "runaround_loop",
]);

const SENSIBLE_ONLY = new Set<string>(["sensible_plate", "heat_pipe", "runaround_loop"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertErvSpec(spec: ErvPsychrometricSizingSpec, label: string): void {
  if (!isRecord(spec)) throw new ScriptRunError(`${label} requires a specification object.`);
  assertKnownOptions(spec, ALLOWED_OPTIONS, label);
  if (spec.cooling !== undefined) {
    if (!isRecord(spec.cooling)) throw new ScriptRunError(`${label}: cooling must be an object.`);
    assertKnownOptions(spec.cooling, SEASON_ALLOWED_OPTIONS, `${label} cooling`);
  }
  if (spec.heating !== undefined) {
    if (!isRecord(spec.heating)) throw new ScriptRunError(`${label}: heating must be an object.`);
    assertKnownOptions(spec.heating, SEASON_ALLOWED_OPTIONS, `${label} heating`);
  }
}

/**
 * Size and check an Energy Recovery Ventilator (ERV/HRV) per ASHRAE Fundamentals
 * Ch. 1, AHRI 1060, ASHRAE 90.1-2022 §6.5.6.1, and ASHRAE HVAC Systems &
 * Equipment Ch. 26 (`mech.erv_psychrometric_sizing`). Read-only.
 */
function ervPsychrometricSizing(ctx: ScriptContext, spec: ErvPsychrometricSizingSpec): ErvPsychrometricSizingResult {
  assertErvSpec(spec, "mechanical.ervPsychrometricSizing");
  const calculation = ctx.calc({ calc: ERV_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`mech.erv_psychrometric_sizing did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as ErvPsychrometricSizingDetail;
  return { calc: ERV_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `mech.erv_psychrometric_sizing` calculation sheet block
 * (`{ template, options }`) to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function ervPsychrometricBlock(spec: ErvPsychrometricSizingSpec): ErvPsychrometricBlockResult {
  assertErvSpec(spec, "mechanical.ervPsychrometricBlock");
  if (!VALID_DEVICES.has(spec.device_type)) {
    throw new ScriptRunError(`mechanical.ervPsychrometricBlock: unsupported device_type "${String(spec.device_type)}".`);
  }
  if (spec.cooling === undefined && spec.heating === undefined) {
    throw new ScriptRunError("mechanical.ervPsychrometricBlock: provide at least one design season (cooling, heating, or both).");
  }
  if (!Number.isFinite(spec.oa_cfm) || spec.oa_cfm <= 0) {
    throw new ScriptRunError("mechanical.ervPsychrometricBlock: oa_cfm must be a positive finite number.");
  }
  if (SENSIBLE_ONLY.has(spec.device_type) && (spec.latent_effectiveness ?? 0) > 0) {
    throw new ScriptRunError(`mechanical.ervPsychrometricBlock: ${spec.device_type} is sensible-only and requires latent_effectiveness = 0.`);
  }

  const options: Record<string, string | number> = {
    device_type: spec.device_type,
    oa_cfm: spec.oa_cfm,
    sensible_effectiveness: spec.sensible_effectiveness,
  };
  if (spec.mark !== undefined) options.mark = spec.mark;
  if (spec.ea_cfm !== undefined) options.ea_cfm = spec.ea_cfm;
  if (spec.supply_cfm !== undefined) options.supply_cfm = spec.supply_cfm;
  if (spec.elevation_ft !== undefined) options.elevation_ft = spec.elevation_ft;
  if (spec.latent_effectiveness !== undefined) options.latent_effectiveness = spec.latent_effectiveness;
  if (spec.eatr_pct !== undefined) options.eatr_pct = spec.eatr_pct;
  if (spec.oacf !== undefined) options.oacf = spec.oacf;
  if (spec.climate_zone !== undefined) options.climate_zone = spec.climate_zone;
  if (spec.operating_hours_per_year !== undefined) options.operating_hours_per_year = spec.operating_hours_per_year;
  if (spec.min_err_override !== undefined) options.min_err_override = spec.min_err_override;
  if (spec.frost_threshold_f !== undefined) options.frost_threshold_f = spec.frost_threshold_f;
  if (spec.oa_pd_inwg !== undefined) options.oa_pd_inwg = spec.oa_pd_inwg;
  if (spec.ea_pd_inwg !== undefined) options.ea_pd_inwg = spec.ea_pd_inwg;
  if (spec.fan_efficiency !== undefined) options.fan_efficiency = spec.fan_efficiency;
  if (spec.motor_efficiency !== undefined) options.motor_efficiency = spec.motor_efficiency;

  if (spec.cooling !== undefined) {
    options.cool_oa_db_f = spec.cooling.oa_db_f;
    if (spec.cooling.oa_wb_f !== undefined) options.cool_oa_wb_f = spec.cooling.oa_wb_f;
    if (spec.cooling.oa_rh_pct !== undefined) options.cool_oa_rh_pct = spec.cooling.oa_rh_pct;
    options.cool_ea_db_f = spec.cooling.ea_db_f;
    if (spec.cooling.ea_wb_f !== undefined) options.cool_ea_wb_f = spec.cooling.ea_wb_f;
    if (spec.cooling.ea_rh_pct !== undefined) options.cool_ea_rh_pct = spec.cooling.ea_rh_pct;
  }
  if (spec.heating !== undefined) {
    options.heat_oa_db_f = spec.heating.oa_db_f;
    if (spec.heating.oa_wb_f !== undefined) options.heat_oa_wb_f = spec.heating.oa_wb_f;
    if (spec.heating.oa_rh_pct !== undefined) options.heat_oa_rh_pct = spec.heating.oa_rh_pct;
    options.heat_ea_db_f = spec.heating.ea_db_f;
    if (spec.heating.ea_wb_f !== undefined) options.heat_ea_wb_f = spec.heating.ea_wb_f;
    if (spec.heating.ea_rh_pct !== undefined) options.heat_ea_rh_pct = spec.heating.ea_rh_pct;
  }

  return { template: ERV_CALC_ID, options };
}

export const ervSizing = Object.freeze({ ervPsychrometricSizing, ervPsychrometricBlock });
