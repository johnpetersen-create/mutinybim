// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `electrical.nacVoltageDrop` and `electrical.nacVoltageDropBlock`:
 * NFPA 72-2022 Fire Alarm Notification Appliance Circuit (NAC) voltage drop,
 * end-of-line minimum operating voltage, AHJ spare current margin, and
 * §10.6.7.2 secondary standby/alarm battery sizing (`electrical.nac_voltage_drop`)
 * plus its live calc sheet block.
 *
 * Pack-decoupled: imports nothing from `@permitzip/bim-pack-electrical`.
 */

export type NacWireAwg = "18" | "16" | "14" | "12" | "10";
export type NacCircuitClass = "class_b" | "class_a";
export type NacCalculationMethod = "point_to_point" | "lumped_end_of_line";
export type NacFeedDirection = "outgoing_feed" | "return_feed";
export type NacComplianceStatus = "PASS" | "FAIL";

export interface NacSegmentSpec {
  readonly label: string;
  readonly distance_from_prev_ft: number;
  readonly appliance_count?: number;
  readonly current_per_appliance_a: number;
}

export interface NacVoltageDropSpec {
  readonly mark?: string;
  readonly circuit_class?: NacCircuitClass;
  readonly method?: NacCalculationMethod;
  readonly wire_awg?: NacWireAwg;
  readonly ambient_temp_c?: number;
  readonly panel_nominal_v?: number;
  readonly panel_battery_min_v?: number;
  readonly min_appliance_operating_v?: number;
  readonly max_vd_pct?: number;
  readonly panel_nac_rating_a?: number;
  readonly spare_current_margin_pct?: number;
  readonly segments?: readonly NacSegmentSpec[];
  readonly total_run_ft?: number;
  readonly total_alarm_current_a?: number;
  readonly return_leg_ft?: number;
  readonly standby_current_a?: number;
  readonly other_alarm_current_a?: number;
  readonly standby_hours?: number;
  readonly alarm_minutes?: number;
  readonly battery_safety_factor?: number;
  readonly provided_battery_ah?: number;
}

export interface NacSegmentOutput {
  readonly index: number;
  readonly label: string;
  readonly distanceFt: number;
  readonly cumulativeDistanceFt: number;
  readonly applianceCount: number;
  readonly currentPerApplianceA: number;
  readonly localCurrentA: number;
  readonly cumulativeCurrentA: number;
  readonly segmentVdV: number;
  readonly cumulativeVdV: number;
  readonly nodeVoltageV: number;
  readonly nodeVoltageOk: boolean;
}

export interface NacWireOptionOutput {
  readonly awg: NacWireAwg;
  readonly resistanceOhmPerKft: number;
  readonly worstCaseVdV: number;
  readonly voltageDropPct: number;
  readonly eolVoltageV: number;
  readonly passes: boolean;
}

export interface NacBatterySizingOutput {
  readonly standbyCurrentA: number;
  readonly nacAlarmCurrentA: number;
  readonly otherAlarmCurrentA: number;
  readonly totalSystemAlarmCurrentA: number;
  readonly standbyHours: number;
  readonly alarmMinutes: number;
  readonly batterySafetyFactor: number;
  readonly standbyAh: number;
  readonly alarmAh: number;
  readonly subtotalAh: number;
  readonly requiredBatteryAh: number;
  readonly selectedBatteryAh: number | null;
  readonly providedBatteryAh: number | null;
  readonly batteryCapacityOk: boolean;
}

export interface NacComplianceFlagsOutput {
  readonly eolVoltageOk: boolean;
  readonly voltageDropPctOk: boolean;
  readonly circuitCurrentOk: boolean;
  readonly spareMarginOk: boolean;
  readonly batteryCapacityOk: boolean;
  readonly overallPass: boolean;
}

