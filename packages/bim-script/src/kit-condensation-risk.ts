// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.condensationRisk` and `mechanical.condensationRiskBlock`:
 * ISO 13788 / ASHRAE Handbook—Fundamentals Ch. 25 Glaser steady-state
 * interstitial condensation, interior surface mold risk, and dew-point profile
 * calculator and live sheet block helper.
 *
 * Keeps `@permitzip/bim-script` free of Mechanical pack imports by invoking
 * the registered `mech.condensation_risk` calc and emitting flat sheet options
 * compatible with `CALC_SHEET_POINT` (`mech.condensation_risk`).
 */

export const CONDENSATION_RISK_CALC_ID = "mech.condensation_risk" as const;

/** One envelope layer ordered from interior to exterior, for `mechanical.condensationRisk`. */
export interface CondensationRiskLayerSpec {
  /** Material name (e.g. `"Gypsum board"`, `"Mineral wool insulation"`). */
  readonly name: string;
  /** Layer thickness: a length `Measure` (e.g. `units.mm(140)` or `units.in(5.5)`) or finite number in mm. */
  readonly thickness: Measure | number;
  /** Thermal conductivity λ in W/(m·K). Provide this or `rValueM2KW`. */
  readonly thermalConductivityWMK?: number;
  /** Explicit thermal resistance R = d/λ in m²·K/W. Provide this or `thermalConductivityWMK`. */
  readonly rValueM2KW?: number;
  /** Dimensionless water vapor diffusion resistance factor μ (>= 1, giving sd = μ·d). Provide this or `sdM`. */
  readonly mu?: number;
  /** Explicit equivalent air layer thickness sd in meters (>= 0, e.g. `50` for a PE vapor retarder). Provide this or `mu`. */
  readonly sdM?: number;
  /** Material thermal and vapor property citation (e.g. `"ISO 10456:2007 Table 3"`). */
  readonly source?: string;
}

/** Inputs for `mechanical.condensationRisk` (ISO 13788 / ASHRAE Ch. 25 Glaser method). */
export interface CondensationRiskSpec {
  /** Optional wall or roof assembly name for reporting. */
  readonly assemblyName?: string;
  /** Optional design climate and assembly source basis note. */
  readonly basis?: string;
  /** Interior air dry-bulb temperature Ti: a temperature `Measure` or finite number in °C. */
  readonly interiorTemp: Measure | number;
  /** Interior air relative humidity φi (0–100%). */
  readonly interiorRhPct: number;
  /** Exterior air dry-bulb temperature Te: a temperature `Measure` or finite number in °C. */
  readonly exteriorTemp: Measure | number;
  /** Exterior air relative humidity φe (0–100%). */
  readonly exteriorRhPct: number;
  /** Interior surface thermal resistance R_si in m²·K/W (default `0.13` per ISO 6946 Table 7 horizontal heat flow). */
  readonly rSiM2KW?: number;
  /** Exterior surface thermal resistance R_se in m²·K/W (default `0.04` per ISO 6946 Table 7 horizontal heat flow). */
  readonly rSeM2KW?: number;
  /** Interior surface equivalent air layer thickness sd_si in meters (default `0` per ISO 13788 §6.2). */
  readonly sdSiM?: number;
  /** Exterior surface equivalent air layer thickness sd_se in meters (default `0` per ISO 13788 §6.2). */
  readonly sdSeM?: number;
  /** Ordered envelope layers from interior (index 0) to exterior (1–20 layers). */
  readonly layers: readonly CondensationRiskLayerSpec[];
  /** Optional steady-state condensation duration in hours (e.g. `1440` for 60 days) to compute accumulated moisture in g/m². */
  readonly condensationDurationHours?: number;
}

