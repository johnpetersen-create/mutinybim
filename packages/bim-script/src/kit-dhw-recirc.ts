// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.dhwRecirculationLoop` and `plumbing.dhwRecirculationLoopBlock`:
 * ASPE Plumbing Engineering Design Handbook Vol. 2 / ASHRAE 90.1-2022
 * Table 6.8.3-1 / IECC C404.4 / ASHRAE 188 Domestic Hot Water (DHW)
 * Recirculation Loop heat loss, pump flow/TDH sizing, pipe insulation
 * compliance, and copper erosion-corrosion velocity check.
 *
 * Pack-decoupled: never imports `@permitzip/bim-pack-plumbing`; invokes the
 * registered `plumbing.dhw_recirculation_loop` calc and emits flat sheet
 * options compatible with `CALC_SHEET_POINT` (`plumbing.dhw_recirculation_loop`).
 */

export const DHW_RECIRC_CALC_ID = "plumbing.dhw_recirculation_loop" as const;

export type DhwRecircNominalSizeIn = 0.5 | 0.75 | 1 | 1.25 | 1.5 | 2 | 2.5 | 3 | 4;
export type DhwRecircPipeMaterial = "copper_l" | "copper_k" | "pex" | "cpvc" | "stainless";
export type DhwRecircInsulationThicknessIn = 0 | 0.5 | 1 | 1.5 | 2;
export type DhwRecircSegmentRole = "supply_main" | "supply_riser" | "return_main" | "return_riser";

const ALLOWED_NOMINAL_SIZES = new Set<number>([0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4]);
const ALLOWED_MATERIALS = new Set<string>(["copper_l", "copper_k", "pex", "cpvc", "stainless"]);
const ALLOWED_INSULATION_IN = new Set<number>([0, 0.5, 1, 1.5, 2]);
const ALLOWED_ROLES = new Set<string>(["supply_main", "supply_riser", "return_main", "return_riser"]);

/** One straight pipe segment in the DHW recirculation index circuit (1–12 segments). */
export interface DhwRecircSegmentSpec {
  /** Unique segment identifier (e.g. `"S-MAIN"`, `"R-RISER"`). */
  readonly id: string;
  /** Nominal pipe size in inches (`0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4`). */
  readonly nominalSizeIn: DhwRecircNominalSizeIn;
  /** Straight pipe length: a length `Measure` (e.g. `units.ft(250)`) or finite number in ft. */
  readonly length: Measure | number;
  /** Pipe material (`"copper_l"`, `"copper_k"`, `"pex"`, `"cpvc"`, or `"stainless"`). */
  readonly pipeMaterial: DhwRecircPipeMaterial;
  /** Pipe wrap insulation thickness in inches (`0, 0.5, 1, 1.5, 2`). */
  readonly insulationThicknessIn: DhwRecircInsulationThicknessIn;
  /** Insulation conductivity k in Btu·in/(hr·ft²·°F); default `0.27` (fiberglass/elastomeric at ~100 °F). */
  readonly insulationK?: number;
  /** Surrounding ambient air temperature: a temperature `Measure` or finite number in °F (default `70`). */
  readonly ambientTemp?: Measure | number;
  /** Optional segment role (`"supply_main"`, `"supply_riser"`, `"return_main"`, or `"return_riser"`). */
  readonly segmentRole?: DhwRecircSegmentRole;
}

