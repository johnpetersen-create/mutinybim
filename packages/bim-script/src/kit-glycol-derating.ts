// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Pack-decoupled script-kit helpers for `mech.hydronic_glycol_derating`
 * (ASHRAE Fundamentals Ch. 31 & Systems Ch. 13/23). Keeps
 * `@permitzip/bim-script` free of `@permitzip/bim-pack-mechanical` imports.
 */

const HYDRONIC_GLYCOL_CALC_ID = "mech.hydronic_glycol_derating" as const;

export type HydronicGlycolType = "ethylene" | "propylene";
export type HydronicGlycolBasis = "volume" | "weight";
export type HydronicGlycolApplication =
  | "chilled_water"
  | "heating_water"
  | "condenser_water"
  | "snowmelt"
  | "heat_recovery";
export type HydronicGlycolProtectionMode = "freeze" | "burst";
export type HydronicGlycolStatus = "PASS" | "WARN" | "FAIL";
export type HydronicFreezeCheckStatus = "not_checked" | "pass" | "warn" | "fail";

export interface HydronicGlycolDeratingSpec {
  /** Optional hydronic loop or system mark (e.g. `"CHW-1"`, `"HHW-PH-1"`, `"SM-1"`). */
  readonly mark?: string;
  /** Inhibited glycol base fluid: `"ethylene"` or `"propylene"`. */
  readonly glycol_type: HydronicGlycolType;
  /** Glycol concentration (`0` to `60` %). */
  readonly concentration_pct: number;
  /** Basis of `concentration_pct`: `"volume"` (default, HVAC standard) or `"weight"`. */
  readonly concentration_basis?: HydronicGlycolBasis;
  /** Operating mean fluid temperature in °F (`0` to `200`). */
  readonly mean_fluid_temp_f: number;
  /** Thermal load in Btu/h (provide `load_btuh` or `load_mbh`). */
  readonly load_btuh?: number;
  /** Thermal load in MBH (`1,000 Btu/h`; provide `load_btuh` or `load_mbh`). */
  readonly load_mbh?: number;
  /** Design loop temperature difference ΔT in °F. */
  readonly delta_t_f: number;
  /** Optional base pure-water system hydraulic head in ft w.g. for adjusted head and pump BHP. */
  readonly base_water_head_ft?: number;
  /** Base water centrifugal pump efficiency as a decimal (`0.10` to `0.98`; default `0.72`). */
  readonly pump_efficiency?: number;
  /** Optional design minimum ambient temperature in °F for freeze and burst compliance check. */
  readonly min_ambient_f?: number;
  /** Optional extra freeze safety margin below `min_ambient_f` in °F (default `0`). */
  readonly safety_margin_f?: number;
  /** `"freeze"` (no ice crystals, default) or `"burst"` (slush/expansion limit only). */
  readonly protection_mode?: HydronicGlycolProtectionMode;
  /** Optional cold-start fluid temperature in °F (e.g. `20`°F for snowmelt start-up viscosity & BHP check). */
  readonly cold_start_temp_f?: number;
  /** Optional total hydronic loop volume in US gallons for pure glycol charge and 55-gal drum count. */
  readonly system_volume_gal?: number;
  /** Hydronic loop application (default `"chilled_water"`). */
  readonly application?: HydronicGlycolApplication;
}

export interface HydronicColdStartCheck {
  readonly tempF: number;
  readonly frozen: boolean;
  readonly sg: number;
  readonly muCp: number;
  readonly nuCst: number;
  readonly waterRefTempF: number;
  readonly waterRefNuCst: number;
  readonly headFactor: number;
  readonly glycolHeadFt: number | null;
  readonly etaCorrection: number;
  readonly etaGlycol: number;
  readonly bhpGlycol: number | null;
  readonly bhpRatio: number;
  readonly bhpIncreasePct: number;
}

