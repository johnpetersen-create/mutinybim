// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Script-kit helpers for Ten States Standards Ch. 40 / WEF MOP FD-4 sanitary
 * sewer lift station wet well & force main sizing (`civil.sanitary_lift_station`).
 *
 * Keeps `@permitzip/bim-script` strictly free of direct `@permitzip/bim-pack-civil`
 * imports by invoking the registered calc (`ctx.calc`) and producing flat scalar
 * block options for `documents.placeCalcBlock`.
 */

export type CivilLiftStationPumpConfig = "duplex_100_100" | "triplex_50_50_50" | "simplex";
export type CivilLiftStationWastewaterType = "raw_sewage" | "grinder_effluent";
export type CivilForceMainPipeMaterial = "pvc_c900" | "pvc_sdr21" | "dip_class52" | "hdpe_dr11";
export type CivilLiftStationStatus = "PASS" | "FAIL";

export interface CivilSanitaryLiftStationSpec {
  readonly mark?: string;
  readonly peak_flow_gpm?: number;
  readonly average_flow_gpm?: number;
  readonly average_daily_flow_gpd?: number;
  readonly population?: number;
  readonly peaking_factor?: number;
  readonly ii_allowance_gpm?: number;
  readonly pump_configuration?: CivilLiftStationPumpConfig;
  readonly pump_capacity_gpm?: number;
  readonly wastewater_type?: CivilLiftStationWastewaterType;
  readonly force_main_length_ft: number;
  readonly force_main_diameter_in: number;
  readonly pipe_material?: CivilForceMainPipeMaterial;
  readonly pipe_id_in?: number;
  readonly c_factor?: number;
  readonly c_factor_new?: number;
  readonly minor_loss_k?: number;
  readonly pump_efficiency?: number;
  readonly motor_efficiency?: number;
  readonly wet_well_diameter_ft?: number;
  readonly wet_well_area_ft2?: number;
  readonly active_depth_ft?: number;
  readonly min_cycle_minutes?: number;
  readonly bottom_elev_ft: number;
  readonly pump_off_elev_ft?: number;
  readonly min_submergence_ft?: number;
  readonly lag_offset_ft?: number;
  readonly alarm_offset_ft?: number;
  readonly influent_invert_elev_ft: number;
  readonly discharge_invert_ft: number;
  readonly high_point_elev_ft?: number;
  readonly rim_elev_ft?: number;
  readonly groundwater_elev_ft?: number;
  readonly structure_weight_kips?: number;
  readonly wall_thickness_in?: number;
  readonly base_thickness_in?: number;
  readonly top_thickness_in?: number;
  readonly base_projection_in?: number;
}

