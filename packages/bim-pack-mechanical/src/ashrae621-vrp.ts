// SPDX-License-Identifier: Apache-2.0
import { appendixAEfficiency, appendixAFactors, simplifiedMinimumPrimaryCfm, simplifiedVrpEfficiency } from "./calc/ventilation/efficiency";
import { defineCalc, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { ASHRAE621_VRP_CALC_ID, ASHRAE621_VRP_CALC_VERSION } from "./ashrae621-vrp-id";
import { ASHRAE621_VRP_REFERENCES } from "./ashrae621-vrp-references";

/**
 * `mech.ashrae621_vrp`: ASHRAE Standard 62.1-2022 Ventilation Rate Procedure
 * (VRP) outdoor air calculator for Single-Zone (§6.2.3), 100% Outdoor Air
 * (§6.2.4), and Multi-Zone Recirculating (§6.2.5 & Normative Appendix A)
 * ventilation systems.
 *
 * Pure, deterministic, fail-closed:
 * - Table 6-1 lookup for 26 published occupancy categories OR explicit caller
 *   `custom_rates` `{ rp_cfm_per_person, ra_cfm_per_sqft, source }`
 * - Eq. 6-1 breathing zone outdoor airflow `V_bz = R_p * P_z + R_a * A_z`
 * - Table 6-4 zone air distribution effectiveness `E_z` OR explicit `ez_override`
 * - Eq. 6-2 zone outdoor airflow `V_oz = V_bz / E_z`
 * - Single-zone (§6.2.3): `V_ot = V_oz`
 * - 100% OA (§6.2.4): `V_ot = Σ V_oz`
 * - Multi-zone recirculating (§6.2.5 & Normative Appendix A):
 *   - Eq. 6-5: `Z_pz = V_oz / V_pz` (fail-closed if `V_oz > V_pz`)
 *   - Eq. 6-6: `D = P_s / Σ P_z` (fail-closed if `P_s > Σ P_z`)
 *   - Eq. 6-7: `V_ou = D * Σ (R_p * P_z) + Σ (R_a * A_z)`
 *   - Eq. 6-8: `X_s = V_ou / V_ps` (fail-closed if `X_s > 1.0`)
 *   - `E_v` via the simplified diversity procedure, legacy interpolation (`max(Z_pz) <= 0.55`, fail-closed
 *     above 0.55) OR Normative Appendix A Eq. A-2 (`E_vz = (Fa + Xs*Fb - Zdz*Fc) / Fa`,
 *     reducing to `1 + Xs - Zpz` for single-path systems)
 *   - Eq. 6-9: `V_ot = V_ou / E_v`
 */

export interface Ashrae621Table61Category {
  readonly id: Ashrae621OccupancyCategoryId;
  readonly label: string;
  readonly rpCfmPerPerson: number;
  readonly raCfmPerSqft: number;
  readonly defaultDensityPer1000Ft2: number;
  readonly airClass: 1 | 2 | 3 | 4;
}

export const ASHRAE621_OCCUPANCY_CATEGORY_IDS = [
  "office_space",
  "conference_meeting",
  "reception_areas",
  "lobby_main_entry",
  "corridor",
  "classroom_ages_9_plus",
  "lecture_classroom",
  "computer_lab",
  "library",
  "retail_sales",
  "restaurant_dining",
  "cafeteria_fast_food",
  "kitchen_cooking",
  "gymnasium_sports_arena",
  "health_club_aerobics",
  "hotel_bedroom_living",
  "auditorium_seating",
  "museum_galleries",
  "warehouse_storage",
  "shipping_receiving",
  "science_lab",
  "medical_exam_room",
  "multipurpose_assembly",
  "break_room",
  "electrical_mechanical_room",
  "telephone_data_entry",
] as const;

export type Ashrae621OccupancyCategoryId = (typeof ASHRAE621_OCCUPANCY_CATEGORY_IDS)[number];

/** Published ASHRAE Standard 62.1-2022 Table 6-1 breathing zone ventilation rates (I-P). */
export const ASHRAE621_TABLE_6_1: Readonly<Record<Ashrae621OccupancyCategoryId, Ashrae621Table61Category>> = {
  office_space: {
    id: "office_space",
    label: "Office space",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 5,
    airClass: 1,
  },
  conference_meeting: {
    id: "conference_meeting",
    label: "Conference / meeting",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 50,
    airClass: 1,
  },
  reception_areas: {
    id: "reception_areas",
    label: "Reception areas",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 30,
    airClass: 1,
  },
  lobby_main_entry: {
    id: "lobby_main_entry",
    label: "Main entry lobbies",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 10,
    airClass: 1,
  },
  corridor: {
    id: "corridor",
    label: "Corridors",
    rpCfmPerPerson: 0,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 0,
    airClass: 1,
  },
  classroom_ages_9_plus: {
    id: "classroom_ages_9_plus",
    label: "Classrooms (ages 9 plus)",
    rpCfmPerPerson: 10,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 35,
    airClass: 1,
  },
  lecture_classroom: {
    id: "lecture_classroom",
    label: "Lecture classroom",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 65,
    airClass: 1,
  },
  computer_lab: {
    id: "computer_lab",
    label: "Computer lab",
    rpCfmPerPerson: 10,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 25,
    airClass: 1,
  },
  library: {
    id: "library",
    label: "Libraries",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 10,
    airClass: 1,
  },
  retail_sales: {
    id: "retail_sales",
    label: "Retail sales",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 15,
    airClass: 2,
  },
  restaurant_dining: {
    id: "restaurant_dining",
    label: "Restaurant dining rooms",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.18,
    defaultDensityPer1000Ft2: 70,
    airClass: 2,
  },
  cafeteria_fast_food: {
    id: "cafeteria_fast_food",
    label: "Cafeteria / fast-food dining",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.18,
    defaultDensityPer1000Ft2: 100,
    airClass: 2,
  },
  kitchen_cooking: {
    id: "kitchen_cooking",
    label: "Kitchens (cooking)",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 20,
    airClass: 2,
  },
  gymnasium_sports_arena: {
    id: "gymnasium_sports_arena",
    label: "Gymnasium / sports arena (play area)",
    rpCfmPerPerson: 20,
    raCfmPerSqft: 0.18,
    defaultDensityPer1000Ft2: 7,
    airClass: 2,
  },
  health_club_aerobics: {
    id: "health_club_aerobics",
    label: "Health club / aerobics room",
    rpCfmPerPerson: 20,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 40,
    airClass: 2,
  },
  hotel_bedroom_living: {
    id: "hotel_bedroom_living",
    label: "Bedroom / living room",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 10,
    airClass: 1,
  },
  auditorium_seating: {
    id: "auditorium_seating",
    label: "Auditorium seating area",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 150,
    airClass: 1,
  },
  museum_galleries: {
    id: "museum_galleries",
    label: "Museums / galleries",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 40,
    airClass: 1,
  },
  warehouse_storage: {
    id: "warehouse_storage",
    label: "Warehouses",
    rpCfmPerPerson: 10,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 5,
    airClass: 2,
  },
  shipping_receiving: {
    id: "shipping_receiving",
    label: "Shipping / receiving",
    rpCfmPerPerson: 10,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 2,
    airClass: 2,
  },
  science_lab: {
    id: "science_lab",
    label: "Science laboratories",
    rpCfmPerPerson: 10,
    raCfmPerSqft: 0.18,
    defaultDensityPer1000Ft2: 25,
    airClass: 2,
  },
  medical_exam_room: {
    id: "medical_exam_room",
    label: "Medical exam / outpatient",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 20,
    airClass: 2,
  },
  multipurpose_assembly: {
    id: "multipurpose_assembly",
    label: "Multiuse assembly",
    rpCfmPerPerson: 7.5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 100,
    airClass: 1,
  },
  break_room: {
    id: "break_room",
    label: "Break rooms",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.12,
    defaultDensityPer1000Ft2: 50,
    airClass: 1,
  },
  electrical_mechanical_room: {
    id: "electrical_mechanical_room",
    label: "Electrical / mechanical equipment room",
    rpCfmPerPerson: 0,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 0,
    airClass: 1,
  },
  telephone_data_entry: {
    id: "telephone_data_entry",
    label: "Telephone / data entry",
    rpCfmPerPerson: 5,
    raCfmPerSqft: 0.06,
    defaultDensityPer1000Ft2: 60,
    airClass: 1,
  },
};

export interface Ashrae621Table64Config {
  readonly id: Ashrae621AirDistributionId;
  readonly label: string;
  readonly ez: number;
}

export const ASHRAE621_AIR_DISTRIBUTION_IDS = [
  "ceiling_cool_supply",
  "ceiling_warm_supply_low_deltaT",
  "ceiling_warm_supply_high_deltaT_ceiling_return",
  "floor_cool_supply_ceiling_return",
  "floor_warm_supply_floor_return",
  "makeup_supply_opposite_exhaust",
  "makeup_supply_near_exhaust",
] as const;

export type Ashrae621AirDistributionId = (typeof ASHRAE621_AIR_DISTRIBUTION_IDS)[number];

/** Published ASHRAE Standard 62.1-2022 Table 6-4 zone air distribution effectiveness (Ez). */
export const ASHRAE621_TABLE_6_4: Readonly<Record<Ashrae621AirDistributionId, Ashrae621Table64Config>> = {
  ceiling_cool_supply: {
    id: "ceiling_cool_supply",
    label: "Ceiling supply of cool air",
    ez: 1.0,
  },
  ceiling_warm_supply_low_deltaT: {
    id: "ceiling_warm_supply_low_deltaT",
    label: "Ceiling supply of warm air and floor return (or <= 15 degF above space with jet >= 150 fpm)",
    ez: 1.0,
  },
  ceiling_warm_supply_high_deltaT_ceiling_return: {
    id: "ceiling_warm_supply_high_deltaT_ceiling_return",
    label: "Ceiling supply of warm air > 15 degF above space temperature and ceiling return",
    ez: 0.8,
  },
  floor_cool_supply_ceiling_return: {
    id: "floor_cool_supply_ceiling_return",
    label: "Floor supply of cool air and ceiling return (low-velocity displacement / UFAD)",
    ez: 1.2,
  },
  floor_warm_supply_floor_return: {
    id: "floor_warm_supply_floor_return",
    label: "Floor supply of warm air and floor return",
    ez: 1.0,
  },
  makeup_supply_opposite_exhaust: {
    id: "makeup_supply_opposite_exhaust",
    label: "Makeup supply drawn in opposite exhaust/return",
    ez: 0.8,
  },
  makeup_supply_near_exhaust: {
    id: "makeup_supply_near_exhaust",
    label: "Makeup supply drawn in near exhaust/return",
    ez: 0.5,
  },
};

/** legacy Table 6-5 simplified system ventilation efficiency breakpoints [maxZpz, Ev]. */
export const ASHRAE621_TABLE_6_5_BREAKPOINTS: ReadonlyArray<readonly [number, number]> = [
  [0.15, 1.0],
  [0.25, 0.9],
  [0.35, 0.8],
  [0.45, 0.7],
  [0.55, 0.6],
];

export const ASHRAE621_SYSTEM_TYPES = ["single_zone", "dedicated_100_oa", "multi_zone_recirculating"] as const;
export type Ashrae621SystemType = (typeof ASHRAE621_SYSTEM_TYPES)[number];

export const ASHRAE621_EV_METHODS = ["appendix_a", "simplified", "simplified_table_6_5"] as const;
export type Ashrae621EvMethod = (typeof ASHRAE621_EV_METHODS)[number];

export const ASHRAE621_VRP_STATUSES = ["PASS", "FAIL", "CALCULATED"] as const;
export type Ashrae621VrpStatus = (typeof ASHRAE621_VRP_STATUSES)[number];

const customRatesSchema = z
  .object({
    rp_cfm_per_person: z.number().finite().min(0).max(200).describe("Custom people outdoor air rate Rp [cfm/person]."),
    ra_cfm_per_sqft: z.number().finite().min(0).max(10).describe("Custom area outdoor air rate Ra [cfm/ft2]."),
    source: z.string().trim().min(3, "Provide the governing source for custom_rates").max(200).describe("Citation or authority source for custom ventilation rates."),
    air_class: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional().describe("Optional ASHRAE 62.1 air class (1-4)."),
  })
  .strict();

const zoneSchema = z
  .object({
    zone_id: z.string().trim().min(1).max(80).describe("Unique ventilation zone identifier."),
    name: z.string().trim().min(1).max(120).describe("Human-readable ventilation zone name."),
    occupancy_category: z.enum(ASHRAE621_OCCUPANCY_CATEGORY_IDS).optional().describe("ASHRAE 62.1-2022 Table 6-1 occupancy category."),
    custom_rates: customRatesSchema.optional().describe("Explicit { rp_cfm_per_person, ra_cfm_per_sqft, source } override instead of Table 6-1."),
    area_ft2: z.number().finite().positive().max(10_000_000).describe("Net occupiable floor area Az [ft2]."),
    occupants: z.number().finite().min(0).max(500_000).optional().describe("Explicit zone population Pz [persons]."),
    occupant_source: z.enum(["explicit", "table_default"]).optional().describe("Set to 'table_default' to derive Pz from Table 6-1 default occupant density when occupants is omitted."),
    air_distribution: z.enum(ASHRAE621_AIR_DISTRIBUTION_IDS).optional().describe("ASHRAE 62.1-2022 Table 6-4 air distribution configuration (defaults to ceiling_cool_supply, Ez = 1.0)."),
    ez_override: z.number().finite().gt(0).lte(1.5).optional().describe("Explicit zone air distribution effectiveness Ez in (0, 1.5]. Cannot be combined with air_distribution."),
    ez_source: z.string().trim().min(3).max(200).optional().describe("Optional engineering source for ez_override."),
    primary_airflow_vpz_cfm: z.number().finite().positive().max(2_000_000).optional().describe("Zone primary airflow Vpz [cfm] at design condition. Required for multi_zone_recirculating."),
    primary_air_fraction_ep: z.number().finite().gt(0).lte(1).optional().describe("Primary air fraction Ep = Vpz / Vdz in (0, 1] for Appendix A fan-powered / dual-path boxes (default 1.0)."),
    secondary_recirculation_er: z.number().finite().min(0).max(1).optional().describe("Secondary recirculation fraction Er in [0, 1] for Appendix A (default 0.0)."),
  })
  .strict();

export const ashrae621VrpInputSchema = z
  .object({
    system_type: z.enum(ASHRAE621_SYSTEM_TYPES).describe("ASHRAE 62.1-2022 system configuration: single_zone (§6.2.3), dedicated_100_oa (§6.2.4), or multi_zone_recirculating (§6.2.5 / Appendix A)."),
    system_label: z.string().trim().min(1).max(120).optional().describe("Optional air-handling unit or ventilation system label."),
    ev_method: z.enum(ASHRAE621_EV_METHODS).optional().describe("Multi-zone system ventilation efficiency method: appendix_a (default), simplified (diversity with minimum Vpz), or legacy simplified_table_6_5 (Zpz <= 0.55)."),
    system_population: z.number().finite().min(0).max(1_000_000).optional().describe("Simultaneous system population Ps [persons] for Eq. 6-6 diversity D = Ps / sum(Pz)."),
    occupant_diversity_d: z.number().finite().gt(0).lte(1).optional().describe("Explicit occupant diversity ratio D in (0, 1]. Cannot be combined with system_population."),
    system_primary_airflow_vps_cfm: z.number().finite().positive().max(10_000_000).optional().describe("System primary airflow Vps [cfm] at design condition (defaults to sum(Vpz))."),
    design_oa_intake_cfm: z.number().finite().min(0).max(5_000_000).optional().describe("Optional scheduled or design outdoor air intake [cfm] for PASS/FAIL compliance check."),
    zones: z.array(zoneSchema).min(1).max(200).describe("Ventilation zones served by the system."),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.system_type === "single_zone" && data.zones.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["zones"],
        message: `single_zone (§6.2.3) requires exactly 1 zone; received ${data.zones.length}. Use dedicated_100_oa or multi_zone_recirculating for multiple zones.`,
      });
    }
    if (data.system_population !== undefined && data.occupant_diversity_d !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["occupant_diversity_d"],
        message: "Provide either system_population (Ps) or occupant_diversity_d (D), not both.",
      });
    }
    if (data.system_type !== "multi_zone_recirculating" && data.ev_method !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ev_method"],
        message: `ev_method applies only to multi_zone_recirculating systems, not ${data.system_type}.`,
      });
    }

    const seenIds = new Set<string>();
    for (const [idx, zone] of data.zones.entries()) {
      const zPath = ["zones", idx] as const;

      if (seenIds.has(zone.zone_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...zPath, "zone_id"],
          message: `Duplicate zone_id "${zone.zone_id}". Every zone must have a unique zone_id.`,
        });
      }
      seenIds.add(zone.zone_id);

      if (!zone.occupancy_category && !zone.custom_rates) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...zPath, "occupancy_category"],
          message: `Zone "${zone.zone_id}" must provide occupancy_category (ASHRAE 62.1-2022 Table 6-1) or custom_rates with a source.`,
        });
      }

      if (zone.occupants !== undefined && zone.occupant_source === "table_default") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...zPath, "occupant_source"],
          message: `Zone "${zone.zone_id}" cannot specify both explicit occupants and occupant_source: "table_default".`,
        });
      }

      if (zone.occupants === undefined) {
        if (zone.occupant_source !== "table_default") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...zPath, "occupants"],
            message: `Zone "${zone.zone_id}" requires explicit occupants (Pz) or occupant_source: "table_default".`,
          });
        } else if (!zone.occupancy_category) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...zPath, "occupancy_category"],
            message: `Zone "${zone.zone_id}" requested occupant_source: "table_default", which requires a Table 6-1 occupancy_category.`,
          });
        }
      }

      if (zone.air_distribution !== undefined && zone.ez_override !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...zPath, "ez_override"],
          message: `Zone "${zone.zone_id}" cannot specify both air_distribution and ez_override.`,
        });
      }

      if (data.system_type === "multi_zone_recirculating" && zone.primary_airflow_vpz_cfm === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...zPath, "primary_airflow_vpz_cfm"],
          message: `Zone "${zone.zone_id}" requires primary_airflow_vpz_cfm (Vpz > 0) for multi_zone_recirculating systems.`,
        });
      }
    }

    // Check derived physical feasibility invariants when structural inputs are valid.
    if (ctx.issues.length > 0) return;
    const preCheck = checkPhysicalFeasibility(data);
    if (preCheck !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: preCheck.path,
        message: preCheck.message,
      });
    }
  });

