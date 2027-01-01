// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `electrical.lightningNfpa780` and `electrical.lightningNfpa780Block`:
 * NFPA 780-2023 Annex L Lightning Protection System (LPS) risk assessment &
 * Chapter 4 rolling-sphere, air terminal, and down-conductor sizing helper
 * and live calculation sheet block builder.
 *
 * Keeps `@permitzip/bim-script` decoupled from the Electrical pack solver by
 * invoking the registered `electrical.lightning_nfpa780` calc and emitting
 * flat sheet options compatible with `CALC_SHEET_POINT`.
 */

export const LIGHTNING_NFPA780_CALC_ID = "electrical.lightning_nfpa780" as const;

export type LightningLocationClass = "surrounded_taller" | "surrounded_equal" | "isolated" | "hilltop";
export type LightningConstructionClass =
  | "steel_frame_metal_roof"
  | "reinforced_concrete"
  | "masonry_combustible_roof"
  | "wood_frame_metal_roof"
  | "wood_frame_combustible_roof";
export type LightningContentsClass =
  | "low_value_nonflammable"
  | "standard"
  | "high_value_combustible"
  | "exceptional_or_hazardous";
export type LightningOccupancyClass = "unoccupied" | "normally_occupied" | "difficult_to_evacuate";
export type LightningConsequenceClass =
  | "continuity_not_required"
  | "continuity_required"
  | "environmental_hazard";
export type LightningSystemClass = "class_i" | "class_ii";
export type LightningConductorMaterial = "copper" | "aluminum";

/** Inputs for `electrical.lightningNfpa780` (NFPA 780-2023 Annex L & Ch. 4). */
export interface LightningNfpa780Spec {
  /** Optional structure or building name for reporting. */
  readonly structureName?: string;
  /** Optional flash density map source and design assumptions note. */
  readonly basis?: string;
  /** Structure length L: length `Measure` (e.g. `units.ft(200)`) or positive number in feet. */
  readonly length: Measure | number;
  /** Structure width W: length `Measure` (e.g. `units.ft(120)`) or positive number in feet. */
  readonly width: Measure | number;
  /** Structure height H: length `Measure` (e.g. `units.ft(40)`) or positive number in feet. */
  readonly height: Measure | number;
  /** Local cloud-to-ground lightning flash density Ng in flashes/(km²·yr). */
  readonly flashDensityNg: number;
  /** NFPA 780 Table L.4.2 relative location class (sets C1: 0.25, 0.5, 1.0, or 2.0). Provide this or `locationFactorC1`. */
  readonly locationClass?: LightningLocationClass;
  /** Explicit NFPA 780 Table L.4.2 location coefficient C1 (0.25–2.0). Provide this or `locationClass`. */
  readonly locationFactorC1?: number;
  /** NFPA 780 Table L.5.1 construction class (sets C2: 0.5–2.5). Provide this or `constructionFactorC2`. */
  readonly constructionClass?: LightningConstructionClass;
  /** Explicit NFPA 780 Table L.5.1 construction coefficient C2 (0.5–2.5). Provide this or `constructionClass`. */
  readonly constructionFactorC2?: number;
  /** NFPA 780 Table L.5.2 contents class (sets C3: 0.5–3.0). Provide this or `contentsFactorC3`. */
  readonly contentsClass?: LightningContentsClass;
  /** Explicit NFPA 780 Table L.5.2 contents coefficient C3 (0.5–3.0). Provide this or `contentsClass`. */
  readonly contentsFactorC3?: number;
  /** NFPA 780 Table L.5.3 occupancy class (sets C4: 0.5–3.0). Provide this or `occupancyFactorC4`. */
  readonly occupancyClass?: LightningOccupancyClass;
  /** Explicit NFPA 780 Table L.5.3 occupancy coefficient C4 (0.5–3.0). Provide this or `occupancyClass`. */
  readonly occupancyFactorC4?: number;
  /** NFPA 780 Table L.5.4 consequence class (sets C5: 1.0, 5.0, or 10.0). Provide this or `consequenceFactorC5`. */
  readonly consequenceClass?: LightningConsequenceClass;
  /** Explicit NFPA 780 Table L.5.4 consequence coefficient C5 (1.0–10.0). Provide this or `consequenceClass`. */
  readonly consequenceFactorC5?: number;
  /** True for flammable vapors, gases, or explosives (reduces rolling-sphere radius Rs from 150 ft to 100 ft per §7.3.2). */
  readonly hazardousContents?: boolean;
  /** Whether an NFPA 780 Chapter 4 Lightning Protection System is provided (default false). */
  readonly lpsProvided?: boolean;
  /** Selected protection class: `"class_i"` (H <= 75 ft) or `"class_ii"` (required when H > 75 ft per §4.1.1.2). */
  readonly systemClass?: LightningSystemClass;
  /** Main lightning conductor material (`"copper"` default or `"aluminum"`). */
  readonly conductorMaterial?: LightningConductorMaterial;
  /** Provided main conductor cross-sectional area in circular mils (checked against Table 4.1.1.1.1 / 4.1.1.1.2). */
  readonly conductorSizeCmil?: number;
  /** Number of perimeter down conductors provided (checked against §4.9.10 minimum max(2, ceil(perimeter/100))). */
  readonly downConductorsProvided?: number;
  /** Air terminal tip height: length `Measure` (e.g. `units.in(12)`) or positive number in inches (min 10 in; >=24 in allows 25 ft spacing). */
  readonly airTerminalHeight?: Measure | number;
  /** Provided perimeter/ridge air terminal spacing: length `Measure` or number in feet (max 20 ft for <24 in tips, 25 ft for >=24 in tips). */
  readonly perimeterTerminalSpacing?: Measure | number;
  /** Provided mid-roof air terminal grid spacing: length `Measure` or number in feet (max 50 ft per §4.8.2.4). */
  readonly midRoofTerminalSpacing?: Measure | number;
  /** Provided air terminal setback from roof ridge/edge: length `Measure` or number in feet (max 2 ft per §4.8.2.1). */
  readonly edgeSetback?: Measure | number;
  /** Whether NFPA 780 §4.20 Surge Protective Devices (SPDs) are provided at incoming power and signaling service entrances. */
  readonly spdProvided?: boolean;
  /** Whether NFPA 780 §4.14 / §4.18 common grounding electrode & potential equalization bonding is provided. */
  readonly potentialEqualizationBonded?: boolean;
}

