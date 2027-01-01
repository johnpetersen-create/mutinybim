// SPDX-License-Identifier: Apache-2.0
import { calcSheetTemplate } from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Pack-decoupled script-kit wrapper for `plumbing.booster_pump_sizing`
 * (ASPE Vol. 2 Ch. 5; IPC 604.3 & 604.8). Imports nothing from
 * `@permitzip/bim-pack-plumbing`; invokes the registered calc through
 * `ctx.calc` and delegates block encoding to the active template.
 */

const BOOSTER_PUMP_SIZING_CALC_ID = "plumbing.booster_pump_sizing" as const;
const BOOSTER_PUMP_SIZING_SHEET_ID = "plumbing.booster_pump_sizing" as const;

export type BoosterSystemType = "flush_valve" | "flush_tank";
export type BoosterArrangement =
  | "simplex"
  | "duplex_50_50"
  | "duplex_100_100"
  | "triplex_50_50_50"
  | "triplex_33_33_33";
export type BoosterSizingStatus = "PASS" | "REVIEW";

export interface BoosterPumpSizingDetail {
  readonly mark: string | null;
  readonly status: BoosterSizingStatus;
  readonly flowSource: "explicit_gpm" | "hunter_wsfu";
  readonly totalWsfu: number | null;
  readonly systemType: BoosterSystemType | null;
  readonly designFlowGpm: number;
  readonly minSuctionPsi: number;
  readonly maxSuctionPsi: number;
  readonly pumpElevationFt: number;
  readonly suctionFrictionLossPsi: number;
  readonly minSuctionAtPumpPsi: number;
  readonly highestFixtureElevationFt: number;
  readonly staticHeadPsi: number;
  readonly minFixtureResidualPsi: number;
  readonly meterLossPsi: number;
  readonly rpzLossPsi: number;
  readonly pipingFrictionLossPsi: number;
  readonly safetyMarginPsi: number;
  readonly requiredDischargePsi: number;
  readonly boostRequired: boolean;
  readonly boostPsi: number;
  readonly tdhFt: number;
  readonly lowestFixtureElevationFt: number;
  readonly maxAllowedPressurePsi: number;
  readonly maxStaticLowestPsi: number;
  readonly overpressurePsi: number;
  readonly prvRequired: boolean;
  readonly prvThresholdElevationFt: number | null;
  readonly pressureZoneRecommendation: string;
  readonly arrangement: BoosterArrangement;
  readonly arrangementLabel: string;
  readonly totalPumps: number;
  readonly dutyPumps: number;
  readonly standbyPumps: number;
  readonly pumpFlowGpm: number;
  readonly firmCapacityGpm: number;
  readonly pumpEfficiency: number;
  readonly motorEfficiency: number;
  readonly serviceFactorMargin: number;
  readonly whpPerPump: number;
  readonly bhpPerPump: number;
  readonly requiredMotorHp: number;
  readonly selectedMotorHp: number | null;
  readonly motorInputKwPerPump: number;
  readonly totalDutyKw: number;
  readonly siteElevationFt: number;
  readonly waterTempF: number;
  readonly atmosphericPressurePsi: number;
  readonly vaporPressurePsi: number;
  readonly npshaFt: number;
  readonly npshrFt: number;
  readonly npshMarginRequiredFt: number;
  readonly cavitationMarginFt: number;
  readonly cavitationOk: boolean;
  readonly minCycleMinutes: number;
  readonly tankCycleFlowGpm: number;
  readonly cutInPsi: number;
  readonly cutOutPsi: number;
  readonly prechargePsi: number;
  readonly tankAcceptanceFactor: number;
  readonly tankDrawdownGal: number;
  readonly tankTotalGal: number;
  readonly warnings: readonly string[];
}