/** Inputs for `plumbing.dhwRecirculationLoop`. */
export interface DhwRecircSpec {
  /** Optional loop name for reports and sheet block titles. */
  readonly loopName?: string;
  /** Optional design or code basis note. */
  readonly basis?: string;
  /** Supply temperature leaving water heater / mixing valve: temperature `Measure` or finite number in °F (default `140`). */
  readonly supplyTemp?: Measure | number;
  /** Allowable temperature drop ΔT around loop in °F (`5..20`; default `10`). */
  readonly allowableDeltaTF?: number;
  /** Equivalent length allowance for fittings and valves as % of straight length (default `30`). */
  readonly fittingAllowancePct?: number;
  /** Fixed head loss across balancing valves, check valve, strainer, thermometer: length `Measure` or finite number in ft w.c. (default `5`). */
  readonly staticBalancingLoss?: Measure | number;
  /** Circulator overall efficiency (`0.05..0.95`; default `0.45`). */
  readonly pumpEfficiency?: number;
  /** Daily operating hours (`(0..24]`; default `24` hr/day = 8,760 hr/yr). */
  readonly operatingHoursPerDay?: number;
  /** Optional explicit governing return pipe nominal size in inches for erosion-corrosion velocity check. */
  readonly returnPipeSizeIn?: DhwRecircNominalSizeIn;
  /** Optional material for `returnPipeSizeIn` (defaults to governing return segment material). */
  readonly returnPipeMaterial?: DhwRecircPipeMaterial;
  /** Optional selected circulator flow rate in gpm to verify capacity and operating velocity. */
  readonly providedPumpGpm?: number;
  /** Optional selected circulator head: length `Measure` or finite number in ft w.c. */
  readonly providedPumpHead?: Measure | number;
  /** Ordered recirculation index circuit pipe segments (1–12 segments). */
  readonly segments: readonly DhwRecircSegmentSpec[];
}