export interface HydronicGlycolCharge {
  readonly systemVolumeGal: number;
  readonly pureGlycolGal: number;
  readonly deionizedWaterGal: number;
  readonly drums55Gal: number;
  readonly drums55GalExact: number;
  readonly expansionFactorVsWater: number;
}

export interface HydronicGlycolDeratingDetail {
  readonly mark: string | null;
  readonly application: HydronicGlycolApplication;
  readonly glycolType: HydronicGlycolType;
  readonly concentrationBasis: HydronicGlycolBasis;
  readonly concentrationInputPct: number;
  readonly concentrationVolPct: number;
  readonly concentrationWtPct: number;
  readonly meanFluidTempF: number;
  readonly waterRefTempF: number;
  readonly loadBtuh: number;
  readonly loadMbh: number;
  readonly deltaTF: number;
  readonly freezePointF: number;
  readonly burstPointF: number;
  readonly sg: number;
  readonly cpBtuLbF: number;
  readonly muCp: number;
  readonly nuCst: number;
  readonly kBtuHrFtF: number;
  readonly prandtl: number;
  readonly waterRefNuCst: number;
  readonly waterFluidFactor: number;
  readonly glycolFluidFactor: number;
  readonly gpmWater: number;
  readonly gpmGlycol: number;
  readonly flowRatio: number;
  readonly tubesideHeatTransferRatio: number;
  readonly coilCapacityFactor: number;
  readonly coilCapacityDeratePct: number;
  readonly effectiveCoilCapacityBtuh: number;
  readonly requiredCoilOversizeFactor: number;
  readonly headFactor: number;
  readonly baseWaterHeadFt: number | null;
  readonly glycolHeadFt: number | null;
  readonly pumpEfficiencyWater: number;
  readonly etaCorrection: number;
  readonly pumpEfficiencyGlycol: number;
  readonly bhpWater: number | null;
  readonly bhpGlycol: number | null;
  readonly bhpRatio: number;
  readonly bhpIncreasePct: number;
  readonly coldStart: HydronicColdStartCheck | null;
  readonly charge: HydronicGlycolCharge | null;
  readonly minAmbientF: number | null;
  readonly safetyMarginF: number;
  readonly protectionMode: HydronicGlycolProtectionMode;
  readonly freezeMarginF: number | null;
  readonly burstMarginF: number | null;
  readonly freezeCheckStatus: HydronicFreezeCheckStatus;
  readonly operatingAboveFreeze: boolean;
  readonly lowInhibitorWarning: boolean;
  readonly highConcentrationWarning: boolean;
  readonly status: HydronicGlycolStatus;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
}

export interface HydronicGlycolDeratingResult {
  readonly calc: "mech.hydronic_glycol_derating";
  readonly status: HydronicGlycolStatus;
  readonly detail: HydronicGlycolDeratingDetail;
  readonly calculation: RunResult;
}

