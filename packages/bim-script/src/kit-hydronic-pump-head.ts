// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type HydronicFluidType = "water" | "propylene_glycol" | "ethylene_glycol";
export type HydronicPipeMaterial = "steel_sch40" | "copper_type_l" | "copper_type_k" | "pvc_sch80" | "hdpe_sdr11";
export type HydronicStandardFittingType =
  | "elbow_90_std"
  | "elbow_90_lr"
  | "elbow_45"
  | "tee_through"
  | "tee_branch"
  | "gate_valve"
  | "globe_valve"
  | "ball_valve"
  | "butterfly_valve"
  | "swing_check_valve"
  | "y_strainer"
  | "balancing_valve"
  | "sudden_enlargement"
  | "sudden_contraction";

export type HydronicFittingSpec =
  | { readonly type: HydronicStandardFittingType; readonly count: number; readonly beta?: number }
  | { readonly type?: "custom"; readonly label: string; readonly k: number; readonly count: number };

export interface HydronicSegmentSpec {
  readonly id: string;
  readonly label: string;
  /** Segment flow (`flow_liquid` measure or US GPM). Exclusive with `loadBtuh` + `deltaTF`. */
  readonly flowGpm?: Measure | number;
  /** Thermal load (`thermal_power` measure or Btu/h) paired with `deltaTF`. Exclusive with `flowGpm`. */
  readonly loadBtuh?: Measure | number;
  /** Temperature difference (`temperature_delta` measure or °F) paired with `loadBtuh`. */
  readonly deltaTF?: Measure | number;
  /** Straight pipe length (`length` measure or ft). */
  readonly length: Measure | number;
  /** Nominal pipe size (NPS) in inches (`length` measure or inches, 0.5 to 24). */
  readonly nominalSizeIn: Measure | number;
  readonly pipeMaterial?: HydronicPipeMaterial;
  readonly fittings?: readonly HydronicFittingSpec[];
  /** Equipment head loss (`length` measure or ft of fluid). Exclusive with `equipmentDropPsi`. */
  readonly equipmentDropFt?: Measure | number;
  /** Equipment pressure drop (`pressure` measure or psi). Exclusive with `equipmentDropFt`. */
  readonly equipmentDropPsi?: Measure | number;
  readonly equipmentLabel?: string;
  readonly maxVelocityFps?: number;
  readonly maxHeadLossFtPer100Ft?: number;
}

export interface HydronicSuctionSpec {
  /** Site elevation above sea level (`length` measure or ft, default 0). */
  readonly elevation?: Measure | number;
  /** Static suction head (`length` measure or ft; positive = flooded, negative = lift). */
  readonly staticHead: Measure | number;
  /** Suction reservoir gauge pressure (`pressure` measure or psig, default 0). */
  readonly surfaceGaugePressurePsi?: Measure | number;
  /** Suction pipe & strainer friction loss (`length` measure or ft, default 0). */
  readonly frictionLoss?: Measure | number;
  /** Pump manufacturer's required NPSH (`length` measure or ft). */
  readonly npshr?: Measure | number;
  /** Safety margin above NPSHr (`length` measure or ft, default 2 ft). */
  readonly safetyMargin?: Measure | number;
}

export interface HydronicPumpHeadSpec {
  readonly mark?: string;
  readonly fluidType?: HydronicFluidType;
  readonly glycolPct?: number;
  /** Fluid mean/supply temperature (`temperature` measure or °F number). */
  readonly tempF: Measure | number;
  readonly pipeMaterial?: HydronicPipeMaterial;
  /** Optional total pump flow (`flow_liquid` measure or US GPM); defaults to max segment flow. */
  readonly pumpFlowGpm?: Measure | number;
  /** Open-loop static elevation lift (`length` measure or ft, default 0). */
  readonly staticHeadFt?: Measure | number;
  readonly safetyFactorPct?: number;
  readonly pumpEfficiency?: number;
  readonly motorEfficiency?: number;
  readonly maxVelocityFps?: number;
  readonly maxHeadLossFtPer100Ft?: number;
  readonly suction?: HydronicSuctionSpec;
  readonly segments: readonly HydronicSegmentSpec[];
}

