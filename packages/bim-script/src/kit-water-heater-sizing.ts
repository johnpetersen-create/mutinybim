// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

const WATER_HEATER_SIZING_CALC_ID = "plumbing.water_heater_sizing" as const;

export type WaterHeaterBuildingType =
  | "apartment"
  | "club"
  | "gymnasium"
  | "hospital"
  | "hotel"
  | "industrial"
  | "office"
  | "school"
  | "restaurant_full"
  | "restaurant_fast";

export type WaterHeaterFixtureType =
  | "lavatory_private"
  | "lavatory_public"
  | "shower"
  | "kitchen_sink"
  | "pantry_sink"
  | "service_sink"
  | "mop_basin"
  | "dishwasher"
  | "clothes_washer"
  | "bathtub"
  | "foot_basin"
  | "pot_sink"
  | "pre_rinse_spray"
  | "custom";

export type WaterHeaterFuelType =
  | "gas_condensing"
  | "gas_non_condensing"
  | "electric_resistance"
  | "heat_pump"
  | "steam_or_boiler_indirect";

export type WaterHeaterRedundancy = "N" | "N+1" | "2x67%" | "3x50%";
export type WaterHeaterDemandMode = "fixture_count" | "direct_peak" | "demand_profile";
export type WaterHeaterSizingMode = "balanced" | "fixed_storage" | "fixed_recovery";

export interface WaterHeaterFixtureLine {
  readonly fixtureType: WaterHeaterFixtureType;
  readonly label: string;
  readonly quantity: number;
  readonly gphEach: number;
  readonly gphTotal: number;
  readonly source: "ashrae_table_7" | "user_override";
}

export interface WaterHeaterProfileIntervalResult {
  readonly index: number;
  readonly label: string;
  readonly durationHours: number;
  readonly rawDemandGph: number;
  readonly storageDemandGph: number;
  readonly storageVolumeGal: number;
}

export interface WaterHeaterRedundancyBreakdown {
  readonly arrangement: WaterHeaterRedundancy;
  readonly totalUnits: number;
  readonly activeUnits: number;
  readonly standbyUnits: number;
  readonly perUnitShare: number;
  readonly totalInstalledFactor: number;
  readonly firmCapacityPct: number;
  readonly perUnitRecoveryGph: number;
  readonly perUnitStorageGal: number;
  readonly perUnitOutputMbh: number;
  readonly perUnitInputMbh: number;
  readonly perUnitInputKw: number;
  readonly perUnitGasCfh: number | null;
  readonly perUnitElectricAmps: number | null;
  readonly totalInstalledInputMbh: number;
  readonly totalInstalledInputKw: number;
}

export interface WaterHeaterProposedCheck {
  readonly proposedStorageGal: number | null;
  readonly proposedUsableStorageGal: number | null;
  readonly proposedRecoveryGph: number | null;
  readonly proposedRecoveryDerivedFromInput: boolean;
  readonly proposedInputMbh: number | null;
  readonly proposedInputKw: number | null;
  readonly proposedFirstHourGal: number | null;
  readonly proposedPeakPeriodDeliveryGal: number | null;
  readonly requiredPeakPeriodDemandGal: number;
  readonly firstHourUtilization: number | null;
  readonly firstHourPass: boolean | null;
  readonly recoveryUtilization: number | null;
  readonly recoveryPass: boolean | null;
  readonly storageUtilization: number | null;
  readonly storagePass: boolean | null;
  readonly inputUtilization: number | null;
  readonly inputPass: boolean | null;
  readonly pass: boolean;
}