/** Inputs for `mechanical.condensationRiskBlock`: same as `CondensationRiskSpec` plus optional sheet title `mark`. */
export interface CondensationRiskBlockSpec extends CondensationRiskSpec {
  /** Optional short assembly mark appended to the calculation sheet block title (e.g. `"W-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface CondensationRiskBlock {
  readonly template: "mech.condensation_risk";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_OPTIONS = knownOptionKeys<CondensationRiskSpec>({
  assemblyName: true,
  basis: true,
  interiorTemp: true,
  interiorRhPct: true,
  exteriorTemp: true,
  exteriorRhPct: true,
  rSiM2KW: true,
  rSeM2KW: true,
  sdSiM: true,
  sdSeM: true,
  layers: true,
  condensationDurationHours: true,
});

const BLOCK_OPTIONS = knownOptionKeys<CondensationRiskBlockSpec>({
  assemblyName: true,
  basis: true,
  interiorTemp: true,
  interiorRhPct: true,
  exteriorTemp: true,
  exteriorRhPct: true,
  rSiM2KW: true,
  rSeM2KW: true,
  sdSiM: true,
  sdSeM: true,
  layers: true,
  condensationDurationHours: true,
  mark: true,
});

const LAYER_OPTIONS = knownOptionKeys<CondensationRiskLayerSpec>({
  name: true,
  thickness: true,
  thermalConductivityWMK: true,
  rValueM2KW: true,
  mu: true,
  sdM: true,
  source: true,
});

function tempC(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in °C.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "temperature") {
    throw new ScriptRunError(`${helper}: ${what} must be a temperature measure (e.g. units.of("temperature", 20, "degC")) or a number in °C.`);
  }
  return Math.round(measureIn(value, "degC") * 1e6) / 1e6;
}

function thicknessMm(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in mm.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.mm(140)) or a number in mm.`);
  }
  return Math.round(measureIn(value, "mm") * 1e6) / 1e6;
}

interface WireLayer {
  readonly name: string;
  readonly thickness_mm: number;
  readonly thermal_conductivity_w_mk?: number;
  readonly r_value_m2k_w?: number;
  readonly mu?: number;
  readonly sd_m?: number;
  readonly source?: string;
}

interface WireInputs {
  readonly assembly_name?: string;
  readonly basis?: string;
  readonly interior_temp_c: number;
  readonly interior_rh_pct: number;
  readonly exterior_temp_c: number;
  readonly exterior_rh_pct: number;
  readonly r_si_m2k_w?: number;
  readonly r_se_m2k_w?: number;
  readonly sd_si_m?: number;
  readonly sd_se_m?: number;
  readonly layers: readonly WireLayer[];
  readonly condensation_duration_hours?: number;
}

function normalizeWireInputs(spec: CondensationRiskSpec, helper: string): WireInputs {
  if (!isReadonlyArray(spec.layers) || spec.layers.length === 0) {
    throw new ScriptRunError(`${helper}: layers must be a non-empty array of 1–20 envelope layers (interior to exterior).`);
  }
  if (spec.layers.length > 20) {
    throw new ScriptRunError(`${helper}: at most 20 envelope layers are supported (got ${spec.layers.length}).`);
  }
  const layers: WireLayer[] = spec.layers.map((layer: CondensationRiskLayerSpec, idx): WireLayer => {
    assertKnownOptions(layer, LAYER_OPTIONS, `${helper}.layers[${idx}]`);
    const mm = thicknessMm(layer.thickness, `layers[${idx}].thickness`, helper);
    return {
      name: layer.name,
      thickness_mm: mm,
      ...(layer.thermalConductivityWMK !== undefined ? { thermal_conductivity_w_mk: layer.thermalConductivityWMK } : {}),
      ...(layer.rValueM2KW !== undefined ? { r_value_m2k_w: layer.rValueM2KW } : {}),
      ...(layer.mu !== undefined ? { mu: layer.mu } : {}),
      ...(layer.sdM !== undefined ? { sd_m: layer.sdM } : {}),
      ...(layer.source !== undefined ? { source: layer.source } : {}),
    };
  });

  return {
    ...(spec.assemblyName !== undefined ? { assembly_name: spec.assemblyName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    interior_temp_c: tempC(spec.interiorTemp, "interiorTemp", helper),
    interior_rh_pct: spec.interiorRhPct,
    exterior_temp_c: tempC(spec.exteriorTemp, "exteriorTemp", helper),
    exterior_rh_pct: spec.exteriorRhPct,
    ...(spec.rSiM2KW !== undefined ? { r_si_m2k_w: spec.rSiM2KW } : {}),
    ...(spec.rSeM2KW !== undefined ? { r_se_m2k_w: spec.rSeM2KW } : {}),
    ...(spec.sdSiM !== undefined ? { sd_si_m: spec.sdSiM } : {}),
    ...(spec.sdSeM !== undefined ? { sd_se_m: spec.sdSeM } : {}),
    layers,
    ...(spec.condensationDurationHours !== undefined
      ? { condensation_duration_hours: spec.condensationDurationHours }
      : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!Number.isFinite(wire.interior_temp_c) || wire.interior_temp_c < -100 || wire.interior_temp_c > 200) {
    throw new ScriptRunError(`${helper}: interiorTemp must be between -100 °C and 200 °C.`);
  }
  if (!Number.isFinite(wire.exterior_temp_c) || wire.exterior_temp_c < -100 || wire.exterior_temp_c > 200) {
    throw new ScriptRunError(`${helper}: exteriorTemp must be between -100 °C and 200 °C.`);
  }
  if (!Number.isFinite(wire.interior_rh_pct) || wire.interior_rh_pct < 0 || wire.interior_rh_pct > 100) {
    throw new ScriptRunError(`${helper}: interiorRhPct must be between 0 and 100.`);
  }
  if (!Number.isFinite(wire.exterior_rh_pct) || wire.exterior_rh_pct < 0 || wire.exterior_rh_pct > 100) {
    throw new ScriptRunError(`${helper}: exteriorRhPct must be between 0 and 100.`);
  }
  if (wire.r_si_m2k_w !== undefined && (!Number.isFinite(wire.r_si_m2k_w) || wire.r_si_m2k_w <= 0)) {
    throw new ScriptRunError(`${helper}: rSiM2KW must be positive.`);
  }
  if (wire.r_se_m2k_w !== undefined && (!Number.isFinite(wire.r_se_m2k_w) || wire.r_se_m2k_w <= 0)) {
    throw new ScriptRunError(`${helper}: rSeM2KW must be positive.`);
  }
  if (wire.sd_si_m !== undefined && (!Number.isFinite(wire.sd_si_m) || wire.sd_si_m < 0)) {
    throw new ScriptRunError(`${helper}: sdSiM must be >= 0.`);
  }
  if (wire.sd_se_m !== undefined && (!Number.isFinite(wire.sd_se_m) || wire.sd_se_m < 0)) {
    throw new ScriptRunError(`${helper}: sdSeM must be >= 0.`);
  }
  if (
    wire.condensation_duration_hours !== undefined &&
    (!Number.isFinite(wire.condensation_duration_hours) || wire.condensation_duration_hours <= 0)
  ) {
    throw new ScriptRunError(`${helper}: condensationDurationHours must be positive.`);
  }
  let totalSd = (wire.sd_si_m ?? 0) + (wire.sd_se_m ?? 0);
  for (let i = 0; i < wire.layers.length; i++) {
    const l = wire.layers[i];
    if (!l) continue;
    if (typeof l.name !== "string" || l.name.trim().length === 0) {
      throw new ScriptRunError(`${helper}: layers[${i}].name must be a non-empty string.`);
    }
    if (!Number.isFinite(l.thickness_mm) || l.thickness_mm <= 0) {
      throw new ScriptRunError(`${helper}: layers[${i}].thickness must be positive.`);
    }
    if (l.thermal_conductivity_w_mk === undefined && l.r_value_m2k_w === undefined) {
      throw new ScriptRunError(`${helper}: layers[${i}] must specify thermalConductivityWMK or rValueM2KW.`);
    }
    if (l.thermal_conductivity_w_mk !== undefined && (!Number.isFinite(l.thermal_conductivity_w_mk) || l.thermal_conductivity_w_mk <= 0)) {
      throw new ScriptRunError(`${helper}: layers[${i}].thermalConductivityWMK must be positive.`);
    }
    if (l.r_value_m2k_w !== undefined && (!Number.isFinite(l.r_value_m2k_w) || l.r_value_m2k_w <= 0)) {
      throw new ScriptRunError(`${helper}: layers[${i}].rValueM2KW must be positive.`);
    }
    if (l.mu === undefined && l.sd_m === undefined) {
      throw new ScriptRunError(`${helper}: layers[${i}] must specify mu or sdM.`);
    }
    if (l.mu !== undefined && (!Number.isFinite(l.mu) || l.mu < 1)) {
      throw new ScriptRunError(`${helper}: layers[${i}].mu must be >= 1.`);
    }
    if (l.sd_m !== undefined && (!Number.isFinite(l.sd_m) || l.sd_m < 0)) {
      throw new ScriptRunError(`${helper}: layers[${i}].sdM must be >= 0.`);
    }
    totalSd += l.sd_m ?? (l.mu ?? 0) * (l.thickness_mm / 1000);
  }
  if (!Number.isFinite(totalSd) || totalSd <= 0) {
    throw new ScriptRunError(`${helper}: total assembly vapor diffusion thickness Sd must be > 0 m.`);
  }
}

/**
 * `mechanical.condensationRisk`: runs `mech.condensation_risk` (ISO 13788 /
 * ASHRAE Ch. 25 Glaser interstitial condensation, dew-point profile, and
 * interior surface mold risk). Edits nothing.
 */
export function condensationRisk(ctx: ScriptContext, spec: CondensationRiskSpec): RunResult {
  const helper = "mechanical.condensationRisk";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: CONDENSATION_RISK_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.condensationRiskBlock`: builds a live calculation sheet block
 * payload (`{ template: "mech.condensation_risk", options }`) for
 * `documents.placeCalcBlock`, chunking `layers_json` automatically when over
 * `CALC_OPTION_LENGTH`.
 */
export function condensationRiskBlock(spec: CondensationRiskBlockSpec): CondensationRiskBlock {
  const helper = "mechanical.condensationRiskBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number> = {
    interior_temp_c: wire.interior_temp_c,
    interior_rh_pct: wire.interior_rh_pct,
    exterior_temp_c: wire.exterior_temp_c,
    exterior_rh_pct: wire.exterior_rh_pct,
    ...(wire.r_si_m2k_w !== undefined ? { r_si_m2k_w: wire.r_si_m2k_w } : {}),
    ...(wire.r_se_m2k_w !== undefined ? { r_se_m2k_w: wire.r_se_m2k_w } : {}),
    ...(wire.sd_si_m !== undefined ? { sd_si_m: wire.sd_si_m } : {}),
    ...(wire.sd_se_m !== undefined ? { sd_se_m: wire.sd_se_m } : {}),
    ...(wire.condensation_duration_hours !== undefined
      ? { condensation_duration_hours: wire.condensation_duration_hours }
      : {}),
    ...(wire.assembly_name !== undefined ? { assembly_name: wire.assembly_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  const encoded = JSON.stringify(wire.layers);
  if (encoded.length <= CALC_OPTION_LENGTH) options.layers_json = encoded;
  else Object.assign(options, optionPieces("layers_json_", encoded));
  return { template: CONDENSATION_RISK_CALC_ID, options };
}