export interface HydronicPumpHeadBlockOptions {
  readonly id?: string;
  readonly title?: string;
  readonly textSize?: Measure;
}

const SPEC_KEYS = knownOptionKeys<HydronicPumpHeadSpec>({
  mark: true,
  fluidType: true,
  glycolPct: true,
  tempF: true,
  pipeMaterial: true,
  pumpFlowGpm: true,
  staticHeadFt: true,
  safetyFactorPct: true,
  pumpEfficiency: true,
  motorEfficiency: true,
  maxVelocityFps: true,
  maxHeadLossFtPer100Ft: true,
  suction: true,
  segments: true,
});

const SEGMENT_KEYS = knownOptionKeys<HydronicSegmentSpec>({
  id: true,
  label: true,
  flowGpm: true,
  loadBtuh: true,
  deltaTF: true,
  length: true,
  nominalSizeIn: true,
  pipeMaterial: true,
  fittings: true,
  equipmentDropFt: true,
  equipmentDropPsi: true,
  equipmentLabel: true,
  maxVelocityFps: true,
  maxHeadLossFtPer100Ft: true,
});

const STD_FITTING_KEYS = knownOptionKeys<Extract<HydronicFittingSpec, { readonly type: HydronicStandardFittingType }>>({
  type: true,
  count: true,
  beta: true,
});

const CUSTOM_FITTING_KEYS = knownOptionKeys<Extract<HydronicFittingSpec, { readonly label: string }>>({
  type: true,
  label: true,
  k: true,
  count: true,
});

const SUCTION_KEYS = knownOptionKeys<HydronicSuctionSpec>({
  elevation: true,
  staticHead: true,
  surfaceGaugePressurePsi: true,
  frictionLoss: true,
  npshr: true,
  safetyMargin: true,
});

const BLOCK_KEYS = knownOptionKeys<HydronicPumpHeadBlockOptions>({
  id: true,
  title: true,
  textSize: true,
});

function lengthIn(value: Measure | number, unit: "ft" | "in", what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number.`);
    return value;
  }
  if (value.kind !== "length") throw new ScriptRunError(`${helper}: ${what} must be a length measure, got ${value.kind}.`);
  return measureIn(value, unit);
}

function tempInF(value: Measure | number, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: tempF must be a finite number.`);
    return value;
  }
  if (value.kind !== "temperature") throw new ScriptRunError(`${helper}: tempF must be a temperature measure, got ${value.kind}.`);
  return measureIn(value, "degF");
}

function flowInGpm(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number.`);
    return value;
  }
  if (value.kind !== "flow_liquid") throw new ScriptRunError(`${helper}: ${what} must be a flow_liquid measure, got ${value.kind}.`);
  return measureIn(value, "gpm");
}

function powerInBtuh(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number.`);
    return value;
  }
  if (value.kind !== "thermal_power") throw new ScriptRunError(`${helper}: ${what} must be a thermal_power measure, got ${value.kind}.`);
  return measureIn(value, "Btu/h");
}

function deltaTInF(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number.`);
    return value;
  }
  if (value.kind !== "temperature_delta") throw new ScriptRunError(`${helper}: ${what} must be a temperature_delta measure, got ${value.kind}.`);
  return measureIn(value, "delta_degF");
}

function pressureInPsi(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number.`);
    return value;
  }
  if (value.kind !== "pressure") throw new ScriptRunError(`${helper}: ${what} must be a pressure measure, got ${value.kind}.`);
  return measureIn(value, "psi");
}