export interface CivilSanitaryLiftStationDetail {
  readonly mark: string | null;
  readonly status: CivilLiftStationStatus;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  readonly flowInputMode: "explicit_gpm" | "adf_gpd";
  readonly averageDailyFlowGpd: number;
  readonly averageFlowGpm: number;
  readonly peakingFactor: number;
  readonly peakingBasis: string;
  readonly peakSanitaryGpm: number;
  readonly iiAllowanceGpm: number;
  readonly designPeakGpm: number;
  readonly pumpConfiguration: CivilLiftStationPumpConfig;
  readonly totalPumpCount: number;
  readonly dutyPumpCount: number;
  readonly standbyPumpCount: number;
  readonly singlePumpCapacityGpm: number;
  readonly dutyTotalFlowGpm: number;
  readonly firmCapacityGpm: number;
  readonly redundancyOk: boolean;
  readonly wastewaterType: CivilLiftStationWastewaterType;
  readonly minNominalDiameterIn: number;
  readonly minDiameterOk: boolean;
  readonly forceMainLengthFt: number;
  readonly forceMainNominalIn: number;
  readonly pipeMaterial: CivilForceMainPipeMaterial;
  readonly pipeIdIn: number;
  readonly pipeIdBasis: string;
  readonly cFactorAged: number;
  readonly cFactorNew: number;
  readonly minorLossK: number;
  readonly velocitySingleFps: number;
  readonly velocityPeakFps: number;
  readonly scouringVelocityOk: boolean;
  readonly maxVelocityOk: boolean;
  readonly forceMainVolumeGal: number;
  readonly forceMainDetentionHr: number;
  readonly forceMainSepticityRisk: boolean;
  readonly dischargeStaticLiftFt: number;
  readonly governingStaticElevFt: number;
  readonly staticLiftFt: number;
  readonly airReleaseValveRequired: boolean;
  readonly frictionLossAgedFt: number;
  readonly frictionLossNewFt: number;
  readonly minorLossFt: number;
  readonly tdhAgedFt: number;
  readonly tdhNewFt: number;
  readonly pumpEfficiency: number;
  readonly motorEfficiency: number;
  readonly hydraulicWhp: number;
  readonly shaftBhp: number;
  readonly requiredMotorHp: number;
  readonly selectedMotorHp: number;
  readonly electricalPowerKw: number;
  readonly totalDutyPowerKw: number;
  readonly wetWellShape: "circular" | "rectangular";
  readonly wetWellDiameterFt: number | null;
  readonly wetWellAreaFt2: number;
  readonly governingMinCycleMin: number;
  readonly minCycleBasis: string;
  readonly requiredActiveVolGal: number;
  readonly requiredActiveVolFt3: number;
  readonly requiredActiveDepthFt: number;
  readonly activeDepthAutoSized: boolean;
  readonly actualActiveDepthFt: number;
  readonly actualActiveVolFt3: number;
  readonly actualActiveVolGal: number;
  readonly actualMinCycleMin: number;
  readonly maxStartsPerHr: number;
  readonly cycleTimeOk: boolean;
  readonly retentionTimeMin: number;
  readonly retentionOk: boolean;
  readonly bottomElevFt: number;
  readonly pumpOffElevFt: number;
  readonly submergenceFt: number;
  readonly minSubmergenceFt: number;
  readonly submergenceOk: boolean;
  readonly leadOnElevFt: number;
  readonly lagOnElevFt: number;
  readonly highWaterAlarmElevFt: number;
  readonly influentInvertElevFt: number;
  readonly influentFreeboardFt: number;
  readonly noSurchargeOk: boolean;
  readonly dischargeInvertFt: number;
  readonly highPointElevFt: number | null;
  readonly rimElevFt: number | null;
  readonly buoyancyEvaluated: boolean;
  readonly groundwaterElevFt: number | null;
  readonly structureWeightKips: number | null;
  readonly structureWeightBasis: string | null;
  readonly submergedVolumeFt3: number | null;
  readonly buoyantForceKips: number | null;
  readonly flotationFs: number | null;
  readonly flotationOk: boolean | null;
  readonly requiredBallastKips: number | null;
  readonly requiredSubmergedConcreteCy: number | null;
}

export interface CivilSanitaryLiftStationResult {
  readonly calc: "civil.sanitary_lift_station";
  readonly status: CivilLiftStationStatus;
  readonly detail: CivilSanitaryLiftStationDetail;
  readonly calculation: RunResult;
}

export interface CivilSanitaryLiftStationBlockResult {
  readonly template: "civil.sanitary_lift_station";
  readonly options: Readonly<Record<string, string | number>>;
}

const LIFT_STATION_CALC_ID = "civil.sanitary_lift_station" as const;

