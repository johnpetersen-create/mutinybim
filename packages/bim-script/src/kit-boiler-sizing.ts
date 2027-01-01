// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type BoilerType =
  | "gas_condensing_hw"
  | "gas_non_condensing_hw"
  | "gas_steam"
  | "oil_hw"
  | "electric_hw";

export type PlantRedundancyMode = "N" | "N+1" | "2x67%" | "3x50%" | "custom";
export type BoilerEfficiencyMetric = "AFUE" | "Et" | "Ec" | "N/A";
export type BoilerEfficiencyCheckStatus = "PASS" | "FAIL" | "N/A";

/** Inputs for `mechanical.boilerSizing` (`mech.boiler_sizing`, ASHRAE Ch. 32 & 90.1-2022 Table 6.8.1-6). */
export interface BoilerSizingSpec {
  readonly design_load_mbh: number;
  readonly piping_pickup_factor?: number;
  readonly dhw_indirect_load_mbh?: number;
  readonly snowmelt_load_mbh?: number;
  readonly redundancy?: PlantRedundancyMode;
  readonly boiler_count?: number;
  readonly per_boiler_output_mbh?: number;
  readonly boiler_type: BoilerType;
  readonly thermal_efficiency?: number;
  readonly elevation_ft?: number;
  readonly altitude_derate_pct_per_1000ft?: number;
  readonly supply_water_temp_f?: number;
  readonly return_water_temp_f?: number;
  readonly delta_t_f?: number;
  readonly glycol_pct?: number;
  readonly fluid_sg?: number;
  readonly fluid_cp?: number;
  readonly steam_pressure_psig?: number;
  readonly steam_hfg_btu_lb?: number;
  readonly gas_hhv_btu_cf?: number;
  readonly oil_hhv_btu_gal?: number;
  readonly voltage?: number;
  readonly turndown_ratio?: number;
  readonly min_building_load_mbh?: number;
}

export interface BoilerSizingDetail {
  readonly boilerType: BoilerType;
  readonly boilerTypeLabel: string;
  readonly redundancy: PlantRedundancyMode;
  readonly designLoadMbh: number;
  readonly pipingPickupFactor: number;
  readonly dhwIndirectLoadMbh: number;
  readonly snowmeltLoadMbh: number;
  readonly totalNetLoadMbh: number;
  readonly grossOutputMbh: number;
  readonly activeBoilers: number;
  readonly standbyBoilers: number;
  readonly totalBoilers: number;
  readonly perBoilerOutputMbh: number;
  readonly perBoilerOutputSpecified: boolean;
  readonly installedCapacityMbh: number;
  readonly firmCapacityMbh: number;
  readonly installedCoverageRatio: number;
  readonly firmCoverageRatio: number;
  readonly capacityPass: boolean;
  readonly thermalEfficiency: number;
  readonly thermalEfficiencyDefaulted: boolean;
  readonly minEfficiencyRequired: number | null;
  readonly efficiencyMetric: BoilerEfficiencyMetric;
  readonly efficiencyBracket: string;
  readonly efficiencyCheck: BoilerEfficiencyCheckStatus;
  readonly elevationFt: number;
  readonly altitudeDeratePctPer1000Ft: number;
  readonly altitudeDerateFactor: number;
  readonly perBoilerSiteInputMbh: number;
  readonly perBoilerSeaLevelInputMbh: number;
  readonly plantSiteInputMbh: number;
  readonly plantSeaLevelInputMbh: number;
  readonly perBoilerBhp: number;
  readonly plantInstalledBhp: number;
  readonly gasHhvBtuCf: number | null;
  readonly perBoilerGasCfh: number | null;
  readonly plantGasCfh: number | null;
  readonly oilHhvBtuGal: number | null;
  readonly perBoilerOilGph: number | null;
  readonly plantOilGph: number | null;
  readonly perBoilerElectricKw: number | null;
  readonly plantElectricKw: number | null;
  readonly voltageV: number | null;
  readonly perBoilerAmps3Ph: number | null;
  readonly plantAmps3Ph: number | null;
  readonly supplyWaterTempF: number | null;
  readonly returnWaterTempF: number | null;
  readonly deltaTF: number | null;
  readonly glycolPct: number | null;
  readonly fluidSg: number | null;
  readonly fluidCp: number | null;
  readonly perBoilerFlowGpm: number | null;
  readonly plantDesignFlowGpm: number | null;
  readonly plantInstalledFlowGpm: number | null;
  readonly condensingRisk: boolean | null;
  readonly steamPressurePsig: number | null;
  readonly steamHfgBtuLb: number | null;
  readonly perBoilerSteamLbHr: number | null;
  readonly plantDesignSteamLbHr: number | null;
  readonly perBoilerCondensateGph: number | null;
  readonly plantCondensateGph: number | null;
  readonly turndownRatio: number;
  readonly turndownDefaulted: boolean;
  readonly minSingleBoilerOutputMbh: number;
  readonly plantEffectiveTurndown: number;
  readonly minBuildingLoadMbh: number | null;
  readonly shortCyclingRisk: boolean | null;
  readonly passes: boolean;
}

