// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.rainwaterHarvesting` & `plumbing.rainwaterHarvestingBlock`:
 * pack-decoupled script-kit helpers for ARCSA/ASPE/ANSI 63-2020, CSA B805,
 * and IPC 2021 Chapter 13 commercial rainwater harvesting cistern sizing,
 * first-flush diversion, steady-state 12-month water balance, and potable
 * makeup verification (`plumbing.rainwater_harvesting`).
 *
 * Imports nothing from `@permitzip/bim-pack-plumbing`; invokes the registered
 * calc through `ctx.calc` and produces flat sheet block options for
 * `documents.placeCalcBlock`.
 */

export const RAINWATER_HARVESTING_CALC_ID = "plumbing.rainwater_harvesting" as const;

export type RainwaterMonthName = "Jan" | "Feb" | "Mar" | "Apr" | "May" | "Jun" | "Jul" | "Aug" | "Sep" | "Oct" | "Nov" | "Dec";

export type RainwaterRoofSurface =
  | "metal_standing_seam"
  | "membrane_tpo_epdm"
  | "asphalt_shingle"
  | "gravel_ballasted"
  | "green_roof";

const ROOF_SURFACES = new Set<string>([
  "metal_standing_seam",
  "membrane_tpo_epdm",
  "asphalt_shingle",
  "gravel_ballasted",
  "green_roof",
]);

export interface RainwaterHarvestingSpec {
  /** Roof catchment plan projection area, sq ft (> 0). */
  readonly catchment_area_sf: number;
  /** Roof surface type selecting default ARCSA/ASPE 63 runoff coefficient C. Required when runoff_coeff is omitted. */
  readonly roof_surface?: RainwaterRoofSurface;
  /** Optional explicit runoff coefficient C (0.05–1.0); overrides roof_surface when supplied. */
  readonly runoff_coeff?: number;
  /** Vortex or screen pre-filter collection efficiency (default 0.90). */
  readonly filter_efficiency?: number;
  /** First-flush diverter volume per 1,000 sq ft of catchment area (gal/1,000 sf, default 10, typical 10–20). */
  readonly first_flush_gal_per_1000sf?: number;
  /** Average rain events triggering first-flush diversion per month: scalar (default 4) or 12-month array [Jan..Dec]. */
  readonly storm_events_per_month?: number | readonly number[];
  /** 12-month design rainfall depths [Jan..Dec] in inches. */
  readonly monthly_rainfall_in: readonly number[];
  /** Explicit 12-month non-potable water demand [Jan..Dec] in gallons (mutually exclusive with structured end-uses). */
  readonly monthly_demand_gal?: readonly number[];
  /** Structured indoor water closet and urinal flushing demand (gal per operating day). */
  readonly toilet_urinal_gpd?: number;
  /** Structured HVAC cooling tower makeup demand (gal per operating day). */
  readonly cooling_tower_makeup_gpd?: number;
  /** Structured 12-month landscape irrigation demand [Jan..Dec] in gallons. */
  readonly irrigation_monthly_gal?: readonly number[];
  /** Operating days per month applied to gpd end-uses (default 22 commercial; 30 continuous). */
  readonly operating_days_per_month?: number;
  /** Optional provided gross cistern storage volume (gal). Omit to auto-size via mass-curve / drought-reserve method. */
  readonly cistern_capacity_gal?: number;
  /** Drought reserve days used in recommended cistern sizing (default 14). */
  readonly drought_reserve_days?: number;
  /** Usable storage fraction of gross cistern volume (dead bottom + top freeboard, default 0.85). */
  readonly usable_fraction?: number;
  /** Initial storage fraction for the first two years of operation (default 0.50). */
  readonly initial_storage_fraction?: number;
  /** Optional LEED or project target annual potable water offset (%) for pass/fail check. */
  readonly target_potable_offset_pct?: number;
  /** Optional potable makeup air-gap fill supply flow rate (gpm) checked per IPC §1301.4. */
  readonly makeup_supply_gpm?: number;
}

export interface RainwaterMonthlyBalanceRow {
  readonly month: RainwaterMonthName;
  readonly rainfallIn: number;
  readonly stormEvents: number;
  readonly grossHarvestGal: number;
  readonly firstFlushDivertedGal: number;
  readonly inflowGal: number;
  readonly demandGal: number;
  readonly startStorageGal: number;
  readonly rainwaterUsedGal: number;
  readonly potableMakeupGal: number;
  readonly overflowGal: number;
  readonly endStorageGal: number;
}

export interface RainwaterComplianceNote {
  readonly code: string;
  readonly topic: string;
  readonly requirement: string;
}

