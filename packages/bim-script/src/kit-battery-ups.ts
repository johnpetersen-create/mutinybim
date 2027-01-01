// SPDX-License-Identifier: Apache-2.0
import {
  BATTERY_UPS_IEEE485_CALC_ID,
  BATTERY_UPS_IEEE485_SHEET_ID,
  batteryUpsIeee485SheetOptions,
  type BatteryChemistry,
  type BatteryDutySectionResult,
  type BatterySystemMode,
  type BatteryUpsIeee485Result,
  type BatteryUpsStatus,
} from "@permitzip/bim-pack-electrical";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  BatteryChemistry,
  BatteryDutySectionResult,
  BatterySystemMode,
  BatteryUpsIeee485Result,
  BatteryUpsStatus,
};

export interface BatteryDutyPeriodSpec {
  readonly duration_min: number;
  readonly load_a: number;
}

export interface BatteryUpsIeee485Spec {
  readonly mark?: string;
  readonly mode: BatterySystemMode;
  readonly chemistry: BatteryChemistry;
  readonly nominal_v?: number;
  readonly dc_bus_v?: number;
  readonly ups_load_kw?: number;
  readonly ups_load_pf?: number;
  readonly inverter_efficiency?: number;
  readonly load_a?: number;
  readonly load_kw?: number;
  readonly runtime_min?: number;
  readonly periods?: readonly BatteryDutyPeriodSpec[];
  readonly min_system_v?: number;
  readonly max_system_v?: number;
  readonly eod_v_per_cell?: number;
  readonly float_v_per_cell?: number;
  readonly ambient_temp_f?: number;
  readonly design_margin?: number;
  readonly aging_factor?: number;
  readonly recharge_hours?: number;
  readonly recharge_efficiency_factor?: number;
  readonly continuous_dc_load_a?: number;
  readonly parallel_strings?: number;
  readonly provided_ah_per_string?: number;
}

export interface BatteryUpsIeee485CheckResult {
  readonly calc: "electrical.battery_ups_ieee485";
  readonly status: BatteryUpsStatus;
  readonly detail: BatteryUpsIeee485Result;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface BatteryUpsIeee485BlockResult {
  readonly template: "electrical.battery_ups_ieee485";
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<BatteryUpsIeee485Spec>({
  mark: true,
  mode: true,
  chemistry: true,
  nominal_v: true,
  dc_bus_v: true,
  ups_load_kw: true,
  ups_load_pf: true,
  inverter_efficiency: true,
  load_a: true,
  load_kw: true,
  runtime_min: true,
  periods: true,
  min_system_v: true,
  max_system_v: true,
  eod_v_per_cell: true,
  float_v_per_cell: true,
  ambient_temp_f: true,
  design_margin: true,
  aging_factor: true,
  recharge_hours: true,
  recharge_efficiency_factor: true,
  continuous_dc_load_a: true,
  parallel_strings: true,
  provided_ah_per_string: true,
});

const PERIOD_ALLOWED_OPTIONS = knownOptionKeys<BatteryDutyPeriodSpec>({
  duration_min: true,
  load_a: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertPeriodOptions(spec: BatteryUpsIeee485Spec, label: string): void {
  if (!Array.isArray(spec.periods)) return;
  for (let idx = 0; idx < spec.periods.length; idx++) {
    const period: unknown = spec.periods[idx];
    if (isRecord(period)) {
      assertKnownOptions(period, PERIOD_ALLOWED_OPTIONS, `${label} periods[${idx}]`);
    }
  }
}

/**
 * Size or verify a stationary DC battery bank (IEEE Std 485-2020 VLA/VRLA,
 * IEEE Std 1115 Ni-Cd) or commercial AC UPS battery bank (including LiFePO4):
 * DC voltage-window cell bounds, Peukert C8 rate-adjusted multi-section duty
 * cycle, temperature/margin/aging derating, IEEE 946 charger sizing with
 * recharge heat rejection, and NEC 480 / IEEE 1635 ventilation advisory. Read-only.
 */
function batteryUpsIeee485(ctx: ScriptContext, spec: BatteryUpsIeee485Spec): BatteryUpsIeee485CheckResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "electrical.batteryUpsIeee485");
  if (!isRecord(spec)) throw new ScriptRunError("electrical.batteryUpsIeee485 requires a specification object.");
  assertPeriodOptions(spec, "electrical.batteryUpsIeee485");
  const calculation = ctx.calc({ calc: BATTERY_UPS_IEEE485_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`electrical.battery_ups_ieee485 did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as BatteryUpsIeee485Result;
  return { calc: BATTERY_UPS_IEEE485_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `electrical.battery_ups_ieee485` calculation sheet block spec
 * (`{ template, options }`) to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function batteryUpsIeee485Block(spec: BatteryUpsIeee485Spec): BatteryUpsIeee485BlockResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "electrical.batteryUpsIeee485Block");
  if (!isRecord(spec)) throw new ScriptRunError("electrical.batteryUpsIeee485Block requires a specification object.");
  assertPeriodOptions(spec, "electrical.batteryUpsIeee485Block");
  const { periods, ...rest } = spec;
  const built = batteryUpsIeee485SheetOptions({
    ...rest,
    ...(periods !== undefined ? { periods: periods.map((p) => ({ ...p })) } : {}),
  });
  if ("refused" in built) throw new ScriptRunError(`electrical.batteryUpsIeee485Block: ${built.refused}`);
  return { template: BATTERY_UPS_IEEE485_SHEET_ID, options: built.options };
}

export const batteryUpsIeee485Kit = Object.freeze({ batteryUpsIeee485, batteryUpsIeee485Block });