export interface NacVoltageDropResult {
  readonly runKey: string;
  readonly calc: "electrical.nac_voltage_drop";
  readonly status: NacComplianceStatus;
  readonly mark: string | null;
  readonly circuitClass: NacCircuitClass;
  readonly method: NacCalculationMethod;
  readonly wireAwg: NacWireAwg;
  readonly ambientTempC: number;
  readonly resistanceOhmPerKft: number;
  readonly panelNominalV: number;
  readonly panelBatteryMinV: number;
  readonly minApplianceOperatingV: number;
  readonly maxAllowedVdV: number;
  readonly maxVdPct: number;
  readonly panelNacRatingA: number;
  readonly spareCurrentMarginPct: number;
  readonly usableCircuitLimitA: number;
  readonly totalAppliances: number | null;
  readonly totalAlarmCurrentA: number;
  readonly circuitUtilizationPct: number;
  readonly totalRunFt: number;
  readonly returnLegFt: number | null;
  readonly effectiveFaultLoopFt: number;
  readonly forwardVdV: number;
  readonly reverseVdV: number | null;
  readonly governingFeedDirection: NacFeedDirection;
  readonly worstCaseVdV: number;
  readonly voltageDropPct: number;
  readonly eolVoltageV: number;
  readonly voltageMarginV: number;
  readonly recommendedWireAwg: NacWireAwg | null;
  readonly wireOptions: readonly NacWireOptionOutput[];
  readonly segments: readonly NacSegmentOutput[];
  readonly reverseSegments: readonly NacSegmentOutput[];
  readonly battery: NacBatterySizingOutput;
  readonly compliance: NacComplianceFlagsOutput;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface NacVoltageDropBlockSpec {
  /** Target sheet id or number (e.g. "E-710"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** NFPA 72 NAC voltage drop and battery sizing inputs. */
  readonly inputs: NacVoltageDropSpec;
  /** Optional title heading above the live calc block. */
  readonly title?: string;
  /** Optional circuit mark appended to the block heading (e.g. "NAC-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface NacVoltageDropBlockResult {
  readonly itemId: string;
  readonly template: "electrical.nac_voltage_drop";
  readonly options: Readonly<Record<string, string>>;
  readonly result: NacVoltageDropResult;
}

const NAC_SPEC_OPTIONS = knownOptionKeys<NacVoltageDropSpec>({
  mark: true,
  circuit_class: true,
  method: true,
  wire_awg: true,
  ambient_temp_c: true,
  panel_nominal_v: true,
  panel_battery_min_v: true,
  min_appliance_operating_v: true,
  max_vd_pct: true,
  panel_nac_rating_a: true,
  spare_current_margin_pct: true,
  segments: true,
  total_run_ft: true,
  total_alarm_current_a: true,
  return_leg_ft: true,
  standby_current_a: true,
  other_alarm_current_a: true,
  standby_hours: true,
  alarm_minutes: true,
  battery_safety_factor: true,
  provided_battery_ah: true,
});

const NAC_SEGMENT_OPTIONS = knownOptionKeys<NacSegmentSpec>({
  label: true,
  distance_from_prev_ft: true,
  appliance_count: true,
  current_per_appliance_a: true,
});

const NAC_BLOCK_OPTIONS = knownOptionKeys<NacVoltageDropBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

function validateNacSpec(spec: NacVoltageDropSpec, helper: string): void {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}: pass an NFPA 72 NAC voltage drop input object.`);
  }
  assertKnownOptions(spec, NAC_SPEC_OPTIONS, helper);
  const segs: readonly unknown[] = Array.isArray(spec.segments) ? spec.segments : [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s !== null && typeof s === "object" && !Array.isArray(s)) {
      assertKnownOptions(s, NAC_SEGMENT_OPTIONS, `${helper} segments[${i}]`);
    }
  }
}

interface RawNacDetail {
  readonly mark: string | null;
  readonly circuitClass: NacCircuitClass;
  readonly method: NacCalculationMethod;
  readonly wireAwg: NacWireAwg;
  readonly ambientTempC: number;
  readonly resistanceOhmPerKft: number;
  readonly panelNominalV: number;
  readonly panelBatteryMinV: number;
  readonly minApplianceOperatingV: number;
  readonly maxAllowedVdV: number;
  readonly maxVdPct: number;
  readonly panelNacRatingA: number;
  readonly spareCurrentMarginPct: number;
  readonly usableCircuitLimitA: number;
  readonly totalAppliances: number | null;
  readonly totalAlarmCurrentA: number;
  readonly circuitUtilizationPct: number;
  readonly totalRunFt: number;
  readonly returnLegFt: number | null;
  readonly effectiveFaultLoopFt: number;
  readonly forwardVdV: number;
  readonly reverseVdV: number | null;
  readonly governingFeedDirection: NacFeedDirection;
  readonly worstCaseVdV: number;
  readonly voltageDropPct: number;
  readonly eolVoltageV: number;
  readonly voltageMarginV: number;
  readonly recommendedWireAwg: NacWireAwg | null;
  readonly wireOptions: readonly NacWireOptionOutput[];
  readonly segments: readonly NacSegmentOutput[];
  readonly reverseSegments: readonly NacSegmentOutput[];
  readonly battery: NacBatterySizingOutput;
  readonly compliance: NacComplianceFlagsOutput;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
  readonly status: NacComplianceStatus;
}

/**
 * Runs the registered NFPA 72-2022 Fire Alarm NAC voltage drop, current spare
 * margin, and secondary battery sizing calculation (`electrical.nac_voltage_drop`)
 * through `ctx.calc`. Returns structured `PASS`/`FAIL` engineering results and
 * refuses unknown options or invalid inputs fail-closed.
 */
export function nacVoltageDrop(ctx: ScriptContext, spec: NacVoltageDropSpec): NacVoltageDropResult {
  validateNacSpec(spec, "electrical.nacVoltageDrop");
  const outcome = ctx.calc({ calc: "electrical.nac_voltage_drop", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`electrical.nacVoltageDrop: ${outcome.reason}`);
  const detail = outcome.run.detail as RawNacDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("electrical.nacVoltageDrop: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    calc: "electrical.nac_voltage_drop",
    status: detail.status,
    mark: detail.mark,
    circuitClass: detail.circuitClass,
    method: detail.method,
    wireAwg: detail.wireAwg,
    ambientTempC: detail.ambientTempC,
    resistanceOhmPerKft: round(detail.resistanceOhmPerKft, 3),
    panelNominalV: detail.panelNominalV,
    panelBatteryMinV: detail.panelBatteryMinV,
    minApplianceOperatingV: detail.minApplianceOperatingV,
    maxAllowedVdV: round(detail.maxAllowedVdV, 3),
    maxVdPct: detail.maxVdPct,
    panelNacRatingA: detail.panelNacRatingA,
    spareCurrentMarginPct: detail.spareCurrentMarginPct,
    usableCircuitLimitA: round(detail.usableCircuitLimitA, 3),
    totalAppliances: detail.totalAppliances,
    totalAlarmCurrentA: round(detail.totalAlarmCurrentA, 3),
    circuitUtilizationPct: round(detail.circuitUtilizationPct, 2),
    totalRunFt: round(detail.totalRunFt, 2),
    returnLegFt: detail.returnLegFt === null ? null : round(detail.returnLegFt, 2),
    effectiveFaultLoopFt: round(detail.effectiveFaultLoopFt, 2),
    forwardVdV: round(detail.forwardVdV, 3),
    reverseVdV: detail.reverseVdV === null ? null : round(detail.reverseVdV, 3),
    governingFeedDirection: detail.governingFeedDirection,
    worstCaseVdV: round(detail.worstCaseVdV, 3),
    voltageDropPct: round(detail.voltageDropPct, 2),
    eolVoltageV: round(detail.eolVoltageV, 3),
    voltageMarginV: round(detail.voltageMarginV, 3),
    recommendedWireAwg: detail.recommendedWireAwg,
    wireOptions: detail.wireOptions,
    segments: detail.segments,
    reverseSegments: detail.reverseSegments,
    battery: detail.battery,
    compliance: detail.compliance,
    failedChecks: detail.failedChecks,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs `electrical.nac_voltage_drop`, encodes chunked calc-block
 * options (`nac0`, `nac1`, ...), and places the live `electrical.nac_voltage_drop`
 * calculation sheet block on `spec.sheet` at `spec.at`.
 */
export function nacVoltageDropBlock(ctx: ScriptContext, spec: NacVoltageDropBlockSpec): NacVoltageDropBlockResult {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("electrical.nacVoltageDropBlock: pass { sheet, at, inputs, title?, mark?, id?, textSize? }.");
  }
  assertKnownOptions(spec, NAC_BLOCK_OPTIONS, "electrical.nacVoltageDropBlock");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("electrical.nacVoltageDropBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("electrical.nacVoltageDropBlock: at must be a sheet coordinate { x, y }.");
  }
  validateNacSpec(spec.inputs, "electrical.nacVoltageDropBlock inputs");

  const result = nacVoltageDrop(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("nac", JSON.stringify(spec.inputs));
  const mark = spec.mark?.trim() || spec.inputs.mark?.trim();
  if (mark) {
    options.mark = mark;
  }
  const title =
    spec.title ??
    `NFPA 72 FIRE ALARM NAC VOLTAGE DROP${mark ? ` - ${mark}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "electrical.nac_voltage_drop", spec.at, {
    title,
    caption: "NFPA 72 fire alarm NAC voltage drop",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "electrical.nac_voltage_drop",
    options,
    result,
  };
}
