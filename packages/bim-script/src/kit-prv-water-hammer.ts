// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.prvWaterHammer` and `plumbing.prvWaterHammerBlock`:
 * ASPE Vol. 2 / IPC 2021 §604.8, §604.9, §607.3 & PDI-WH 201 domestic water
 * Pressure Reducing Valve (PRV) sizing, cavitation & two-stage check,
 * Joukowsky water hammer surge, and water hammer arrester selection.
 *
 * Pack-decoupled: never imports `@permitzip/bim-pack-plumbing`. Invokes the
 * registered `plumbing.prv_water_hammer` calc via `ctx.calc` and emits flat
 * options for `documents.placeCalcBlock`.
 */

export const PRV_WATER_HAMMER_CALC_ID = "plumbing.prv_water_hammer" as const;

export type PrvWaterHammerPipeMaterial = "copper_l" | "copper_k" | "sch40_steel" | "pex" | "cpvc";

const ALLOWED_MATERIALS: ReadonlySet<string> = new Set([
  "copper_l",
  "copper_k",
  "sch40_steel",
  "pex",
  "cpvc",
]);

const ALLOWED_NOMINAL_IN: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];

/** Inputs for `plumbing.prvWaterHammer` (ASPE / IPC §604.8, §604.9, §607.3 & PDI-WH 201). */
export interface PrvWaterHammerSpec {
  /** Optional PRV station or branch label for reporting. */
  readonly stationLabel?: string;
  /** Optional project design basis note. */
  readonly basis?: string;
  /** Street/main static pressure at PRV inlet: pressure `Measure` or finite number in psig. */
  readonly inletStatic: Measure | number;
  /** Street/main residual pressure at peak flow: pressure `Measure` or finite number in psig (must be <= `inletStatic`). */
  readonly inletResidual: Measure | number;
  /** Regulated downstream setpoint: pressure `Measure` or finite number in psig (defaults to 60 psig when static > 80 psig). */
  readonly outletSetpoint?: Measure | number;
  /** Peak simultaneous water demand: liquid-flow `Measure` or finite number in gpm. */
  readonly peakFlow: Measure | number;
  /** Minimum/low-demand flow rate for PRV turndown check: liquid-flow `Measure` or finite number in gpm (default 10% of `peakFlow`). */
  readonly lowFlow?: Measure | number;
  /** Water temperature: temperature `Measure` or finite number in °F (default 60 °F). */
  readonly waterTemp?: Measure | number;
  /** Branch pipe material for inside diameter and Korteweg acoustic wave speed. */
  readonly pipeMaterial: PrvWaterHammerPipeMaterial;
  /** Nominal branch diameter: length `Measure` or finite number in inches (0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, or 6). */
  readonly branchDiameter: Measure | number;
  /** Water Supply Fixture Units (WSFU) served by quick-closing valves for PDI-WH 201 sizing. */
  readonly fixtureUnitsWsfu?: number;
  /** Optional count of quick-closing fixtures/valves used to infer WSFU if `fixtureUnitsWsfu` is omitted. */
  readonly quickClosingFixtureCount?: number;
  /** Developed length from main/riser to quick-closing valve: length `Measure` or finite number in ft (default 20 ft). */
  readonly branchLength?: Measure | number;
  /** Valve closure time in seconds (omit for rapid/instantaneous closure). */
  readonly closureTimeS?: number;
  /** Allowable peak transient pressure: pressure `Measure` or finite number in psig (default 150 psig). */
  readonly maxTransient?: Measure | number;
  /** Set `true` when two-stage series pressure reduction is provided. */
  readonly twoStageProvided?: boolean;
  /** Set `true` when sized PDI-WH 201 water hammer arrester(s) are installed on the branch. */
  readonly arresterProvided?: boolean;
  /** Installed distance from quick-closing valves to arrester: length `Measure` or finite number in ft (PDI-WH 201 limit <= 20 ft). */
  readonly arresterDistance?: Measure | number;
}

