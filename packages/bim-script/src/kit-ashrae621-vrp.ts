// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { CALC_OPTION_LENGTH, optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type Ashrae621OccupancyCategory =
  | "office_space"
  | "conference_meeting"
  | "reception_areas"
  | "lobby_main_entry"
  | "corridor"
  | "classroom_ages_9_plus"
  | "lecture_classroom"
  | "computer_lab"
  | "library"
  | "retail_sales"
  | "restaurant_dining"
  | "cafeteria_fast_food"
  | "kitchen_cooking"
  | "gymnasium_sports_arena"
  | "health_club_aerobics"
  | "hotel_bedroom_living"
  | "auditorium_seating"
  | "museum_galleries"
  | "warehouse_storage"
  | "shipping_receiving"
  | "science_lab"
  | "medical_exam_room"
  | "multipurpose_assembly"
  | "break_room"
  | "electrical_mechanical_room"
  | "telephone_data_entry";

export type Ashrae621AirDistribution =
  | "ceiling_cool_supply"
  | "ceiling_warm_supply_low_deltaT"
  | "ceiling_warm_supply_high_deltaT_ceiling_return"
  | "floor_cool_supply_ceiling_return"
  | "floor_warm_supply_floor_return"
  | "makeup_supply_opposite_exhaust"
  | "makeup_supply_near_exhaust";

export type Ashrae621SystemType = "single_zone" | "dedicated_100_oa" | "multi_zone_recirculating";

export type Ashrae621EvMethod = "appendix_a" | "simplified" | "simplified_table_6_5";

export interface Ashrae621CustomRatesSpec {
  readonly rpCfmPerPerson: number;
  readonly raCfmPerSqft: number;
  readonly source: string;
  readonly airClass?: 1 | 2 | 3 | 4;
}

export interface Ashrae621VrpZoneSpec {
  readonly zoneId: string;
  readonly name: string;
  readonly occupancyCategory?: Ashrae621OccupancyCategory;
  readonly customRates?: Ashrae621CustomRatesSpec;
  readonly areaFt2: number;
  readonly occupants?: number;
  readonly occupantSource?: "explicit" | "table_default";
  readonly airDistribution?: Ashrae621AirDistribution;
  readonly ezOverride?: number;
  readonly ezSource?: string;
  readonly primaryAirflowVpzCfm?: number;
  readonly primaryAirFractionEp?: number;
  readonly secondaryRecirculationEr?: number;
}

export interface Ashrae621VrpSpec {
  readonly systemType: Ashrae621SystemType;
  readonly systemLabel?: string;
  readonly evMethod?: Ashrae621EvMethod;
  readonly systemPopulation?: number;
  readonly occupantDiversityD?: number;
  readonly systemPrimaryAirflowVpsCfm?: number;
  readonly designOaIntakeCfm?: number;
  readonly zones: readonly Ashrae621VrpZoneSpec[];
}

export interface Ashrae621VrpBlockSpec extends Ashrae621VrpSpec {
  readonly mark?: string;
}