export type Ashrae621VrpInput = z.output<typeof ashrae621VrpInputSchema>;

export interface Ashrae621MetricValue<T extends number | string | null = number | null> {
  readonly value: T;
  readonly unit: string | null;
  readonly basis: string;
}

export interface Ashrae621VrpZoneDetail {
  readonly zoneId: string;
  readonly name: string;
  readonly categoryLabel: string;
  readonly occupancyCategory: Ashrae621OccupancyCategoryId | null;
  readonly rateBasis: string;
  readonly airClass: 1 | 2 | 3 | 4 | null;
  readonly areaFt2: number;
  readonly occupants: number;
  readonly occupantSource: "explicit" | "table_default";
  readonly occupantBasis: string;
  readonly rpCfmPerPerson: number;
  readonly raCfmPerSqft: number;
  readonly rpPzCfm: number;
  readonly raAzCfm: number;
  readonly vbzCfm: number;
  readonly ez: number;
  readonly ezBasis: string;
  readonly vozCfm: number;
  readonly primaryAirflowVpzCfm: number | null;
  readonly dischargeAirflowVdzCfm: number | null;
  readonly primaryAirFractionEp: number;
  readonly secondaryRecirculationEr: number;
  readonly zpz: number | null;
  readonly zdz: number | null;
  readonly evz: number | null;
  readonly isCritical: boolean;
}