export interface WaterHeaterSizingResult {
  readonly demandMode: WaterHeaterDemandMode;
  readonly sizingMode: WaterHeaterSizingMode;
  readonly buildingType: WaterHeaterBuildingType | null;
  readonly buildingLabel: string | null;
  readonly fixtures: readonly WaterHeaterFixtureLine[];
  readonly demandProfile: readonly WaterHeaterProfileIntervalResult[];
  readonly governingWindowLabel: string;
  readonly durationHours: number;
  readonly grossDemandGph: number;
  readonly demandFactor: number;
  readonly demandFactorSource: string;
  readonly storageFactor: number | null;
  readonly storageFactorSource: string | null;
  readonly probableMaxDemandGph: number;
  readonly coldWaterTempF: number;
  readonly storageTempF: number;
  readonly deliveryTempF: number | null;
  readonly tempRiseF: number;
  readonly hotWaterFraction: number;
  readonly storageDemandGph: number;
  readonly usableStorageFraction: number;
  readonly requiredStorageGal: number;
  readonly usableStorageGal: number;
  readonly requiredRecoveryGph: number;
  readonly firstHourDeliveryGal: number;
  readonly recoveryOutputBtuh: number;
  readonly recirculationLossBtuh: number;
  readonly standbyLossBtuh: number;
  readonly standbyLossPct: number | null;
  readonly totalOutputBtuh: number;
  readonly totalOutputMbh: number;
  readonly totalOutputKw: number;
  readonly fuelType: WaterHeaterFuelType;
  readonly fuelLabel: string;
  readonly efficiencyOrCop: number;
  readonly isHeatPumpCop: boolean;
  readonly factorSource: string;
  readonly totalInputBtuh: number;
  readonly totalInputMbh: number;
  readonly totalInputKw: number;
  readonly gasHeatingValueBtuPerCf: number;
  readonly gasInputCfh: number | null;
  readonly voltageV: number | null;
  readonly phase: 1 | 3 | null;
  readonly powerFactor: number | null;
  readonly electricAmps: number | null;
  readonly redundancy: WaterHeaterRedundancyBreakdown;
  readonly proposedCheck: WaterHeaterProposedCheck | null;
  readonly pass: boolean | null;
}

const SHEET_SCALAR_KEYS = [
  "building_type",
  "peak_demand_gph",
  "duration_hours",
  "demand_factor",
  "storage_factor",
  "usable_storage_fraction",
  "storage_tank_gal",
  "heater_recovery_gph",
  "cold_water_temp_f",
  "storage_temp_f",
  "delivery_temp_f",
  "recirculation_loss_btuh",
  "standby_loss_btuh",
  "standby_loss_pct",
  "fuel_type",
  "efficiency",
  "cop",
  "gas_heating_value_btu_per_cf",
  "voltage_v",
  "phase",
  "power_factor",
  "redundancy",
  "active_units",
] as const;

function buildSheetOptions(inputs: Record<string, unknown>, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const k of SHEET_SCALAR_KEYS) {
    const v = inputs[k];
    if (typeof v === "string" || typeof v === "number") out[k] = v;
  }
  if (inputs.fixtures !== undefined) {
    const encoded = JSON.stringify(inputs.fixtures);
    if (encoded.length <= CALC_OPTION_LENGTH) out.fixtures_json = encoded;
    else Object.assign(out, optionPieces("fixtures_json_", encoded));
  }
  if (inputs.demand_profile !== undefined) {
    const encoded = JSON.stringify(inputs.demand_profile);
    if (encoded.length <= CALC_OPTION_LENGTH) out.demand_profile_json = encoded;
    else Object.assign(out, optionPieces("demand_profile_json_", encoded));
  }
  const proposed = inputs.proposed as Record<string, unknown> | undefined;
  if (proposed !== undefined) {
    if (typeof proposed.storage_gal === "number") out.proposed_storage_gal = proposed.storage_gal;
    if (typeof proposed.recovery_gph === "number") out.proposed_recovery_gph = proposed.recovery_gph;
    if (typeof proposed.input_mbh === "number") out.proposed_input_mbh = proposed.input_mbh;
    if (typeof proposed.input_kw === "number") out.proposed_input_kw = proposed.input_kw;
  }
  if (mark !== undefined) out.mark = mark;
  return out;
}