export interface BoilerSizingCheckResult {
  readonly calc: "mech.boiler_sizing";
  readonly passes: boolean;
  readonly efficiencyCheck: BoilerEfficiencyCheckStatus;
  readonly detail: BoilerSizingDetail;
  readonly calculation: RunResult;
}

export interface BoilerSizingBlockSpec extends BoilerSizingSpec {
  readonly mark?: string;
  readonly title?: string;
}

export interface BoilerSizingBlockOptions {
  readonly template: "mech.boiler_sizing";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<BoilerSizingSpec>({
  design_load_mbh: true,
  piping_pickup_factor: true,
  dhw_indirect_load_mbh: true,
  snowmelt_load_mbh: true,
  redundancy: true,
  boiler_count: true,
  per_boiler_output_mbh: true,
  boiler_type: true,
  thermal_efficiency: true,
  elevation_ft: true,
  altitude_derate_pct_per_1000ft: true,
  supply_water_temp_f: true,
  return_water_temp_f: true,
  delta_t_f: true,
  glycol_pct: true,
  fluid_sg: true,
  fluid_cp: true,
  steam_pressure_psig: true,
  steam_hfg_btu_lb: true,
  gas_hhv_btu_cf: true,
  oil_hhv_btu_gal: true,
  voltage: true,
  turndown_ratio: true,
  min_building_load_mbh: true,
});

const ALLOWED_BLOCK_OPTIONS = knownOptionKeys<BoilerSizingBlockSpec>({
  design_load_mbh: true,
  piping_pickup_factor: true,
  dhw_indirect_load_mbh: true,
  snowmelt_load_mbh: true,
  redundancy: true,
  boiler_count: true,
  per_boiler_output_mbh: true,
  boiler_type: true,
  thermal_efficiency: true,
  elevation_ft: true,
  altitude_derate_pct_per_1000ft: true,
  supply_water_temp_f: true,
  return_water_temp_f: true,
  delta_t_f: true,
  glycol_pct: true,
  fluid_sg: true,
  fluid_cp: true,
  steam_pressure_psig: true,
  steam_hfg_btu_lb: true,
  gas_hhv_btu_cf: true,
  oil_hhv_btu_gal: true,
  voltage: true,
  turndown_ratio: true,
  min_building_load_mbh: true,
  mark: true,
  title: true,
});

const NUMERIC_FIELDS = [
  "design_load_mbh",
  "piping_pickup_factor",
  "dhw_indirect_load_mbh",
  "snowmelt_load_mbh",
  "boiler_count",
  "per_boiler_output_mbh",
  "thermal_efficiency",
  "elevation_ft",
  "altitude_derate_pct_per_1000ft",
  "supply_water_temp_f",
  "return_water_temp_f",
  "delta_t_f",
  "glycol_pct",
  "fluid_sg",
  "fluid_cp",
  "steam_pressure_psig",
  "steam_hfg_btu_lb",
  "gas_hhv_btu_cf",
  "oil_hhv_btu_gal",
  "voltage",
  "turndown_ratio",
  "min_building_load_mbh",
] as const;

function packInputs(spec: BoilerSizingSpec): Record<string, string | number> {
  const out: Record<string, string | number> = {
    design_load_mbh: spec.design_load_mbh,
    boiler_type: spec.boiler_type,
  };
  if (spec.redundancy !== undefined) out.redundancy = spec.redundancy;
  for (const field of NUMERIC_FIELDS) {
    if (field === "design_load_mbh") continue;
    const val = spec[field];
    if (val !== undefined) out[field] = val;
  }
  return out;
}

function isBoilerDetail(v: unknown): v is BoilerSizingDetail {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    typeof (v as Record<string, unknown>).passes === "boolean" &&
    typeof (v as Record<string, unknown>).grossOutputMbh === "number" &&
    typeof (v as Record<string, unknown>).efficiencyCheck === "string"
  );
}

