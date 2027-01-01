// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.kitchenHoodExhaust` and `mechanical.kitchenHoodBlock`:
 * IMC 2021 §506–§508 / NFPA 96 / ASHRAE Applications Ch. 34 commercial kitchen
 * exhaust hood, grease duct velocity & welded steel sizing, makeup air balance,
 * 10 °F tempering compliance, and ASHRAE 90.1-2022 §6.5.7.1 DCKV trigger helper
 * and live calculation sheet block builder.
 *
 * Keeps `@permitzip/bim-script` free of Mechanical pack imports by invoking
 * the registered `mech.kitchen_hood_exhaust` calc and emitting flat sheet
 * options compatible with `CALC_SHEET_POINT` (`mech.kitchen_hood_exhaust`).
 */

export const KITCHEN_HOOD_EXHAUST_CALC_ID = "mech.kitchen_hood_exhaust" as const;

export type KitchenHoodType =
  | "type_i_wall_canopy"
  | "type_i_single_island"
  | "type_i_double_island"
  | "type_i_eyebrow"
  | "type_i_backshelf"
  | "type_ii_condensate_heat";

export type KitchenCookingDuty =
  | "light_duty"
  | "medium_duty"
  | "heavy_duty"
  | "extra_heavy_duty";

/** Inputs for `mechanical.kitchenHoodExhaust` (IMC 2021 §506–§508 / NFPA 96 / ASHRAE Ch. 34). */
export interface KitchenHoodExhaustSpec {
  /** Optional hood mark or name for reporting (e.g. `"KH-1 Main Cookline"`). */
  readonly hoodName?: string;
  /** Optional design basis or cooking appliance lineup note. */
  readonly basis?: string;
  /** Commercial kitchen hood type per IMC 2021 §507. */
  readonly hoodType: KitchenHoodType;
  /** Cooking duty category per IMC 2021 §507. */
  readonly dutyCategory: KitchenCookingDuty;
  /** Hood capture length L: a length `Measure` (e.g. `units.ft(12)`) or finite number in ft. */
  readonly hoodLength: Measure | number;
  /** Hood capture depth D: a length `Measure` (e.g. `units.ft(4.5)`) or finite number in ft. */
  readonly hoodDepth: Measure | number;
  /** Side panels alone do not change exhaust. Supply a listed rate for that configuration. */
  readonly sidePanels?: boolean;
  /** Optional UL 710 listed hood exhaust rate override in cfm/ft (per side for double-island hoods). */
  readonly listedExhaustCfmPerFt?: number;
  /** Optional scheduled/actual exhaust fan airflow (cfm) to verify against required exhaust. */
  readonly providedExhaustCfm?: number;
  /** Optional rectangular grease duct width: length `Measure` (e.g. `units.in(18)`) or number in inches. */
  readonly providedDuctWidth?: Measure | number;
  /** Optional rectangular grease duct height: length `Measure` (e.g. `units.in(16)`) or number in inches. */
  readonly providedDuctHeight?: Measure | number;
  /** Optional round grease duct diameter: length `Measure` (e.g. `units.in(20)`) or number in inches. */
  readonly providedDuctDia?: Measure | number;
  /** Target total replacement air percentage of design exhaust when `directMuaCfm` is omitted (default `85`). */
  readonly makeupAirPct?: number;
  /** Conditioned transfer air drawn from adjacent dining/occupied spaces (cfm, default `0`). */
  readonly transferAirCfm?: number;
  /** Explicit direct outdoor makeup air airflow supplied by the MUA unit (cfm). */
  readonly directMuaCfm?: number;
  /** Kitchen space dry-bulb temperature (`Measure` or °F number, default `75` °F). */
  readonly kitchenSpaceTemp?: Measure | number;
  /** Direct MUA supply temperature (`Measure` or °F number, default `kitchenSpaceTemp - 10` °F). */
  readonly muaSupplyTemp?: Measure | number;
  /** Outdoor winter heating design dry-bulb (`Measure` or °F number) for MUA heating tempering load (MBH). */
  readonly outdoorWinterDb?: Measure | number;
  /** Outdoor summer cooling design dry-bulb (`Measure` or °F number) for MUA sensible cooling load (tons). */
  readonly outdoorSummerDb?: Measure | number;
}