export interface HydronicGlycolBlockResult {
  readonly template: "mech.hydronic_glycol_derating";
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<HydronicGlycolDeratingSpec>({
  mark: true,
  glycol_type: true,
  concentration_pct: true,
  concentration_basis: true,
  mean_fluid_temp_f: true,
  load_btuh: true,
  load_mbh: true,
  delta_t_f: true,
  base_water_head_ft: true,
  pump_efficiency: true,
  min_ambient_f: true,
  safety_margin_f: true,
  protection_mode: true,
  cold_start_temp_f: true,
  system_volume_gal: true,
  application: true,
});

function buildFlatOptions(spec: HydronicGlycolDeratingSpec, label: string): Record<string, string | number> {
  if (spec.glycol_type !== "ethylene" && spec.glycol_type !== "propylene") {
    throw new ScriptRunError(`${label}: glycol_type must be "ethylene" or "propylene".`);
  }
  if (typeof spec.concentration_pct !== "number" || !Number.isFinite(spec.concentration_pct) || spec.concentration_pct < 0 || spec.concentration_pct > 60) {
    throw new ScriptRunError(`${label}: concentration_pct must be a finite number between 0 and 60.`);
  }
  if (typeof spec.mean_fluid_temp_f !== "number" || !Number.isFinite(spec.mean_fluid_temp_f) || spec.mean_fluid_temp_f < 0 || spec.mean_fluid_temp_f > 200) {
    throw new ScriptRunError(`${label}: mean_fluid_temp_f must be a finite number between 0 and 200.`);
  }
  if (spec.load_btuh === undefined && spec.load_mbh === undefined) {
    throw new ScriptRunError(`${label}: provide either load_btuh or load_mbh.`);
  }
  if (spec.load_btuh !== undefined && spec.load_mbh !== undefined && Math.abs(spec.load_btuh - spec.load_mbh * 1000) > 1) {
    throw new ScriptRunError(`${label}: load_btuh and load_mbh disagree; pass only one or matching values.`);
  }
  if (typeof spec.delta_t_f !== "number" || !Number.isFinite(spec.delta_t_f) || spec.delta_t_f <= 0 || spec.delta_t_f > 150) {
    throw new ScriptRunError(`${label}: delta_t_f must be a positive finite number up to 150.`);
  }
  const options: Record<string, string | number> = {
    glycol_type: spec.glycol_type,
    concentration_pct: spec.concentration_pct,
    concentration_basis: spec.concentration_basis ?? "volume",
    mean_fluid_temp_f: spec.mean_fluid_temp_f,
    delta_t_f: spec.delta_t_f,
    pump_efficiency: spec.pump_efficiency ?? 0.72,
    safety_margin_f: spec.safety_margin_f ?? 0,
    protection_mode: spec.protection_mode ?? "freeze",
    application: spec.application ?? "chilled_water",
  };
  if (spec.mark !== undefined) options.mark = spec.mark;
  if (spec.load_btuh !== undefined) options.load_btuh = spec.load_btuh;
  else if (spec.load_mbh !== undefined) options.load_mbh = spec.load_mbh;
  if (spec.base_water_head_ft !== undefined) options.base_water_head_ft = spec.base_water_head_ft;
  if (spec.min_ambient_f !== undefined) options.min_ambient_f = spec.min_ambient_f;
  if (spec.cold_start_temp_f !== undefined) options.cold_start_temp_f = spec.cold_start_temp_f;
  if (spec.system_volume_gal !== undefined) options.system_volume_gal = spec.system_volume_gal;
  return options;
}

/**
 * Compute ASHRAE Fundamentals Ch. 31 & Systems Ch. 13/23 hydronic glycol
 * solution properties, freeze/burst protection, flow & coil capacity derating,
 * Blasius hydraulic head correction, ANSI/HI viscosity pump efficiency and BHP
 * penalty, optional cold-start viscosity check, and loop glycol charge
 * (`mech.hydronic_glycol_derating`). Read-only; edits nothing.
 */
export function hydronicGlycolDerating(
  ctx: ScriptContext,
  spec: HydronicGlycolDeratingSpec,
): HydronicGlycolDeratingResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "mechanical.hydronicGlycolDerating");
  const calculation = ctx.calc({ calc: HYDRONIC_GLYCOL_CALC_ID, inputs: spec });
  if (!calculation.ok) {
    throw new ScriptRunError(`mech.hydronic_glycol_derating did not run: ${calculation.reason}`);
  }
  const detail = calculation.run.detail as HydronicGlycolDeratingDetail;
  return {
    calc: HYDRONIC_GLYCOL_CALC_ID,
    status: detail.status,
    detail,
    calculation,
  };
}

/**
 * Build a live `mech.hydronic_glycol_derating` calculation sheet block spec
 * (`{ template, options }`) to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
export function hydronicGlycolBlock(spec: HydronicGlycolDeratingSpec): HydronicGlycolBlockResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "mechanical.hydronicGlycolBlock");
  const options = buildFlatOptions(spec, "mechanical.hydronicGlycolBlock");
  return { template: HYDRONIC_GLYCOL_CALC_ID, options };
}