export interface Ashrae621VrpDetail {
  readonly systemLabel: string;
  readonly systemType: Ashrae621SystemType;
  readonly evMethod: Ashrae621EvMethod | null;
  readonly zoneCount: number;
  readonly totalAreaFt2: number;
  readonly sumZonePopulations: number;
  readonly systemPopulation: number | null;
  readonly occupantDiversityD: number;
  readonly sumRpPzCfm: number;
  readonly sumRaAzCfm: number;
  readonly sumVbzCfm: number;
  readonly sumVozCfm: number;
  readonly vouCfm: number;
  readonly vpsCfm: number | null;
  readonly xs: number | null;
  readonly maxZpz: number | null;
  readonly ev: number;
  readonly votCfm: number;
  readonly oaPercent: number | null;
  readonly criticalZoneId: string | null;
  readonly criticalZoneName: string | null;
  readonly designOaIntakeCfm: number | null;
  readonly marginCfm: number | null;
  readonly status: Ashrae621VrpStatus;
  readonly metrics: {
    readonly vouCfm: Ashrae621MetricValue<number>;
    readonly vpsCfm: Ashrae621MetricValue<number | null>;
    readonly xs: Ashrae621MetricValue<number | null>;
    readonly occupantDiversityD: Ashrae621MetricValue<number>;
    readonly maxZpz: Ashrae621MetricValue<number | null>;
    readonly ev: Ashrae621MetricValue<number>;
    readonly votCfm: Ashrae621MetricValue<number>;
    readonly oaPercent: Ashrae621MetricValue<number | null>;
    readonly marginCfm: Ashrae621MetricValue<number | null>;
    readonly status: Ashrae621MetricValue<Ashrae621VrpStatus>;
  };
  readonly zones: readonly Ashrae621VrpZoneDetail[];
}

export class Ashrae621VrpRefusalError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "Ashrae621VrpRefusalError";
  }
}

const ashraeCite = (clause: string, detail?: string): Citation => ({
  source: "code",
  code: "ASHRAE 62.1",
  edition: "2022",
  clause,
  ...(detail ? { detail } : {}),
  text: `ASHRAE 62.1-2022 ${clause}${detail ? ` (${detail})` : ""}`,
});

const CITE_EQ_6_1 = ashraeCite("§6.2.1.1, Eq. 6-1", "Vbz = Rp * Pz + Ra * Az");
const CITE_TABLE_6_1 = ashraeCite("Table 6-1", "Minimum Ventilation Rates in Breathing Zone");
const CITE_TABLE_6_4 = ashraeCite("Table 6-4", "Zone Air Distribution Effectiveness Ez");
const CITE_EQ_6_2 = ashraeCite("§6.2.1.3, Eq. 6-2", "Voz = Vbz / Ez");
const CITE_SINGLE_ZONE = ashraeCite("§6.2.3, Eq. 6-3", "Single-Zone Systems: Vot = Voz");
const CITE_100_OA = ashraeCite("§6.2.4, Eq. 6-4", "100% Outdoor Air Systems: Vot = sum(Voz)");
const CITE_EQ_6_5 = ashraeCite("§6.2.5.1, Eq. 6-5", "Zone Primary Outdoor Air Fraction Zpz = Voz / Vpz");
const CITE_EQ_6_6 = ashraeCite("§6.2.5.2, Eq. 6-6", "System Population Diversity D = Ps / sum(Pz)");
const CITE_EQ_6_7 = ashraeCite("§6.2.5.3, Eq. 6-7", "Uncorrected Outdoor Air Intake Vou = D * sum(Rp*Pz) + sum(Ra*Az)");
const CITE_EQ_6_8 = ashraeCite("§6.2.5.3, Eq. 6-8", "Average Outdoor Air Fraction Xs = Vou / Vps");
const CITE_TABLE_6_5: Citation = {
  source: "code", code: "ASHRAE 62.1", edition: "2016", clause: "Table 6.2.5.2",
  text: "Legacy ASHRAE 62.1-2016 Table 6.2.5.2 interpolation before Addendum f",
};
const CITE_SIMPLIFIED = ashraeCite("§6.2.5.3.1–2", "Diversity-based Ev and minimum primary airflow Vpz-min = 1.5 Voz");
const CITE_APPENDIX_A = ashraeCite("Normative Appendix A, Eq. A-2", "System Ventilation Efficiency Evz = (Fa + Xs*Fb - Zdz*Fc) / Fa");
const CITE_EQ_6_9 = ashraeCite("§6.2.5.4, Eq. 6-9", "Outdoor Air Intake Vot = Vou / Ev");
const CITE_AIR_CLASS = ashraeCite("§5.18", "Air Classification and Recirculation");