/** Inputs for `mechanical.kitchenHoodBlock`: same as `KitchenHoodExhaustSpec` plus optional sheet title `mark`. */
export interface KitchenHoodBlockSpec extends KitchenHoodExhaustSpec {
  /** Optional short hood mark appended to the calculation sheet block title (e.g. `"KH-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface KitchenHoodBlock {
  readonly template: "mech.kitchen_hood_exhaust";
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const VALID_HOOD_TYPES = new Set<string>([
  "type_i_wall_canopy",
  "type_i_single_island",
  "type_i_double_island",
  "type_i_eyebrow",
  "type_i_backshelf",
  "type_ii_condensate_heat",
]);

const VALID_DUTIES = new Set<string>([
  "light_duty",
  "medium_duty",
  "heavy_duty",
  "extra_heavy_duty",
]);

const SPEC_OPTIONS = knownOptionKeys<KitchenHoodExhaustSpec>({
  hoodName: true,
  basis: true,
  hoodType: true,
  dutyCategory: true,
  hoodLength: true,
  hoodDepth: true,
  sidePanels: true,
  listedExhaustCfmPerFt: true,
  providedExhaustCfm: true,
  providedDuctWidth: true,
  providedDuctHeight: true,
  providedDuctDia: true,
  makeupAirPct: true,
  transferAirCfm: true,
  directMuaCfm: true,
  kitchenSpaceTemp: true,
  muaSupplyTemp: true,
  outdoorWinterDb: true,
  outdoorSummerDb: true,
});

const BLOCK_OPTIONS = knownOptionKeys<KitchenHoodBlockSpec>({
  hoodName: true,
  basis: true,
  hoodType: true,
  dutyCategory: true,
  hoodLength: true,
  hoodDepth: true,
  sidePanels: true,
  listedExhaustCfmPerFt: true,
  providedExhaustCfm: true,
  providedDuctWidth: true,
  providedDuctHeight: true,
  providedDuctDia: true,
  makeupAirPct: true,
  transferAirCfm: true,
  directMuaCfm: true,
  kitchenSpaceTemp: true,
  muaSupplyTemp: true,
  outdoorWinterDb: true,
  outdoorSummerDb: true,
  mark: true,
});

function lengthFt(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.ft(12)) or a number in ft.`);
  }
  return Math.round(measureIn(value, "ft") * 1e6) / 1e6;
}

function lengthIn(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in inches.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.in(18)) or a number in inches.`);
  }
  return Math.round(measureIn(value, "in") * 1e6) / 1e6;
}

function tempF(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in °F.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "temperature") {
    throw new ScriptRunError(`${helper}: ${what} must be a temperature measure (e.g. units.of("temperature", 65, "degF")) or a number in °F.`);
  }
  return Math.round(measureIn(value, "degF") * 1e6) / 1e6;
}

interface WireInputs {
  readonly hood_name?: string;
  readonly basis?: string;
  readonly hood_type: KitchenHoodType;
  readonly duty_category: KitchenCookingDuty;
  readonly hood_length_ft: number;
  readonly hood_depth_ft: number;
  readonly side_panels?: boolean;
  readonly listed_exhaust_cfm_per_ft?: number;
  readonly provided_exhaust_cfm?: number;
  readonly provided_duct_width_in?: number;
  readonly provided_duct_height_in?: number;
  readonly provided_duct_dia_in?: number;
  readonly makeup_air_pct?: number;
  readonly transfer_air_cfm?: number;
  readonly direct_mua_cfm?: number;
  readonly kitchen_space_temp_f?: number;
  readonly mua_supply_temp_f?: number;
  readonly outdoor_winter_db_f?: number;
  readonly outdoor_summer_db_f?: number;
}

function normalizeWireInputs(spec: KitchenHoodExhaustSpec, helper: string): WireInputs {
  return {
    ...(spec.hoodName !== undefined ? { hood_name: spec.hoodName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    hood_type: spec.hoodType,
    duty_category: spec.dutyCategory,
    hood_length_ft: lengthFt(spec.hoodLength, "hoodLength", helper),
    hood_depth_ft: lengthFt(spec.hoodDepth, "hoodDepth", helper),
    ...(spec.sidePanels !== undefined ? { side_panels: spec.sidePanels } : {}),
    ...(spec.listedExhaustCfmPerFt !== undefined ? { listed_exhaust_cfm_per_ft: spec.listedExhaustCfmPerFt } : {}),
    ...(spec.providedExhaustCfm !== undefined ? { provided_exhaust_cfm: spec.providedExhaustCfm } : {}),
    ...(spec.providedDuctWidth !== undefined ? { provided_duct_width_in: lengthIn(spec.providedDuctWidth, "providedDuctWidth", helper) } : {}),
    ...(spec.providedDuctHeight !== undefined ? { provided_duct_height_in: lengthIn(spec.providedDuctHeight, "providedDuctHeight", helper) } : {}),
    ...(spec.providedDuctDia !== undefined ? { provided_duct_dia_in: lengthIn(spec.providedDuctDia, "providedDuctDia", helper) } : {}),
    ...(spec.makeupAirPct !== undefined ? { makeup_air_pct: spec.makeupAirPct } : {}),
    ...(spec.transferAirCfm !== undefined ? { transfer_air_cfm: spec.transferAirCfm } : {}),
    ...(spec.directMuaCfm !== undefined ? { direct_mua_cfm: spec.directMuaCfm } : {}),
    ...(spec.kitchenSpaceTemp !== undefined ? { kitchen_space_temp_f: tempF(spec.kitchenSpaceTemp, "kitchenSpaceTemp", helper) } : {}),
    ...(spec.muaSupplyTemp !== undefined ? { mua_supply_temp_f: tempF(spec.muaSupplyTemp, "muaSupplyTemp", helper) } : {}),
    ...(spec.outdoorWinterDb !== undefined ? { outdoor_winter_db_f: tempF(spec.outdoorWinterDb, "outdoorWinterDb", helper) } : {}),
    ...(spec.outdoorSummerDb !== undefined ? { outdoor_summer_db_f: tempF(spec.outdoorSummerDb, "outdoorSummerDb", helper) } : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!VALID_HOOD_TYPES.has(wire.hood_type)) {
    throw new ScriptRunError(`${helper}: invalid hoodType "${String(wire.hood_type)}".`);
  }
  if (!VALID_DUTIES.has(wire.duty_category)) {
    throw new ScriptRunError(`${helper}: invalid dutyCategory "${String(wire.duty_category)}".`);
  }
  if (!Number.isFinite(wire.hood_length_ft) || wire.hood_length_ft <= 0 || wire.hood_length_ft > 100) {
    throw new ScriptRunError(`${helper}: hoodLength must be > 0 and <= 100 ft.`);
  }
  if (!Number.isFinite(wire.hood_depth_ft) || wire.hood_depth_ft <= 0 || wire.hood_depth_ft > 20) {
    throw new ScriptRunError(`${helper}: hoodDepth must be > 0 and <= 20 ft.`);
  }
  const hasW = wire.provided_duct_width_in !== undefined;
  const hasH = wire.provided_duct_height_in !== undefined;
  const hasDia = wire.provided_duct_dia_in !== undefined;
  if (hasW !== hasH) {
    throw new ScriptRunError(`${helper}: provide both providedDuctWidth and providedDuctHeight for a rectangular duct.`);
  }
  if ((hasW || hasH) && hasDia) {
    throw new ScriptRunError(`${helper}: provide either rectangular duct dimensions or providedDuctDia, not both.`);
  }
  if (wire.provided_duct_width_in !== undefined && (!Number.isFinite(wire.provided_duct_width_in) || wire.provided_duct_width_in <= 0 || wire.provided_duct_width_in > 120)) {
    throw new ScriptRunError(`${helper}: providedDuctWidth must be > 0 and <= 120 in.`);
  }
  if (wire.provided_duct_height_in !== undefined && (!Number.isFinite(wire.provided_duct_height_in) || wire.provided_duct_height_in <= 0 || wire.provided_duct_height_in > 120)) {
    throw new ScriptRunError(`${helper}: providedDuctHeight must be > 0 and <= 120 in.`);
  }
  if (wire.provided_duct_dia_in !== undefined && (!Number.isFinite(wire.provided_duct_dia_in) || wire.provided_duct_dia_in <= 0 || wire.provided_duct_dia_in > 120)) {
    throw new ScriptRunError(`${helper}: providedDuctDia must be > 0 and <= 120 in.`);
  }
  if (wire.listed_exhaust_cfm_per_ft !== undefined && (!Number.isFinite(wire.listed_exhaust_cfm_per_ft) || wire.listed_exhaust_cfm_per_ft <= 0 || wire.listed_exhaust_cfm_per_ft > 2000)) {
    throw new ScriptRunError(`${helper}: listedExhaustCfmPerFt must be > 0 and <= 2,000 cfm/ft.`);
  }
  if (wire.provided_exhaust_cfm !== undefined && (!Number.isFinite(wire.provided_exhaust_cfm) || wire.provided_exhaust_cfm <= 0 || wire.provided_exhaust_cfm > 200_000)) {
    throw new ScriptRunError(`${helper}: providedExhaustCfm must be > 0 and <= 200,000 cfm.`);
  }
  if (wire.makeup_air_pct !== undefined && (!Number.isFinite(wire.makeup_air_pct) || wire.makeup_air_pct < 0 || wire.makeup_air_pct > 150)) {
    throw new ScriptRunError(`${helper}: makeupAirPct must be between 0 and 150.`);
  }
  if (wire.transfer_air_cfm !== undefined && (!Number.isFinite(wire.transfer_air_cfm) || wire.transfer_air_cfm < 0 || wire.transfer_air_cfm > 200_000)) {
    throw new ScriptRunError(`${helper}: transferAirCfm must be between 0 and 200,000 cfm.`);
  }
  if (wire.direct_mua_cfm !== undefined && (!Number.isFinite(wire.direct_mua_cfm) || wire.direct_mua_cfm < 0 || wire.direct_mua_cfm > 200_000)) {
    throw new ScriptRunError(`${helper}: directMuaCfm must be between 0 and 200,000 cfm.`);
  }
}

/**
 * `mechanical.kitchenHoodExhaust`: runs `mech.kitchen_hood_exhaust` (IMC 2021
 * §506–§508 / NFPA 96 / ASHRAE Applications Ch. 34 commercial kitchen exhaust
 * hood, grease duct velocity & sizing, makeup air balance, and ASHRAE 90.1
 * §6.5.7.1 DCKV check). Edits nothing.
 */
export function kitchenHoodExhaust(ctx: ScriptContext, spec: KitchenHoodExhaustSpec): RunResult {
  assertKnownOptions(spec, SPEC_OPTIONS, "mechanical.kitchenHoodExhaust");
  const inputs = normalizeWireInputs(spec, "mechanical.kitchenHoodExhaust");
  return ctx.calc({
    calc: KITCHEN_HOOD_EXHAUST_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.kitchenHoodBlock`: builds a live commercial kitchen hood exhaust
 * & makeup air calculation sheet block payload (`{ template: "mech.kitchen_hood_exhaust", options }`)
 * ready for `documents.placeCalcBlock`.
 */
export function kitchenHoodBlock(spec: KitchenHoodBlockSpec): KitchenHoodBlock {
  assertKnownOptions(spec, BLOCK_OPTIONS, "mechanical.kitchenHoodBlock");
  const wire = normalizeWireInputs(spec, "mechanical.kitchenHoodBlock");
  validateBlockWireInputs(wire, "mechanical.kitchenHoodBlock");
  const options: Record<string, string | number | boolean> = {
    hood_type: wire.hood_type,
    duty_category: wire.duty_category,
    hood_length_ft: wire.hood_length_ft,
    hood_depth_ft: wire.hood_depth_ft,
    ...(wire.hood_name !== undefined ? { hood_name: wire.hood_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.side_panels !== undefined ? { side_panels: wire.side_panels } : {}),
    ...(wire.listed_exhaust_cfm_per_ft !== undefined ? { listed_exhaust_cfm_per_ft: wire.listed_exhaust_cfm_per_ft } : {}),
    ...(wire.provided_exhaust_cfm !== undefined ? { provided_exhaust_cfm: wire.provided_exhaust_cfm } : {}),
    ...(wire.provided_duct_width_in !== undefined ? { provided_duct_width_in: wire.provided_duct_width_in } : {}),
    ...(wire.provided_duct_height_in !== undefined ? { provided_duct_height_in: wire.provided_duct_height_in } : {}),
    ...(wire.provided_duct_dia_in !== undefined ? { provided_duct_dia_in: wire.provided_duct_dia_in } : {}),
    ...(wire.makeup_air_pct !== undefined ? { makeup_air_pct: wire.makeup_air_pct } : {}),
    ...(wire.transfer_air_cfm !== undefined ? { transfer_air_cfm: wire.transfer_air_cfm } : {}),
    ...(wire.direct_mua_cfm !== undefined ? { direct_mua_cfm: wire.direct_mua_cfm } : {}),
    ...(wire.kitchen_space_temp_f !== undefined ? { kitchen_space_temp_f: wire.kitchen_space_temp_f } : {}),
    ...(wire.mua_supply_temp_f !== undefined ? { mua_supply_temp_f: wire.mua_supply_temp_f } : {}),
    ...(wire.outdoor_winter_db_f !== undefined ? { outdoor_winter_db_f: wire.outdoor_winter_db_f } : {}),
    ...(wire.outdoor_summer_db_f !== undefined ? { outdoor_summer_db_f: wire.outdoor_summer_db_f } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  return { template: KITCHEN_HOOD_EXHAUST_CALC_ID, options };
}
