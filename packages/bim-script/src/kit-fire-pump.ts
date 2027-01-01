// SPDX-License-Identifier: Apache-2.0
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

const FIRE_PUMP_NFPA20_CALC_ID = "plumbing.fire_pump_nfpa20" as const;

export type FirePumpNfpa20Status = "PASS" | "FAIL";
export type FirePumpNfpa20DriverType = "electric" | "diesel";
export type FirePumpNfpa20SuctionSource = "direct" | "flow_test";

export type FirePumpNfpa20RatedFlowGpm =
  | 25 | 50 | 100 | 150 | 200 | 250 | 300 | 400 | 450 | 500
  | 750 | 1000 | 1250 | 1500 | 2000 | 2500 | 3000 | 3500 | 4000 | 4500 | 5000;

export interface FirePumpNfpa20FlowTestSpec {
  readonly static_psi: number;
  readonly residual_psi: number;
  readonly test_flow_gpm: number;
}

export interface FirePumpNfpa20Spec {
  readonly mark?: string;
  readonly demand_flow_gpm: number;
  readonly demand_pressure_psi: number;
  readonly suction_static_psi?: number;
  readonly suction_residual_psi?: number;
  readonly flow_test?: FirePumpNfpa20FlowTestSpec;
  readonly rated_flow_gpm?: FirePumpNfpa20RatedFlowGpm;
  readonly rated_pressure_psi?: number;
  readonly max_operating_pct?: number;
  readonly churn_factor?: number;
  readonly overload_factor?: number;
  readonly churn_pressure_psi?: number;
  readonly overload_pressure_psi?: number;
  readonly component_rating_psi?: number;
  readonly min_suction_150_psi?: number;
  readonly suction_pipe_in?: number;
  readonly driver_type?: FirePumpNfpa20DriverType;
  readonly driver_hp?: number;
  readonly pump_efficiency_rated?: number;
  readonly pump_efficiency_overload?: number;
  readonly service_factor?: number;
  readonly voltage_v?: number;
  readonly motor_efficiency?: number;
  readonly power_factor?: number;
  readonly lra_multiplier?: number;
  readonly elevation_ft?: number;
  readonly ambient_temp_f?: number;
  readonly fire_pump_start_offset_psi?: number;
}

export interface FirePumpNfpa20PipeTableRow {
  readonly ratedFlowGpm: FirePumpNfpa20RatedFlowGpm;
  readonly suctionIn: number;
  readonly dischargeIn: number;
  readonly reliefValveIn: number;
  readonly reliefDischargeIn: number;
  readonly meterDeviceIn: number;
  readonly hoseValveCount: number;
  readonly hoseValveSizeIn: number;
  readonly testHeaderSupplyIn: number;
}

export interface FirePumpNfpa20CurveCoefficients {
  readonly a: number;
  readonly b: number;
  readonly c: number;
}