export interface Ashrae621VrpBlock {
  readonly template: "mech.ashrae621_vrp";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_KEYS = knownOptionKeys<Ashrae621VrpSpec>({
  systemType: true,
  systemLabel: true,
  evMethod: true,
  systemPopulation: true,
  occupantDiversityD: true,
  systemPrimaryAirflowVpsCfm: true,
  designOaIntakeCfm: true,
  zones: true,
});

const BLOCK_SPEC_KEYS = knownOptionKeys<Ashrae621VrpBlockSpec>({
  systemType: true,
  systemLabel: true,
  evMethod: true,
  systemPopulation: true,
  occupantDiversityD: true,
  systemPrimaryAirflowVpsCfm: true,
  designOaIntakeCfm: true,
  zones: true,
  mark: true,
});

const ZONE_KEYS = knownOptionKeys<Ashrae621VrpZoneSpec>({
  zoneId: true,
  name: true,
  occupancyCategory: true,
  customRates: true,
  areaFt2: true,
  occupants: true,
  occupantSource: true,
  airDistribution: true,
  ezOverride: true,
  ezSource: true,
  primaryAirflowVpzCfm: true,
  primaryAirFractionEp: true,
  secondaryRecirculationEr: true,
});

const CUSTOM_RATES_KEYS = knownOptionKeys<Ashrae621CustomRatesSpec>({
  rpCfmPerPerson: true,
  raCfmPerSqft: true,
  source: true,
  airClass: true,
});

function toCalcZone(zone: Ashrae621VrpZoneSpec, idx: number, helper: string): Record<string, unknown> {
  assertKnownOptions(zone, ZONE_KEYS, `${helper}: zones[${idx}]`);
  if (zone.customRates !== undefined) {
    assertKnownOptions(zone.customRates, CUSTOM_RATES_KEYS, `${helper}: zones[${idx}].customRates`);
  }
  return {
    zone_id: zone.zoneId,
    name: zone.name,
    ...(zone.occupancyCategory !== undefined ? { occupancy_category: zone.occupancyCategory } : {}),
    ...(zone.customRates !== undefined
      ? {
          custom_rates: {
            rp_cfm_per_person: zone.customRates.rpCfmPerPerson,
            ra_cfm_per_sqft: zone.customRates.raCfmPerSqft,
            source: zone.customRates.source,
            ...(zone.customRates.airClass !== undefined ? { air_class: zone.customRates.airClass } : {}),
          },
        }
      : {}),
    area_ft2: zone.areaFt2,
    ...(zone.occupants !== undefined ? { occupants: zone.occupants } : {}),
    ...(zone.occupantSource !== undefined ? { occupant_source: zone.occupantSource } : {}),
    ...(zone.airDistribution !== undefined ? { air_distribution: zone.airDistribution } : {}),
    ...(zone.ezOverride !== undefined ? { ez_override: zone.ezOverride } : {}),
    ...(zone.ezSource !== undefined ? { ez_source: zone.ezSource } : {}),
    ...(zone.primaryAirflowVpzCfm !== undefined ? { primary_airflow_vpz_cfm: zone.primaryAirflowVpzCfm } : {}),
    ...(zone.primaryAirFractionEp !== undefined ? { primary_air_fraction_ep: zone.primaryAirFractionEp } : {}),
    ...(zone.secondaryRecirculationEr !== undefined ? { secondary_recirculation_er: zone.secondaryRecirculationEr } : {}),
  };
}

function toCalcInputs(spec: Ashrae621VrpSpec, helper: string): Record<string, unknown> {
  if (!isReadonlyArray(spec.zones) || spec.zones.length === 0) {
    throw new ScriptRunError(`${helper}: zones must be a non-empty array of ventilation zones.`);
  }
  return {
    system_type: spec.systemType,
    ...(spec.systemLabel !== undefined ? { system_label: spec.systemLabel } : {}),
    ...(spec.evMethod !== undefined ? { ev_method: spec.evMethod } : {}),
    ...(spec.systemPopulation !== undefined ? { system_population: spec.systemPopulation } : {}),
    ...(spec.occupantDiversityD !== undefined ? { occupant_diversity_d: spec.occupantDiversityD } : {}),
    ...(spec.systemPrimaryAirflowVpsCfm !== undefined
      ? { system_primary_airflow_vps_cfm: spec.systemPrimaryAirflowVpsCfm }
      : {}),
    ...(spec.designOaIntakeCfm !== undefined ? { design_oa_intake_cfm: spec.designOaIntakeCfm } : {}),
    zones: spec.zones.map((z, idx) => toCalcZone(z, idx, helper)),
  };
}

/**
 * Runs `mech.ashrae621_vrp`: ASHRAE 62.1-2022 Ventilation Rate Procedure (VRP)
 * outdoor air calculation for single-zone, 100%-OA, and multi-zone recirculating
 * systems. Pure read-only calculation; needs `"mech.ashrae621_vrp"` in `reads.calc`.
 */
export function ashrae621Vrp(ctx: ScriptContext, spec: Ashrae621VrpSpec): RunResult {
  assertKnownOptions(spec, SPEC_KEYS, "mechanical.ashrae621Vrp");
  const inputs = toCalcInputs(spec, "mechanical.ashrae621Vrp");
  return ctx.calc({ calc: "mech.ashrae621_vrp", inputs });
}

/**
 * Builds the template id and flat options for placing a live `mech.ashrae621_vrp`
 * calculation sheet block with `documents.placeCalcBlock`. Chunks `zones_json`
 * automatically when longer than `CALC_OPTION_LENGTH`.
 */
export function ashrae621VrpBlock(spec: Ashrae621VrpBlockSpec): Ashrae621VrpBlock {
  assertKnownOptions(spec, BLOCK_SPEC_KEYS, "mechanical.ashrae621VrpBlock");
  const inputs = toCalcInputs(spec, "mechanical.ashrae621VrpBlock");
  const options: Record<string, string | number> = {
    system_type: spec.systemType,
    ...(spec.systemLabel !== undefined ? { system_label: spec.systemLabel } : {}),
    ...(spec.evMethod !== undefined ? { ev_method: spec.evMethod } : {}),
    ...(spec.systemPopulation !== undefined ? { system_population: spec.systemPopulation } : {}),
    ...(spec.occupantDiversityD !== undefined ? { occupant_diversity_d: spec.occupantDiversityD } : {}),
    ...(spec.systemPrimaryAirflowVpsCfm !== undefined
      ? { system_primary_airflow_vps_cfm: spec.systemPrimaryAirflowVpsCfm }
      : {}),
    ...(spec.designOaIntakeCfm !== undefined ? { design_oa_intake_cfm: spec.designOaIntakeCfm } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  const encodedZones = JSON.stringify(inputs.zones);
  if (encodedZones.length <= CALC_OPTION_LENGTH) options.zones_json = encodedZones;
  else Object.assign(options, optionPieces("zones_json_", encodedZones));
  return { template: "mech.ashrae621_vrp", options };
}