function rawCalcInputs(spec: HydronicPumpHeadSpec, helper: string): Record<string, unknown> {
  assertKnownOptions(spec, SPEC_KEYS, helper);
  if (!isReadonlyArray(spec.segments)) throw new ScriptRunError(`${helper}: segments must be a non-empty array.`);
  const segments = spec.segments.map((seg, idx) => {
    const segLabel = `${helper}.segments[${idx}]`;
    assertKnownOptions(seg, SEGMENT_KEYS, segLabel);
    const fittings = (seg.fittings ?? []).map((fit: HydronicFittingSpec, fIdx: number) => {
      const fitLabel = `${segLabel}.fittings[${fIdx}]`;
      if ("label" in fit) {
        assertKnownOptions(fit, CUSTOM_FITTING_KEYS, fitLabel);
        return { ...(fit.type !== undefined ? { type: fit.type } : {}), label: fit.label, k: fit.k, count: fit.count };
      }
      assertKnownOptions(fit, STD_FITTING_KEYS, fitLabel);
      return { type: fit.type, count: fit.count, ...(fit.beta !== undefined ? { beta: fit.beta } : {}) };
    });
    return {
      id: seg.id,
      label: seg.label,
      ...(seg.flowGpm !== undefined ? { flow_gpm: flowInGpm(seg.flowGpm, `${segLabel}.flowGpm`, helper) } : {}),
      ...(seg.loadBtuh !== undefined ? { load_btuh: powerInBtuh(seg.loadBtuh, `${segLabel}.loadBtuh`, helper) } : {}),
      ...(seg.deltaTF !== undefined ? { delta_t_f: deltaTInF(seg.deltaTF, `${segLabel}.deltaTF`, helper) } : {}),
      length_ft: lengthIn(seg.length, "ft", `${segLabel}.length`, helper),
      nominal_size_in: lengthIn(seg.nominalSizeIn, "in", `${segLabel}.nominalSizeIn`, helper),
      ...(seg.pipeMaterial !== undefined ? { pipe_material: seg.pipeMaterial } : {}),
      ...(fittings.length > 0 ? { fittings } : {}),
      ...(seg.equipmentDropFt !== undefined ? { equipment_drop_ft: lengthIn(seg.equipmentDropFt, "ft", `${segLabel}.equipmentDropFt`, helper) } : {}),
      ...(seg.equipmentDropPsi !== undefined ? { equipment_drop_psi: pressureInPsi(seg.equipmentDropPsi, `${segLabel}.equipmentDropPsi`, helper) } : {}),
      ...(seg.equipmentLabel !== undefined ? { equipment_label: seg.equipmentLabel } : {}),
      ...(seg.maxVelocityFps !== undefined ? { max_velocity_fps: seg.maxVelocityFps } : {}),
      ...(seg.maxHeadLossFtPer100Ft !== undefined ? { max_head_loss_ft_per_100ft: seg.maxHeadLossFtPer100Ft } : {}),
    };
  });

  let suction: Record<string, unknown> | undefined;
  if (spec.suction !== undefined) {
    assertKnownOptions(spec.suction, SUCTION_KEYS, `${helper}.suction`);
    const s = spec.suction;
    suction = {
      ...(s.elevation !== undefined ? { elevation_ft: lengthIn(s.elevation, "ft", "suction.elevation", helper) } : {}),
      static_head_ft: lengthIn(s.staticHead, "ft", "suction.staticHead", helper),
      ...(s.surfaceGaugePressurePsi !== undefined ? { surface_gauge_pressure_psi: pressureInPsi(s.surfaceGaugePressurePsi, "suction.surfaceGaugePressurePsi", helper) } : {}),
      ...(s.frictionLoss !== undefined ? { friction_loss_ft: lengthIn(s.frictionLoss, "ft", "suction.frictionLoss", helper) } : {}),
      ...(s.npshr !== undefined ? { npshr_ft: lengthIn(s.npshr, "ft", "suction.npshr", helper) } : {}),
      ...(s.safetyMargin !== undefined ? { safety_margin_ft: lengthIn(s.safetyMargin, "ft", "suction.safetyMargin", helper) } : {}),
    };
  }

  return {
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
    ...(spec.fluidType !== undefined ? { fluid_type: spec.fluidType } : {}),
    ...(spec.glycolPct !== undefined ? { glycol_pct: spec.glycolPct } : {}),
    temp_f: tempInF(spec.tempF, helper),
    ...(spec.pipeMaterial !== undefined ? { pipe_material: spec.pipeMaterial } : {}),
    ...(spec.pumpFlowGpm !== undefined ? { pump_flow_gpm: flowInGpm(spec.pumpFlowGpm, "pumpFlowGpm", helper) } : {}),
    ...(spec.staticHeadFt !== undefined ? { static_head_ft: lengthIn(spec.staticHeadFt, "ft", "staticHeadFt", helper) } : {}),
    ...(spec.safetyFactorPct !== undefined ? { safety_factor_pct: spec.safetyFactorPct } : {}),
    ...(spec.pumpEfficiency !== undefined ? { pump_efficiency: spec.pumpEfficiency } : {}),
    ...(spec.motorEfficiency !== undefined ? { motor_efficiency: spec.motorEfficiency } : {}),
    ...(spec.maxVelocityFps !== undefined ? { max_velocity_fps: spec.maxVelocityFps } : {}),
    ...(spec.maxHeadLossFtPer100Ft !== undefined ? { max_head_loss_ft_per_100ft: spec.maxHeadLossFtPer100Ft } : {}),
    ...(suction !== undefined ? { suction } : {}),
    segments,
  };
}