/**
 * Runs `mech.boiler_sizing` (ASHRAE Ch. 32 commercial heating boiler plant
 * sizing, ASHRAE 90.1-2022 Table 6.8.1-6 minimum efficiency check, NFPA 54 /
 * IFGC high-altitude derating, hydronic/steam flow, fuel/electrical demand,
 * and part-load turndown / short-cycling check).
 */
export function boilerSizing(ctx: ScriptContext, spec: BoilerSizingSpec): BoilerSizingCheckResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "mechanical.boilerSizing");
  const calculation = ctx.calc({ calc: "mech.boiler_sizing", inputs: packInputs(spec) });
  if (!calculation.ok) {
    throw new ScriptRunError(`mechanical.boilerSizing: ${calculation.reason}`);
  }
  const detail = calculation.run.detail;
  if (!isBoilerDetail(detail)) {
    throw new ScriptRunError("mechanical.boilerSizing: mech.boiler_sizing returned an unexpected detail payload.");
  }
  return {
    calc: "mech.boiler_sizing",
    passes: detail.passes,
    efficiencyCheck: detail.efficiencyCheck,
    detail,
    calculation,
  };
}

/**
 * Builds options for `documents.placeCalcBlock` to place a live `mech.boiler_sizing`
 * calculation sheet block that shares the exact schema and solver with `mechanical.boilerSizing`.
 */
export function boilerSizingBlock(spec: BoilerSizingBlockSpec): BoilerSizingBlockOptions {
  assertKnownOptions(spec, ALLOWED_BLOCK_OPTIONS, "mechanical.boilerSizingBlock");
  if (typeof spec.design_load_mbh !== "number" || !Number.isFinite(spec.design_load_mbh) || spec.design_load_mbh <= 0) {
    throw new ScriptRunError("mechanical.boilerSizingBlock: design_load_mbh must be a positive finite number.");
  }
  if (typeof spec.boiler_type !== "string" || spec.boiler_type.trim() === "") {
    throw new ScriptRunError("mechanical.boilerSizingBlock: boiler_type is required.");
  }
  const { mark, title, ...calcSpec } = spec;
  const options = packInputs(calcSpec);
  const trimmedMark = mark?.trim();
  if (trimmedMark) options.mark = trimmedMark;
  const blockTitle =
    title?.trim() ||
    `Commercial Heating Boiler Plant Sizing (ASHRAE Ch. 32)${trimmedMark ? ` - ${trimmedMark}` : ""}`;
  return {
    template: "mech.boiler_sizing",
    title: blockTitle,
    options,
  };
}

export const boilerSizingKit = {
  boilerSizing,
  boilerSizingBlock,
};