/** Linear interpolation on legacy Table 6-5 breakpoints (Zpz <= 0.55). */
export function interpolateTable65Ev(zpz: number): number | null {
  if (!Number.isFinite(zpz) || zpz < 0 || zpz > 0.55 + 1e-12) return null;
  if (zpz <= 0.15) return 1.0;
  for (let i = 0; i < ASHRAE621_TABLE_6_5_BREAKPOINTS.length - 1; i++) {
    const p0 = ASHRAE621_TABLE_6_5_BREAKPOINTS[i];
    const p1 = ASHRAE621_TABLE_6_5_BREAKPOINTS[i + 1];
    if (!p0 || !p1) continue;
    const [x0, y0] = p0;
    const [x1, y1] = p1;
    if (zpz <= x1 + 1e-12) {
      const t = Math.min(1, Math.max(0, (zpz - x0) / (x1 - x0)));
      return y0 + (y1 - y0) * t;
    }
  }
  return null;
}

interface ResolvedZonePre {
  readonly zoneId: string;
  readonly name: string;
  readonly categoryLabel: string;
  readonly occupancyCategory: Ashrae621OccupancyCategoryId | null;
  readonly rateBasis: string;
  readonly customRateSource: string | null;
  readonly airClass: 1 | 2 | 3 | 4 | null;
  readonly areaFt2: number;
  readonly occupants: number;
  readonly occupantSource: "explicit" | "table_default";
  readonly occupantBasis: string;
  readonly rpCfmPerPerson: number;
  readonly raCfmPerSqft: number;
  readonly rpPzCfm: number;
  readonly raAzCfm: number;
  readonly vbzCfm: number;
  readonly ez: number;
  readonly ezBasis: string;
  readonly vozCfm: number;
  readonly primaryAirflowVpzCfm: number | null;
  readonly dischargeAirflowVdzCfm: number | null;
  readonly primaryAirFractionEp: number;
  readonly secondaryRecirculationEr: number;
  readonly zpz: number | null;
  readonly zdz: number | null;
}

function resolveZonePre(zone: Ashrae621VrpInput["zones"][number]): ResolvedZonePre {
  const tableCat = zone.occupancy_category ? ASHRAE621_TABLE_6_1[zone.occupancy_category] : null;
  if (!zone.custom_rates && !tableCat) {
    throw new Ashrae621VrpRefusalError(`Zone "${zone.zone_id}" requires occupancy_category or custom_rates.`);
  }
  const rp = zone.custom_rates ? zone.custom_rates.rp_cfm_per_person : (tableCat?.rpCfmPerPerson ?? 0);
  const ra = zone.custom_rates ? zone.custom_rates.ra_cfm_per_sqft : (tableCat?.raCfmPerSqft ?? 0);
  const airClass = zone.custom_rates
    ? (zone.custom_rates.air_class ?? tableCat?.airClass ?? null)
    : (tableCat?.airClass ?? null);
  const categoryLabel = tableCat
    ? (zone.custom_rates ? `${tableCat.label} (custom rates)` : tableCat.label)
    : "Custom occupancy";
  const rateBasis = zone.custom_rates
    ? `Custom rates: Rp=${rp} cfm/p, Ra=${ra} cfm/ft2 (${zone.custom_rates.source})`
    : `ASHRAE 62.1-2022 Table 6-1 (${tableCat?.label ?? ""}): Rp=${rp} cfm/p, Ra=${ra} cfm/ft2`;

  const occupantSource: "explicit" | "table_default" =
    zone.occupants !== undefined ? "explicit" : "table_default";
  if (zone.occupants === undefined && !tableCat) {
    throw new Ashrae621VrpRefusalError(`Zone "${zone.zone_id}" requested table_default occupants without a Table 6-1 occupancy_category.`);
  }
  const defaultDensity = tableCat?.defaultDensityPer1000Ft2 ?? 0;
  const occupants =
    zone.occupants !== undefined
      ? zone.occupants
      : (defaultDensity * zone.area_ft2) / 1000;
  const occupantBasis =
    occupantSource === "explicit"
      ? `Explicit zone population Pz = ${round(occupants, 3)} persons`
      : `ASHRAE 62.1-2022 Table 6-1 default occupant density (${defaultDensity}/1000 ft2 x ${zone.area_ft2} ft2 = ${round(occupants, 3)} persons; default, verify against design occupancy)`;

  let ez: number;
  let ezBasis: string;
  if (zone.ez_override !== undefined) {
    ez = zone.ez_override;
    ezBasis = zone.ez_source
      ? `Explicit Ez override = ${ez} (${zone.ez_source})`
      : `Explicit Ez override = ${ez}`;
  } else {
    const distId = zone.air_distribution ?? "ceiling_cool_supply";
    const dist = ASHRAE621_TABLE_6_4[distId];
    ez = dist.ez;
    ezBasis =
      zone.air_distribution === undefined
        ? `Default ASHRAE 62.1-2022 Table 6-4 (${dist.label}): Ez = ${ez}`
        : `ASHRAE 62.1-2022 Table 6-4 (${dist.label}): Ez = ${ez}`;
  }

  const rpPzCfm = rp * occupants;
  const raAzCfm = ra * zone.area_ft2;
  const vbzCfm = rpPzCfm + raAzCfm;
  const vozCfm = vbzCfm / ez;

  const ep = zone.primary_air_fraction_ep ?? 1.0;
  const er = zone.secondary_recirculation_er ?? 0.0;
  const vpz = zone.primary_airflow_vpz_cfm ?? null;
  const vdz = vpz !== null ? vpz / ep : null;
  const zpz = vpz !== null ? vozCfm / vpz : null;
  const zdz = vdz !== null ? vozCfm / vdz : null;

  return {
    zoneId: zone.zone_id,
    name: zone.name,
    categoryLabel,
    occupancyCategory: zone.occupancy_category ?? null,
    rateBasis,
    customRateSource: zone.custom_rates?.source ?? null,
    airClass,
    areaFt2: zone.area_ft2,
    occupants,
    occupantSource,
    occupantBasis,
    rpCfmPerPerson: rp,
    raCfmPerSqft: ra,
    rpPzCfm,
    raAzCfm,
    vbzCfm,
    ez,
    ezBasis,
    vozCfm,
    primaryAirflowVpzCfm: vpz,
    dischargeAirflowVdzCfm: vdz,
    primaryAirFractionEp: ep,
    secondaryRecirculationEr: er,
    zpz,
    zdz,
  };
}