export interface WaterHeaterFixtureSpec {
  readonly fixtureType: WaterHeaterFixtureType;
  readonly quantity: number;
  readonly label?: string;
  readonly gphEach?: number;
}

export interface WaterHeaterDemandIntervalSpec {
  readonly label?: string;
  readonly durationHours: number;
  readonly demandGph: number;
}

export interface WaterHeaterProposedSpec {
  readonly storageGal?: number;
  readonly recoveryGph?: number;
  readonly inputMbh?: number;
  readonly inputKw?: number;
}

export interface WaterHeaterSizingSpec {
  readonly buildingType?: WaterHeaterBuildingType;
  readonly fixtures?: readonly WaterHeaterFixtureSpec[];
  readonly peakDemandGph?: number;
  readonly demandProfile?: readonly WaterHeaterDemandIntervalSpec[];
  readonly durationHours?: number;
  readonly demandFactor?: number;
  readonly storageFactor?: number;
  readonly usableStorageFraction?: number;
  readonly storageTankGal?: number;
  readonly heaterRecoveryGph?: number;
  readonly coldWaterTempF?: number;
  readonly storageTempF?: number;
  readonly deliveryTempF?: number;
  readonly recirculationLossBtuh?: number;
  readonly standbyLossBtuh?: number;
  readonly standbyLossPct?: number;
  readonly fuelType?: WaterHeaterFuelType;
  readonly efficiency?: number;
  readonly cop?: number;
  readonly gasHeatingValueBtuPerCf?: number;
  readonly voltageV?: number;
  readonly phase?: 1 | 3;
  readonly powerFactor?: number;
  readonly redundancy?: WaterHeaterRedundancy;
  readonly activeUnits?: number;
  readonly proposed?: WaterHeaterProposedSpec;
}

