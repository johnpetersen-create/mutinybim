// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.sumpEjectorPump` and `plumbing.sumpEjectorPumpBlock`:
 * IPC 2021 §712, ASPE Vol. 2, Hydraulic Institute, and ASME A17.1 commercial
 * sump and sewage ejector pit sizing, duplex pump GPM/TDH, detention storage,
 * and motor starts/hour cycle-time calculator (`plumbing.sump_ejector_pump`)
 * and its live calc sheet block. Imports no plumbing add-on.
 */

export type SumpServiceType = "sewage_ejector" | "clear_water_sump";
export type SumpPumpArrangement = "simplex" | "duplex";
export type SumpDischargePipeIn = 1.5 | 2 | 2.5 | 3 | 4 | 6;
export type SumpDischargeMaterial = "sch40_pvc" | "cast_iron" | "sch40_steel" | "copper_l";

export interface SumpEjectorPumpSpec {
  readonly service_type: SumpServiceType;
  readonly inflow_gpm?: number;
  readonly drainage_fixture_units_dfu?: number;
  readonly subsoil_area_sf?: number;
  readonly subsoil_rate_gpm_per_1000sf?: number;
  readonly elevator_pit_count?: number;
  readonly average_inflow_gpm?: number;
  readonly pump_arrangement?: SumpPumpArrangement;
  readonly pump_design_gpm?: number;
  readonly serves_water_closet?: boolean;
  readonly is_grinder_pump?: boolean;
  readonly discharge_pipe_in: SumpDischargePipeIn;
  readonly discharge_material?: SumpDischargeMaterial;
  readonly static_lift_ft: number;
  readonly discharge_length_ft: number;
  readonly minor_loss_k_total?: number;
  readonly pit_diameter_in?: number;
  readonly inlet_invert_below_rim_ft: number;
  readonly drawdown_depth_ft?: number;
  readonly bottom_dead_depth_ft?: number;
  readonly alarm_clearance_ft?: number;
  readonly max_starts_per_hour?: number;
  readonly pump_efficiency?: number;
  readonly motor_efficiency?: number;
  readonly has_check_valve?: boolean;
  readonly has_isolation_valve?: boolean;
  readonly has_gas_tight_cover?: boolean;
  readonly has_dedicated_vent?: boolean;
  readonly has_high_water_alarm?: boolean;
}

export interface SumpComplianceCheckOutput {
  readonly code: string;
  readonly label: string;
  readonly citation: string;
  readonly required: string;
  readonly actual: string;
  readonly status: "PASS" | "FAIL" | "WARN";
  readonly message: string;
}