export interface RainwaterHarvestingDetail {
  readonly catchmentAreaSf: number;
  readonly roofSurface: RainwaterRoofSurface | null;
  readonly roofSurfaceLabel: string;
  readonly runoffCoeff: number;
  readonly runoffCoeffSource: "explicit" | "roof_surface";
  readonly filterEfficiency: number;
  readonly firstFlushGalPer1000Sf: number;
  readonly firstFlushGal: number;
  readonly operatingDaysPerMonth: number;
  readonly demandMode: "monthly_array" | "structured_end_uses";
  readonly hasIndoorFlushing: boolean;
  readonly hasCoolingTower: boolean;
  readonly hasIrrigation: boolean;
  readonly cisternSizingMode: "provided" | "auto_sized";
  readonly providedCisternGal: number | null;
  readonly droughtReserveDays: number;
  readonly usableFraction: number;
  readonly droughtReserveNetGal: number;
  readonly massCurveNetGal: number;
  readonly recommendedNetGal: number;
  readonly recommendedCisternGal: number;
  readonly activeCisternGal: number;
  readonly usableStorageGal: number;
  readonly initialStorageFraction: number;
  readonly year1EndStorageGal: number;
  readonly year2StartStorageGal: number;
  readonly year2EndStorageGal: number;
  readonly periodicStartStorageGal: number;
  readonly periodicEndStorageGal: number;
  readonly annualRainfallIn: number;
  readonly annualGrossHarvestGal: number;
  readonly annualFirstFlushDivertedGal: number;
  readonly annualYieldGal: number;
  readonly annualDemandGal: number;
  readonly annualRainwaterUsedGal: number;
  readonly annualPotableMakeupGal: number;
  readonly annualOverflowGal: number;
  readonly potableOffsetPct: number;
  readonly captureEfficiencyPct: number;
  readonly peakDeficitMonth: RainwaterMonthName | "None";
  readonly peakDeficitGal: number;
  readonly peakOverflowMonth: RainwaterMonthName | "None";
  readonly peakOverflowGal: number;
  readonly targetPotableOffsetPct: number | null;
  readonly offsetTargetPass: boolean | null;
  readonly peakMonthDemandGal: number;
  readonly requiredMakeupGpm: number;
  readonly makeupSupplyGpm: number | null;
  readonly makeupSupplyPass: boolean | null;
  readonly pass: boolean;
  readonly months: readonly RainwaterMonthlyBalanceRow[];
  readonly complianceNotes: readonly RainwaterComplianceNote[];
}