/** Inputs for `plumbing.dhwRecirculationLoopBlock`: same as `DhwRecircSpec` plus optional sheet `mark`. */
export interface DhwRecircBlockSpec extends DhwRecircSpec {
  /** Optional short loop or pump mark appended to the sheet block title (e.g. `"RP-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface DhwRecircBlock {
  readonly template: "plumbing.dhw_recirculation_loop";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_OPTIONS = knownOptionKeys<DhwRecircSpec>({
  loopName: true,
  basis: true,
  supplyTemp: true,
  allowableDeltaTF: true,
  fittingAllowancePct: true,
  staticBalancingLoss: true,
  pumpEfficiency: true,
  operatingHoursPerDay: true,
  returnPipeSizeIn: true,
  returnPipeMaterial: true,
  providedPumpGpm: true,
  providedPumpHead: true,
  segments: true,
});

const BLOCK_OPTIONS = knownOptionKeys<DhwRecircBlockSpec>({
  loopName: true,
  basis: true,
  supplyTemp: true,
  allowableDeltaTF: true,
  fittingAllowancePct: true,
  staticBalancingLoss: true,
  pumpEfficiency: true,
  operatingHoursPerDay: true,
  returnPipeSizeIn: true,
  returnPipeMaterial: true,
  providedPumpGpm: true,
  providedPumpHead: true,
  segments: true,
  mark: true,
});

const SEGMENT_OPTIONS = knownOptionKeys<DhwRecircSegmentSpec>({
  id: true,
  nominalSizeIn: true,
  length: true,
  pipeMaterial: true,
  insulationThicknessIn: true,
  insulationK: true,
  ambientTemp: true,
  segmentRole: true,
});

function lengthFt(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.ft(100)) or a finite number in ft.`);
  }
  return Math.round(measureIn(value, "ft") * 1e6) / 1e6;
}

function tempF(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in °F.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "temperature") {
    throw new ScriptRunError(`${helper}: ${what} must be a temperature measure (e.g. units.of("temperature", 140, "degF")) or a finite number in °F.`);
  }
  return Math.round(measureIn(value, "degF") * 1e6) / 1e6;
}

interface WireSegment {
  readonly id: string;
  readonly nominal_size_in: DhwRecircNominalSizeIn;
  readonly length_ft: number;
  readonly pipe_material: DhwRecircPipeMaterial;
  readonly insulation_thickness_in: DhwRecircInsulationThicknessIn;
  readonly insulation_k_btu_in_hr_ft2_f?: number;
  readonly ambient_temp_f?: number;
  readonly segment_role?: DhwRecircSegmentRole;
}

interface WireInputs {
  readonly loop_name?: string;
  readonly basis?: string;
  readonly supply_temp_f?: number;
  readonly allowable_delta_t_f?: number;
  readonly fitting_allowance_pct?: number;
  readonly static_balancing_loss_ft?: number;
  readonly pump_efficiency?: number;
  readonly operating_hours_per_day?: number;
  readonly return_pipe_size_in?: DhwRecircNominalSizeIn;
  readonly return_pipe_material?: DhwRecircPipeMaterial;
  readonly provided_pump_gpm?: number;
  readonly provided_pump_head_ft?: number;
  readonly segments: readonly WireSegment[];
}

function normalizeWireInputs(spec: DhwRecircSpec, helper: string): WireInputs {
  if (!isReadonlyArray(spec.segments) || spec.segments.length === 0) {
    throw new ScriptRunError(`${helper}: segments must be a non-empty array of 1–12 pipe segments.`);
  }
  if (spec.segments.length > 12) {
    throw new ScriptRunError(`${helper}: at most 12 pipe segments are supported (got ${spec.segments.length}).`);
  }
  const segments: WireSegment[] = spec.segments.map((seg, idx): WireSegment => {
    assertKnownOptions(seg, SEGMENT_OPTIONS, `${helper}.segments[${idx}]`);
    return {
      id: seg.id,
      nominal_size_in: seg.nominalSizeIn,
      length_ft: lengthFt(seg.length, `segments[${idx}].length`, helper),
      pipe_material: seg.pipeMaterial,
      insulation_thickness_in: seg.insulationThicknessIn,
      ...(seg.insulationK !== undefined ? { insulation_k_btu_in_hr_ft2_f: seg.insulationK } : {}),
      ...(seg.ambientTemp !== undefined ? { ambient_temp_f: tempF(seg.ambientTemp, `segments[${idx}].ambientTemp`, helper) } : {}),
      ...(seg.segmentRole !== undefined ? { segment_role: seg.segmentRole } : {}),
    };
  });

  return {
    ...(spec.loopName !== undefined ? { loop_name: spec.loopName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    ...(spec.supplyTemp !== undefined ? { supply_temp_f: tempF(spec.supplyTemp, "supplyTemp", helper) } : {}),
    ...(spec.allowableDeltaTF !== undefined ? { allowable_delta_t_f: spec.allowableDeltaTF } : {}),
    ...(spec.fittingAllowancePct !== undefined ? { fitting_allowance_pct: spec.fittingAllowancePct } : {}),
    ...(spec.staticBalancingLoss !== undefined ? { static_balancing_loss_ft: lengthFt(spec.staticBalancingLoss, "staticBalancingLoss", helper) } : {}),
    ...(spec.pumpEfficiency !== undefined ? { pump_efficiency: spec.pumpEfficiency } : {}),
    ...(spec.operatingHoursPerDay !== undefined ? { operating_hours_per_day: spec.operatingHoursPerDay } : {}),
    ...(spec.returnPipeSizeIn !== undefined ? { return_pipe_size_in: spec.returnPipeSizeIn } : {}),
    ...(spec.returnPipeMaterial !== undefined ? { return_pipe_material: spec.returnPipeMaterial } : {}),
    ...(spec.providedPumpGpm !== undefined ? { provided_pump_gpm: spec.providedPumpGpm } : {}),
    ...(spec.providedPumpHead !== undefined ? { provided_pump_head_ft: lengthFt(spec.providedPumpHead, "providedPumpHead", helper) } : {}),
    segments,
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  const supplyTemp = wire.supply_temp_f ?? 140;
  const deltaT = wire.allowable_delta_t_f ?? 10;
  if (!Number.isFinite(supplyTemp) || supplyTemp < 90 || supplyTemp > 200) {
    throw new ScriptRunError(`${helper}: supplyTemp must be between 90 °F and 200 °F.`);
  }
  if (!Number.isFinite(deltaT) || deltaT < 5 || deltaT > 20) {
    throw new ScriptRunError(`${helper}: allowableDeltaTF must be between 5 °F and 20 °F.`);
  }
  if (supplyTemp - deltaT < 50) {
    throw new ScriptRunError(`${helper}: return temperature (supplyTemp - allowableDeltaTF) must be at least 50 °F.`);
  }
  if (wire.fitting_allowance_pct !== undefined && (!Number.isFinite(wire.fitting_allowance_pct) || wire.fitting_allowance_pct < 0 || wire.fitting_allowance_pct > 200)) {
    throw new ScriptRunError(`${helper}: fittingAllowancePct must be between 0 and 200.`);
  }
  if (wire.static_balancing_loss_ft !== undefined && (!Number.isFinite(wire.static_balancing_loss_ft) || wire.static_balancing_loss_ft < 0 || wire.static_balancing_loss_ft > 200)) {
    throw new ScriptRunError(`${helper}: staticBalancingLoss must be between 0 and 200 ft.`);
  }
  if (wire.pump_efficiency !== undefined && (!Number.isFinite(wire.pump_efficiency) || wire.pump_efficiency <= 0.05 || wire.pump_efficiency > 0.95)) {
    throw new ScriptRunError(`${helper}: pumpEfficiency must be in (0.05, 0.95].`);
  }
  if (wire.operating_hours_per_day !== undefined && (!Number.isFinite(wire.operating_hours_per_day) || wire.operating_hours_per_day <= 0 || wire.operating_hours_per_day > 24)) {
    throw new ScriptRunError(`${helper}: operatingHoursPerDay must be in (0, 24].`);
  }
  if (wire.return_pipe_size_in !== undefined && !ALLOWED_NOMINAL_SIZES.has(wire.return_pipe_size_in)) {
    throw new ScriptRunError(`${helper}: returnPipeSizeIn must be one of 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4.`);
  }
  if (wire.return_pipe_material !== undefined && !ALLOWED_MATERIALS.has(wire.return_pipe_material)) {
    throw new ScriptRunError(`${helper}: returnPipeMaterial must be one of copper_l, copper_k, pex, cpvc, stainless.`);
  }
  if (wire.provided_pump_gpm !== undefined && (!Number.isFinite(wire.provided_pump_gpm) || wire.provided_pump_gpm <= 0 || wire.provided_pump_gpm > 1000)) {
    throw new ScriptRunError(`${helper}: providedPumpGpm must be in (0, 1000].`);
  }
  if (wire.provided_pump_head_ft !== undefined && (!Number.isFinite(wire.provided_pump_head_ft) || wire.provided_pump_head_ft <= 0 || wire.provided_pump_head_ft > 500)) {
    throw new ScriptRunError(`${helper}: providedPumpHead must be in (0, 500] ft.`);
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < wire.segments.length; i++) {
    const s = wire.segments[i];
    if (!s) continue;
    if (typeof s.id !== "string" || s.id.trim().length === 0) {
      throw new ScriptRunError(`${helper}: segments[${i}].id must be a non-empty string.`);
    }
    const normId = s.id.trim().toLowerCase();
    if (seenIds.has(normId)) {
      throw new ScriptRunError(`${helper}: duplicate segment id "${s.id}".`);
    }
    seenIds.add(normId);
    if (!ALLOWED_NOMINAL_SIZES.has(s.nominal_size_in)) {
      throw new ScriptRunError(`${helper}: segments[${i}].nominalSizeIn must be one of 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4.`);
    }
    if (!Number.isFinite(s.length_ft) || s.length_ft <= 0 || s.length_ft > 10_000) {
      throw new ScriptRunError(`${helper}: segments[${i}].length must be in (0, 10000] ft.`);
    }
    if (!ALLOWED_MATERIALS.has(s.pipe_material)) {
      throw new ScriptRunError(`${helper}: segments[${i}].pipeMaterial must be one of copper_l, copper_k, pex, cpvc, stainless.`);
    }
    if (!ALLOWED_INSULATION_IN.has(s.insulation_thickness_in)) {
      throw new ScriptRunError(`${helper}: segments[${i}].insulationThicknessIn must be one of 0, 0.5, 1, 1.5, 2.`);
    }
    if (s.insulation_k_btu_in_hr_ft2_f !== undefined && (!Number.isFinite(s.insulation_k_btu_in_hr_ft2_f) || s.insulation_k_btu_in_hr_ft2_f < 0.1 || s.insulation_k_btu_in_hr_ft2_f > 1.5)) {
      throw new ScriptRunError(`${helper}: segments[${i}].insulationK must be between 0.1 and 1.5.`);
    }
    if (s.ambient_temp_f !== undefined && (!Number.isFinite(s.ambient_temp_f) || s.ambient_temp_f < -20 || s.ambient_temp_f > 150)) {
      throw new ScriptRunError(`${helper}: segments[${i}].ambientTemp must be between -20 °F and 150 °F.`);
    }
    if (s.segment_role !== undefined && !ALLOWED_ROLES.has(s.segment_role)) {
      throw new ScriptRunError(`${helper}: segments[${i}].segmentRole must be supply_main, supply_riser, return_main, or return_riser.`);
    }
  }
}

/**
 * `plumbing.dhwRecirculationLoop`: runs `plumbing.dhw_recirculation_loop`
 * (ASPE Vol. 2 / ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 / ASHRAE 188
 * DHW recirculation loop heat loss, circulator flow/TDH, insulation compliance,
 * and copper erosion-corrosion velocity check). Edits nothing.
 */
export function dhwRecirculationLoop(ctx: ScriptContext, spec: DhwRecircSpec): RunResult {
  const helper = "plumbing.dhwRecirculationLoop";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: DHW_RECIRC_CALC_ID,
    inputs,
  });
}