export interface WaterHeaterSizingReport {
  readonly calc: "plumbing.water_heater_sizing";
  readonly pass: boolean | null;
  readonly detail: WaterHeaterSizingResult;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface PlaceWaterHeaterSizingOptions {
  readonly id?: string;
  readonly title?: string;
  readonly mark?: string;
  readonly textSize?: Measure;
}

const SPEC_KEYS = knownOptionKeys<WaterHeaterSizingSpec>({
  buildingType: true,
  fixtures: true,
  peakDemandGph: true,
  demandProfile: true,
  durationHours: true,
  demandFactor: true,
  storageFactor: true,
  usableStorageFraction: true,
  storageTankGal: true,
  heaterRecoveryGph: true,
  coldWaterTempF: true,
  storageTempF: true,
  deliveryTempF: true,
  recirculationLossBtuh: true,
  standbyLossBtuh: true,
  standbyLossPct: true,
  fuelType: true,
  efficiency: true,
  cop: true,
  gasHeatingValueBtuPerCf: true,
  voltageV: true,
  phase: true,
  powerFactor: true,
  redundancy: true,
  activeUnits: true,
  proposed: true,
});

const FIXTURE_KEYS = knownOptionKeys<WaterHeaterFixtureSpec>({
  fixtureType: true,
  quantity: true,
  label: true,
  gphEach: true,
});

const INTERVAL_KEYS = knownOptionKeys<WaterHeaterDemandIntervalSpec>({
  label: true,
  durationHours: true,
  demandGph: true,
});

const PROPOSED_KEYS = knownOptionKeys<WaterHeaterProposedSpec>({
  storageGal: true,
  recoveryGph: true,
  inputMbh: true,
  inputKw: true,
});

const PLACE_OPTIONS_KEYS = knownOptionKeys<PlaceWaterHeaterSizingOptions>({
  id: true,
  title: true,
  mark: true,
  textSize: true,
});

function toCalcInput(spec: WaterHeaterSizingSpec, helper: string): Record<string, unknown> {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper} requires a sizing spec object.`);
  }
  assertKnownOptions(spec, SPEC_KEYS, helper);

  if (spec.fixtures !== undefined) {
    if (!isReadonlyArray(spec.fixtures)) throw new ScriptRunError(`${helper}: fixtures must be an array.`);
    spec.fixtures.forEach((f, idx) => {
      if (!f || typeof f !== "object" || Array.isArray(f)) {
        throw new ScriptRunError(`${helper}: fixtures[${idx}] must be an object.`);
      }
      assertKnownOptions(f, FIXTURE_KEYS, `${helper}.fixtures[${idx}]`);
    });
  }

  if (spec.demandProfile !== undefined) {
    if (!isReadonlyArray(spec.demandProfile)) throw new ScriptRunError(`${helper}: demandProfile must be an array.`);
    spec.demandProfile.forEach((p, idx) => {
      if (!p || typeof p !== "object" || Array.isArray(p)) {
        throw new ScriptRunError(`${helper}: demandProfile[${idx}] must be an object.`);
      }
      assertKnownOptions(p, INTERVAL_KEYS, `${helper}.demandProfile[${idx}]`);
    });
  }

  if (spec.proposed !== undefined) {
    if (!spec.proposed || typeof spec.proposed !== "object" || Array.isArray(spec.proposed)) {
      throw new ScriptRunError(`${helper}: proposed must be an object.`);
    }
    assertKnownOptions(spec.proposed, PROPOSED_KEYS, `${helper}.proposed`);
  }

  const raw: Record<string, unknown> = {
    ...(spec.buildingType !== undefined ? { building_type: spec.buildingType } : {}),
    ...(spec.fixtures !== undefined
      ? {
          fixtures: spec.fixtures.map((f) => ({
            fixture_type: f.fixtureType,
            quantity: f.quantity,
            ...(f.label !== undefined ? { label: f.label } : {}),
            ...(f.gphEach !== undefined ? { gph_each: f.gphEach } : {}),
          })),
        }
      : {}),
    ...(spec.peakDemandGph !== undefined ? { peak_demand_gph: spec.peakDemandGph } : {}),
    ...(spec.demandProfile !== undefined
      ? {
          demand_profile: spec.demandProfile.map((p) => ({
            ...(p.label !== undefined ? { label: p.label } : {}),
            duration_hours: p.durationHours,
            demand_gph: p.demandGph,
          })),
        }
      : {}),
    ...(spec.durationHours !== undefined ? { duration_hours: spec.durationHours } : {}),
    ...(spec.demandFactor !== undefined ? { demand_factor: spec.demandFactor } : {}),
    ...(spec.storageFactor !== undefined ? { storage_factor: spec.storageFactor } : {}),
    ...(spec.usableStorageFraction !== undefined ? { usable_storage_fraction: spec.usableStorageFraction } : {}),
    ...(spec.storageTankGal !== undefined ? { storage_tank_gal: spec.storageTankGal } : {}),
    ...(spec.heaterRecoveryGph !== undefined ? { heater_recovery_gph: spec.heaterRecoveryGph } : {}),
    ...(spec.coldWaterTempF !== undefined ? { cold_water_temp_f: spec.coldWaterTempF } : {}),
    ...(spec.storageTempF !== undefined ? { storage_temp_f: spec.storageTempF } : {}),
    ...(spec.deliveryTempF !== undefined ? { delivery_temp_f: spec.deliveryTempF } : {}),
    ...(spec.recirculationLossBtuh !== undefined ? { recirculation_loss_btuh: spec.recirculationLossBtuh } : {}),
    ...(spec.standbyLossBtuh !== undefined ? { standby_loss_btuh: spec.standbyLossBtuh } : {}),
    ...(spec.standbyLossPct !== undefined ? { standby_loss_pct: spec.standbyLossPct } : {}),
    ...(spec.fuelType !== undefined ? { fuel_type: spec.fuelType } : {}),
    ...(spec.efficiency !== undefined ? { efficiency: spec.efficiency } : {}),
    ...(spec.cop !== undefined ? { cop: spec.cop } : {}),
    ...(spec.gasHeatingValueBtuPerCf !== undefined ? { gas_heating_value_btu_per_cf: spec.gasHeatingValueBtuPerCf } : {}),
    ...(spec.voltageV !== undefined ? { voltage_v: spec.voltageV } : {}),
    ...(spec.phase !== undefined ? { phase: spec.phase } : {}),
    ...(spec.powerFactor !== undefined ? { power_factor: spec.powerFactor } : {}),
    ...(spec.redundancy !== undefined ? { redundancy: spec.redundancy } : {}),
    ...(spec.activeUnits !== undefined ? { active_units: spec.activeUnits } : {}),
    ...(spec.proposed !== undefined
      ? {
          proposed: {
            ...(spec.proposed.storageGal !== undefined ? { storage_gal: spec.proposed.storageGal } : {}),
            ...(spec.proposed.recoveryGph !== undefined ? { recovery_gph: spec.proposed.recoveryGph } : {}),
            ...(spec.proposed.inputMbh !== undefined ? { input_mbh: spec.proposed.inputMbh } : {}),
            ...(spec.proposed.inputKw !== undefined ? { input_kw: spec.proposed.inputKw } : {}),
          },
        }
      : {}),
  };

  return raw;
}

/**
 * Commercial domestic hot water (DHW) heater recovery and storage tank sizing
 * (`plumbing.water_heater_sizing`) per ASHRAE Applications Chapter 50 Table 7
 * and ASPE PEDH Vol. 2. Read-only; runs through `ctx.calc`.
 */
export function waterHeaterSizing(ctx: ScriptContext, spec: WaterHeaterSizingSpec): WaterHeaterSizingReport {
  const inputs = toCalcInput(spec, "plumbing.waterHeaterSizing");
  const calculation = ctx.calc({ calc: WATER_HEATER_SIZING_CALC_ID, inputs });
  if (!calculation.ok) throw new ScriptRunError(`plumbing.waterHeaterSizing: ${calculation.reason}`);
  const detail = calculation.run.detail as WaterHeaterSizingResult;
  const warnings = calculation.run.issues.filter((i) => i.severity === "warning").map((i) => i.message);
  const errors = calculation.run.issues.filter((i) => i.severity === "error").map((i) => i.message);
  return {
    calc: WATER_HEATER_SIZING_CALC_ID,
    pass: detail.pass,
    detail,
    warnings,
    errors,
    calculation,
  };
}

/**
 * Places a live DHW water heater & storage tank sizing calculation block
 * (`plumbing.water_heater_sizing`) on a sheet. Validates the spec through the
 * exact same schema as `plumbing.waterHeaterSizing` and stores flat options
 * (chunking fixture or profile JSON via `optionPieces` when needed).
 */
export function placeWaterHeaterSizing(
  ctx: ScriptContext,
  sheet: string,
  at: { readonly x: Measure; readonly y: Measure },
  spec: WaterHeaterSizingSpec,
  options: PlaceWaterHeaterSizingOptions = {},
): string {
  assertKnownOptions(options, PLACE_OPTIONS_KEYS, "plumbing.placeWaterHeaterSizing");
  const inputs = toCalcInput(spec, "plumbing.placeWaterHeaterSizing");
  const validation = ctx.calc({ calc: WATER_HEATER_SIZING_CALC_ID, inputs });
  if (!validation.ok) throw new ScriptRunError(`plumbing.placeWaterHeaterSizing: ${validation.reason}`);
  const blockOptions = buildSheetOptions(inputs, options.mark);
  return documents.placeCalcBlock(ctx, sheet, WATER_HEATER_SIZING_CALC_ID, at, {
    title: options.title ?? (options.mark ? `DHW WATER HEATER SIZING — ${options.mark}` : "DHW WATER HEATER & STORAGE SIZING"),
    options: blockOptions,
    ...(options.id !== undefined ? { id: options.id } : {}),
    ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
  });
}
