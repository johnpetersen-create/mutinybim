// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.dataCenterCooling` and `mechanical.dataCenterCoolingBlock`:
 * ASHRAE TC 9.9 thermal envelope, CRAC/CRAH & hot/cold aisle containment
 * cooling, Uptime Institute Tier redundancy (N, N+1, N+2, 2N), and ASHRAE 90.4
 * MLC / partial design PUE sizing helper and live calculation sheet block.
 *
 * Keeps `@permitzip/bim-script` free of Mechanical pack imports by invoking
 * the registered `mech.data_center_cooling` calc and emitting flat sheet
 * options compatible with `CALC_SHEET_POINT` (`mech.data_center_cooling`).
 */

export const DATA_CENTER_COOLING_CALC_ID = "mech.data_center_cooling" as const;

export type DataCenterThermalClass = "recommended" | "A1" | "A2" | "A3" | "A4";
export type DataCenterContainmentType =
  | "hot_aisle_containment"
  | "cold_aisle_containment"
  | "open_aisle"
  | "in_row";
export type DataCenterCoolingSystemType = "crah_chw" | "crac_dx" | "in_row_chw";
export type DataCenterRedundancyMode = "N" | "N+1" | "N+2" | "2N";

/** Inputs for `mechanical.dataCenterCooling` (ASHRAE TC 9.9 / ASHRAE 90.4 / Uptime redundancy). */
export interface DataCenterCoolingSpec {
  /** Optional data hall or computer room name for reporting. */
  readonly hallName?: string;
  /** Optional design basis note (tier target, climate, cooling architecture). */
  readonly basis?: string;
  /** Critical IT equipment load (kW), converted 100% to sensible heat. */
  readonly itLoadKw: number;
  /** UPS conversion loss percentage of IT load (default 6%). */
  readonly upsLossPct?: number;
  /** PDU / transformer distribution loss percentage of IT load (default 2%). */
  readonly pduLossPct?: number;
  /** White-space floor area (ft²) for lighting heat load, W/ft² density, and tile density. */
  readonly hallAreaSf?: number;
  /** IT rack count for average kW/rack density. */
  readonly rackCount?: number;
  /** Lighting power density in W/ft² (default 1.0 W/ft² when `hallAreaSf` is provided). */
  readonly lightingWPerSf?: number;
  /** Design data hall occupant count at 250 Btu/hr sensible each (default 0). */
  readonly occupantCount?: number;
  /** Optional envelope or miscellaneous sensible load (kW, default 0). */
  readonly miscSensibleKw?: number;
  /** ASHRAE TC 9.9 thermal class (`"recommended"`, `"A1"`, `"A2"`, `"A3"`, `"A4"`; default `"recommended"`). */
  readonly thermalClass?: DataCenterThermalClass;
  /** Supply air dry-bulb temperature: a temperature `Measure` or finite number in °F (default 72 °F). */
  readonly supplyAirTemp?: Measure | number;
  /** Supply air relative humidity (0–100%, default 45% when `supplyDewPoint` is omitted). */
  readonly supplyRhPct?: number;
  /** Silver and copper coupon corrosion rates in angstroms/month (TC 9.9 Table 2.1 note n). */
  readonly silverCorrosionAngstromPerMonth?: number;
  readonly copperCorrosionAngstromPerMonth?: number;
  /** Optional supply air dew point: a temperature `Measure` or finite number in °F. */
  readonly supplyDewPoint?: Measure | number;
  /** Containment architecture (`"hot_aisle_containment"`, `"cold_aisle_containment"`, `"open_aisle"`, `"in_row"`). */
  readonly containmentType?: DataCenterContainmentType;
  /** Optional bypass airflow fraction override (0–0.50). Defaults by `containmentType`. */
  readonly bypassFraction?: number;
  /** Design IT server air temperature rise delta-T in °F (default 20 °F). */
  readonly serverDeltaTF?: number;
  /** Site elevation above sea level: a length `Measure` (e.g. `units.ft(5280)`) or finite number in ft (default 0). */
  readonly altitude?: Measure | number;
  /** Whether supply air is distributed through raised-floor perforated tiles (default false). */
  readonly raisedFloor?: boolean;
  /** Perforated 2 ft x 2 ft raised-floor tile open area percentage (default 25%). */
  readonly tileOpenAreaPct?: number;
  /** Design airflow limit per perforated raised-floor tile in CFM/tile (default 750). */
  readonly maxTileCfm?: number;
  /** Optional installed perforated tile count to audit when `raisedFloor` is true. */
  readonly installedTileCount?: number;
  /** Cooling unit type (`"crah_chw"`, `"crac_dx"`, `"in_row_chw"`; default `"crah_chw"`). */
  readonly coolingSystemType?: DataCenterCoolingSystemType;
  /** Net sensible cooling capacity per CRAC/CRAH unit in kW. Provide this or `unitSensibleTons`. */
  readonly unitSensibleKw?: number;
  /** Net sensible cooling capacity per CRAC/CRAH unit in refrigeration tons. Provide this or `unitSensibleKw`. */
  readonly unitSensibleTons?: number;
  /** Optional rated supply airflow per CRAC/CRAH unit in CFM. */
  readonly unitAirflowCfm?: number;
  /** Uptime Institute redundancy mode (`"N"`, `"N+1"`, `"N+2"`, `"2N"`; default `"N+1"`). */
  readonly redundancyMode?: DataCenterRedundancyMode;
  /** Optional installed unit count to audit against `redundancyMode` (omit to auto-size). */
  readonly installedUnits?: number;
  /** Chilled-water coil delta-T in °F (default 12 °F) for CHW CRAH / In-Row coolers. */
  readonly chwDeltaTF?: number;
  /** Overall cooling electrical intensity in kW/ton (omit when passing explicit component kW). */
  readonly coolingKwPerTon?: number;
  /** Optional explicit total CRAC/CRAH fan electrical power (kW). */
  readonly fanKw?: number;
  /** Optional explicit chiller or DX compressor electrical power (kW). */
  readonly chillerOrDxKw?: number;
  /** Optional explicit CHW/CW pump and heat-rejection fan power (kW). */
  readonly pumpTowerKw?: number;
  /** Optional miscellaneous facility electrical power for PUE (default equals lighting kW). */
  readonly miscFacilityKw?: number;
  /** Optional maximum design PUE compliance target (e.g. 1.40). */
  readonly targetPue?: number;
  /** Optional ASHRAE 90.4 maximum design MLC target. */
  readonly targetMlc?: number;
}