/**
 * `plumbing.dhwRecirculationLoopBlock`: builds a live calculation sheet block
 * payload (`{ template: "plumbing.dhw_recirculation_loop", options }`) for
 * `documents.placeCalcBlock`, chunking `segments_json` automatically when
 * longer than `CALC_OPTION_LENGTH`.
 */
export function dhwRecirculationLoopBlock(spec: DhwRecircBlockSpec): DhwRecircBlock {
  const helper = "plumbing.dhwRecirculationLoopBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number> = {
    ...(wire.loop_name !== undefined ? { loop_name: wire.loop_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.supply_temp_f !== undefined ? { supply_temp_f: wire.supply_temp_f } : {}),
    ...(wire.allowable_delta_t_f !== undefined ? { allowable_delta_t_f: wire.allowable_delta_t_f } : {}),
    ...(wire.fitting_allowance_pct !== undefined ? { fitting_allowance_pct: wire.fitting_allowance_pct } : {}),
    ...(wire.static_balancing_loss_ft !== undefined ? { static_balancing_loss_ft: wire.static_balancing_loss_ft } : {}),
    ...(wire.pump_efficiency !== undefined ? { pump_efficiency: wire.pump_efficiency } : {}),
    ...(wire.operating_hours_per_day !== undefined ? { operating_hours_per_day: wire.operating_hours_per_day } : {}),
    ...(wire.return_pipe_size_in !== undefined ? { return_pipe_size_in: wire.return_pipe_size_in } : {}),
    ...(wire.return_pipe_material !== undefined ? { return_pipe_material: wire.return_pipe_material } : {}),
    ...(wire.provided_pump_gpm !== undefined ? { provided_pump_gpm: wire.provided_pump_gpm } : {}),
    ...(wire.provided_pump_head_ft !== undefined ? { provided_pump_head_ft: wire.provided_pump_head_ft } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  const encoded = JSON.stringify(wire.segments);
  if (encoded.length <= CALC_OPTION_LENGTH) options.segments_json = encoded;
  else Object.assign(options, optionPieces("segments_json_", encoded));
  return { template: DHW_RECIRC_CALC_ID, options };
}