const ALLOWED_OPTIONS = knownOptionKeys<CivilSanitaryLiftStationSpec>({
  mark: true,
  peak_flow_gpm: true,
  average_flow_gpm: true,
  average_daily_flow_gpd: true,
  population: true,
  peaking_factor: true,
  ii_allowance_gpm: true,
  pump_configuration: true,
  pump_capacity_gpm: true,
  wastewater_type: true,
  force_main_length_ft: true,
  force_main_diameter_in: true,
  pipe_material: true,
  pipe_id_in: true,
  c_factor: true,
  c_factor_new: true,
  minor_loss_k: true,
  pump_efficiency: true,
  motor_efficiency: true,
  wet_well_diameter_ft: true,
  wet_well_area_ft2: true,
  active_depth_ft: true,
  min_cycle_minutes: true,
  bottom_elev_ft: true,
  pump_off_elev_ft: true,
  min_submergence_ft: true,
  lag_offset_ft: true,
  alarm_offset_ft: true,
  influent_invert_elev_ft: true,
  discharge_invert_ft: true,
  high_point_elev_ft: true,
  rim_elev_ft: true,
  groundwater_elev_ft: true,
  structure_weight_kips: true,
  wall_thickness_in: true,
  base_thickness_in: true,
  top_thickness_in: true,
  base_projection_in: true,
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertLiftStationSpec(spec: CivilSanitaryLiftStationSpec, label: string): void {
  if (!isPlainRecord(spec)) throw new ScriptRunError(`${label} requires a lift station specification object.`);
  assertKnownOptions(spec, ALLOWED_OPTIONS, label);
}

function validateBlockFields(spec: CivilSanitaryLiftStationSpec, label: string): Record<string, string | number> {
  const hasExplicit = spec.peak_flow_gpm !== undefined || spec.average_flow_gpm !== undefined;
  const hasAdf = spec.average_daily_flow_gpd !== undefined;
  if (hasExplicit === hasAdf) {
    throw new ScriptRunError(`${label}: provide either peak_flow_gpm + average_flow_gpm OR average_daily_flow_gpd.`);
  }
  if (hasExplicit && (spec.peak_flow_gpm === undefined || spec.average_flow_gpm === undefined)) {
    throw new ScriptRunError(`${label}: explicit flow mode requires both peak_flow_gpm and average_flow_gpm.`);
  }
  if ((spec.wet_well_diameter_ft === undefined) === (spec.wet_well_area_ft2 === undefined)) {
    throw new ScriptRunError(`${label}: provide either wet_well_diameter_ft or wet_well_area_ft2.`);
  }
  if (typeof spec.force_main_length_ft !== "number" || !Number.isFinite(spec.force_main_length_ft) || spec.force_main_length_ft <= 0) {
    throw new ScriptRunError(`${label}: force_main_length_ft must be a positive number.`);
  }
  if (typeof spec.force_main_diameter_in !== "number" || !Number.isFinite(spec.force_main_diameter_in) || spec.force_main_diameter_in <= 0) {
    throw new ScriptRunError(`${label}: force_main_diameter_in must be a positive number.`);
  }
  if (typeof spec.bottom_elev_ft !== "number" || !Number.isFinite(spec.bottom_elev_ft)) {
    throw new ScriptRunError(`${label}: bottom_elev_ft must be a finite number.`);
  }
  if (typeof spec.influent_invert_elev_ft !== "number" || !Number.isFinite(spec.influent_invert_elev_ft) || spec.influent_invert_elev_ft <= spec.bottom_elev_ft) {
    throw new ScriptRunError(`${label}: influent_invert_elev_ft must be above bottom_elev_ft.`);
  }
  if (typeof spec.discharge_invert_ft !== "number" || !Number.isFinite(spec.discharge_invert_ft)) {
    throw new ScriptRunError(`${label}: discharge_invert_ft must be a finite number.`);
  }
  if (spec.groundwater_elev_ft !== undefined && spec.structure_weight_kips === undefined && spec.rim_elev_ft === undefined) {
    throw new ScriptRunError(`${label}: provide rim_elev_ft or structure_weight_kips when groundwater_elev_ft is set.`);
  }
  const options: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(spec)) {
    if (value === undefined) continue;
    if (typeof value === "string" || typeof value === "number") {
      options[key] = value;
    } else {
      throw new ScriptRunError(`${label}: option "${key}" must be a string or number.`);
    }
  }
  return options;
}

/**
 * Size a sanitary sewer lift station wet well, submersible pump duty/motor HP,
 * elevation schedule, anti-flotation safety factor, and force main hydraulics
 * per Ten States Standards Ch. 40 and WEF MOP FD-4 (`civil.sanitary_lift_station`).
 * Read-only.
 */
function sanitaryLiftStation(
  ctx: ScriptContext,
  spec: CivilSanitaryLiftStationSpec,
): CivilSanitaryLiftStationResult {
  assertLiftStationSpec(spec, "civil.sanitaryLiftStation");
  const calculation = ctx.calc({ calc: LIFT_STATION_CALC_ID, inputs: spec });
  if (!calculation.ok) {
    throw new ScriptRunError(`civil.sanitary_lift_station did not run: ${calculation.reason}`);
  }
  const detail = calculation.run.detail as CivilSanitaryLiftStationDetail;
  return { calc: LIFT_STATION_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `civil.sanitary_lift_station` calculation sheet block spec
 * (`{ template, options }`) to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function sanitaryLiftStationBlock(
  spec: CivilSanitaryLiftStationSpec,
): CivilSanitaryLiftStationBlockResult {
  assertLiftStationSpec(spec, "civil.sanitaryLiftStationBlock");
  const options = validateBlockFields(spec, "civil.sanitaryLiftStationBlock");
  return { template: LIFT_STATION_CALC_ID, options };
}

export const liftStation = Object.freeze({
  sanitaryLiftStation,
  sanitaryLiftStationBlock,
});