/** Inputs for `plumbing.prvWaterHammerBlock`: same as `PrvWaterHammerSpec` plus optional sheet title `mark`. */
export interface PrvWaterHammerBlockSpec extends PrvWaterHammerSpec {
  /** Optional short station mark appended to the calc sheet block title (e.g. `"PRV-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface PrvWaterHammerBlock {
  readonly template: "plumbing.prv_water_hammer";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_OPTIONS = knownOptionKeys<PrvWaterHammerSpec>({
  stationLabel: true,
  basis: true,
  inletStatic: true,
  inletResidual: true,
  outletSetpoint: true,
  peakFlow: true,
  lowFlow: true,
  waterTemp: true,
  pipeMaterial: true,
  branchDiameter: true,
  fixtureUnitsWsfu: true,
  quickClosingFixtureCount: true,
  branchLength: true,
  closureTimeS: true,
  maxTransient: true,
  twoStageProvided: true,
  arresterProvided: true,
  arresterDistance: true,
});

const BLOCK_OPTIONS = knownOptionKeys<PrvWaterHammerBlockSpec>({
  stationLabel: true,
  basis: true,
  inletStatic: true,
  inletResidual: true,
  outletSetpoint: true,
  peakFlow: true,
  lowFlow: true,
  waterTemp: true,
  pipeMaterial: true,
  branchDiameter: true,
  fixtureUnitsWsfu: true,
  quickClosingFixtureCount: true,
  branchLength: true,
  closureTimeS: true,
  maxTransient: true,
  twoStageProvided: true,
  arresterProvided: true,
  arresterDistance: true,
  mark: true,
});

function toPsi(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in psi.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "pressure") {
    throw new ScriptRunError(`${helper}: ${what} must be a pressure measure (e.g. units.of("pressure", 110, "psi")) or a number in psi.`);
  }
  return Math.round(measureIn(value, "psi") * 1e6) / 1e6;
}

function toGpm(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in gpm.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "flow_liquid") {
    throw new ScriptRunError(`${helper}: ${what} must be a liquid-flow measure (e.g. units.of("flow_liquid", 45, "gpm")) or a number in gpm.`);
  }
  return Math.round(measureIn(value, "gpm") * 1e6) / 1e6;
}

function toTempF(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in °F.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "temperature") {
    throw new ScriptRunError(`${helper}: ${what} must be a temperature measure (e.g. units.of("temperature", 60, "degF")) or a number in °F.`);
  }
  return Math.round(measureIn(value, "degF") * 1e6) / 1e6;
}

function toInches(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in inches.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.in(2)) or a number in inches.`);
  }
  return Math.round(measureIn(value, "in") * 1e6) / 1e6;
}

function toFeet(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.ft(20)) or a number in ft.`);
  }
  return Math.round(measureIn(value, "ft") * 1e6) / 1e6;
}

interface WireInputs {
  readonly station_label?: string;
  readonly basis?: string;
  readonly inlet_static_psi: number;
  readonly inlet_residual_psi: number;
  readonly outlet_setpoint_psi?: number;
  readonly peak_flow_gpm: number;
  readonly low_flow_gpm?: number;
  readonly water_temp_f?: number;
  readonly pipe_material: PrvWaterHammerPipeMaterial;
  readonly branch_diameter_in: number;
  readonly fixture_units_wsfu?: number;
  readonly quick_closing_fixture_count?: number;
  readonly branch_length_ft?: number;
  readonly closure_time_s?: number;
  readonly max_transient_psi?: number;
  readonly two_stage_provided?: boolean;
  readonly arrester_provided?: boolean;
  readonly arrester_distance_ft?: number;
}

function normalizeWireInputs(spec: PrvWaterHammerSpec, helper: string): WireInputs {
  return {
    ...(spec.stationLabel !== undefined ? { station_label: spec.stationLabel } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    inlet_static_psi: toPsi(spec.inletStatic, "inletStatic", helper),
    inlet_residual_psi: toPsi(spec.inletResidual, "inletResidual", helper),
    ...(spec.outletSetpoint !== undefined ? { outlet_setpoint_psi: toPsi(spec.outletSetpoint, "outletSetpoint", helper) } : {}),
    peak_flow_gpm: toGpm(spec.peakFlow, "peakFlow", helper),
    ...(spec.lowFlow !== undefined ? { low_flow_gpm: toGpm(spec.lowFlow, "lowFlow", helper) } : {}),
    ...(spec.waterTemp !== undefined ? { water_temp_f: toTempF(spec.waterTemp, "waterTemp", helper) } : {}),
    pipe_material: spec.pipeMaterial,
    branch_diameter_in: toInches(spec.branchDiameter, "branchDiameter", helper),
    ...(spec.fixtureUnitsWsfu !== undefined ? { fixture_units_wsfu: spec.fixtureUnitsWsfu } : {}),
    ...(spec.quickClosingFixtureCount !== undefined ? { quick_closing_fixture_count: spec.quickClosingFixtureCount } : {}),
    ...(spec.branchLength !== undefined ? { branch_length_ft: toFeet(spec.branchLength, "branchLength", helper) } : {}),
    ...(spec.closureTimeS !== undefined ? { closure_time_s: spec.closureTimeS } : {}),
    ...(spec.maxTransient !== undefined ? { max_transient_psi: toPsi(spec.maxTransient, "maxTransient", helper) } : {}),
    ...(spec.twoStageProvided !== undefined ? { two_stage_provided: spec.twoStageProvided } : {}),
    ...(spec.arresterProvided !== undefined ? { arrester_provided: spec.arresterProvided } : {}),
    ...(spec.arresterDistance !== undefined ? { arrester_distance_ft: toFeet(spec.arresterDistance, "arresterDistance", helper) } : {}),
  };
}

function validateBlockWireInputs(w: WireInputs, helper: string): void {
  if (!Number.isFinite(w.inlet_static_psi) || w.inlet_static_psi <= 0 || w.inlet_static_psi > 500) {
    throw new ScriptRunError(`${helper}: inletStatic must be in (0, 500] psi.`);
  }
  if (!Number.isFinite(w.inlet_residual_psi) || w.inlet_residual_psi <= 0 || w.inlet_residual_psi > w.inlet_static_psi) {
    throw new ScriptRunError(`${helper}: inletResidual must be > 0 and <= inletStatic.`);
  }
  if (w.outlet_setpoint_psi !== undefined && (!Number.isFinite(w.outlet_setpoint_psi) || w.outlet_setpoint_psi <= 0 || w.outlet_setpoint_psi > 200)) {
    throw new ScriptRunError(`${helper}: outletSetpoint must be in (0, 200] psi.`);
  }
  if (!Number.isFinite(w.peak_flow_gpm) || w.peak_flow_gpm <= 0 || w.peak_flow_gpm > 5000) {
    throw new ScriptRunError(`${helper}: peakFlow must be in (0, 5000] gpm.`);
  }
  if (w.low_flow_gpm !== undefined && (!Number.isFinite(w.low_flow_gpm) || w.low_flow_gpm <= 0 || w.low_flow_gpm > w.peak_flow_gpm)) {
    throw new ScriptRunError(`${helper}: lowFlow must be > 0 and <= peakFlow.`);
  }
  if (w.water_temp_f !== undefined && (!Number.isFinite(w.water_temp_f) || w.water_temp_f < 33 || w.water_temp_f > 200)) {
    throw new ScriptRunError(`${helper}: waterTemp must be between 33 °F and 200 °F.`);
  }
  if (!ALLOWED_MATERIALS.has(w.pipe_material)) {
    throw new ScriptRunError(`${helper}: pipeMaterial must be one of copper_l, copper_k, sch40_steel, pex, cpvc.`);
  }
  if (!ALLOWED_NOMINAL_IN.some((d) => Math.abs(d - w.branch_diameter_in) < 1e-6)) {
    throw new ScriptRunError(`${helper}: branchDiameter must be a standard nominal size in [${ALLOWED_NOMINAL_IN.join(", ")}] in.`);
  }
  if (w.closure_time_s !== undefined && (!Number.isFinite(w.closure_time_s) || w.closure_time_s <= 0 || w.closure_time_s > 60)) {
    throw new ScriptRunError(`${helper}: closureTimeS must be in (0, 60] seconds.`);
  }
}

/**
 * `plumbing.prvWaterHammer`: runs `plumbing.prv_water_hammer` (ASPE / IPC §604.8,
 * §604.9, §607.3 & PDI-WH 201 PRV sizing, cavitation check, Joukowsky surge,
 * and water hammer arrester selection). Edits nothing. Put
 * `plumbing.prv_water_hammer` in `reads.calc`.
 */
export function prvWaterHammer(ctx: ScriptContext, spec: PrvWaterHammerSpec): RunResult {
  const helper = "plumbing.prvWaterHammer";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: PRV_WATER_HAMMER_CALC_ID,
    inputs,
  });
}