export interface FirePumpNfpa20Result {
  readonly mark: string | null;
  readonly status: FirePumpNfpa20Status;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  readonly demandFlowGpm: number;
  readonly demandPressurePsi: number;
  readonly suctionSource: FirePumpNfpa20SuctionSource;
  readonly suctionStaticPsi: number;
  readonly suctionResidualPsi: number;
  readonly suctionPressure150Psi: number;
  readonly minSuction150Psi: number;
  readonly suctionPositiveOk: boolean;
  readonly netBoostRequiredPsi: number;
  readonly ratedFlowGpm: FirePumpNfpa20RatedFlowGpm;
  readonly ratedFlowAutoSelected: boolean;
  readonly operatingPct: number;
  readonly maxOperatingPct: number;
  readonly operatingPointOk: boolean;
  readonly operatingWithinTarget: boolean;
  readonly ratedPressurePsi: number;
  readonly ratedPressureAutoSelected: boolean;
  readonly churnPressurePsi: number;
  readonly churnRatio: number;
  readonly churnRatioOk: boolean;
  readonly overloadFlowGpm: number;
  readonly overloadPressurePsi: number;
  readonly overloadRatio: number;
  readonly overloadRatioOk: boolean;
  readonly curve: FirePumpNfpa20CurveCoefficients;
  readonly pumpBoostAtDemandPsi: number;
  readonly dischargePressureAtDemandPsi: number;
  readonly demandPressureMarginPsi: number;
  readonly demandPressureOk: boolean;
  readonly maxSystemPressurePsi: number;
  readonly componentRatingPsi: number;
  readonly churnOverpressureOk: boolean;
  readonly pressureReliefOrHighRatingRequired: boolean;
  readonly driverType: FirePumpNfpa20DriverType;
  readonly pumpEfficiencyRated: number;
  readonly pumpEfficiencyOverload: number;
  readonly bhpAt100: number;
  readonly bhpAt150: number;
  readonly bhpPeak: number;
  readonly peakBhpPoint: "100%" | "150%";
  readonly requiredDriverHp: number;
  readonly selectedDriverHp: number;
  readonly driverHpAutoSelected: boolean;
  readonly driverCapacityOk: boolean;
  readonly serviceFactor: number | null;
  readonly voltageV: number | null;
  readonly motorEfficiency: number | null;
  readonly powerFactor: number | null;
  readonly lraMultiplier: number | null;
  readonly fullLoadAmps: number | null;
  readonly lockedRotorAmps: number | null;
  readonly minFeederAmpacityA: number | null;
  readonly elevationFt: number | null;
  readonly ambientTempF: number | null;
  readonly elevationDeratePct: number | null;
  readonly temperatureDeratePct: number | null;
  readonly totalDeratePct: number | null;
  readonly dieselDerateFactor: number | null;
  readonly fuelUsableGal: number | null;
  readonly fuelExpansionGal: number | null;
  readonly fuelSumpGal: number | null;
  readonly minFuelTankGal: number | null;
  readonly tableRow: FirePumpNfpa20PipeTableRow;
  readonly selectedSuctionPipeIn: number;
  readonly suctionPipeIdIn: number;
  readonly suctionVelocity150Fps: number;
  readonly suctionSizeOk: boolean;
  readonly suctionVelocityOk: boolean;
  readonly jockeyFlowGpm: number;
  readonly jockeyHeadPsi: number;
  readonly jockeyStopPsi: number;
  readonly jockeyStartPsi: number;
  readonly firePumpStartPsi: number;
  readonly firePumpStartOffsetPsi: number;
  readonly firePumpStartMarginPsi: number;
}