function checkPhysicalFeasibility(data: Ashrae621VrpInput): { readonly path: (string | number)[]; readonly message: string } | null {
  const zones = data.zones.map(resolveZonePre);

  // Check zone-level primary airflow feasibility (Voz <= Vpz whenever Vpz is given).
  for (const [idx, z] of zones.entries()) {
    if (z.primaryAirflowVpzCfm !== null && z.vozCfm > z.primaryAirflowVpzCfm + 1e-9) {
      return {
        path: ["zones", idx, "primary_airflow_vpz_cfm"],
        message: `Infeasible zone "${z.zoneId}" (${z.name}): required zone outdoor airflow Voz (${round(z.vozCfm, 2)} cfm) exceeds primary airflow Vpz (${round(z.primaryAirflowVpzCfm, 2)} cfm), giving Zpz = ${round(z.zpz ?? 0, 4)} > 1.0. Increase Vpz, improve Ez, or use a dedicated outdoor air system.`,
      };
    }
  }

  const sumPz = zones.reduce((acc, z) => acc + z.occupants, 0);
  if (data.system_population !== undefined) {
    if (sumPz === 0 && data.system_population > 0) {
      return {
        path: ["system_population"],
        message: `system_population (${data.system_population}) exceeds sum of zone populations (${sumPz}). Diversity D = Ps / sum(Pz) cannot exceed 1.0.`,
      };
    }
    if (sumPz > 0 && data.system_population > sumPz + 1e-9) {
      return {
        path: ["system_population"],
        message: `system_population (${data.system_population}) exceeds sum of zone populations (${round(sumPz, 3)}). ASHRAE 62.1 Eq. 6-6 requires Ps <= sum(Pz) (D <= 1.0).`,
      };
    }
  }

  const supplied = data.system_primary_airflow_vps_cfm ?? (data.system_type === "single_zone"
    ? zones[0]?.primaryAirflowVpzCfm
    : zones.every(z => z.primaryAirflowVpzCfm !== null) ? zones.reduce((sum, z) => sum + (z.primaryAirflowVpzCfm ?? 0), 0) : null);
  if (supplied != null) {
    if (data.system_type === "single_zone" && supplied < (zones[0]?.vozCfm ?? 0)) {
      return { path: ["system_primary_airflow_vps_cfm"], message: "Required outdoor air intake Voz exceeds the single-zone system primary airflow." };
    }
    if (data.design_oa_intake_cfm !== undefined && data.design_oa_intake_cfm > supplied) {
      return { path: ["design_oa_intake_cfm"], message: "Design outdoor air intake exceeds the available system primary airflow." };
    }
  }
  if (data.system_type === "dedicated_100_oa" && data.system_primary_airflow_vps_cfm !== undefined) {
    const sumVoz = zones.reduce((acc, z) => acc + z.vozCfm, 0);
    if (data.system_primary_airflow_vps_cfm < sumVoz - 1e-9) {
      return {
        path: ["system_primary_airflow_vps_cfm"],
        message: `system_primary_airflow_vps_cfm (${round(data.system_primary_airflow_vps_cfm, 2)} cfm) is less than required 100% OA intake Vot = sum(Voz) (${round(sumVoz, 2)} cfm).`,
      };
    }
  }

  if (data.system_type === "multi_zone_recirculating") {
    const d =
      data.system_population !== undefined
        ? (sumPz > 0 ? data.system_population / sumPz : 1.0)
        : (data.occupant_diversity_d ?? 1.0);
    const sumRpPz = zones.reduce((acc, z) => acc + z.rpPzCfm, 0);
    const sumRaAz = zones.reduce((acc, z) => acc + z.raAzCfm, 0);
    const vou = d * sumRpPz + sumRaAz;
    const sumVpz = zones.reduce((acc, z) => acc + (z.primaryAirflowVpzCfm ?? 0), 0);
    const vps = data.system_primary_airflow_vps_cfm ?? sumVpz;

    if (vps < vou - 1e-9) {
      return {
        path: ["system_primary_airflow_vps_cfm"],
        message: `System primary airflow Vps (${round(vps, 2)} cfm) is less than uncorrected outdoor air intake Vou (${round(vou, 2)} cfm), giving Xs = ${round(vou / vps, 4)} > 1.0.`,
      };
    }

    const xs = vps > 0 ? vou / vps : 0;
    const evMethod: Ashrae621EvMethod = data.ev_method ?? "appendix_a";

    const firstZone = zones[0];
    if (!firstZone) return { path: ["zones"], message: "At least one ventilation zone is required." };

    if (evMethod === "simplified") {
      for (const [idx, zone] of zones.entries()) {
        const minimum = simplifiedMinimumPrimaryCfm(zone.vozCfm);
        if ((zone.primaryAirflowVpzCfm ?? 0) < minimum) {
          return {
            path: ["zones", idx, "primary_airflow_vpz_cfm"],
            message: `Zone "${zone.zoneId}" requires primary airflow Vpz >= 1.5 Voz (${minimum} cfm) under the simplified procedure.`,
          };
        }
      }
      if (vou / simplifiedVrpEfficiency(d) > vps) {
        return { path: ["system_primary_airflow_vps_cfm"], message: "Simplified Vot exceeds the available system primary airflow." };
      }
    } else if (evMethod === "simplified_table_6_5") {
      let maxZone = firstZone;
      for (const z of zones) {
        if ((z.zpz ?? 0) > (maxZone.zpz ?? 0)) maxZone = z;
      }
      const maxZpz = maxZone.zpz ?? 0;
      if (maxZpz > 0.55 + 1e-12) {
        return {
          path: ["ev_method"],
          message: `Critical zone "${maxZone.zoneId}" (${maxZone.name}) has Zpz = ${round(maxZpz, 4)} > 0.55, which exceeds legacy Table 6-5 simplified limits. Use ev_method: "appendix_a" (Normative Appendix A) or increase primary airflow Vpz.`,
        };
      }
      const ev = interpolateTable65Ev(maxZpz);
      if (ev === null || ev <= 0) {
        return {
          path: ["ev_method"],
          message: `Table 6-5 simplified Ev could not be interpolated for max(Zpz) = ${round(maxZpz, 4)}.`,
        };
      }
      const vot = vou / ev;
      if (vot > vps + 1e-6) {
        return {
          path: ["system_primary_airflow_vps_cfm"],
          message: `Required outdoor air intake Vot (${round(vot, 2)} cfm) exceeds system primary airflow Vps (${round(vps, 2)} cfm) (> 100% OA). Increase Vps or critical zone Vpz.`,
        };
      }
    } else {
      let minEvz = Number.POSITIVE_INFINITY;
      let critZone = firstZone;
      for (const z of zones) {
        const { fa, fb, fc } = appendixAFactors(z.primaryAirFractionEp, z.secondaryRecirculationEr, z.ez);
        if (fa <= 0) {
          return {
            path: ["zones"],
            message: `Zone "${z.zoneId}" produced non-positive Appendix A factor Fa = ${round(fa, 4)}.`,
          };
        }
        const evz = appendixAEfficiency(fa, fb, fc, xs, z.zdz ?? 0);
        if (evz < minEvz) {
          minEvz = evz;
          critZone = z;
        }
      }
      if (!Number.isFinite(minEvz) || minEvz <= 0) {
        return {
          path: ["zones"],
          message: `Critical zone "${critZone.zoneId}" (${critZone.name}) yielded non-positive Appendix A ventilation efficiency Evz = ${round(minEvz, 4)} <= 0. Increase primary airflow Vpz or adjust zone parameters.`,
        };
      }
      const vot = vou / minEvz;
      if (vot > vps + 1e-6) {
        return {
          path: ["system_primary_airflow_vps_cfm"],
          message: `Required outdoor air intake Vot (${round(vot, 2)} cfm) exceeds system primary airflow Vps (${round(vps, 2)} cfm) (> 100% OA). Increase Vps or critical zone Vpz.`,
        };
      }
    }
  }

  return null;
}