/** Inputs for `mechanical.dataCenterCoolingBlock`: same as `DataCenterCoolingSpec` plus optional sheet `mark`. */
export interface DataCenterCoolingBlockSpec extends DataCenterCoolingSpec {
  /** Optional short hall mark appended to the sheet block title (e.g. `"DH-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface DataCenterCoolingBlock {
  readonly template: "mech.data_center_cooling";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const COOLING_OPTION_KEYS = {
  hallName: true,
  basis: true,
  itLoadKw: true,
  upsLossPct: true,
  pduLossPct: true,
  hallAreaSf: true,
  rackCount: true,
  lightingWPerSf: true,
  occupantCount: true,
  miscSensibleKw: true,
  thermalClass: true,
  supplyAirTemp: true,
  supplyRhPct: true,
  silverCorrosionAngstromPerMonth: true,
  copperCorrosionAngstromPerMonth: true,
  supplyDewPoint: true,
  containmentType: true,
  bypassFraction: true,
  serverDeltaTF: true,
  altitude: true,
  raisedFloor: true,
  tileOpenAreaPct: true,
  maxTileCfm: true,
  installedTileCount: true,
  coolingSystemType: true,
  unitSensibleKw: true,
  unitSensibleTons: true,
  unitAirflowCfm: true,
  redundancyMode: true,
  installedUnits: true,
  chwDeltaTF: true,
  coolingKwPerTon: true,
  fanKw: true,
  chillerOrDxKw: true,
  pumpTowerKw: true,
  miscFacilityKw: true,
  targetPue: true,
  targetMlc: true,
} as const;
const SPEC_OPTIONS = knownOptionKeys<DataCenterCoolingSpec>(COOLING_OPTION_KEYS);
const BLOCK_OPTIONS = knownOptionKeys<DataCenterCoolingBlockSpec>({
  ...COOLING_OPTION_KEYS,
  mark: true,
});

const VALID_THERMAL_CLASSES = new Set<string>(["recommended", "A1", "A2", "A3", "A4"]);
const VALID_CONTAINMENT_TYPES = new Set<string>([
  "hot_aisle_containment",
  "cold_aisle_containment",
  "open_aisle",
  "in_row",
]);
const VALID_COOLING_TYPES = new Set<string>(["crah_chw", "crac_dx", "in_row_chw"]);
const VALID_REDUNDANCY_MODES = new Set<string>(["N", "N+1", "N+2", "2N"]);

function tempF(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in °F.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "temperature") {
    throw new ScriptRunError(
      `${helper}: ${what} must be a temperature measure (e.g. units.of("temperature", 72, "degF")) or a number in °F.`,
    );
  }
  return Math.round(measureIn(value, "degF") * 1e6) / 1e6;
}

function altitudeFt(value: Measure | number, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: altitude must be a finite number in ft.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: altitude must be a length measure (e.g. units.ft(5280)) or a number in ft.`);
  }
  return Math.round(measureIn(value, "ft") * 1e6) / 1e6;
}

interface WireInputs {
  readonly hall_name?: string;
  readonly basis?: string;
  readonly it_load_kw: number;
  readonly ups_loss_pct?: number;
  readonly pdu_loss_pct?: number;
  readonly hall_area_sf?: number;
  readonly rack_count?: number;
  readonly lighting_w_per_sf?: number;
  readonly occupant_count?: number;
  readonly misc_sensible_kw?: number;
  readonly thermal_class?: DataCenterThermalClass;
  readonly supply_air_temp_f?: number;
  readonly supply_rh_pct?: number;
  readonly silver_corrosion_a_per_month?: number;
  readonly copper_corrosion_a_per_month?: number;
  readonly supply_dewpoint_f?: number;
  readonly containment_type?: DataCenterContainmentType;
  readonly bypass_fraction?: number;
  readonly server_delta_t_f?: number;
  readonly altitude_ft?: number;
  readonly raised_floor?: boolean;
  readonly tile_open_area_pct?: number;
  readonly max_tile_cfm?: number;
  readonly installed_tile_count?: number;
  readonly cooling_system_type?: DataCenterCoolingSystemType;
  readonly unit_sensible_kw?: number;
  readonly unit_sensible_tons?: number;
  readonly unit_airflow_cfm?: number;
  readonly redundancy_mode?: DataCenterRedundancyMode;
  readonly installed_units?: number;
  readonly chw_delta_t_f?: number;
  readonly cooling_kw_per_ton?: number;
  readonly fan_kw?: number;
  readonly chiller_or_dx_kw?: number;
  readonly pump_tower_kw?: number;
  readonly misc_facility_kw?: number;
  readonly target_pue?: number;
  readonly target_mlc?: number;
}

function normalizeWireInputs(spec: DataCenterCoolingSpec, helper: string): WireInputs {
  return {
    ...(spec.hallName !== undefined ? { hall_name: spec.hallName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    it_load_kw: spec.itLoadKw,
    ...(spec.upsLossPct !== undefined ? { ups_loss_pct: spec.upsLossPct } : {}),
    ...(spec.pduLossPct !== undefined ? { pdu_loss_pct: spec.pduLossPct } : {}),
    ...(spec.hallAreaSf !== undefined ? { hall_area_sf: spec.hallAreaSf } : {}),
    ...(spec.rackCount !== undefined ? { rack_count: spec.rackCount } : {}),
    ...(spec.lightingWPerSf !== undefined ? { lighting_w_per_sf: spec.lightingWPerSf } : {}),
    ...(spec.occupantCount !== undefined ? { occupant_count: spec.occupantCount } : {}),
    ...(spec.miscSensibleKw !== undefined ? { misc_sensible_kw: spec.miscSensibleKw } : {}),
    ...(spec.thermalClass !== undefined ? { thermal_class: spec.thermalClass } : {}),
    ...(spec.supplyAirTemp !== undefined
      ? { supply_air_temp_f: tempF(spec.supplyAirTemp, "supplyAirTemp", helper) }
      : {}),
    ...(spec.silverCorrosionAngstromPerMonth !== undefined ? { silver_corrosion_a_per_month: spec.silverCorrosionAngstromPerMonth } : {}),
    ...(spec.copperCorrosionAngstromPerMonth !== undefined ? { copper_corrosion_a_per_month: spec.copperCorrosionAngstromPerMonth } : {}),
    ...(spec.supplyRhPct !== undefined ? { supply_rh_pct: spec.supplyRhPct } : {}),
    ...(spec.supplyDewPoint !== undefined
      ? { supply_dewpoint_f: tempF(spec.supplyDewPoint, "supplyDewPoint", helper) }
      : {}),
    ...(spec.containmentType !== undefined ? { containment_type: spec.containmentType } : {}),
    ...(spec.bypassFraction !== undefined ? { bypass_fraction: spec.bypassFraction } : {}),
    ...(spec.serverDeltaTF !== undefined ? { server_delta_t_f: spec.serverDeltaTF } : {}),
    ...(spec.altitude !== undefined ? { altitude_ft: altitudeFt(spec.altitude, helper) } : {}),
    ...(spec.raisedFloor !== undefined ? { raised_floor: spec.raisedFloor } : {}),
    ...(spec.tileOpenAreaPct !== undefined ? { tile_open_area_pct: spec.tileOpenAreaPct } : {}),
    ...(spec.maxTileCfm !== undefined ? { max_tile_cfm: spec.maxTileCfm } : {}),
    ...(spec.installedTileCount !== undefined ? { installed_tile_count: spec.installedTileCount } : {}),
    ...(spec.coolingSystemType !== undefined ? { cooling_system_type: spec.coolingSystemType } : {}),
    ...(spec.unitSensibleKw !== undefined ? { unit_sensible_kw: spec.unitSensibleKw } : {}),
    ...(spec.unitSensibleTons !== undefined ? { unit_sensible_tons: spec.unitSensibleTons } : {}),
    ...(spec.unitAirflowCfm !== undefined ? { unit_airflow_cfm: spec.unitAirflowCfm } : {}),
    ...(spec.redundancyMode !== undefined ? { redundancy_mode: spec.redundancyMode } : {}),
    ...(spec.installedUnits !== undefined ? { installed_units: spec.installedUnits } : {}),
    ...(spec.chwDeltaTF !== undefined ? { chw_delta_t_f: spec.chwDeltaTF } : {}),
    ...(spec.coolingKwPerTon !== undefined ? { cooling_kw_per_ton: spec.coolingKwPerTon } : {}),
    ...(spec.fanKw !== undefined ? { fan_kw: spec.fanKw } : {}),
    ...(spec.chillerOrDxKw !== undefined ? { chiller_or_dx_kw: spec.chillerOrDxKw } : {}),
    ...(spec.pumpTowerKw !== undefined ? { pump_tower_kw: spec.pumpTowerKw } : {}),
    ...(spec.miscFacilityKw !== undefined ? { misc_facility_kw: spec.miscFacilityKw } : {}),
    ...(spec.targetPue !== undefined ? { target_pue: spec.targetPue } : {}),
    ...(spec.targetMlc !== undefined ? { target_mlc: spec.targetMlc } : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!Number.isFinite(wire.it_load_kw) || wire.it_load_kw <= 0) {
    throw new ScriptRunError(`${helper}: itLoadKw must be a positive finite number.`);
  }
  if (wire.unit_sensible_kw === undefined && wire.unit_sensible_tons === undefined) {
    throw new ScriptRunError(`${helper}: provide unitSensibleKw or unitSensibleTons.`);
  }
  if (wire.unit_sensible_kw !== undefined && (!Number.isFinite(wire.unit_sensible_kw) || wire.unit_sensible_kw <= 0)) {
    throw new ScriptRunError(`${helper}: unitSensibleKw must be positive.`);
  }
  if (
    wire.unit_sensible_tons !== undefined &&
    (!Number.isFinite(wire.unit_sensible_tons) || wire.unit_sensible_tons <= 0)
  ) {
    throw new ScriptRunError(`${helper}: unitSensibleTons must be positive.`);
  }
  if (wire.thermal_class !== undefined && !VALID_THERMAL_CLASSES.has(wire.thermal_class)) {
    throw new ScriptRunError(`${helper}: thermalClass must be recommended, A1, A2, A3, or A4.`);
  }
  if (wire.containment_type !== undefined && !VALID_CONTAINMENT_TYPES.has(wire.containment_type)) {
    throw new ScriptRunError(
      `${helper}: containmentType must be hot_aisle_containment, cold_aisle_containment, open_aisle, or in_row.`,
    );
  }
  if (wire.cooling_system_type !== undefined && !VALID_COOLING_TYPES.has(wire.cooling_system_type)) {
    throw new ScriptRunError(`${helper}: coolingSystemType must be crah_chw, crac_dx, or in_row_chw.`);
  }
  if (wire.redundancy_mode !== undefined && !VALID_REDUNDANCY_MODES.has(wire.redundancy_mode)) {
    throw new ScriptRunError(`${helper}: redundancyMode must be N, N+1, N+2, or 2N.`);
  }
  if (wire.supply_air_temp_f !== undefined && (wire.supply_air_temp_f < 35 || wire.supply_air_temp_f > 120)) {
    throw new ScriptRunError(`${helper}: supplyAirTemp must be between 35 °F and 120 °F.`);
  }
  if (wire.supply_rh_pct !== undefined && (!Number.isFinite(wire.supply_rh_pct) || wire.supply_rh_pct < 0 || wire.supply_rh_pct > 100)) {
    throw new ScriptRunError(`${helper}: supplyRhPct must be between 0 and 100.`);
  }
  if (wire.bypass_fraction !== undefined && (!Number.isFinite(wire.bypass_fraction) || wire.bypass_fraction < 0 || wire.bypass_fraction > 0.5)) {
    throw new ScriptRunError(`${helper}: bypassFraction must be between 0 and 0.50.`);
  }
  for (const rate of [wire.silver_corrosion_a_per_month, wire.copper_corrosion_a_per_month]) {
    if (rate !== undefined && (!Number.isFinite(rate) || rate < 0)) throw new ScriptRunError(`${helper}: coupon corrosion rates must be finite and non-negative.`);
  }
  if (wire.lighting_w_per_sf !== undefined && wire.hall_area_sf === undefined) {
    throw new ScriptRunError(`${helper}: lightingWPerSf requires hallAreaSf.`);
  }
  if (!wire.raised_floor && (wire.installed_tile_count !== undefined || wire.tile_open_area_pct !== undefined || wire.max_tile_cfm !== undefined)) {
    throw new ScriptRunError(`${helper}: tile inputs require raisedFloor.`);
  }
  if (wire.supply_rh_pct === 0 && wire.supply_dewpoint_f !== undefined) {
    throw new ScriptRunError(`${helper}: supplyDewPoint conflicts with zero supplyRhPct.`);
  }
  const hasExplicitPower =
    wire.fan_kw !== undefined || wire.chiller_or_dx_kw !== undefined || wire.pump_tower_kw !== undefined;
  if (hasExplicitPower && (wire.fan_kw === undefined || wire.chiller_or_dx_kw === undefined || wire.pump_tower_kw === undefined)) {
    throw new ScriptRunError(`${helper}: supply fanKw, chillerOrDxKw and pumpTowerKw together, with zero for absent components.`);
  }
  if (hasExplicitPower && wire.cooling_kw_per_ton !== undefined) {
    throw new ScriptRunError(
      `${helper}: pass either coolingKwPerTon or explicit cooling powers (fanKw / chillerOrDxKw / pumpTowerKw), not both.`,
    );
  }
}

/**
 * `mechanical.dataCenterCooling`: runs `mech.data_center_cooling` (ASHRAE TC 9.9
 * thermal envelope, CRAC/CRAH & containment airflow sizing, Uptime Institute
 * redundancy, and ASHRAE 90.4 MLC / partial design PUE). Edits nothing.
 */
export function dataCenterCooling(ctx: ScriptContext, spec: DataCenterCoolingSpec): RunResult {
  const helper = "mechanical.dataCenterCooling";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: DATA_CENTER_COOLING_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.dataCenterCoolingBlock`: builds a live calculation sheet block
 * payload (`{ template: "mech.data_center_cooling", title, options }`) for
 * `documents.placeCalcBlock`.
 */
export function dataCenterCoolingBlock(spec: DataCenterCoolingBlockSpec): DataCenterCoolingBlock {
  const helper = "mechanical.dataCenterCoolingBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(wire)) {
    if (v !== undefined) options[k] = v as string | number | boolean;
  }
  const mark = spec.mark?.trim();
  if (mark) options.mark = mark;
  const suffix = mark || wire.hall_name?.trim() || "";
  const title = suffix
    ? `Data Center Cooling & PUE Sizing (ASHRAE TC 9.9) - ${suffix}`
    : "Data Center Cooling & PUE Sizing (ASHRAE TC 9.9)";
  return { template: DATA_CENTER_COOLING_CALC_ID, title, options };
}