/** Run `mech.hydronic_pump_head` (ASHRAE Fundamentals / Crane TP-410) with typed units and strict option checks. */
export function hydronicPumpHead(ctx: ScriptContext, spec: HydronicPumpHeadSpec): RunResult {
  const inputs = rawCalcInputs(spec, "mechanical.hydronicPumpHead");
  return ctx.calc({ calc: "mech.hydronic_pump_head", inputs });
}

/** Place a live `mech.hydronic_pump_head` calculation sheet block onto a drawing sheet. */
export function placeHydronicPumpHeadBlock(
  ctx: ScriptContext,
  sheet: string,
  at: { readonly x: Measure; readonly y: Measure },
  spec: HydronicPumpHeadSpec,
  options: HydronicPumpHeadBlockOptions = {},
): string {
  const helper = "mechanical.placeHydronicPumpHeadBlock";
  assertKnownOptions(options, BLOCK_KEYS, helper);
  const raw = rawCalcInputs(spec, helper);

  const flat: Record<string, string | number> = {};
  for (const key of [
    "mark",
    "fluid_type",
    "glycol_pct",
    "temp_f",
    "pipe_material",
    "pump_flow_gpm",
    "static_head_ft",
    "safety_factor_pct",
    "pump_efficiency",
    "motor_efficiency",
    "max_velocity_fps",
    "max_head_loss_ft_per_100ft",
  ] as const) {
    const val = raw[key];
    if (typeof val === "string" || typeof val === "number") flat[key] = val;
  }

  const segJson = JSON.stringify(raw.segments);
  if (segJson.length <= CALC_OPTION_LENGTH) flat.segments_json = segJson;
  else Object.assign(flat, optionPieces("segments_json_", segJson));

  if (raw.suction !== undefined) {
    const sucJson = JSON.stringify(raw.suction);
    if (sucJson.length <= CALC_OPTION_LENGTH) flat.suction_json = sucJson;
    else Object.assign(flat, optionPieces("suction_json_", sucJson));
  }

  const title = options.title ?? (spec.mark ? `HYDRONIC PUMP HEAD — ${spec.mark}` : "HYDRONIC PUMP HEAD & PIPE SIZING");
  return documents.placeCalcBlock(ctx, sheet, "mech.hydronic_pump_head", at, {
    title,
    caption: spec.mark ? `Hydronic pump head (${spec.mark})` : "Hydronic pump head calculation",
    options: flat,
    ...(options.id !== undefined ? { id: options.id } : {}),
    ...(options.textSize !== undefined ? { textSize: options.textSize } : {}),
  });
}