export interface FirePumpNfpa20CheckResult {
  readonly calc: "plumbing.fire_pump_nfpa20";
  readonly status: FirePumpNfpa20Status;
  readonly detail: FirePumpNfpa20Result;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface FirePumpNfpa20BlockResult {
  readonly template: "plumbing.fire_pump_nfpa20";
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<FirePumpNfpa20Spec>({
  mark: true,
  demand_flow_gpm: true,
  demand_pressure_psi: true,
  suction_static_psi: true,
  suction_residual_psi: true,
  flow_test: true,
  rated_flow_gpm: true,
  rated_pressure_psi: true,
  max_operating_pct: true,
  churn_factor: true,
  overload_factor: true,
  churn_pressure_psi: true,
  overload_pressure_psi: true,
  component_rating_psi: true,
  min_suction_150_psi: true,
  suction_pipe_in: true,
  driver_type: true,
  driver_hp: true,
  pump_efficiency_rated: true,
  pump_efficiency_overload: true,
  service_factor: true,
  voltage_v: true,
  motor_efficiency: true,
  power_factor: true,
  lra_multiplier: true,
  elevation_ft: true,
  ambient_temp_f: true,
  fire_pump_start_offset_psi: true,
});

const FLOW_TEST_ALLOWED_OPTIONS = knownOptionKeys<FirePumpNfpa20FlowTestSpec>({
  static_psi: true,
  residual_psi: true,
  test_flow_gpm: true,
});

const FLAT_NUMERIC_FIELDS = [
  "demand_flow_gpm",
  "demand_pressure_psi",
  "suction_static_psi",
  "suction_residual_psi",
  "rated_flow_gpm",
  "rated_pressure_psi",
  "max_operating_pct",
  "churn_factor",
  "overload_factor",
  "churn_pressure_psi",
  "overload_pressure_psi",
  "component_rating_psi",
  "min_suction_150_psi",
  "suction_pipe_in",
  "driver_hp",
  "pump_efficiency_rated",
  "pump_efficiency_overload",
  "service_factor",
  "voltage_v",
  "motor_efficiency",
  "power_factor",
  "lra_multiplier",
  "elevation_ft",
  "ambient_temp_f",
  "fire_pump_start_offset_psi",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertFirePumpSpec(spec: FirePumpNfpa20Spec, label: string): void {
  if (!isRecord(spec)) throw new ScriptRunError(`${label} requires a specification object.`);
  assertKnownOptions(spec, ALLOWED_OPTIONS, label);
  if (spec.flow_test !== undefined) {
    if (!isRecord(spec.flow_test)) throw new ScriptRunError(`${label} flow_test must be an object.`);
    assertKnownOptions(spec.flow_test, FLOW_TEST_ALLOWED_OPTIONS, `${label} flow_test`);
  }
}

/**
 * Size and verify a stationary fire pump per NFPA 20-2022 (`plumbing.fire_pump_nfpa20`):
 * standard Table 4.28(a) rating selection, hydrant Q^1.85 suction interpolation, 3-point curve
 * & churn overpressure check (§4.7.6 / §6.2), electric motor (FLA/LRA) or diesel engine
 * (altitude/ambient derating + fuel tank), Table 4.28(a) pipe minimums with 15 ft/s suction
 * velocity check, and jockey pump / controller pressure setpoints. Read-only.
 */
function firePumpNfpa20(ctx: ScriptContext, spec: FirePumpNfpa20Spec): FirePumpNfpa20CheckResult {
  assertFirePumpSpec(spec, "plumbing.firePumpNfpa20");
  const calculation = ctx.calc({ calc: FIRE_PUMP_NFPA20_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`plumbing.fire_pump_nfpa20 did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as FirePumpNfpa20Result;
  return { calc: FIRE_PUMP_NFPA20_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `plumbing.fire_pump_nfpa20` calculation sheet block spec (`{ template, options }`)
 * to pass directly into `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function firePumpNfpa20Block(spec: FirePumpNfpa20Spec): FirePumpNfpa20BlockResult {
  assertFirePumpSpec(spec, "plumbing.firePumpNfpa20Block");
  const hasDirect = spec.suction_static_psi !== undefined || spec.suction_residual_psi !== undefined;
  const hasFlowTest = spec.flow_test !== undefined;
  if (hasDirect && hasFlowTest) {
    throw new ScriptRunError("plumbing.firePumpNfpa20Block: provide either flow_test or suction_static_psi/suction_residual_psi, not both.");
  }
  if (!hasDirect && !hasFlowTest) {
    throw new ScriptRunError("plumbing.firePumpNfpa20Block: provide suction_static_psi and suction_residual_psi, or flow_test.");
  }
  const options: Record<string, string | number> = {};
  if (spec.mark !== undefined) options.mark = spec.mark;
  if (spec.driver_type !== undefined) options.driver_type = spec.driver_type;
  for (const key of FLAT_NUMERIC_FIELDS) {
    const v = spec[key];
    if (v !== undefined) {
      if (typeof v !== "number" || !Number.isFinite(v)) {
        throw new ScriptRunError(`plumbing.firePumpNfpa20Block: ${key} must be a finite number.`);
      }
      options[key] = v;
    }
  }
  if (spec.flow_test !== undefined) {
    options.flow_test_static_psi = spec.flow_test.static_psi;
    options.flow_test_residual_psi = spec.flow_test.residual_psi;
    options.flow_test_gpm = spec.flow_test.test_flow_gpm;
  }
  return { template: FIRE_PUMP_NFPA20_CALC_ID, options };
}

export const firePump = Object.freeze({ firePumpNfpa20, firePumpNfpa20Block });