export interface SumpEjectorPumpResult {
  readonly runKey: string;
  readonly status: "PASS" | "FAIL";
  readonly serviceType: SumpServiceType;
  readonly pumpArrangement: SumpPumpArrangement;
  readonly peakInflowGpm: number;
  readonly averageInflowGpm: number;
  readonly pumpDesignGpm: number;
  readonly dischargeVelocityFps: number;
  readonly frictionLossFt: number;
  readonly minorLossFt: number;
  readonly tdhFt: number;
  readonly hydraulicBhp: number;
  readonly motorHp: number;
  readonly electricalKw: number;
  readonly pitDiameterIn: number;
  readonly pitAreaSqft: number;
  readonly workingVolumeGal: number;
  readonly minWorkingVolumeGal: number;
  readonly minWorkingVolumeSimplexGal: number;
  readonly minWorkingVolumeDuplexGal: number;
  readonly totalPitDepthFt: number;
  readonly minCycleTimeSimplexMin: number;
  readonly minCycleTimeDuplexMin: number;
  readonly worstCaseStartsSimplexPerHr: number;
  readonly worstCaseStartsDuplexPerHr: number;
  readonly worstCaseStartsPerHr: number;
  readonly minRunTimeMin: number;
  readonly detentionMin: number;
  readonly checks: readonly SumpComplianceCheckOutput[];
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface SumpEjectorPumpBlockSpec {
  /** Target sheet id or number (e.g. "P-510"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** IPC 2021 §712 sump / sewage ejector sizing inputs. */
  readonly inputs: SumpEjectorPumpSpec;
  /** Optional title heading above the live calc block. */
  readonly title?: string;
  /** Optional pump or pit mark appended to the block heading (e.g. "SE-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface SumpEjectorPumpBlockResult {
  readonly itemId: string;
  readonly template: "plumbing.sump_ejector_pump";
  readonly options: Readonly<Record<string, string>>;
  readonly result: SumpEjectorPumpResult;
}

const SUMP_EJECTOR_OPTIONS = knownOptionKeys<SumpEjectorPumpSpec>({
  service_type: true,
  inflow_gpm: true,
  drainage_fixture_units_dfu: true,
  subsoil_area_sf: true,
  subsoil_rate_gpm_per_1000sf: true,
  elevator_pit_count: true,
  average_inflow_gpm: true,
  pump_arrangement: true,
  pump_design_gpm: true,
  serves_water_closet: true,
  is_grinder_pump: true,
  discharge_pipe_in: true,
  discharge_material: true,
  static_lift_ft: true,
  discharge_length_ft: true,
  minor_loss_k_total: true,
  pit_diameter_in: true,
  inlet_invert_below_rim_ft: true,
  drawdown_depth_ft: true,
  bottom_dead_depth_ft: true,
  alarm_clearance_ft: true,
  max_starts_per_hour: true,
  pump_efficiency: true,
  motor_efficiency: true,
  has_check_valve: true,
  has_isolation_valve: true,
  has_gas_tight_cover: true,
  has_dedicated_vent: true,
  has_high_water_alarm: true,
});

const SUMP_BLOCK_OPTIONS = knownOptionKeys<SumpEjectorPumpBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

interface RawSumpEjectorDetail {
  readonly serviceType: SumpServiceType;
  readonly pumpArrangement: SumpPumpArrangement;
  readonly status: "PASS" | "FAIL";
  readonly inflow: { readonly peakInflowGpm: number; readonly averageInflowGpm: number };
  readonly hydraulics: {
    readonly pumpDesignGpm: number;
    readonly dischargeVelocityFps: number;
    readonly frictionLossFt: number;
    readonly minorLossFt: number;
    readonly tdhFt: number;
  };
  readonly power: { readonly hydraulicBhp: number; readonly motorHp: number; readonly electricalKw: number };
  readonly basin: {
    readonly pitDiameterIn: number;
    readonly pitAreaSqft: number;
    readonly workingVolumeGal: number;
    readonly minWorkingVolumeGal: number;
    readonly minWorkingVolumeSimplexGal: number;
    readonly minWorkingVolumeDuplexGal: number;
    readonly totalPitDepthFt: number;
    readonly minCycleTimeSimplexMin: number;
    readonly minCycleTimeDuplexMin: number;
    readonly worstCaseStartsSimplexPerHr: number;
    readonly worstCaseStartsDuplexPerHr: number;
    readonly worstCaseStartsPerHr: number;
    readonly minRunTimeMin: number;
    readonly detentionMin: number;
  };
  readonly checks: readonly SumpComplianceCheckOutput[];
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

/**
 * Runs the registered IPC 2021 §712 & ASPE Vol. 2 commercial sump and sewage
 * ejector pit sizing, duplex pump TDH, detention storage, and cycle-time
 * calculation (`plumbing.sump_ejector_pump`) through `ctx.calc`.
 */
export function sumpEjectorPump(ctx: ScriptContext, spec: SumpEjectorPumpSpec): SumpEjectorPumpResult {
  assertKnownOptions(spec, SUMP_EJECTOR_OPTIONS, "plumbing.sumpEjectorPump");
  const outcome = ctx.calc({ calc: "plumbing.sump_ejector_pump", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`plumbing.sumpEjectorPump: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`plumbing.sumpEjectorPump: ${errIssue.message}`);
  const detail = outcome.run.detail as RawSumpEjectorDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("plumbing.sumpEjectorPump: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    status: detail.status,
    serviceType: detail.serviceType,
    pumpArrangement: detail.pumpArrangement,
    peakInflowGpm: round(detail.inflow.peakInflowGpm, 3),
    averageInflowGpm: round(detail.inflow.averageInflowGpm, 3),
    pumpDesignGpm: round(detail.hydraulics.pumpDesignGpm, 3),
    dischargeVelocityFps: round(detail.hydraulics.dischargeVelocityFps, 3),
    frictionLossFt: round(detail.hydraulics.frictionLossFt, 3),
    minorLossFt: round(detail.hydraulics.minorLossFt, 3),
    tdhFt: round(detail.hydraulics.tdhFt, 3),
    hydraulicBhp: round(detail.power.hydraulicBhp, 3),
    motorHp: detail.power.motorHp,
    electricalKw: round(detail.power.electricalKw, 3),
    pitDiameterIn: detail.basin.pitDiameterIn,
    pitAreaSqft: round(detail.basin.pitAreaSqft, 3),
    workingVolumeGal: round(detail.basin.workingVolumeGal, 3),
    minWorkingVolumeGal: round(detail.basin.minWorkingVolumeGal, 3),
    minWorkingVolumeSimplexGal: round(detail.basin.minWorkingVolumeSimplexGal, 3),
    minWorkingVolumeDuplexGal: round(detail.basin.minWorkingVolumeDuplexGal, 3),
    totalPitDepthFt: round(detail.basin.totalPitDepthFt, 3),
    minCycleTimeSimplexMin: round(detail.basin.minCycleTimeSimplexMin, 3),
    minCycleTimeDuplexMin: round(detail.basin.minCycleTimeDuplexMin, 3),
    worstCaseStartsSimplexPerHr: round(detail.basin.worstCaseStartsSimplexPerHr, 3),
    worstCaseStartsDuplexPerHr: round(detail.basin.worstCaseStartsDuplexPerHr, 3),
    worstCaseStartsPerHr: round(detail.basin.worstCaseStartsPerHr, 3),
    minRunTimeMin: round(detail.basin.minRunTimeMin, 3),
    detentionMin: round(detail.basin.detentionMin, 3),
    checks: detail.checks,
    failures: detail.failures,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs the IPC 2021 §712 sump / sewage ejector calculation,
 * encodes chunked calc-block options (`se0`, `se1`, ...), and places the live
 * `plumbing.sump_ejector_pump` calc sheet block on `spec.sheet` at `spec.at`.
 */
export function sumpEjectorPumpBlock(ctx: ScriptContext, spec: SumpEjectorPumpBlockSpec): SumpEjectorPumpBlockResult {
  assertKnownOptions(spec, SUMP_BLOCK_OPTIONS, "plumbing.sumpEjectorPumpBlock");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("plumbing.sumpEjectorPumpBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("plumbing.sumpEjectorPumpBlock: at must be a sheet coordinate { x, y }.");
  }
  assertKnownOptions(spec.inputs, SUMP_EJECTOR_OPTIONS, "plumbing.sumpEjectorPumpBlock inputs");

  const result = sumpEjectorPump(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("se", JSON.stringify(spec.inputs));
  if (spec.mark !== undefined && spec.mark.trim().length > 0) {
    options.mark = spec.mark.trim();
  }
  const title =
    spec.title ??
    `IPC §712 SUMP & SEWAGE EJECTOR SIZING${spec.mark && spec.mark.trim() ? ` - ${spec.mark.trim()}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "plumbing.sump_ejector_pump", spec.at, {
    title,
    caption: "IPC §712 sump & sewage ejector sizing",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "plumbing.sump_ejector_pump",
    options,
    result,
  };
}