/** Inputs for `electrical.lightningNfpa780Block`: same as `LightningNfpa780Spec` plus optional sheet title `mark`. */
export interface LightningNfpa780BlockSpec extends LightningNfpa780Spec {
  /** Optional short structure mark appended to the calculation sheet block title (e.g. `"BLDG-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface LightningNfpa780Block {
  readonly template: "electrical.lightning_nfpa780";
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const SPEC_OPTIONS = knownOptionKeys<LightningNfpa780Spec>({
  structureName: true,
  basis: true,
  length: true,
  width: true,
  height: true,
  flashDensityNg: true,
  locationClass: true,
  locationFactorC1: true,
  constructionClass: true,
  constructionFactorC2: true,
  contentsClass: true,
  contentsFactorC3: true,
  occupancyClass: true,
  occupancyFactorC4: true,
  consequenceClass: true,
  consequenceFactorC5: true,
  hazardousContents: true,
  lpsProvided: true,
  systemClass: true,
  conductorMaterial: true,
  conductorSizeCmil: true,
  downConductorsProvided: true,
  airTerminalHeight: true,
  perimeterTerminalSpacing: true,
  midRoofTerminalSpacing: true,
  edgeSetback: true,
  spdProvided: true,
  potentialEqualizationBonded: true,
});

const BLOCK_OPTIONS = knownOptionKeys<LightningNfpa780BlockSpec>({
  structureName: true,
  basis: true,
  length: true,
  width: true,
  height: true,
  flashDensityNg: true,
  locationClass: true,
  locationFactorC1: true,
  constructionClass: true,
  constructionFactorC2: true,
  contentsClass: true,
  contentsFactorC3: true,
  occupancyClass: true,
  occupancyFactorC4: true,
  consequenceClass: true,
  consequenceFactorC5: true,
  hazardousContents: true,
  lpsProvided: true,
  systemClass: true,
  conductorMaterial: true,
  conductorSizeCmil: true,
  downConductorsProvided: true,
  airTerminalHeight: true,
  perimeterTerminalSpacing: true,
  midRoofTerminalSpacing: true,
  edgeSetback: true,
  spdProvided: true,
  potentialEqualizationBonded: true,
  mark: true,
});

const LOCATION_C1: Readonly<Record<LightningLocationClass, number>> = {
  surrounded_taller: 0.25,
  surrounded_equal: 0.5,
  isolated: 1.0,
  hilltop: 2.0,
};

const CONSTRUCTION_C2: Readonly<Record<LightningConstructionClass, number>> = {
  steel_frame_metal_roof: 0.5,
  reinforced_concrete: 1.0,
  masonry_combustible_roof: 1.5,
  wood_frame_metal_roof: 2.0,
  wood_frame_combustible_roof: 2.5,
};

const CONTENTS_C3: Readonly<Record<LightningContentsClass, number>> = {
  low_value_nonflammable: 0.5,
  standard: 1.0,
  high_value_combustible: 2.0,
  exceptional_or_hazardous: 3.0,
};

const OCCUPANCY_C4: Readonly<Record<LightningOccupancyClass, number>> = {
  unoccupied: 0.5,
  normally_occupied: 1.0,
  difficult_to_evacuate: 3.0,
};

const CONSEQUENCE_C5: Readonly<Record<LightningConsequenceClass, number>> = {
  continuity_not_required: 1.0,
  continuity_required: 5.0,
  environmental_hazard: 10.0,
};

function lengthInUnit(value: Measure | number, unit: "ft" | "in", what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ${unit}.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.${unit}(...)) or a finite number in ${unit}.`);
  }
  return Math.round(measureIn(value, unit) * 1e6) / 1e6;
}

interface WireInputs {
  readonly structure_name?: string;
  readonly basis?: string;
  readonly length_ft: number;
  readonly width_ft: number;
  readonly height_ft: number;
  readonly flash_density_ng: number;
  readonly location_class?: LightningLocationClass;
  readonly location_factor_c1?: number;
  readonly construction_class?: LightningConstructionClass;
  readonly construction_factor_c2?: number;
  readonly contents_class?: LightningContentsClass;
  readonly contents_factor_c3?: number;
  readonly occupancy_class?: LightningOccupancyClass;
  readonly occupancy_factor_c4?: number;
  readonly consequence_class?: LightningConsequenceClass;
  readonly consequence_factor_c5?: number;
  readonly hazardous_contents?: boolean;
  readonly lps_provided?: boolean;
  readonly system_class?: LightningSystemClass;
  readonly conductor_material?: LightningConductorMaterial;
  readonly conductor_size_cmil?: number;
  readonly down_conductors_provided?: number;
  readonly air_terminal_height_in?: number;
  readonly perimeter_terminal_spacing_ft?: number;
  readonly mid_roof_terminal_spacing_ft?: number;
  readonly edge_setback_ft?: number;
  readonly spd_provided?: boolean;
  readonly potential_equalization_bonded?: boolean;
}

function normalizeWireInputs(spec: LightningNfpa780Spec, helper: string): WireInputs {
  return {
    ...(spec.structureName !== undefined ? { structure_name: spec.structureName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    length_ft: lengthInUnit(spec.length, "ft", "length", helper),
    width_ft: lengthInUnit(spec.width, "ft", "width", helper),
    height_ft: lengthInUnit(spec.height, "ft", "height", helper),
    flash_density_ng: spec.flashDensityNg,
    ...(spec.locationClass !== undefined ? { location_class: spec.locationClass } : {}),
    ...(spec.locationFactorC1 !== undefined ? { location_factor_c1: spec.locationFactorC1 } : {}),
    ...(spec.constructionClass !== undefined ? { construction_class: spec.constructionClass } : {}),
    ...(spec.constructionFactorC2 !== undefined ? { construction_factor_c2: spec.constructionFactorC2 } : {}),
    ...(spec.contentsClass !== undefined ? { contents_class: spec.contentsClass } : {}),
    ...(spec.contentsFactorC3 !== undefined ? { contents_factor_c3: spec.contentsFactorC3 } : {}),
    ...(spec.occupancyClass !== undefined ? { occupancy_class: spec.occupancyClass } : {}),
    ...(spec.occupancyFactorC4 !== undefined ? { occupancy_factor_c4: spec.occupancyFactorC4 } : {}),
    ...(spec.consequenceClass !== undefined ? { consequence_class: spec.consequenceClass } : {}),
    ...(spec.consequenceFactorC5 !== undefined ? { consequence_factor_c5: spec.consequenceFactorC5 } : {}),
    ...(spec.hazardousContents !== undefined ? { hazardous_contents: spec.hazardousContents } : {}),
    ...(spec.lpsProvided !== undefined ? { lps_provided: spec.lpsProvided } : {}),
    ...(spec.systemClass !== undefined ? { system_class: spec.systemClass } : {}),
    ...(spec.conductorMaterial !== undefined ? { conductor_material: spec.conductorMaterial } : {}),
    ...(spec.conductorSizeCmil !== undefined ? { conductor_size_cmil: spec.conductorSizeCmil } : {}),
    ...(spec.downConductorsProvided !== undefined ? { down_conductors_provided: spec.downConductorsProvided } : {}),
    ...(spec.airTerminalHeight !== undefined
      ? { air_terminal_height_in: lengthInUnit(spec.airTerminalHeight, "in", "airTerminalHeight", helper) }
      : {}),
    ...(spec.perimeterTerminalSpacing !== undefined
      ? { perimeter_terminal_spacing_ft: lengthInUnit(spec.perimeterTerminalSpacing, "ft", "perimeterTerminalSpacing", helper) }
      : {}),
    ...(spec.midRoofTerminalSpacing !== undefined
      ? { mid_roof_terminal_spacing_ft: lengthInUnit(spec.midRoofTerminalSpacing, "ft", "midRoofTerminalSpacing", helper) }
      : {}),
    ...(spec.edgeSetback !== undefined
      ? { edge_setback_ft: lengthInUnit(spec.edgeSetback, "ft", "edgeSetback", helper) }
      : {}),
    ...(spec.spdProvided !== undefined ? { spd_provided: spec.spdProvided } : {}),
    ...(spec.potentialEqualizationBonded !== undefined
      ? { potential_equalization_bonded: spec.potentialEqualizationBonded }
      : {}),
  };
}

function validateCoeffPair<T extends string>(
  cls: T | undefined,
  factor: number | undefined,
  table: Readonly<Record<T, number>>,
  min: number,
  max: number,
  clsName: string,
  factorName: string,
  helper: string,
): void {
  if (cls === undefined && factor === undefined) {
    throw new ScriptRunError(`${helper}: specify ${factorName} or ${clsName}.`);
  }
  if (cls !== undefined && !(cls in table)) {
    throw new ScriptRunError(`${helper}: unknown ${clsName} "${String(cls)}".`);
  }
  if (factor !== undefined && (!Number.isFinite(factor) || factor < min || factor > max)) {
    throw new ScriptRunError(`${helper}: ${factorName} must be between ${min} and ${max}.`);
  }
  if (cls !== undefined && factor !== undefined && Math.abs(table[cls] - factor) > 1e-6) {
    throw new ScriptRunError(`${helper}: conflicting ${clsName} ("${cls}" -> ${table[cls]}) and ${factorName} (${factor}).`);
  }
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!Number.isFinite(wire.length_ft) || wire.length_ft <= 0 || wire.length_ft > 10_000) {
    throw new ScriptRunError(`${helper}: length must be > 0 ft and <= 10,000 ft.`);
  }
  if (!Number.isFinite(wire.width_ft) || wire.width_ft <= 0 || wire.width_ft > 10_000) {
    throw new ScriptRunError(`${helper}: width must be > 0 ft and <= 10,000 ft.`);
  }
  if (!Number.isFinite(wire.height_ft) || wire.height_ft <= 0 || wire.height_ft > 3_000) {
    throw new ScriptRunError(`${helper}: height must be > 0 ft and <= 3,000 ft.`);
  }
  if (!Number.isFinite(wire.flash_density_ng) || wire.flash_density_ng <= 0 || wire.flash_density_ng > 100) {
    throw new ScriptRunError(`${helper}: flashDensityNg must be > 0 and <= 100 flashes/(km²·yr).`);
  }
  validateCoeffPair(wire.location_class, wire.location_factor_c1, LOCATION_C1, 0.25, 2.0, "locationClass", "locationFactorC1", helper);
  validateCoeffPair(wire.construction_class, wire.construction_factor_c2, CONSTRUCTION_C2, 0.5, 2.5, "constructionClass", "constructionFactorC2", helper);
  validateCoeffPair(wire.contents_class, wire.contents_factor_c3, CONTENTS_C3, 0.5, 3.0, "contentsClass", "contentsFactorC3", helper);
  validateCoeffPair(wire.occupancy_class, wire.occupancy_factor_c4, OCCUPANCY_C4, 0.5, 3.0, "occupancyClass", "occupancyFactorC4", helper);
  validateCoeffPair(wire.consequence_class, wire.consequence_factor_c5, CONSEQUENCE_C5, 1.0, 10.0, "consequenceClass", "consequenceFactorC5", helper);
  if (wire.system_class !== undefined && wire.system_class !== "class_i" && wire.system_class !== "class_ii") {
    throw new ScriptRunError(`${helper}: systemClass must be "class_i" or "class_ii".`);
  }
  if (wire.conductor_material !== undefined && wire.conductor_material !== "copper" && wire.conductor_material !== "aluminum") {
    throw new ScriptRunError(`${helper}: conductorMaterial must be "copper" or "aluminum".`);
  }
  if (wire.conductor_size_cmil !== undefined && (!Number.isFinite(wire.conductor_size_cmil) || wire.conductor_size_cmil <= 0)) {
    throw new ScriptRunError(`${helper}: conductorSizeCmil must be positive.`);
  }
  if (wire.down_conductors_provided !== undefined && (!Number.isInteger(wire.down_conductors_provided) || wire.down_conductors_provided < 0)) {
    throw new ScriptRunError(`${helper}: downConductorsProvided must be an integer >= 0.`);
  }
  if (wire.air_terminal_height_in !== undefined && (!Number.isFinite(wire.air_terminal_height_in) || wire.air_terminal_height_in <= 0)) {
    throw new ScriptRunError(`${helper}: airTerminalHeight must be positive.`);
  }
  if (wire.perimeter_terminal_spacing_ft !== undefined && (!Number.isFinite(wire.perimeter_terminal_spacing_ft) || wire.perimeter_terminal_spacing_ft <= 0)) {
    throw new ScriptRunError(`${helper}: perimeterTerminalSpacing must be positive.`);
  }
  if (wire.mid_roof_terminal_spacing_ft !== undefined && (!Number.isFinite(wire.mid_roof_terminal_spacing_ft) || wire.mid_roof_terminal_spacing_ft <= 0)) {
    throw new ScriptRunError(`${helper}: midRoofTerminalSpacing must be positive.`);
  }
  if (wire.edge_setback_ft !== undefined && (!Number.isFinite(wire.edge_setback_ft) || wire.edge_setback_ft < 0)) {
    throw new ScriptRunError(`${helper}: edgeSetback must be >= 0.`);
  }
}

/**
 * `electrical.lightningNfpa780`: runs `electrical.lightning_nfpa780`
 * (NFPA 780-2023 Annex L risk assessment and Chapter 4 rolling-sphere,
 * air terminal, and down-conductor sizing). Edits nothing.
 */
export function lightningNfpa780(ctx: ScriptContext, spec: LightningNfpa780Spec): RunResult {
  const helper = "electrical.lightningNfpa780";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: LIGHTNING_NFPA780_CALC_ID,
    inputs,
  });
}

/**
 * `electrical.lightningNfpa780Block`: builds a live calculation sheet block
 * payload (`{ template: "electrical.lightning_nfpa780", options }`) for
 * `documents.placeCalcBlock`.
 */
export function lightningNfpa780Block(spec: LightningNfpa780BlockSpec): LightningNfpa780Block {
  const helper = "electrical.lightningNfpa780Block";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(wire)) {
    if (value !== undefined) options[key] = value as string | number | boolean;
  }
  if (spec.mark !== undefined) options.mark = spec.mark;
  return { template: LIGHTNING_NFPA780_CALC_ID, options };
}