export interface RainwaterHarvestingResult {
  readonly calc: "plumbing.rainwater_harvesting";
  readonly pass: boolean;
  readonly potableOffsetPct: number;
  readonly captureEfficiencyPct: number;
  readonly recommendedCisternGal: number;
  readonly activeCisternGal: number;
  readonly detail: RainwaterHarvestingDetail;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface RainwaterHarvestingBlockSpec extends RainwaterHarvestingSpec {
  /** Optional mark appended to the sheet block heading (e.g. "CIS-1 Office"). */
  readonly mark?: string;
  /** Optional explicit sheet block title; defaults to an ARCSA/ASPE 63 heading. */
  readonly title?: string;
}

export interface RainwaterHarvestingBlockOptions {
  readonly template: "plumbing.rainwater_harvesting";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const RAINWATER_HARVESTING_KEYS = knownOptionKeys<RainwaterHarvestingSpec>({
  catchment_area_sf: true,
  roof_surface: true,
  runoff_coeff: true,
  filter_efficiency: true,
  first_flush_gal_per_1000sf: true,
  storm_events_per_month: true,
  monthly_rainfall_in: true,
  monthly_demand_gal: true,
  toilet_urinal_gpd: true,
  cooling_tower_makeup_gpd: true,
  irrigation_monthly_gal: true,
  operating_days_per_month: true,
  cistern_capacity_gal: true,
  drought_reserve_days: true,
  usable_fraction: true,
  initial_storage_fraction: true,
  target_potable_offset_pct: true,
  makeup_supply_gpm: true,
});

const RAINWATER_HARVESTING_BLOCK_KEYS = knownOptionKeys<RainwaterHarvestingBlockSpec>({
  catchment_area_sf: true,
  roof_surface: true,
  runoff_coeff: true,
  filter_efficiency: true,
  first_flush_gal_per_1000sf: true,
  storm_events_per_month: true,
  monthly_rainfall_in: true,
  monthly_demand_gal: true,
  toilet_urinal_gpd: true,
  cooling_tower_makeup_gpd: true,
  irrigation_monthly_gal: true,
  operating_days_per_month: true,
  cistern_capacity_gal: true,
  drought_reserve_days: true,
  usable_fraction: true,
  initial_storage_fraction: true,
  target_potable_offset_pct: true,
  makeup_supply_gpm: true,
  mark: true,
  title: true,
});

function encodeArrayOption(out: Record<string, string | number>, key: string, values: readonly number[]): void {
  const encoded = JSON.stringify(values);
  if (encoded.length <= CALC_OPTION_LENGTH) out[key] = encoded;
  else Object.assign(out, optionPieces(`${key}_`, encoded));
}

function assertArray12(values: unknown, label: string, who: string, maxVal?: number): readonly number[] {
  if (!Array.isArray(values) || values.length !== 12) {
    throw new ScriptRunError(`${who}: ${label} must be an array of 12 finite non-negative numbers [Jan..Dec].`);
  }
  const nums: number[] = [];
  for (let i = 0; i < 12; i++) {
    const v: unknown = values[i];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || (maxVal !== undefined && v > maxVal)) {
      throw new ScriptRunError(`${who}: ${label}[${i}] must be a finite number in [0${maxVal !== undefined ? `, ${maxVal}` : ", ∞"}].`);
    }
    nums.push(v);
  }
  return nums;
}

function validateBlockSpec(spec: RainwaterHarvestingSpec, who: string): void {
  if (typeof spec.catchment_area_sf !== "number" || !Number.isFinite(spec.catchment_area_sf) || spec.catchment_area_sf <= 0) {
    throw new ScriptRunError(`${who}: catchment_area_sf must be a positive finite number.`);
  }
  if (spec.roof_surface === undefined && spec.runoff_coeff === undefined) {
    throw new ScriptRunError(`${who}: provide roof_surface or runoff_coeff.`);
  }
  if (spec.roof_surface !== undefined && !ROOF_SURFACES.has(spec.roof_surface)) {
    throw new ScriptRunError(`${who}: roof_surface "${String(spec.roof_surface)}" is not recognized.`);
  }
  if (spec.runoff_coeff !== undefined && (typeof spec.runoff_coeff !== "number" || !Number.isFinite(spec.runoff_coeff) || spec.runoff_coeff < 0.05 || spec.runoff_coeff > 1)) {
    throw new ScriptRunError(`${who}: runoff_coeff must be between 0.05 and 1.0.`);
  }
  assertArray12(spec.monthly_rainfall_in, "monthly_rainfall_in", who, 100);
  if (spec.storm_events_per_month !== undefined) {
    if (Array.isArray(spec.storm_events_per_month)) {
      assertArray12(spec.storm_events_per_month, "storm_events_per_month", who, 31);
    } else if (typeof spec.storm_events_per_month !== "number" || !Number.isFinite(spec.storm_events_per_month) || spec.storm_events_per_month < 0 || spec.storm_events_per_month > 31) {
      throw new ScriptRunError(`${who}: storm_events_per_month must be in [0, 31] or a 12-month array.`);
    }
  }
  const hasStructured =
    spec.toilet_urinal_gpd !== undefined ||
    spec.cooling_tower_makeup_gpd !== undefined ||
    spec.irrigation_monthly_gal !== undefined;
  if (spec.monthly_demand_gal !== undefined && hasStructured) {
    throw new ScriptRunError(`${who}: provide either monthly_demand_gal or structured end-uses, not both.`);
  }
  if (spec.monthly_demand_gal === undefined && !hasStructured) {
    throw new ScriptRunError(`${who}: provide non-potable demand via monthly_demand_gal or structured end-uses.`);
  }
  if (spec.monthly_demand_gal !== undefined) {
    const arr = assertArray12(spec.monthly_demand_gal, "monthly_demand_gal", who);
    if (arr.reduce((a, b) => a + b, 0) <= 0) {
      throw new ScriptRunError(`${who}: annual non-potable demand must be greater than zero.`);
    }
  }
  if (spec.irrigation_monthly_gal !== undefined) {
    assertArray12(spec.irrigation_monthly_gal, "irrigation_monthly_gal", who);
  }
  if (spec.cistern_capacity_gal !== undefined && (typeof spec.cistern_capacity_gal !== "number" || !Number.isFinite(spec.cistern_capacity_gal) || spec.cistern_capacity_gal <= 0)) {
    throw new ScriptRunError(`${who}: cistern_capacity_gal must be a positive finite number.`);
  }
}

/**
 * Run ARCSA/ASPE/ANSI 63-2020, CSA B805, and IPC Chapter 13 commercial
 * rainwater harvesting cistern sizing, first-flush diversion, steady-state
 * 12-month water balance, potable water offset, and potable
 * makeup air-gap sizing check via `ctx.calc` (`plumbing.rainwater_harvesting`).
 * Read only.
 */
export function rainwaterHarvesting(ctx: ScriptContext, spec: RainwaterHarvestingSpec): RainwaterHarvestingResult {
  assertKnownOptions(spec, RAINWATER_HARVESTING_KEYS, "plumbing.rainwaterHarvesting");
  const calculation = ctx.calc({ calc: RAINWATER_HARVESTING_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`${RAINWATER_HARVESTING_CALC_ID} did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as RainwaterHarvestingDetail;
  return {
    calc: RAINWATER_HARVESTING_CALC_ID,
    pass: detail.pass,
    potableOffsetPct: detail.potableOffsetPct,
    captureEfficiencyPct: detail.captureEfficiencyPct,
    recommendedCisternGal: detail.recommendedCisternGal,
    activeCisternGal: detail.activeCisternGal,
    detail,
    calculation,
  };
}

/**
 * Validate ARCSA/ASPE 63 rainwater harvesting inputs and build flat live
 * calculation sheet block options (`template`, `title`, `options`) ready to
 * pass directly to `documents.placeCalcBlock`.
 */
export function rainwaterHarvestingBlock(spec: RainwaterHarvestingBlockSpec): RainwaterHarvestingBlockOptions {
  assertKnownOptions(spec, RAINWATER_HARVESTING_BLOCK_KEYS, "plumbing.rainwaterHarvestingBlock");
  const { mark, title, ...rawInputs } = spec;
  validateBlockSpec(rawInputs, "plumbing.rainwaterHarvestingBlock");

  const cleanMark = typeof mark === "string" && mark.trim() ? mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `RAINWATER HARVESTING CISTERN & WATER BALANCE (ARCSA/ASPE 63) — ${cleanMark.toUpperCase()}`
        : "RAINWATER HARVESTING CISTERN & WATER BALANCE (ARCSA/ASPE 63)";

  const options: Record<string, string | number> = {
    catchment_area_sf: rawInputs.catchment_area_sf,
    ...(rawInputs.roof_surface !== undefined ? { roof_surface: rawInputs.roof_surface } : {}),
    ...(rawInputs.runoff_coeff !== undefined ? { runoff_coeff: rawInputs.runoff_coeff } : {}),
    ...(rawInputs.filter_efficiency !== undefined ? { filter_efficiency: rawInputs.filter_efficiency } : {}),
    ...(rawInputs.first_flush_gal_per_1000sf !== undefined ? { first_flush_gal_per_1000sf: rawInputs.first_flush_gal_per_1000sf } : {}),
    ...(rawInputs.toilet_urinal_gpd !== undefined ? { toilet_urinal_gpd: rawInputs.toilet_urinal_gpd } : {}),
    ...(rawInputs.cooling_tower_makeup_gpd !== undefined ? { cooling_tower_makeup_gpd: rawInputs.cooling_tower_makeup_gpd } : {}),
    ...(rawInputs.operating_days_per_month !== undefined ? { operating_days_per_month: rawInputs.operating_days_per_month } : {}),
    ...(rawInputs.cistern_capacity_gal !== undefined ? { cistern_capacity_gal: rawInputs.cistern_capacity_gal } : {}),
    ...(rawInputs.drought_reserve_days !== undefined ? { drought_reserve_days: rawInputs.drought_reserve_days } : {}),
    ...(rawInputs.usable_fraction !== undefined ? { usable_fraction: rawInputs.usable_fraction } : {}),
    ...(rawInputs.initial_storage_fraction !== undefined ? { initial_storage_fraction: rawInputs.initial_storage_fraction } : {}),
    ...(rawInputs.target_potable_offset_pct !== undefined ? { target_potable_offset_pct: rawInputs.target_potable_offset_pct } : {}),
    ...(rawInputs.makeup_supply_gpm !== undefined ? { makeup_supply_gpm: rawInputs.makeup_supply_gpm } : {}),
    ...(cleanMark !== undefined ? { mark: cleanMark } : {}),
  };

  if (rawInputs.storm_events_per_month !== undefined) {
    if (typeof rawInputs.storm_events_per_month === "number") {
      options.storm_events_per_month = rawInputs.storm_events_per_month;
    } else {
      encodeArrayOption(options, "storm_events_per_month_json", rawInputs.storm_events_per_month);
    }
  }
  encodeArrayOption(options, "monthly_rainfall_in_json", rawInputs.monthly_rainfall_in);
  if (rawInputs.monthly_demand_gal !== undefined) {
    encodeArrayOption(options, "monthly_demand_gal_json", rawInputs.monthly_demand_gal);
  }
  if (rawInputs.irrigation_monthly_gal !== undefined) {
    encodeArrayOption(options, "irrigation_monthly_gal_json", rawInputs.irrigation_monthly_gal);
  }

  return {
    template: RAINWATER_HARVESTING_CALC_ID,
    title: resolvedTitle,
    options,
  };
}

export const rainwaterHarvestingKit = {
  rainwaterHarvesting,
  rainwaterHarvestingBlock,
};