/** Pure deterministic ASHRAE 62.1-2022 VRP solver shared by `CALC_POINT` and `CALC_SHEET_POINT`. */
export function runAshrae621Vrp(input: Ashrae621VrpInput): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: Ashrae621VrpDetail;
} {
  const feasibility = checkPhysicalFeasibility(input);
  if (feasibility !== null) throw new Ashrae621VrpRefusalError(feasibility.message);

  const systemLabel = input.system_label?.trim() || "Ventilation System";
  const preZones = input.zones.map(resolveZonePre);

  const totalAreaFt2 = preZones.reduce((acc, z) => acc + z.areaFt2, 0);
  const sumZonePopulations = preZones.reduce((acc, z) => acc + z.occupants, 0);
  const sumRpPzCfm = preZones.reduce((acc, z) => acc + z.rpPzCfm, 0);
  const sumRaAzCfm = preZones.reduce((acc, z) => acc + z.raAzCfm, 0);
  const sumVbzCfm = preZones.reduce((acc, z) => acc + z.vbzCfm, 0);
  const sumVozCfm = preZones.reduce((acc, z) => acc + z.vozCfm, 0);

  const issues: CalcIssue[] = [];
  const steps: CalcStep[] = [];
  const customCites: Citation[] = [];

  for (const z of preZones) {
    if (z.customRateSource) {
      customCites.push({
        source: "design_criteria",
        code: "Custom ventilation rates",
        edition: null,
        clause: z.customRateSource,
        detail: `${z.zoneId}: Rp=${z.rpCfmPerPerson} cfm/p, Ra=${z.raCfmPerSqft} cfm/ft2`,
        text: `${z.zoneId}: Rp=${z.rpCfmPerPerson} cfm/person, Ra=${z.raCfmPerSqft} cfm/ft2 (source: ${z.customRateSource})`,
      });
    }
    if (z.occupantSource === "table_default") {
      issues.push({
        severity: "info",
        message: `Zone "${z.zoneId}" (${z.name}) uses ASHRAE 62.1-2022 Table 6-1 default occupant density (${round(z.occupants, 2)} persons); confirm against architectural design occupancy.`,
        cite: [CITE_TABLE_6_1],
      });
    }
    steps.push({
      label: `Zone ${z.zoneId} (${z.name}) breathing & zone OA`,
      detail: `Vbz = ${z.rpCfmPerPerson}*${round(z.occupants, 3)} + ${z.raCfmPerSqft}*${z.areaFt2} = ${round(z.vbzCfm, 2)} cfm; Ez = ${z.ez}; Voz = ${round(z.vozCfm, 2)} cfm (${z.rateBasis}; ${z.ezBasis}).`,
      cite: [CITE_TABLE_6_1, CITE_EQ_6_1, CITE_TABLE_6_4, CITE_EQ_6_2],
    });
  }

  let evMethod: Ashrae621EvMethod | null = null;
  let occupantDiversityD = 1.0;
  let diversityBasis = "No population diversity applied (D = 1.0)";
  let vouCfm: number;
  let vouBasis: string;
  let vpsCfm: number | null = null;
  let vpsBasis: string;
  let xs: number | null = null;
  let xsBasis: string;
  let maxZpz: number | null = null;
  let maxZpzBasis: string;
  let ev: number;
  let evBasis: string;
  let votCfm: number;
  let votBasis: string;
  let criticalZoneId: string | null = null;
  let criticalZoneName: string | null = null;
  let zonesDetail: Ashrae621VrpZoneDetail[];
  const systemCites: Citation[] = [];

  const firstPreZone = preZones[0];
  if (!firstPreZone) {
    throw new Ashrae621VrpRefusalError("At least one ventilation zone is required.");
  }

  if (input.system_type === "single_zone") {
    const z = firstPreZone;
    vouCfm = z.vbzCfm;
    vouBasis = `Single-zone breathing zone OA Vbz = ${round(z.vbzCfm, 2)} cfm (ASHRAE 62.1-2022 Eq. 6-1)`;
    ev = 1.0;
    evBasis = "Single-zone system: Ev = 1.0 (ASHRAE 62.1-2022 §6.2.3)";
    votCfm = z.vozCfm;
    votBasis = `ASHRAE 62.1-2022 §6.2.3 Eq. 6-3: Vot = Voz = Vbz / Ez = ${round(z.vbzCfm, 2)} / ${z.ez} = ${round(votCfm, 2)} cfm`;
    criticalZoneId = z.zoneId;
    criticalZoneName = z.name;
    vpsCfm = input.system_primary_airflow_vps_cfm ?? z.primaryAirflowVpzCfm;
    vpsBasis =
      vpsCfm !== null
        ? (input.system_primary_airflow_vps_cfm !== undefined
            ? `Explicit system primary airflow Vps = ${round(vpsCfm, 2)} cfm`
            : `Single-zone primary airflow Vpz = ${round(vpsCfm, 2)} cfm`)
        : "Not provided (optional for single-zone systems)";
    xs = vpsCfm !== null && vpsCfm > 0 ? vouCfm / vpsCfm : null;
    xsBasis = xs !== null && vpsCfm !== null ? `Vbz / Vps = ${round(vouCfm, 2)} / ${round(vpsCfm, 2)} = ${round(xs, 4)}` : "Not calculated (Vps omitted)";
    maxZpz = z.zpz;
    maxZpzBasis = maxZpz !== null ? `Single-zone Zpz = Voz / Vpz = ${round(maxZpz, 4)}` : "Not calculated (Vpz omitted)";
    systemCites.push(CITE_SINGLE_ZONE, CITE_EQ_6_1, CITE_EQ_6_2);

    zonesDetail = [
      {
        ...z,
        evz: 1.0,
        isCritical: true,
      },
    ];
    steps.push({
      label: "Single-zone outdoor air intake (Vot)",
      detail: `ASHRAE 62.1-2022 §6.2.3: Vot = Voz = ${round(votCfm, 2)} cfm.`,
      cite: [CITE_SINGLE_ZONE],
    });
  } else if (input.system_type === "dedicated_100_oa") {
    vouCfm = sumVbzCfm;
    vouBasis = `Sum of breathing zone OA across ${preZones.length} zone(s): sum(Vbz) = ${round(vouCfm, 2)} cfm`;
    ev = 1.0;
    evBasis = "100% outdoor air system: Ev = 1.0 (ASHRAE 62.1-2022 §6.2.4)";
    votCfm = sumVozCfm;
    votBasis = `ASHRAE 62.1-2022 §6.2.4 Eq. 6-4: Vot = sum(Voz) = ${round(votCfm, 2)} cfm`;
    vpsCfm = input.system_primary_airflow_vps_cfm ?? votCfm;
    vpsBasis =
      input.system_primary_airflow_vps_cfm !== undefined
        ? `Explicit 100% OA system supply airflow Vps = ${round(vpsCfm, 2)} cfm`
        : `100% OA system supply airflow equals Vot = ${round(vpsCfm, 2)} cfm`;
    xs = vpsCfm > 0 ? vouCfm / vpsCfm : null;
    xsBasis = xs !== null ? `sum(Vbz) / Vps = ${round(xs, 4)}` : "Not applicable";
    const zpzValues = preZones.map((z) => z.zpz).filter((v): v is number => v !== null);
    maxZpz = zpzValues.length > 0 ? Math.max(...zpzValues) : null;
    maxZpzBasis = maxZpz !== null ? `Maximum zone Zpz across provided Vpz = ${round(maxZpz, 4)}` : "Not applicable for 100% OA system (Vpz omitted)";
    systemCites.push(CITE_100_OA, CITE_EQ_6_1, CITE_EQ_6_2);

    zonesDetail = preZones.map((z) => ({
      ...z,
      evz: 1.0,
      isCritical: false,
    }));
    steps.push({
      label: "100% outdoor air intake (Vot)",
      detail: `ASHRAE 62.1-2022 §6.2.4: Vot = sum(Voz) = ${round(votCfm, 2)} cfm across ${preZones.length} zone(s).`,
      cite: [CITE_100_OA],
    });
  } else {
    // multi_zone_recirculating (§6.2.5 & Normative Appendix A)
    evMethod = input.ev_method ?? "appendix_a";

    if (input.system_population !== undefined) {
      occupantDiversityD = sumZonePopulations > 0 ? input.system_population / sumZonePopulations : 1.0;
      diversityBasis = `ASHRAE 62.1-2022 Eq. 6-6: D = Ps / sum(Pz) = ${input.system_population} / ${round(sumZonePopulations, 3)} = ${round(occupantDiversityD, 4)}`;
    } else if (input.occupant_diversity_d !== undefined) {
      occupantDiversityD = input.occupant_diversity_d;
      diversityBasis = `Explicit system occupant diversity D = ${round(occupantDiversityD, 4)} (ASHRAE 62.1-2022 Eq. 6-6)`;
    } else {
      occupantDiversityD = 1.0;
      diversityBasis = "Default system occupant diversity D = 1.0 (system_population omitted; ASHRAE 62.1-2022 §6.2.5.2)";
    }

    vouCfm = occupantDiversityD * sumRpPzCfm + sumRaAzCfm;
    vouBasis = `ASHRAE 62.1-2022 Eq. 6-7: Vou = D * sum(Rp*Pz) + sum(Ra*Az) = ${round(occupantDiversityD, 4)} * ${round(sumRpPzCfm, 2)} + ${round(sumRaAzCfm, 2)} = ${round(vouCfm, 2)} cfm`;

    const sumVpz = preZones.reduce((acc, z) => acc + (z.primaryAirflowVpzCfm ?? 0), 0);
    vpsCfm = input.system_primary_airflow_vps_cfm ?? sumVpz;
    vpsBasis =
      input.system_primary_airflow_vps_cfm !== undefined
        ? `Explicit system primary airflow Vps = ${round(vpsCfm, 2)} cfm`
        : `Sum of zone primary airflows sum(Vpz) = ${round(vpsCfm, 2)} cfm`;

    xs = vpsCfm > 0 ? vouCfm / vpsCfm : 0;
    xsBasis = `ASHRAE 62.1-2022 Eq. 6-8: Xs = Vou / Vps = ${round(vouCfm, 2)} / ${round(vpsCfm, 2)} = ${round(xs, 4)}`;

    steps.push({
      label: "System uncorrected outdoor air & average OA fraction",
      detail: `D = ${round(occupantDiversityD, 4)}; Vou = ${round(vouCfm, 2)} cfm; Vps = ${round(vpsCfm, 2)} cfm; Xs = ${round(xs, 4)}.`,
      cite: [CITE_EQ_6_6, CITE_EQ_6_7, CITE_EQ_6_8],
    });

    let maxZpzZone = firstPreZone;
    for (const z of preZones) {
      if ((z.zpz ?? 0) > (maxZpzZone.zpz ?? 0)) maxZpzZone = z;
    }
    maxZpz = maxZpzZone.zpz ?? 0;
    maxZpzBasis = `ASHRAE 62.1-2022 Eq. 6-5: max(Zpz) = ${round(maxZpz, 4)} at zone "${maxZpzZone.zoneId}" (${maxZpzZone.name})`;

    if (evMethod === "simplified") {
      ev = simplifiedVrpEfficiency(occupantDiversityD);
      evBasis = `ASHRAE 62.1-2022 §6.2.5.3 simplified: D = ${round(occupantDiversityD, 4)}, Ev = ${round(ev, 4)}. All zones supply at least 1.5 Voz.`;
      systemCites.push(CITE_EQ_6_6, CITE_EQ_6_7, CITE_SIMPLIFIED, CITE_EQ_6_9);
      zonesDetail = preZones.map(z => ({ ...z, evz: null, isCritical: false }));
      for (const z of preZones) {
        steps.push({ label: `Minimum primary airflow for ${z.name}`,
          detail: `Vpz >= ${simplifiedMinimumPrimaryCfm(z.vozCfm)} cfm (1.5 Voz). Provided ${z.primaryAirflowVpzCfm} cfm.`,
          cite: [CITE_SIMPLIFIED] });
      }
    } else if (evMethod === "simplified_table_6_5") {
      issues.push({ severity: "warning", message: "Legacy ventilation efficiency comparison. Select simplified or appendix_a to check the 2022 procedure.", cite: [CITE_TABLE_6_5] });
      const evCalc = interpolateTable65Ev(maxZpz);
      if (evCalc === null) {
        throw new Ashrae621VrpRefusalError(`Table 6-5 simplified Ev cannot evaluate max(Zpz) = ${round(maxZpz, 4)} > 0.55.`);
      }
      ev = evCalc;
      criticalZoneId = maxZpzZone.zoneId;
      criticalZoneName = maxZpzZone.name;
      evBasis = `legacy Table 6-5 linear interpolation at max(Zpz) = ${round(maxZpz, 4)} (zone "${criticalZoneId}"): Ev = ${round(ev, 4)}`;
      systemCites.push(CITE_EQ_6_5, CITE_EQ_6_6, CITE_EQ_6_7, CITE_EQ_6_8, CITE_TABLE_6_5, CITE_EQ_6_9);

      zonesDetail = preZones.map((z) => ({
        ...z,
        evz: z.zpz !== null ? interpolateTable65Ev(z.zpz) : null,
        isCritical: z.zoneId === criticalZoneId,
      }));
    } else {
      // Normative Appendix A Eq. A-2
      let minEvz = Number.POSITIVE_INFINITY;
      let critZone = firstPreZone;
      const evzByZoneId = new Map<string, number>();
      for (const z of preZones) {
        const { fa, fb, fc } = appendixAFactors(z.primaryAirFractionEp, z.secondaryRecirculationEr, z.ez);
        const evz = appendixAEfficiency(fa, fb, fc, xs, z.zdz ?? 0);
        evzByZoneId.set(z.zoneId, evz);
        if (evz < minEvz) {
          minEvz = evz;
          critZone = z;
        }
      }
      ev = minEvz;
      criticalZoneId = critZone.zoneId;
      criticalZoneName = critZone.name;
      const singlePath =
        Math.abs(critZone.primaryAirFractionEp - 1) < 1e-12 &&
        Math.abs(critZone.secondaryRecirculationEr) < 1e-12;
      evBasis = singlePath
        ? `ASHRAE 62.1-2022 Appendix A Eq. A-2 (single-path): Ev = min(Evz) = 1 + Xs - Zpz = 1 + ${round(xs, 4)} - ${round(critZone.zpz ?? 0, 4)} = ${round(ev, 4)} (critical zone "${criticalZoneId}")`
        : `ASHRAE 62.1-2022 Appendix A Eq. A-2 (Ep=${critZone.primaryAirFractionEp}, Er=${critZone.secondaryRecirculationEr}): Ev = min(Evz) = ${round(ev, 4)} (critical zone "${criticalZoneId}")`;
      systemCites.push(CITE_EQ_6_5, CITE_EQ_6_6, CITE_EQ_6_7, CITE_EQ_6_8, CITE_APPENDIX_A, CITE_EQ_6_9);

      zonesDetail = preZones.map((z) => ({
        ...z,
        evz: evzByZoneId.get(z.zoneId) ?? null,
        isCritical: z.zoneId === criticalZoneId,
      }));

      if (maxZpz > 0.55 + 1e-12) {
        issues.push({
          severity: "warning",
          message: `High critical zone primary outdoor air fraction Zpz = ${round(maxZpz, 4)} (> 0.55) in "${maxZpzZone.zoneId}" (${maxZpzZone.name}): exceeds Table 6-5 simplified limit; verify system %OA penalty or increase critical zone Vpz / consider DOAS.`,
          cite: [CITE_TABLE_6_5, CITE_APPENDIX_A],
        });
      }
    }

    votCfm = vouCfm / ev;
    votBasis = `ASHRAE 62.1-2022 Eq. 6-9: Vot = Vou / Ev = ${round(vouCfm, 2)} / ${round(ev, 4)} = ${round(votCfm, 2)} cfm`;

    steps.push({
      label: `System ventilation efficiency (Ev) and intake (Vot)`,
      detail: `${evBasis}; Vot = Vou / Ev = ${round(votCfm, 2)} cfm.`,
      cite: [evMethod === "simplified" ? CITE_SIMPLIFIED : evMethod === "simplified_table_6_5" ? CITE_TABLE_6_5 : CITE_APPENDIX_A, CITE_EQ_6_9],
    });

    const nonClass1Zones = preZones.filter((z) => z.airClass !== null && z.airClass > 1);
    if (nonClass1Zones.length > 0 && preZones.length > 1) {
      issues.push({
        severity: "info",
        message: `Recirculating system serves Air Class > 1 zone(s): ${nonClass1Zones.map((z) => `${z.zoneId} (Class ${z.airClass})`).join(", ")}. Verify ASHRAE 62.1-2022 §5.18 recirculation restrictions.`,
        cite: [CITE_AIR_CLASS],
      });
    }
  }

  const oaPercent = vpsCfm !== null && vpsCfm > 0 ? (votCfm / vpsCfm) * 100 : null;
  const oaPercentBasis =
    oaPercent !== null && vpsCfm !== null
      ? `System outdoor air percentage: (Vot / Vps) * 100 = (${round(votCfm, 2)} / ${round(vpsCfm, 2)}) * 100 = ${round(oaPercent, 2)}%`
      : "Not calculated (system primary airflow Vps not provided)";

  const designOaIntakeCfm = input.design_oa_intake_cfm ?? null;
  let marginCfm: number | null = null;
  let marginBasis: string;
  let status: Ashrae621VrpStatus;
  let statusBasis: string;

  if (designOaIntakeCfm !== null) {
    marginCfm = designOaIntakeCfm - votCfm;
    status = designOaIntakeCfm >= votCfm ? "PASS" : "FAIL";
    marginBasis = `Design OA intake (${round(designOaIntakeCfm, 2)} cfm) - Required Vot (${round(votCfm, 2)} cfm) = ${round(marginCfm, 2)} cfm`;
    statusBasis =
      status === "PASS"
        ? `PASS: design OA intake (${round(designOaIntakeCfm, 2)} cfm) meets or exceeds required Vot (${round(votCfm, 2)} cfm)`
        : `FAIL: design OA intake (${round(designOaIntakeCfm, 2)} cfm) is short of required Vot (${round(votCfm, 2)} cfm) by ${round(votCfm - designOaIntakeCfm, 2)} cfm`;
    if (status === "FAIL") {
      issues.push({
        severity: "warning",
        message: statusBasis,
        cite: systemCites,
      });
    }
    steps.push({
      label: "Design outdoor air intake check",
      detail: `${status}: design intake ${round(designOaIntakeCfm, 2)} cfm vs required Vot ${round(votCfm, 2)} cfm (margin ${round(marginCfm, 2)} cfm).`,
      cite: systemCites,
    });
  } else {
    marginBasis = "Not checked: design_oa_intake_cfm not provided";
    status = "CALCULATED";
    statusBasis = "CALCULATED: required outdoor air intake Vot computed (pass design_oa_intake_cfm to check intake compliance)";
  }

  const allCites = [...systemCites, ...customCites];

  const values: CalcValue[] = [
    { key: "system_label", label: "Ventilation system", value: systemLabel, unit: null, cite: allCites },
    { key: "system_type", label: "System type", value: input.system_type, unit: null, cite: systemCites },
    { key: "ev_method", label: "Ev calculation method", value: evMethod ?? input.system_type, unit: null, cite: systemCites },
    { key: "zone_count", label: "Ventilation zones", value: zonesDetail.length, unit: null, cite: systemCites },
    { key: "total_area_ft2", label: "Total net occupiable floor area (sum Az)", value: round(totalAreaFt2, 2), unit: "ft2", cite: [CITE_EQ_6_1] },
    { key: "sum_zone_populations", label: "Sum of zone populations (sum Pz)", value: round(sumZonePopulations, 2), unit: null, cite: [CITE_EQ_6_1, CITE_EQ_6_6] },
    { key: "occupant_diversity_d", label: "System occupant diversity (D)", value: round(occupantDiversityD, 4), unit: "ratio", cite: [CITE_EQ_6_6] },
    { key: "sum_vbz_cfm", label: "Sum of breathing zone OA (sum Vbz)", value: round(sumVbzCfm, 2), unit: "cfm", cite: [CITE_TABLE_6_1, CITE_EQ_6_1, ...customCites] },
    { key: "sum_voz_cfm", label: "Sum of zone OA (sum Voz)", value: round(sumVozCfm, 2), unit: "cfm", cite: [CITE_TABLE_6_4, CITE_EQ_6_2] },
    { key: "vou_cfm", label: "Uncorrected outdoor air intake (Vou)", value: round(vouCfm, 2), unit: "cfm", cite: allCites },
    { key: "vps_cfm", label: "System primary airflow (Vps)", value: vpsCfm === null ? null : round(vpsCfm, 2), unit: "cfm", cite: systemCites },
    { key: "xs", label: "Average outdoor air fraction (Xs)", value: xs === null ? null : round(xs, 4), unit: "ratio", cite: systemCites },
    { key: "max_zpz", label: "Maximum zone primary OA fraction (max Zpz)", value: maxZpz === null ? null : round(maxZpz, 4), unit: "ratio", cite: systemCites },
    { key: "critical_zone_id", label: "Critical ventilation zone", value: criticalZoneId, unit: null, cite: systemCites },
    { key: "ev", label: "System ventilation efficiency (Ev)", value: round(ev, 4), unit: "ratio", cite: systemCites },
    { key: "vot_cfm", label: "Required outdoor air intake (Vot)", value: round(votCfm, 2), unit: "cfm", cite: allCites },
    { key: "oa_percent", label: "System outdoor air percentage (%OA)", value: oaPercent === null ? null : round(oaPercent, 2), unit: "%", cite: systemCites },
    { key: "design_oa_intake_cfm", label: "Design outdoor air intake", value: designOaIntakeCfm === null ? null : round(designOaIntakeCfm, 2), unit: "cfm", cite: systemCites },
    { key: "margin_cfm", label: "Outdoor air intake margin", value: marginCfm === null ? null : round(marginCfm, 2), unit: "cfm", cite: systemCites },
    { key: "status", label: "Compliance status", value: status, unit: null, cite: systemCites },
  ];

  const detail: Ashrae621VrpDetail = {
    systemLabel,
    systemType: input.system_type,
    evMethod,
    zoneCount: zonesDetail.length,
    totalAreaFt2: round(totalAreaFt2, 4),
    sumZonePopulations: round(sumZonePopulations, 4),
    systemPopulation: input.system_population ?? null,
    occupantDiversityD: round(occupantDiversityD, 6),
    sumRpPzCfm: round(sumRpPzCfm, 4),
    sumRaAzCfm: round(sumRaAzCfm, 4),
    sumVbzCfm: round(sumVbzCfm, 4),
    sumVozCfm: round(sumVozCfm, 4),
    vouCfm: round(vouCfm, 4),
    vpsCfm: vpsCfm === null ? null : round(vpsCfm, 4),
    xs: xs === null ? null : round(xs, 6),
    maxZpz: maxZpz === null ? null : round(maxZpz, 6),
    ev: round(ev, 6),
    votCfm: round(votCfm, 4),
    oaPercent: oaPercent === null ? null : round(oaPercent, 4),
    criticalZoneId,
    criticalZoneName,
    designOaIntakeCfm: designOaIntakeCfm === null ? null : round(designOaIntakeCfm, 4),
    marginCfm: marginCfm === null ? null : round(marginCfm, 4),
    status,
    metrics: {
      vouCfm: { value: round(vouCfm, 2), unit: "cfm", basis: vouBasis },
      vpsCfm: { value: vpsCfm === null ? null : round(vpsCfm, 2), unit: "cfm", basis: vpsBasis },
      xs: { value: xs === null ? null : round(xs, 4), unit: "ratio", basis: xsBasis },
      occupantDiversityD: { value: round(occupantDiversityD, 4), unit: "ratio", basis: diversityBasis },
      maxZpz: { value: maxZpz === null ? null : round(maxZpz, 4), unit: "ratio", basis: maxZpzBasis },
      ev: { value: round(ev, 4), unit: "ratio", basis: evBasis },
      votCfm: { value: round(votCfm, 2), unit: "cfm", basis: votBasis },
      oaPercent: { value: oaPercent === null ? null : round(oaPercent, 2), unit: "%", basis: oaPercentBasis },
      marginCfm: { value: marginCfm === null ? null : round(marginCfm, 2), unit: "cfm", basis: marginBasis },
      status: { value: status, unit: null, basis: statusBasis },
    },
    zones: zonesDetail.map((z) => ({
      ...z,
      occupants: round(z.occupants, 4),
      rpPzCfm: round(z.rpPzCfm, 4),
      raAzCfm: round(z.raAzCfm, 4),
      vbzCfm: round(z.vbzCfm, 4),
      vozCfm: round(z.vozCfm, 4),
      dischargeAirflowVdzCfm: z.dischargeAirflowVdzCfm === null ? null : round(z.dischargeAirflowVdzCfm, 4),
      zpz: z.zpz === null ? null : round(z.zpz, 6),
      zdz: z.zdz === null ? null : round(z.zdz, 6),
      evz: z.evz === null ? null : round(z.evz, 6),
    })),
  };

  return { values, steps, issues, detail };
}