export interface BoosterPumpSizingSpec {
  readonly mark?: string;
  readonly design_flow_gpm?: number;
  readonly total_wsfu?: number;
  readonly system_type?: BoosterSystemType;
  readonly min_suction_psi: number;
  readonly max_suction_psi?: number;
  readonly pump_elevation_ft?: number;
  readonly suction_friction_loss_psi?: number;
  readonly highest_fixture_elevation_ft: number;
  readonly min_fixture_residual_psi?: number;
  readonly meter_loss_psi?: number;
  readonly rpz_loss_psi?: number;
  readonly piping_friction_loss_psi?: number;
  readonly safety_margin_psi?: number;
  readonly lowest_fixture_elevation_ft?: number;
  readonly max_allowed_pressure_psi?: number;
  readonly arrangement?: BoosterArrangement;
  readonly pump_efficiency?: number;
  readonly motor_efficiency?: number;
  readonly service_factor_margin?: number;
  readonly site_elevation_ft?: number;
  readonly water_temp_f?: number;
  readonly npshr_ft?: number;
  readonly npsh_margin_ft?: number;
  readonly min_cycle_minutes?: number;
  readonly low_flow_shutdown_gpm?: number;
  readonly cut_in_psi?: number;
  readonly cut_out_psi?: number;
  readonly precharge_psi?: number;
}

export interface BoosterPumpSizingRun {
  readonly calc: "plumbing.booster_pump_sizing";
  readonly status: BoosterSizingStatus;
  readonly detail: BoosterPumpSizingDetail;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface BoosterPumpSizingBlockResult {
  readonly template: "plumbing.booster_pump_sizing";
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<BoosterPumpSizingSpec>({
  mark: true,
  design_flow_gpm: true,
  total_wsfu: true,
  system_type: true,
  min_suction_psi: true,
  max_suction_psi: true,
  pump_elevation_ft: true,
  suction_friction_loss_psi: true,
  highest_fixture_elevation_ft: true,
  min_fixture_residual_psi: true,
  meter_loss_psi: true,
  rpz_loss_psi: true,
  piping_friction_loss_psi: true,
  safety_margin_psi: true,
  lowest_fixture_elevation_ft: true,
  max_allowed_pressure_psi: true,
  arrangement: true,
  pump_efficiency: true,
  motor_efficiency: true,
  service_factor_margin: true,
  site_elevation_ft: true,
  water_temp_f: true,
  npshr_ft: true,
  npsh_margin_ft: true,
  min_cycle_minutes: true,
  low_flow_shutdown_gpm: true,
  cut_in_psi: true,
  cut_out_psi: true,
  precharge_psi: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertBoosterSpec(spec: BoosterPumpSizingSpec, label: string): void {
  if (!isRecord(spec)) throw new ScriptRunError(`${label} requires a specification object.`);
  assertKnownOptions(spec, ALLOWED_OPTIONS, label);
}

/**
 * Size a domestic cold water booster pump package per ASPE Vol. 2 Ch. 5 and
 * IPC 604.3 / 604.8 (`plumbing.booster_pump_sizing`): required discharge head
 * and TDH, IPC 604.8 PRV zoning limit, simplex/duplex/triplex lead-lag staging,
 * WHP/BHP, NEMA motor HP, electrical kW, cavitation NPSHa vs NPSHr, and
 * Boyle's Law hydropneumatic tank sizing. Read-only.
 */
function boosterPumpSizing(ctx: ScriptContext, spec: BoosterPumpSizingSpec): BoosterPumpSizingRun {
  assertBoosterSpec(spec, "plumbing.boosterPumpSizing");
  const calculation = ctx.calc({ calc: BOOSTER_PUMP_SIZING_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`plumbing.booster_pump_sizing did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as BoosterPumpSizingDetail;
  return { calc: BOOSTER_PUMP_SIZING_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `plumbing.booster_pump_sizing` calculation sheet block spec
 * (`{ template, options }`) to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function boosterPumpSizingBlock(spec: BoosterPumpSizingSpec): BoosterPumpSizingBlockResult {
  assertBoosterSpec(spec, "plumbing.boosterPumpSizingBlock");
  const template = calcSheetTemplate(BOOSTER_PUMP_SIZING_SHEET_ID);
  if (!template?.optionsFromInputs) {
    throw new ScriptRunError("plumbing.boosterPumpSizingBlock requires the plumbing calculation sheet add-on.");
  }
  const built = template.optionsFromInputs(spec);
  if ("refused" in built) throw new ScriptRunError(`plumbing.boosterPumpSizingBlock: ${built.refused}`);
  return { template: BOOSTER_PUMP_SIZING_SHEET_ID, options: built.options };
}

export const boosterPump = Object.freeze({ boosterPumpSizing, boosterPumpSizingBlock });