/**
 * `plumbing.prvWaterHammerBlock`: builds a live calculation sheet block payload
 * (`{ template: "plumbing.prv_water_hammer", options }`) ready to pass to
 * `documents.placeCalcBlock`.
 */
export function prvWaterHammerBlock(spec: PrvWaterHammerBlockSpec): PrvWaterHammerBlock {
  const helper = "plumbing.prvWaterHammerBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number> = {
    inlet_static_psi: wire.inlet_static_psi,
    inlet_residual_psi: wire.inlet_residual_psi,
    peak_flow_gpm: wire.peak_flow_gpm,
    pipe_material: wire.pipe_material,
    branch_diameter_in: wire.branch_diameter_in,
    ...(wire.station_label !== undefined ? { station_label: wire.station_label } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.outlet_setpoint_psi !== undefined ? { outlet_setpoint_psi: wire.outlet_setpoint_psi } : {}),
    ...(wire.low_flow_gpm !== undefined ? { low_flow_gpm: wire.low_flow_gpm } : {}),
    ...(wire.water_temp_f !== undefined ? { water_temp_f: wire.water_temp_f } : {}),
    ...(wire.fixture_units_wsfu !== undefined ? { fixture_units_wsfu: wire.fixture_units_wsfu } : {}),
    ...(wire.quick_closing_fixture_count !== undefined
      ? { quick_closing_fixture_count: wire.quick_closing_fixture_count }
      : {}),
    ...(wire.branch_length_ft !== undefined ? { branch_length_ft: wire.branch_length_ft } : {}),
    ...(wire.closure_time_s !== undefined ? { closure_time_s: wire.closure_time_s } : {}),
    ...(wire.max_transient_psi !== undefined ? { max_transient_psi: wire.max_transient_psi } : {}),
    ...(wire.two_stage_provided !== undefined ? { two_stage_provided: wire.two_stage_provided ? "true" : "false" } : {}),
    ...(wire.arrester_provided !== undefined ? { arrester_provided: wire.arrester_provided ? "true" : "false" } : {}),
    ...(wire.arrester_distance_ft !== undefined ? { arrester_distance_ft: wire.arrester_distance_ft } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  return { template: PRV_WATER_HAMMER_CALC_ID, options };
}