export const ashrae621VrpCalc = defineCalc({
  id: ASHRAE621_VRP_CALC_ID,
  version: ASHRAE621_VRP_CALC_VERSION,
  domain: "mechanical",
  title: "ASHRAE 62.1-2022 Ventilation Rate Procedure (VRP) outdoor air calculator",
  summary:
    "ASHRAE Standard 62.1-2022 Ventilation Rate Procedure (VRP) for single-zone (§6.2.3), 100% outdoor air (§6.2.4), and multi-zone recirculating (§6.2.5 and Normative Appendix A) systems. Includes Table 6-1 occupancy category lookup (26 categories) or custom sourced rates, Table 6-4 air distribution effectiveness Ez, diversity-based simplified Ev (Vpz >= 1.5 Voz), legacy interpolation or Normative Appendix A Eq. A-2 exact Evz/Ev with critical zone identification, population diversity D, required outdoor air intake Vot, %OA, and optional design OA intake compliance check.",
  codeFamily: null,
  needsModel: false,
  input: ashrae621VrpInputSchema,
  example: {
    system_type: "multi_zone_recirculating",
    system_label: "AHU-1 (Office VAV)",
    ev_method: "appendix_a",
    system_population: 34,
    design_oa_intake_cfm: 650,
    zones: [
      {
        zone_id: "z1",
        name: "Open Office",
        occupancy_category: "office_space",
        area_ft2: 4000,
        occupants: 20,
        air_distribution: "ceiling_cool_supply",
        primary_airflow_vpz_cfm: 3200,
      },
      {
        zone_id: "z2",
        name: "Conference Room",
        occupancy_category: "conference_meeting",
        area_ft2: 500,
        occupants: 20,
        air_distribution: "ceiling_cool_supply",
        primary_airflow_vpz_cfm: 400,
      },
      {
        zone_id: "z3",
        name: "Corridor",
        occupancy_category: "corridor",
        area_ft2: 1000,
        occupants: 0,
        air_distribution: "ceiling_cool_supply",
        primary_airflow_vpz_cfm: 400,
      },
    ],
  },
  references: ASHRAE621_VRP_REFERENCES,
  run: (args) => runAshrae621Vrp(args),
});

export const ASHRAE621_VRP_CALCS = [ashrae621VrpCalc] as const;
