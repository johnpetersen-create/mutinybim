// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round } from "@permitzip/bim-calc";
import type { CalcIssue, CalcOutput, CalcStep, CalcValue, Citation } from "@permitzip/bim-calc";
import { WATER_HEATER_SIZING_CALC_ID, WATER_HEATER_SIZING_CALC_VERSION } from "./water-heater-sizing-id";
import { WATER_HEATER_SIZING_REFERENCES } from "./water-heater-sizing-references";

/**
 * `plumbing.water_heater_sizing`: Commercial domestic hot water (DHW) heater
 * recovery and storage tank sizing per ASHRAE Handbook — HVAC Applications
 * Chapter 50 (Service Water Heating, Table 7 Fixture-Demand & Storage Capacity
 * Factor Method) and ASPE Plumbing Engineering Design Handbook Vol. 2
 * (Domestic Water Heating Systems).
 *
 * Supports two input modes:
 * - Mode A (Fixture count table): `building_type` + `fixtures` using published
 *   ASHRAE Ch. 50 Table 7 / ASPE Vol. 2 fixture demand (GPH at 140 °F),
 *   building Demand Factor (DF), and Storage Capacity Factor (SF), each
 *   explicitly overridable.
 * - Mode B (Direct peak / multi-hour demand schedule): `peak_demand_gph` with
 *   optional `duration_hours`, or multi-interval `demand_profile`.
 *
 * Supports three sizing constraints:
 * - Balanced ASHRAE Table 7 pair (default when neither storage nor recovery is
 *   fixed): recovery = storage demand, nominal storage = storage demand × SF.
 * - Fixed storage (`storage_tank_gal`): solves required hourly recovery rate
 *   crediting net usable tank storage (`usable_storage_fraction`, default 0.70).
 * - Fixed recovery (`heater_recovery_gph`): solves required nominal storage
 *   tank volume from peak draw deficit divided by `usable_storage_fraction`.
 *
 * Includes cold/storage/mixed delivery temperature energy balance, mixing valve
 * hot-water dilution fraction, scald and Legionella temperature safety checks,
 * recirculation and standby heat losses, fuel/equipment input sizing (gas
 * condensing, gas non-condensing, electric resistance, heat pump, indirect
 * steam/boiler), redundancy unit breakdown (N, N+1, 2x67%, 3x50%), and
 * optional proposed equipment pass/fail verification.
 */

export { WATER_HEATER_SIZING_CALC_ID, WATER_HEATER_SIZING_CALC_VERSION } from "./water-heater-sizing-id";

export const WATER_LB_PER_GAL = 8.33;
export const BTUH_PER_KW = 3412.14;
export const DEFAULT_GAS_BTU_PER_CF = 1000;
export const DEFAULT_COLD_WATER_TEMP_F = 50;
export const DEFAULT_STORAGE_TEMP_F = 140;
export const DEFAULT_USABLE_STORAGE_FRACTION = 0.7;

export const WATER_HEATER_BUILDING_TYPES = [
  "apartment",
  "club",
  "gymnasium",
  "hospital",
  "hotel",
  "industrial",
  "office",
  "school",
  "restaurant_full",
  "restaurant_fast",
] as const;
export type WaterHeaterBuildingType = (typeof WATER_HEATER_BUILDING_TYPES)[number];

export const WATER_HEATER_FIXTURE_TYPES = [
  "lavatory_private",
  "lavatory_public",
  "shower",
  "kitchen_sink",
  "pantry_sink",
  "service_sink",
  "mop_basin",
  "dishwasher",
  "clothes_washer",
  "bathtub",
  "foot_basin",
  "pot_sink",
  "pre_rinse_spray",
  "custom",
] as const;
export type WaterHeaterFixtureType = (typeof WATER_HEATER_FIXTURE_TYPES)[number];

export const WATER_HEATER_FUEL_TYPES = [
  "gas_condensing",
  "gas_non_condensing",
  "electric_resistance",
  "heat_pump",
  "steam_or_boiler_indirect",
] as const;
export type WaterHeaterFuelType = (typeof WATER_HEATER_FUEL_TYPES)[number];

export const WATER_HEATER_REDUNDANCIES = ["N", "N+1", "2x67%", "3x50%"] as const;
export type WaterHeaterRedundancy = (typeof WATER_HEATER_REDUNDANCIES)[number];

export interface BuildingFactorRow {
  readonly label: string;
  readonly demandFactor: number;
  readonly storageFactor: number;
  readonly basis: string;
}

/** Published ASHRAE HVAC Applications Ch. 50 Table 7 & ASPE PEDH Vol. 2 demand/storage factors. */
export const ASHRAE_BUILDING_FACTORS: Readonly<Record<WaterHeaterBuildingType, BuildingFactorRow>> = {
  apartment: { label: "Apartment house", demandFactor: 0.3, storageFactor: 1.25, basis: "ASHRAE Applications Ch. 50 Table 7 (Apartment house)" },
  club: { label: "Club", demandFactor: 0.3, storageFactor: 0.9, basis: "ASHRAE Applications Ch. 50 Table 7 (Club)" },
  gymnasium: { label: "Gymnasium", demandFactor: 0.4, storageFactor: 1.0, basis: "ASHRAE Applications Ch. 50 Table 7 (Gymnasium)" },
  hospital: { label: "Hospital", demandFactor: 0.25, storageFactor: 0.6, basis: "ASHRAE Applications Ch. 50 Table 7 (Hospital)" },
  hotel: { label: "Hotel", demandFactor: 0.25, storageFactor: 0.8, basis: "ASHRAE Applications Ch. 50 Table 7 (Hotel)" },
  industrial: { label: "Industrial plant", demandFactor: 0.4, storageFactor: 1.0, basis: "ASHRAE Applications Ch. 50 Table 7 (Industrial plant)" },
  office: { label: "Office building", demandFactor: 0.3, storageFactor: 2.0, basis: "ASHRAE Applications Ch. 50 Table 7 (Office building)" },
  school: { label: "School", demandFactor: 0.4, storageFactor: 1.0, basis: "ASHRAE Applications Ch. 50 Table 7 (School)" },
  restaurant_full: { label: "Restaurant (full-service)", demandFactor: 0.45, storageFactor: 0.8, basis: "ASPE PEDH Vol. 2 / ASHRAE Ch. 50 commercial full-service food service" },
  restaurant_fast: { label: "Restaurant (quick-service)", demandFactor: 0.4, storageFactor: 0.7, basis: "ASPE PEDH Vol. 2 / ASHRAE Ch. 50 commercial quick-service food service" },
};

/** Published ASHRAE Ch. 50 Table 7 / ASPE Vol. 2 fixture demand in GPH at 140 °F by building type. */
export const ASHRAE_FIXTURE_GPH: Readonly<Record<Exclude<WaterHeaterFixtureType, "custom">, Readonly<Record<WaterHeaterBuildingType, number>>>> = {
  lavatory_private: { apartment: 2, club: 2, gymnasium: 2, hospital: 2, hotel: 2, industrial: 2, office: 2, school: 2, restaurant_full: 2, restaurant_fast: 2 },
  lavatory_public: { apartment: 4, club: 6, gymnasium: 8, hospital: 6, hotel: 8, industrial: 12, office: 6, school: 15, restaurant_full: 8, restaurant_fast: 10 },
  shower: { apartment: 30, club: 150, gymnasium: 225, hospital: 75, hotel: 75, industrial: 225, office: 30, school: 225, restaurant_full: 30, restaurant_fast: 30 },
  kitchen_sink: { apartment: 10, club: 20, gymnasium: 20, hospital: 20, hotel: 30, industrial: 20, office: 20, school: 20, restaurant_full: 30, restaurant_fast: 20 },
  pantry_sink: { apartment: 5, club: 10, gymnasium: 10, hospital: 10, hotel: 10, industrial: 10, office: 10, school: 10, restaurant_full: 10, restaurant_fast: 10 },
  service_sink: { apartment: 20, club: 20, gymnasium: 20, hospital: 20, hotel: 30, industrial: 20, office: 20, school: 20, restaurant_full: 20, restaurant_fast: 20 },
  mop_basin: { apartment: 20, club: 20, gymnasium: 20, hospital: 20, hotel: 30, industrial: 20, office: 20, school: 20, restaurant_full: 20, restaurant_fast: 20 },
  dishwasher: { apartment: 15, club: 50, gymnasium: 50, hospital: 50, hotel: 50, industrial: 20, office: 15, school: 20, restaurant_full: 150, restaurant_fast: 60 },
  clothes_washer: { apartment: 20, club: 28, gymnasium: 28, hospital: 28, hotel: 28, industrial: 28, office: 20, school: 20, restaurant_full: 28, restaurant_fast: 20 },
  bathtub: { apartment: 20, club: 20, gymnasium: 30, hospital: 20, hotel: 20, industrial: 20, office: 20, school: 20, restaurant_full: 20, restaurant_fast: 20 },
  foot_basin: { apartment: 3, club: 3, gymnasium: 3, hospital: 3, hotel: 3, industrial: 3, office: 3, school: 3, restaurant_full: 3, restaurant_fast: 3 },
  pot_sink: { apartment: 20, club: 40, gymnasium: 40, hospital: 40, hotel: 40, industrial: 40, office: 20, school: 40, restaurant_full: 40, restaurant_fast: 40 },
  pre_rinse_spray: { apartment: 45, club: 45, gymnasium: 45, hospital: 45, hotel: 45, industrial: 45, office: 45, school: 45, restaurant_full: 45, restaurant_fast: 45 },
};

export const FIXTURE_LABELS: Readonly<Record<WaterHeaterFixtureType, string>> = {
  lavatory_private: "Private lavatory",
  lavatory_public: "Public lavatory",
  shower: "Shower",
  kitchen_sink: "Kitchen sink",
  pantry_sink: "Pantry sink",
  service_sink: "Service / slop sink",
  mop_basin: "Mop basin",
  dishwasher: "Dishwasher",
  clothes_washer: "Clothes washer",
  bathtub: "Bathtub",
  foot_basin: "Foot basin",
  pot_sink: "Pot / 3-compartment sink",
  pre_rinse_spray: "Pre-rinse spray valve",
  custom: "Custom fixture",
};

export interface FuelEquipmentDefaults {
  readonly label: string;
  readonly defaultFactor: number;
  readonly isCop: boolean;
  readonly isGas: boolean;
  readonly isElectric: boolean;
  readonly defaultPowerFactor: number;
  readonly basis: string;
}

export const FUEL_EQUIPMENT_DEFAULTS: Readonly<Record<WaterHeaterFuelType, FuelEquipmentDefaults>> = {
  gas_condensing: {
    label: "Gas condensing water heater",
    defaultFactor: 0.94,
    isCop: false,
    isGas: true,
    isElectric: false,
    defaultPowerFactor: 1,
    basis: "ASHRAE Ch. 50 / ASPE Vol. 2 commercial condensing gas thermal efficiency (0.94 default)",
  },
  gas_non_condensing: {
    label: "Gas non-condensing water heater",
    defaultFactor: 0.8,
    isCop: false,
    isGas: true,
    isElectric: false,
    defaultPowerFactor: 1,
    basis: "ASHRAE Ch. 50 / ASPE Vol. 2 commercial atmospheric/non-condensing gas thermal efficiency (0.80 default)",
  },
  electric_resistance: {
    label: "Electric resistance water heater",
    defaultFactor: 0.98,
    isCop: false,
    isGas: false,
    isElectric: true,
    defaultPowerFactor: 1,
    basis: "ASHRAE Ch. 50 / ASPE Vol. 2 commercial electric resistance thermal efficiency (0.98 default)",
  },
  heat_pump: {
    label: "Commercial heat pump water heater",
    defaultFactor: 3.2,
    isCop: true,
    isGas: false,
    isElectric: true,
    defaultPowerFactor: 0.9,
    basis: "ASHRAE Ch. 50 commercial air-source heat pump water heater COP (3.2 default)",
  },
  steam_or_boiler_indirect: {
    label: "Indirect steam / boiler heat exchanger",
    defaultFactor: 0.95,
    isCop: false,
    isGas: false,
    isElectric: false,
    defaultPowerFactor: 1,
    basis: "ASPE PEDH Vol. 2 indirect coil / plate heat exchanger effectiveness (0.95 default)",
  },
};

const CITE_ASHRAE_T7: Citation = methodCite("ASHRAE Applications Ch. 50", "Table 7", "Hot-Water Demand per Fixture, Demand Factor, and Storage Capacity Factor");
const CITE_ASPE_V2: Citation = methodCite("ASPE PEDH Vol. 2", "Domestic Water Heating Systems", "Storage recovery balance and usable storage fraction");
const CITE_THERMAL: Citation = methodCite("Heat balance", "Q = 8.33 × GPH × ΔT (BTU/h); 1 kW = 3,412.14 BTU/h");
const CITE_MIXING: Citation = methodCite("ASHRAE Applications Ch. 50", "Mixing temperature balance", "f_hot = (T_delivery - T_cold) / (T_storage - T_cold)");
const CITE_LEGIONELLA: Citation = methodCite("ASHRAE Guideline 12 / Standard 188", "Legionella risk management", "Store commercial DHW >= 140 °F (>= 120 °F minimum threshold) and temper at distribution");
const CITE_SCALD: Citation = methodCite("IPC 607.1 / ASSE 1017", "Hot water temperature control", "Master thermostatic mixing valve required when storage > 140 °F; ASSE 1070 at public fixtures");
const CITE_LOSS: Citation = methodCite("ASHRAE Applications Ch. 50", "Distribution & standby losses", "Add continuous recirculation and standby losses to heater thermal output");
const CITE_FUEL: Citation = methodCite("ASHRAE Applications Ch. 50", "Heater input energy", "Input = Total Output / thermal efficiency (or COP); natural gas CFH = BTU/h / heating value");
const CITE_REDUNDANCY: Citation = methodCite("ASPE PEDH Vol. 2", "Multiple-heater redundancy", "Parallel heater sizing and firm capacity with one unit out of service");
const CITE_VERIFY: Citation = methodCite("ASPE PEDH Vol. 2", "First-hour delivery & capacity check", "FHR = usable storage + recovery >= peak-hour demand");

export const waterHeaterFixtureSchema = z
  .object({
    fixture_type: z.enum(WATER_HEATER_FIXTURE_TYPES),
    quantity: z.number().int().min(1).max(10_000),
    label: z.string().trim().min(1).max(80).optional(),
    gph_each: z.number().finite().min(0).max(10_000).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    if (f.fixture_type === "custom" && f.gph_each === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["gph_each"],
        message: 'Fixture with fixture_type "custom" requires an explicit gph_each value.',
      });
    }
  });

export const waterHeaterDemandIntervalSchema = z
  .object({
    label: z.string().trim().min(1).max(60).optional(),
    duration_hours: z.number().finite().positive().max(24),
    demand_gph: z.number().finite().min(0).max(1_000_000),
  })
  .strict();

export const waterHeaterProposedSchema = z
  .object({
    storage_gal: z.number().finite().min(0).max(1_000_000).optional(),
    recovery_gph: z.number().finite().min(0).max(1_000_000).optional(),
    input_mbh: z.number().finite().positive().max(1_000_000).optional(),
    input_kw: z.number().finite().positive().max(100_000).optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.storage_gal === undefined && p.recovery_gph === undefined && p.input_mbh === undefined && p.input_kw === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["storage_gal"],
        message: "proposed must specify at least one of storage_gal, recovery_gph, input_mbh, or input_kw.",
      });
    }
    if (p.input_mbh !== undefined && p.input_kw !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["input_kw"],
        message: "Provide either proposed.input_mbh or proposed.input_kw, not both.",
      });
    }
  });

export const waterHeaterSizingInputSchema = z
  .object({
    /** Mode A: building occupancy type for ASHRAE Ch. 50 Table 7 fixture GPH, DF, and SF. */
    building_type: z.enum(WATER_HEATER_BUILDING_TYPES).optional(),
    /** Mode A: commercial plumbing fixture count list. */
    fixtures: z.array(waterHeaterFixtureSchema).min(1).max(200).optional(),
    /** Mode B: direct peak-hour hot water demand (GPH). */
    peak_demand_gph: z.number().finite().positive().max(1_000_000).optional(),
    /** Mode B: optional multi-hour sequential demand schedule. */
    demand_profile: z.array(waterHeaterDemandIntervalSchema).min(1).max(48).optional(),
    /** Peak draw duration in hours (default 1 hr; ignored when demand_profile supplies interval durations). */
    duration_hours: z.number().finite().positive().max(24).default(1),
    /** Override building Demand Factor (DF). Defaults to ASHRAE Table 7 DF in fixture mode, or 1.0 in direct mode. */
    demand_factor: z.number().finite().min(0.05).max(1.5).optional(),
    /** Override Storage Capacity Factor (SF). Defaults to ASHRAE Table 7 SF in fixture mode, or 1.0 in balanced direct mode. */
    storage_factor: z.number().finite().min(0).max(5).optional(),
    /** Usable fraction of nominal storage tank volume (default 0.70 per ASHRAE Ch. 50 / ASPE Vol. 2). */
    usable_storage_fraction: z.number().finite().min(0.5).max(0.95).default(DEFAULT_USABLE_STORAGE_FRACTION),
    /** Sizing constraint: fix nominal storage tank size (gal) and solve required recovery rate (GPH). */
    storage_tank_gal: z.number().finite().min(0).max(1_000_000).optional(),
    /** Sizing constraint: fix heater recovery rate (GPH) and solve required nominal storage tank size (gal). */
    heater_recovery_gph: z.number().finite().min(0).max(1_000_000).optional(),
    /** Cold-water inlet temperature (°F, default 50 °F). */
    cold_water_temp_f: z.number().finite().min(33).max(110).default(DEFAULT_COLD_WATER_TEMP_F),
    /** Tank storage / heater outlet temperature (°F, default 140 °F). */
    storage_temp_f: z.number().finite().min(90).max(200).default(DEFAULT_STORAGE_TEMP_F),
    /** Optional mixed delivery temperature (°F). When < storage_temp_f, applies mixing valve dilution f_hot = (T_del - T_cold) / (T_stor - T_cold). */
    delivery_temp_f: z.number().finite().min(80).max(200).optional(),
    /** Continuous DHW recirculation piping heat loss added to heater output (BTU/h, default 0). */
    recirculation_loss_btuh: z.number().finite().min(0).max(10_000_000).default(0),
    /** Optional tank/equipment standby heat loss (BTU/h). Mutually exclusive with standby_loss_pct. */
    standby_loss_btuh: z.number().finite().min(0).max(10_000_000).optional(),
    /** Optional standby heat loss as percentage of recovery thermal output (0–25%). Mutually exclusive with standby_loss_btuh. */
    standby_loss_pct: z.number().finite().min(0).max(25).optional(),
    /** Heater fuel / equipment type (default gas_condensing). */
    fuel_type: z.enum(WATER_HEATER_FUEL_TYPES).default("gas_condensing"),
    /** Override thermal efficiency / HX effectiveness (for non-heat-pump equipment, 0.30–1.00). */
    efficiency: z.number().finite().min(0.3).max(1).optional(),
    /** Override heat pump Coefficient of Performance (COP, 1.2–7.0, default 3.2; only for fuel_type "heat_pump"). */
    cop: z.number().finite().min(1.2).max(7).optional(),
    /** Natural gas higher heating value (BTU/ft³, default 1000). */
    gas_heating_value_btu_per_cf: z.number().finite().min(800).max(2600).default(DEFAULT_GAS_BTU_PER_CF),
    /** Optional electrical supply voltage (V) for electric/heat-pump amp calculation. Supply with phase. */
    voltage_v: z.number().finite().min(100).max(15_000).optional(),
    /** Optional electrical supply phase (1 or 3). Supply with voltage_v. */
    phase: z.union([z.literal(1), z.literal(3)]).optional(),
    /** Optional electrical power factor (0.5–1.0; defaults to 1.0 electric resistance, 0.90 heat pump). */
    power_factor: z.number().finite().min(0.5).max(1).optional(),
    /** Multiple-heater redundancy arrangement (default "N"). */
    redundancy: z.enum(WATER_HEATER_REDUNDANCIES).default("N"),
    /** Number of active units for "N+1" redundancy (default 1 => 2 units total at 100% each; 2 => 3 units at 50% each). */
    active_units: z.number().int().min(1).max(10).optional(),
    /** Optional proposed tank/heater capacity to verify pass/fail adequacy. */
    proposed: waterHeaterProposedSchema.optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    const hasFixtureMode = i.fixtures !== undefined || i.building_type !== undefined;
    const hasDirectPeak = i.peak_demand_gph !== undefined;
    const hasProfile = i.demand_profile !== undefined;
    const modeCount = (hasFixtureMode ? 1 : 0) + (hasDirectPeak ? 1 : 0) + (hasProfile ? 1 : 0);

    if (modeCount === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fixtures"],
        message: "Provide either Mode A (building_type + fixtures) or Mode B (peak_demand_gph or demand_profile).",
      });
    }
    if (modeCount > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["peak_demand_gph"],
        message: "Use one demand mode per run: either (building_type + fixtures), peak_demand_gph, or demand_profile.",
      });
    }
    if (hasFixtureMode && (!i.building_type || !i.fixtures)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [i.building_type ? "fixtures" : "building_type"],
        message: "Fixture-count mode requires both building_type and fixtures.",
      });
    }
    if (i.storage_tank_gal !== undefined && i.heater_recovery_gph !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["heater_recovery_gph"],
        message: "Specify at most one sizing constraint (storage_tank_gal OR heater_recovery_gph). To check a specific tank + heater pair, pass them under proposed.",
      });
    }
    if (i.storage_temp_f <= i.cold_water_temp_f) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["storage_temp_f"],
        message: `Temperature rise ΔT = storage_temp_f (${i.storage_temp_f} °F) - cold_water_temp_f (${i.cold_water_temp_f} °F) must be positive.`,
      });
    }
    if (i.delivery_temp_f !== undefined) {
      if (i.delivery_temp_f <= i.cold_water_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delivery_temp_f"],
          message: `delivery_temp_f (${i.delivery_temp_f} °F) must exceed cold_water_temp_f (${i.cold_water_temp_f} °F).`,
        });
      }
      if (i.delivery_temp_f > i.storage_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delivery_temp_f"],
          message: `delivery_temp_f (${i.delivery_temp_f} °F) cannot exceed storage_temp_f (${i.storage_temp_f} °F).`,
        });
      }
    }
    if (i.standby_loss_btuh !== undefined && i.standby_loss_pct !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["standby_loss_pct"],
        message: "Specify either standby_loss_btuh or standby_loss_pct, not both.",
      });
    }
    if (i.fuel_type === "heat_pump" && i.efficiency !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["efficiency"],
        message: 'For fuel_type "heat_pump", specify cop rather than efficiency.',
      });
    }
    if (i.fuel_type !== "heat_pump" && i.cop !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cop"],
        message: 'cop applies only when fuel_type is "heat_pump"; use efficiency for other heater types.',
      });
    }
    if ((i.voltage_v === undefined) !== (i.phase === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [i.voltage_v === undefined ? "voltage_v" : "phase"],
        message: "Provide both voltage_v and phase (1 or 3) to calculate electric amperage.",
      });
    }
    if (i.active_units !== undefined && i.redundancy !== "N+1") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["active_units"],
        message: 'active_units applies only when redundancy is "N+1".',
      });
    }
  });

export type WaterHeaterSizingInput = z.input<typeof waterHeaterSizingInputSchema>;
export type WaterHeaterSizingParsed = z.output<typeof waterHeaterSizingInputSchema>;

export interface WaterHeaterFixtureLine {
  readonly fixtureType: WaterHeaterFixtureType;
  readonly label: string;
  readonly quantity: number;
  readonly gphEach: number;
  readonly gphTotal: number;
  readonly source: "ashrae_table_7" | "user_override";
}

export interface WaterHeaterProfileIntervalResult {
  readonly index: number;
  readonly label: string;
  readonly durationHours: number;
  readonly rawDemandGph: number;
  readonly storageDemandGph: number;
  readonly storageVolumeGal: number;
}

export interface WaterHeaterRedundancyBreakdown {
  readonly arrangement: WaterHeaterRedundancy;
  readonly totalUnits: number;
  readonly activeUnits: number;
  readonly standbyUnits: number;
  readonly perUnitShare: number;
  readonly totalInstalledFactor: number;
  readonly firmCapacityPct: number;
  readonly perUnitRecoveryGph: number;
  readonly perUnitStorageGal: number;
  readonly perUnitOutputMbh: number;
  readonly perUnitInputMbh: number;
  readonly perUnitInputKw: number;
  readonly perUnitGasCfh: number | null;
  readonly perUnitElectricAmps: number | null;
  readonly totalInstalledInputMbh: number;
  readonly totalInstalledInputKw: number;
}

export interface WaterHeaterProposedCheck {
  readonly proposedStorageGal: number | null;
  readonly proposedUsableStorageGal: number | null;
  readonly proposedRecoveryGph: number | null;
  readonly proposedRecoveryDerivedFromInput: boolean;
  readonly proposedInputMbh: number | null;
  readonly proposedInputKw: number | null;
  readonly proposedFirstHourGal: number | null;
  readonly proposedPeakPeriodDeliveryGal: number | null;
  readonly requiredPeakPeriodDemandGal: number;
  readonly firstHourUtilization: number | null;
  readonly firstHourPass: boolean | null;
  readonly recoveryUtilization: number | null;
  readonly recoveryPass: boolean | null;
  readonly storageUtilization: number | null;
  readonly storagePass: boolean | null;
  readonly inputUtilization: number | null;
  readonly inputPass: boolean | null;
  readonly pass: boolean;
}

export type WaterHeaterDemandMode = "fixture_count" | "direct_peak" | "demand_profile";
export type WaterHeaterSizingMode = "balanced" | "fixed_storage" | "fixed_recovery";

export interface WaterHeaterSizingResult {
  readonly demandMode: WaterHeaterDemandMode;
  readonly sizingMode: WaterHeaterSizingMode;
  readonly buildingType: WaterHeaterBuildingType | null;
  readonly buildingLabel: string | null;
  readonly fixtures: readonly WaterHeaterFixtureLine[];
  readonly demandProfile: readonly WaterHeaterProfileIntervalResult[];
  readonly governingWindowLabel: string;
  readonly durationHours: number;
  readonly grossDemandGph: number;
  readonly demandFactor: number;
  readonly demandFactorSource: string;
  readonly storageFactor: number | null;
  readonly storageFactorSource: string | null;
  readonly probableMaxDemandGph: number;
  readonly coldWaterTempF: number;
  readonly storageTempF: number;
  readonly deliveryTempF: number | null;
  readonly tempRiseF: number;
  readonly hotWaterFraction: number;
  readonly storageDemandGph: number;
  readonly usableStorageFraction: number;
  readonly requiredStorageGal: number;
  readonly usableStorageGal: number;
  readonly requiredRecoveryGph: number;
  readonly firstHourDeliveryGal: number;
  readonly recoveryOutputBtuh: number;
  readonly recirculationLossBtuh: number;
  readonly standbyLossBtuh: number;
  readonly standbyLossPct: number | null;
  readonly totalOutputBtuh: number;
  readonly totalOutputMbh: number;
  readonly totalOutputKw: number;
  readonly fuelType: WaterHeaterFuelType;
  readonly fuelLabel: string;
  readonly efficiencyOrCop: number;
  readonly isHeatPumpCop: boolean;
  readonly factorSource: string;
  readonly totalInputBtuh: number;
  readonly totalInputMbh: number;
  readonly totalInputKw: number;
  readonly gasHeatingValueBtuPerCf: number;
  readonly gasInputCfh: number | null;
  readonly voltageV: number | null;
  readonly phase: 1 | 3 | null;
  readonly powerFactor: number | null;
  readonly electricAmps: number | null;
  readonly redundancy: WaterHeaterRedundancyBreakdown;
  readonly proposedCheck: WaterHeaterProposedCheck | null;
  readonly pass: boolean | null;
}

export function runWaterHeaterSizing(raw: WaterHeaterSizingParsed): CalcOutput<WaterHeaterSizingResult> {
  const steps: CalcStep[] = [];
  const issues: CalcIssue[] = [];

  // 1. Determine demand mode and gross / probable maximum demand
  let demandMode: WaterHeaterDemandMode;
  let buildingType: WaterHeaterBuildingType | null = null;
  let buildingLabel: string | null = null;
  const fixtureLines: WaterHeaterFixtureLine[] = [];
  const profileLines: WaterHeaterProfileIntervalResult[] = [];
  let grossDemandGph = 0;
  let demandFactor = 1;
  let demandFactorSource = "Direct demand (DF = 1.0)";
  let storageFactor: number | null = null;
  let storageFactorSource: string | null = null;
  let durationHours = raw.duration_hours;

  if (raw.fixtures && raw.building_type) {
    demandMode = "fixture_count";
    buildingType = raw.building_type;
    const bRow = ASHRAE_BUILDING_FACTORS[buildingType];
    buildingLabel = bRow.label;
    demandFactor = raw.demand_factor ?? bRow.demandFactor;
    demandFactorSource = raw.demand_factor !== undefined ? "User-supplied demand_factor override" : bRow.basis;
    storageFactor = raw.storage_factor ?? bRow.storageFactor;
    storageFactorSource = raw.storage_factor !== undefined ? "User-supplied storage_factor override" : bRow.basis;

    for (const f of raw.fixtures) {
      const tableGph = f.fixture_type === "custom" ? (f.gph_each ?? 0) : ASHRAE_FIXTURE_GPH[f.fixture_type][buildingType];
      const gphEach = f.gph_each ?? tableGph;
      const gphTotal = f.quantity * gphEach;
      grossDemandGph += gphTotal;
      fixtureLines.push({
        fixtureType: f.fixture_type,
        label: f.label ?? FIXTURE_LABELS[f.fixture_type],
        quantity: f.quantity,
        gphEach,
        gphTotal,
        source: f.gph_each !== undefined ? "user_override" : "ashrae_table_7",
      });
    }
    steps.push({
      label: "Fixture gross hot-water demand",
      detail: `${bRow.label}: ${fixtureLines.map((l) => `${l.quantity} × ${l.gphEach} (${l.label})`).join(" + ")} = ${round(grossDemandGph, 2)} GPH at 140 °F`,
      cite: [CITE_ASHRAE_T7],
    });
  } else if (raw.demand_profile) {
    demandMode = "demand_profile";
    demandFactor = raw.demand_factor ?? 1;
    demandFactorSource = raw.demand_factor !== undefined ? "User-supplied demand_factor" : "Direct demand profile (DF = 1.0)";
    storageFactor = raw.storage_factor ?? 1;
    storageFactorSource = raw.storage_factor !== undefined ? "User-supplied storage_factor" : "Default balanced storage factor (SF = 1.0)";
    durationHours = raw.demand_profile.reduce((s, p) => s + p.duration_hours, 0);
    grossDemandGph = Math.max(...raw.demand_profile.map((p) => p.demand_gph));
    steps.push({
      label: "Multi-hour demand schedule",
      detail: `${raw.demand_profile.length} interval(s) spanning ${round(durationHours, 2)} h; peak interval rate = ${round(grossDemandGph, 2)} GPH`,
      cite: [CITE_ASPE_V2],
    });
  } else {
    demandMode = "direct_peak";
    grossDemandGph = raw.peak_demand_gph ?? 0;
    demandFactor = raw.demand_factor ?? 1;
    demandFactorSource = raw.demand_factor !== undefined ? "User-supplied demand_factor" : "Direct peak demand (DF = 1.0)";
    storageFactor = raw.storage_factor ?? 1;
    storageFactorSource = raw.storage_factor !== undefined ? "User-supplied storage_factor" : "Default balanced storage factor (SF = 1.0)";
    steps.push({
      label: "Direct peak hot-water demand",
      detail: `Peak rate = ${round(grossDemandGph, 2)} GPH over ${round(durationHours, 2)} h`,
      cite: [CITE_ASPE_V2],
    });
  }

  const probableMaxDemandGph = grossDemandGph * demandFactor;
  steps.push({
    label: "Probable maximum demand",
    detail: `${round(grossDemandGph, 2)} GPH × DF ${round(demandFactor, 4)} = ${round(probableMaxDemandGph, 2)} GPH (${demandFactorSource})`,
    cite: [demandMode === "fixture_count" ? CITE_ASHRAE_T7 : CITE_ASPE_V2],
  });

  // 2. Temperatures, mixing dilution, and safety warnings
  const coldWaterTempF = raw.cold_water_temp_f;
  const storageTempF = raw.storage_temp_f;
  const deliveryTempF = raw.delivery_temp_f ?? null;
  const tempRiseF = storageTempF - coldWaterTempF;
  const hotWaterFraction = deliveryTempF !== null && deliveryTempF < storageTempF ? (deliveryTempF - coldWaterTempF) / tempRiseF : 1;
  const storageDemandGph = probableMaxDemandGph * hotWaterFraction;

  if (deliveryTempF !== null && deliveryTempF < storageTempF) {
    steps.push({
      label: "Mixing valve hot-water dilution",
      detail: `f_hot = (${deliveryTempF} - ${coldWaterTempF}) / (${storageTempF} - ${coldWaterTempF}) = ${round(hotWaterFraction, 4)}; storage draw = ${round(probableMaxDemandGph, 2)} × ${round(hotWaterFraction, 4)} = ${round(storageDemandGph, 2)} GPH at ${storageTempF} °F`,
      cite: [CITE_MIXING],
    });
  } else {
    steps.push({
      label: "Design temperature rise",
      detail: `ΔT = ${storageTempF} °F - ${coldWaterTempF} °F = ${round(tempRiseF, 1)} °F (no mixing dilution; f_hot = 1.0000)`,
      cite: [CITE_THERMAL],
    });
  }

  if (storageTempF < 120) {
    issues.push({
      severity: "warning",
      message: `Storage temperature ${storageTempF} °F is below 120 °F: elevated Legionella proliferation risk (ASHRAE Guideline 12 / Standard 188 recommends storing commercial DHW >= 140 °F with master tempering).`,
      cite: [CITE_LEGIONELLA],
    });
  } else if (storageTempF < 140) {
    issues.push({
      severity: "info",
      message: `Storage temperature ${storageTempF} °F is below 140 °F; verify Legionella risk management plan (ASHRAE Guideline 12 recommends >= 140 °F storage with ASSE 1017 mixing valve).`,
      cite: [CITE_LEGIONELLA],
    });
  }
  if (storageTempF > 140) {
    issues.push({
      severity: "warning",
      message: `Storage temperature ${storageTempF} °F exceeds 140 °F: install a master thermostatic mixing valve (ASSE 1017) and/or point-of-use temperature limiting devices (ASSE 1070) per IPC 607.1 to prevent scalding.`,
      cite: [CITE_SCALD],
    });
  }
  if (deliveryTempF !== null && deliveryTempF > 120) {
    issues.push({
      severity: "warning",
      message: `Delivery temperature ${deliveryTempF} °F exceeds 120 °F: provide ASSE 1070 point-of-use limiting devices at public handwashing (110 °F max per IPC 416.5 / 607.1.2) and bathing fixtures.`,
      cite: [CITE_SCALD],
    });
  }

  // Build profile intervals if Mode B demand_profile
  if (raw.demand_profile) {
    raw.demand_profile.forEach((p, idx) => {
      const effGph = p.demand_gph * demandFactor * hotWaterFraction;
      profileLines.push({
        index: idx + 1,
        label: p.label ?? `Interval ${idx + 1}`,
        durationHours: p.duration_hours,
        rawDemandGph: p.demand_gph,
        storageDemandGph: effGph,
        storageVolumeGal: effGph * p.duration_hours,
      });
    });
  }

  // 3. Recovery & storage tank sizing
  const u = raw.usable_storage_fraction;
  let sizingMode: WaterHeaterSizingMode;
  let requiredStorageGal: number;
  let usableStorageGal: number;
  let requiredRecoveryGph: number;
  let governingWindowLabel = `${round(durationHours, 2)} h peak`;

  if (raw.storage_tank_gal !== undefined) {
    sizingMode = "fixed_storage";
    storageFactor = null;
    storageFactorSource = null;
    requiredStorageGal = raw.storage_tank_gal;
    usableStorageGal = requiredStorageGal * u;
    if (profileLines.length > 0) {
      let bestRec = 0;
      for (let i = 0; i < profileLines.length; i++) {
        const start = profileLines[i];
        if (!start) continue;
        let cumGal = 0;
        let cumHr = 0;
        for (let j = i; j < profileLines.length; j++) {
          const end = profileLines[j];
          if (!end) continue;
          cumGal += end.storageVolumeGal;
          cumHr += end.durationHours;
          const rec = Math.max(0, (cumGal - usableStorageGal) / cumHr);
          if (rec >= bestRec) {
            bestRec = rec;
            governingWindowLabel = i === j ? start.label : `${start.label} to ${end.label} (${round(cumHr, 2)} h)`;
          }
        }
      }
      requiredRecoveryGph = bestRec;
    } else {
      requiredRecoveryGph = Math.max(0, (storageDemandGph * durationHours - usableStorageGal) / durationHours);
    }
    steps.push({
      label: "Recovery rate from fixed storage tank",
      detail: `Usable storage = ${round(requiredStorageGal, 2)} gal × ${round(u, 2)} = ${round(usableStorageGal, 2)} gal; required recovery = max(0, (${round(storageDemandGph, 2)} × ${round(durationHours, 2)} - ${round(usableStorageGal, 2)}) / ${round(durationHours, 2)}) = ${round(requiredRecoveryGph, 2)} GPH (${governingWindowLabel})`,
      cite: [CITE_ASPE_V2],
    });
    if (requiredRecoveryGph === 0) {
      issues.push({
        severity: "warning",
        message: `Usable storage (${round(usableStorageGal, 1)} gal) alone covers the ${round(durationHours, 2)} h peak draw; size minimum recovery to reheat the tank between peak periods.`,
        cite: [CITE_ASPE_V2],
      });
    }
  } else if (raw.heater_recovery_gph !== undefined) {
    sizingMode = "fixed_recovery";
    storageFactor = null;
    storageFactorSource = null;
    requiredRecoveryGph = raw.heater_recovery_gph;
    let netStorageNeededGal = 0;
    if (profileLines.length > 0) {
      for (let i = 0; i < profileLines.length; i++) {
        const start = profileLines[i];
        if (!start) continue;
        let cumGal = 0;
        let cumHr = 0;
        for (let j = i; j < profileLines.length; j++) {
          const end = profileLines[j];
          if (!end) continue;
          cumGal += end.storageVolumeGal;
          cumHr += end.durationHours;
          const deficit = Math.max(0, cumGal - requiredRecoveryGph * cumHr);
          if (deficit >= netStorageNeededGal) {
            netStorageNeededGal = deficit;
            governingWindowLabel = i === j ? start.label : `${start.label} to ${end.label} (${round(cumHr, 2)} h)`;
          }
        }
      }
    } else {
      netStorageNeededGal = Math.max(0, (storageDemandGph - requiredRecoveryGph) * durationHours);
    }
    usableStorageGal = netStorageNeededGal;
    requiredStorageGal = netStorageNeededGal / u;
    steps.push({
      label: "Storage tank from fixed recovery rate",
      detail: `Net usable storage deficit = ${round(usableStorageGal, 2)} gal; nominal tank = ${round(usableStorageGal, 2)} / ${round(u, 2)} = ${round(requiredStorageGal, 2)} gal (${governingWindowLabel})`,
      cite: [CITE_ASPE_V2],
    });
  } else {
    sizingMode = "balanced";
    const sf = storageFactor ?? 1;
    requiredStorageGal = storageDemandGph * sf;
    usableStorageGal = requiredStorageGal * u;
    if (profileLines.length > 0) {
      let bestRec = 0;
      for (let i = 0; i < profileLines.length; i++) {
        const start = profileLines[i];
        if (!start) continue;
        let cumGal = 0;
        let cumHr = 0;
        for (let j = i; j < profileLines.length; j++) {
          const end = profileLines[j];
          if (!end) continue;
          cumGal += end.storageVolumeGal;
          cumHr += end.durationHours;
          const rec = Math.max(0, (cumGal - usableStorageGal) / cumHr);
          if (rec >= bestRec) {
            bestRec = rec;
            governingWindowLabel = i === j ? start.label : `${start.label} to ${end.label} (${round(cumHr, 2)} h)`;
          }
        }
      }
      requiredRecoveryGph = bestRec;
      steps.push({
        label: "Balanced storage & schedule recovery",
        detail: `Nominal storage = ${round(storageDemandGph, 2)} × SF ${round(sf, 2)} = ${round(requiredStorageGal, 2)} gal (usable ${round(usableStorageGal, 2)} gal at ${round(u * 100, 0)}%); governing recovery = ${round(requiredRecoveryGph, 2)} GPH (${governingWindowLabel})`,
        cite: [CITE_ASPE_V2],
      });
    } else {
      requiredRecoveryGph = storageDemandGph;
      steps.push({
        label: "ASHRAE Table 7 balanced recovery & storage",
        detail: `Required recovery = ${round(requiredRecoveryGph, 2)} GPH; nominal storage = ${round(storageDemandGph, 2)} × SF ${round(sf, 2)} = ${round(requiredStorageGal, 2)} gal; usable storage (${round(u * 100, 0)}%) = ${round(usableStorageGal, 2)} gal`,
        cite: [demandMode === "fixture_count" ? CITE_ASHRAE_T7 : CITE_ASPE_V2],
      });
    }
  }

  const firstHourDeliveryGal = usableStorageGal + requiredRecoveryGph;

  // 4. Thermal output, recirculation & standby losses, and fuel/energy input
  const recoveryOutputBtuh = WATER_LB_PER_GAL * requiredRecoveryGph * tempRiseF;
  const recirculationLossBtuh = raw.recirculation_loss_btuh;
  const standbyLossPct = raw.standby_loss_pct ?? null;
  const standbyLossBtuh = raw.standby_loss_btuh !== undefined ? raw.standby_loss_btuh : standbyLossPct !== null ? recoveryOutputBtuh * (standbyLossPct / 100) : 0;
  const totalOutputBtuh = recoveryOutputBtuh + recirculationLossBtuh + standbyLossBtuh;
  const totalOutputMbh = totalOutputBtuh / 1000;
  const totalOutputKw = totalOutputBtuh / BTUH_PER_KW;

  steps.push({
    label: "Thermal output duty",
    detail: `Recovery Q = 8.33 × ${round(requiredRecoveryGph, 2)} × ${round(tempRiseF, 1)} °F = ${round(recoveryOutputBtuh, 1)} BTU/h` +
      (recirculationLossBtuh > 0 ? ` + recirc ${round(recirculationLossBtuh, 1)} BTU/h` : "") +
      (standbyLossBtuh > 0 ? ` + standby ${round(standbyLossBtuh, 1)} BTU/h` : "") +
      ` => Total output = ${round(totalOutputBtuh, 1)} BTU/h (${round(totalOutputMbh, 2)} MBH, ${round(totalOutputKw, 2)} kW)`,
    cite: recirculationLossBtuh > 0 || standbyLossBtuh > 0 ? [CITE_THERMAL, CITE_LOSS] : [CITE_THERMAL],
  });

  const fuelDef = FUEL_EQUIPMENT_DEFAULTS[raw.fuel_type];
  const efficiencyOrCop = fuelDef.isCop ? (raw.cop ?? fuelDef.defaultFactor) : (raw.efficiency ?? fuelDef.defaultFactor);
  const factorSource =
    (fuelDef.isCop && raw.cop !== undefined) || (!fuelDef.isCop && raw.efficiency !== undefined)
      ? `User-supplied ${fuelDef.isCop ? "COP" : "thermal efficiency"}`
      : fuelDef.basis;

  const totalInputBtuh = totalOutputBtuh / efficiencyOrCop;
  const totalInputMbh = totalInputBtuh / 1000;
  const totalInputKw = totalInputBtuh / BTUH_PER_KW;
  const gasHeatingValueBtuPerCf = raw.gas_heating_value_btu_per_cf;
  const gasInputCfh = fuelDef.isGas ? totalInputBtuh / gasHeatingValueBtuPerCf : null;

  const voltageV = raw.voltage_v ?? null;
  const phase = raw.phase ?? null;
  const powerFactor = fuelDef.isElectric ? (raw.power_factor ?? fuelDef.defaultPowerFactor) : null;
  const electricAmps =
    fuelDef.isElectric && voltageV !== null && phase !== null && powerFactor !== null
      ? (totalInputKw * 1000) / ((phase === 3 ? Math.sqrt(3) : 1) * voltageV * powerFactor)
      : null;

  steps.push({
    label: `Heater input (${fuelDef.label})`,
    detail: `Total input = ${round(totalOutputBtuh, 1)} / ${round(efficiencyOrCop, 3)} = ${round(totalInputBtuh, 1)} BTU/h (${round(totalInputMbh, 2)} MBH, ${round(totalInputKw, 2)} kW)` +
      (gasInputCfh !== null ? `, ${round(gasInputCfh, 2)} CFH gas at ${gasHeatingValueBtuPerCf} BTU/ft³` : "") +
      (electricAmps !== null && voltageV !== null && phase !== null ? `, ${round(electricAmps, 2)} A at ${voltageV} V ${phase}-ph (PF ${powerFactor})` : ""),
    cite: [CITE_FUEL],
  });

  // 5. Redundancy unit breakdown
  let totalUnits: number;
  let activeUnits: number;
  let standbyUnits: number;
  let perUnitShare: number;
  switch (raw.redundancy) {
    case "N":
      activeUnits = 1;
      standbyUnits = 0;
      totalUnits = 1;
      perUnitShare = 1;
      break;
    case "N+1":
      activeUnits = raw.active_units ?? 1;
      standbyUnits = 1;
      totalUnits = activeUnits + 1;
      perUnitShare = 1 / activeUnits;
      break;
    case "2x67%":
      activeUnits = 2;
      standbyUnits = 0;
      totalUnits = 2;
      perUnitShare = 0.67;
      break;
    case "3x50%":
      activeUnits = 2;
      standbyUnits = 1;
      totalUnits = 3;
      perUnitShare = 0.5;
      break;
  }
  const totalInstalledFactor = totalUnits * perUnitShare;
  const firmCapacityPct = Math.min(100, (totalUnits - 1) * perUnitShare * 100);
  const perUnitRecoveryGph = requiredRecoveryGph * perUnitShare;
  const perUnitStorageGal = requiredStorageGal / totalUnits;
  const perUnitOutputMbh = totalOutputMbh * perUnitShare;
  const perUnitInputMbh = totalInputMbh * perUnitShare;
  const perUnitInputKw = totalInputKw * perUnitShare;
  const perUnitGasCfh = gasInputCfh !== null ? gasInputCfh * perUnitShare : null;
  const perUnitElectricAmps = electricAmps !== null ? electricAmps * perUnitShare : null;
  const totalInstalledInputMbh = perUnitInputMbh * totalUnits;
  const totalInstalledInputKw = perUnitInputKw * totalUnits;

  const redundancy: WaterHeaterRedundancyBreakdown = {
    arrangement: raw.redundancy,
    totalUnits,
    activeUnits,
    standbyUnits,
    perUnitShare,
    totalInstalledFactor,
    firmCapacityPct,
    perUnitRecoveryGph,
    perUnitStorageGal,
    perUnitOutputMbh,
    perUnitInputMbh,
    perUnitInputKw,
    perUnitGasCfh,
    perUnitElectricAmps,
    totalInstalledInputMbh,
    totalInstalledInputKw,
  };

  if (raw.redundancy !== "N") {
    steps.push({
      label: `Redundancy (${raw.redundancy})`,
      detail: `${totalUnits} units × ${round(perUnitShare * 100, 1)}% (${round(perUnitInputMbh, 2)} MBH / ${round(perUnitInputKw, 2)} kW / ${round(perUnitRecoveryGph, 1)} GPH each); total installed = ${round(totalInstalledInputMbh, 2)} MBH (${round(totalInstalledFactor * 100, 0)}%), firm capacity with 1 unit offline = ${round(firmCapacityPct, 1)}%`,
      cite: [CITE_REDUNDANCY],
    });
  }

  // 6. Optional proposed equipment verification
  let proposedCheck: WaterHeaterProposedCheck | null = null;
  let pass: boolean | null = null;

  if (raw.proposed) {
    const p = raw.proposed;
    const proposedStorageGal = p.storage_gal ?? null;
    const proposedUsableStorageGal = proposedStorageGal !== null ? proposedStorageGal * u : null;
    const proposedInputMbh = p.input_mbh !== undefined ? p.input_mbh : p.input_kw !== undefined ? (p.input_kw * BTUH_PER_KW) / 1000 : null;
    const proposedInputKw = p.input_kw !== undefined ? p.input_kw : p.input_mbh !== undefined ? (p.input_mbh * 1000) / BTUH_PER_KW : null;

    let proposedRecoveryGph: number | null = p.recovery_gph ?? null;
    let proposedRecoveryDerivedFromInput = false;
    if (proposedRecoveryGph === null && proposedInputMbh !== null) {
      const proposedOutputBtuh = proposedInputMbh * 1000 * efficiencyOrCop;
      const netRecoveryBtuh = Math.max(0, proposedOutputBtuh - recirculationLossBtuh - standbyLossBtuh);
      proposedRecoveryGph = netRecoveryBtuh / (WATER_LB_PER_GAL * tempRiseF);
      proposedRecoveryDerivedFromInput = true;
    }

    const requiredPeakPeriodDemandGal =
      profileLines.length > 0 ? profileLines.reduce((s, r) => s + r.storageVolumeGal, 0) : storageDemandGph * durationHours;
    const proposedFirstHourGal =
      proposedUsableStorageGal !== null && proposedRecoveryGph !== null ? proposedUsableStorageGal + proposedRecoveryGph : null;
    const proposedPeakPeriodDeliveryGal =
      proposedUsableStorageGal !== null && proposedRecoveryGph !== null
        ? proposedUsableStorageGal + proposedRecoveryGph * durationHours
        : null;

    let firstHourPass: boolean | null = null;
    let firstHourUtilization: number | null = null;
    if (proposedPeakPeriodDeliveryGal !== null && proposedUsableStorageGal !== null && proposedRecoveryGph !== null) {
      if (profileLines.length > 0) {
        let maxUtil = 0;
        let allWindowsPass = true;
        for (let i = 0; i < profileLines.length; i++) {
          let cumGal = 0;
          let cumHr = 0;
          for (let j = i; j < profileLines.length; j++) {
            const interval = profileLines[j];
            if (!interval) continue;
            cumGal += interval.storageVolumeGal;
            cumHr += interval.durationHours;
            const avail = proposedUsableStorageGal + proposedRecoveryGph * cumHr;
            const util = avail > 0 ? cumGal / avail : Infinity;
            if (util > maxUtil) maxUtil = util;
            if (avail + 1e-6 < cumGal) allWindowsPass = false;
          }
        }
        firstHourUtilization = Number.isFinite(maxUtil) ? maxUtil : null;
        firstHourPass = allWindowsPass;
      } else {
        firstHourUtilization = proposedPeakPeriodDeliveryGal > 0 ? requiredPeakPeriodDemandGal / proposedPeakPeriodDeliveryGal : null;
        firstHourPass = proposedPeakPeriodDeliveryGal >= requiredPeakPeriodDemandGal - 1e-6;
      }
    }

    const recoveryUtilization = proposedRecoveryGph !== null && proposedRecoveryGph > 0 ? requiredRecoveryGph / proposedRecoveryGph : proposedRecoveryGph === 0 && requiredRecoveryGph > 0 ? null : 0;
    const recoveryPass = proposedRecoveryGph !== null ? proposedRecoveryGph >= requiredRecoveryGph - 1e-6 : null;

    const storageUtilization = proposedStorageGal !== null && proposedStorageGal > 0 ? requiredStorageGal / proposedStorageGal : proposedStorageGal === 0 && requiredStorageGal > 0 ? null : 0;
    const storagePass = proposedStorageGal !== null ? proposedStorageGal >= requiredStorageGal - 1e-6 : null;

    const inputUtilization = proposedInputMbh !== null && proposedInputMbh > 0 ? totalInputMbh / proposedInputMbh : null;
    const inputPass = proposedInputMbh !== null ? proposedInputMbh >= totalInputMbh - 1e-6 : null;

    // Overall check: every evaluated criterion must pass.
    // When both storage and recovery are supplied, first-hour delivery AND recovery/storage adequacy are verified.
    const checkedFlags = [firstHourPass, recoveryPass, storagePass, inputPass].filter((v): v is boolean => v !== null);
    pass = checkedFlags.length > 0 && checkedFlags.every(Boolean);

    proposedCheck = {
      proposedStorageGal,
      proposedUsableStorageGal,
      proposedRecoveryGph,
      proposedRecoveryDerivedFromInput,
      proposedInputMbh,
      proposedInputKw,
      proposedFirstHourGal,
      proposedPeakPeriodDeliveryGal,
      requiredPeakPeriodDemandGal,
      firstHourUtilization,
      firstHourPass,
      recoveryUtilization: proposedRecoveryGph !== null ? recoveryUtilization : null,
      recoveryPass,
      storageUtilization: proposedStorageGal !== null ? storageUtilization : null,
      storagePass,
      inputUtilization,
      inputPass,
      pass,
    };

    steps.push({
      label: "Proposed equipment verification",
      detail:
        [
          proposedFirstHourGal !== null
            ? `FHR ${round(proposedFirstHourGal, 1)} gal vs ${round(storageDemandGph, 1)} GPH (${firstHourPass ? "PASS" : "FAIL"})`
            : null,
          proposedRecoveryGph !== null
            ? `Recovery ${round(proposedRecoveryGph, 1)} vs ${round(requiredRecoveryGph, 1)} GPH (${recoveryPass ? "PASS" : "FAIL"})`
            : null,
          proposedStorageGal !== null
            ? `Storage ${round(proposedStorageGal, 1)} vs ${round(requiredStorageGal, 1)} gal (${storagePass ? "PASS" : "FAIL"})`
            : null,
          proposedInputMbh !== null
            ? `Input ${round(proposedInputMbh, 2)} vs ${round(totalInputMbh, 2)} MBH (${inputPass ? "PASS" : "FAIL"})`
            : null,
        ]
          .filter(Boolean)
          .join("; ") + ` => ${pass ? "PASS" : "FAIL"}`,
      cite: [CITE_VERIFY],
    });

    if (firstHourPass === false && proposedPeakPeriodDeliveryGal !== null) {
      issues.push({
        severity: "error",
        message: `Proposed first-hour / peak-period delivery (${round(proposedPeakPeriodDeliveryGal, 1)} gal) is below required peak demand (${round(requiredPeakPeriodDemandGal, 1)} gal).`,
        cite: [CITE_VERIFY],
      });
    }
    if (recoveryPass === false && proposedRecoveryGph !== null) {
      issues.push({
        severity: "error",
        message: `Proposed recovery (${round(proposedRecoveryGph, 1)} GPH) is below required recovery (${round(requiredRecoveryGph, 1)} GPH).`,
        cite: [CITE_VERIFY],
      });
    }
    if (storagePass === false && proposedStorageGal !== null) {
      issues.push({
        severity: "error",
        message: `Proposed storage tank (${round(proposedStorageGal, 1)} gal) is below required storage (${round(requiredStorageGal, 1)} gal).`,
        cite: [CITE_VERIFY],
      });
    }
    if (inputPass === false && proposedInputMbh !== null) {
      issues.push({
        severity: "error",
        message: `Proposed heater input (${round(proposedInputMbh, 2)} MBH) is below required input (${round(totalInputMbh, 2)} MBH).`,
        cite: [CITE_VERIFY],
      });
    }
  } else {
    issues.push({
      severity: "info",
      message: "Sizing-only run: no proposed equipment was supplied, so pass/fail adequacy check is null.",
      cite: [CITE_VERIFY],
    });
  }

  const demandCite = demandMode === "fixture_count" ? [CITE_ASHRAE_T7] : [CITE_ASPE_V2];
  const values: CalcValue[] = [
    { key: "gross_demand_gph", label: "Gross fixture / peak demand", value: round(grossDemandGph, 2), unit: "gph", cite: demandCite },
    { key: "demand_factor", label: "Demand factor (DF)", value: round(demandFactor, 4), unit: "ratio", cite: demandCite },
    { key: "probable_max_demand_gph", label: "Probable maximum demand", value: round(probableMaxDemandGph, 2), unit: "gph", cite: demandCite },
    { key: "hot_water_fraction", label: "Mixed hot-water fraction", value: round(hotWaterFraction, 4), unit: "ratio", cite: [CITE_MIXING] },
    { key: "storage_demand_gph", label: "Effective demand at storage temp", value: round(storageDemandGph, 2), unit: "gph", cite: [...demandCite, CITE_MIXING] },
    { key: "temp_rise_f", label: "Temperature rise ΔT", value: round(tempRiseF, 1), unit: "degF", cite: [CITE_THERMAL] },
    { key: "usable_storage_fraction", label: "Usable storage fraction", value: round(u, 3), unit: "ratio", cite: [CITE_ASPE_V2] },
    { key: "required_storage_gal", label: "Required nominal storage tank", value: round(requiredStorageGal, 2), unit: "gal", cite: [...demandCite, CITE_ASPE_V2] },
    { key: "usable_storage_gal", label: "Net usable storage", value: round(usableStorageGal, 2), unit: "gal", cite: [CITE_ASPE_V2] },
    { key: "required_recovery_gph", label: "Required heater recovery", value: round(requiredRecoveryGph, 2), unit: "gph", cite: [...demandCite, CITE_ASPE_V2] },
    { key: "first_hour_delivery_gal", label: "Sized first-hour delivery (FHR)", value: round(firstHourDeliveryGal, 2), unit: "gal", cite: [CITE_VERIFY] },
    { key: "recovery_output_btuh", label: "Recovery thermal output", value: round(recoveryOutputBtuh, 1), unit: "Btu/h", cite: [CITE_THERMAL] },
    { key: "recirculation_loss_btuh", label: "Recirculation piping heat loss", value: round(recirculationLossBtuh, 1), unit: "Btu/h", cite: [CITE_LOSS] },
    { key: "standby_loss_btuh", label: "Tank standby heat loss", value: round(standbyLossBtuh, 1), unit: "Btu/h", cite: [CITE_LOSS] },
    { key: "total_output_btuh", label: "Total heater thermal output", value: round(totalOutputBtuh, 1), unit: "Btu/h", cite: [CITE_THERMAL, CITE_LOSS] },
    { key: "total_output_mbh", label: "Total heater output (MBH)", value: round(totalOutputMbh, 2), unit: "MBH", cite: [CITE_THERMAL, CITE_LOSS] },
    { key: "total_output_kw", label: "Total heater output (kW)", value: round(totalOutputKw, 2), unit: "kW", cite: [CITE_THERMAL, CITE_LOSS] },
    { key: "efficiency_or_cop", label: fuelDef.isCop ? "Heat pump COP" : "Thermal efficiency / effectiveness", value: round(efficiencyOrCop, 3), unit: "ratio", cite: [CITE_FUEL] },
    { key: "total_input_btuh", label: "Total heater input (BTU/h)", value: round(totalInputBtuh, 1), unit: "Btu/h", cite: [CITE_FUEL] },
    { key: "total_input_mbh", label: "Total heater input (MBH)", value: round(totalInputMbh, 2), unit: "MBH", cite: [CITE_FUEL] },
    { key: "total_input_kw", label: "Total heater input (kW)", value: round(totalInputKw, 2), unit: "kW", cite: [CITE_FUEL] },
    { key: "gas_input_cfh", label: "Natural gas flow rate", value: gasInputCfh !== null ? round(gasInputCfh, 2) : null, unit: gasInputCfh !== null ? "cfh" : null, cite: [CITE_FUEL] },
    { key: "electric_amps", label: "Electric full-load current", value: electricAmps !== null ? round(electricAmps, 2) : null, unit: electricAmps !== null ? "A" : null, cite: [CITE_FUEL] },
    { key: "unit_count", label: "Total heater units", value: totalUnits, unit: "ea", cite: [CITE_REDUNDANCY] },
    { key: "per_unit_input_mbh", label: "Per-unit heater input (MBH)", value: round(perUnitInputMbh, 2), unit: "MBH", cite: [CITE_REDUNDANCY, CITE_FUEL] },
    { key: "per_unit_input_kw", label: "Per-unit heater input (kW)", value: round(perUnitInputKw, 2), unit: "kW", cite: [CITE_REDUNDANCY, CITE_FUEL] },
    { key: "firm_capacity_pct", label: "Firm capacity (1 unit out)", value: round(firmCapacityPct, 1), unit: "pct", cite: [CITE_REDUNDANCY] },
    {
      key: "proposed_first_hour_gal",
      label: "Proposed first-hour delivery",
      value: proposedCheck?.proposedFirstHourGal !== null && proposedCheck?.proposedFirstHourGal !== undefined ? round(proposedCheck.proposedFirstHourGal, 2) : null,
      unit: proposedCheck?.proposedFirstHourGal !== null && proposedCheck?.proposedFirstHourGal !== undefined ? "gal" : null,
      cite: [CITE_VERIFY],
    },
    {
      key: "first_hour_utilization",
      label: "First-hour demand utilization",
      value: proposedCheck?.firstHourUtilization !== null && proposedCheck?.firstHourUtilization !== undefined ? round(proposedCheck.firstHourUtilization, 4) : null,
      unit: proposedCheck?.firstHourUtilization !== null && proposedCheck?.firstHourUtilization !== undefined ? "ratio" : null,
      cite: [CITE_VERIFY],
    },
    {
      key: "recovery_utilization",
      label: "Recovery utilization",
      value: proposedCheck?.recoveryUtilization !== null && proposedCheck?.recoveryUtilization !== undefined ? round(proposedCheck.recoveryUtilization, 4) : null,
      unit: proposedCheck?.recoveryUtilization !== null && proposedCheck?.recoveryUtilization !== undefined ? "ratio" : null,
      cite: [CITE_VERIFY],
    },
    {
      key: "storage_utilization",
      label: "Storage utilization",
      value: proposedCheck?.storageUtilization !== null && proposedCheck?.storageUtilization !== undefined ? round(proposedCheck.storageUtilization, 4) : null,
      unit: proposedCheck?.storageUtilization !== null && proposedCheck?.storageUtilization !== undefined ? "ratio" : null,
      cite: [CITE_VERIFY],
    },
    { key: "pass", label: "Proposed equipment passes", value: pass, unit: null, cite: [CITE_VERIFY] },
  ];

  const detail: WaterHeaterSizingResult = {
    demandMode,
    sizingMode,
    buildingType,
    buildingLabel,
    fixtures: fixtureLines,
    demandProfile: profileLines,
    governingWindowLabel,
    durationHours,
    grossDemandGph,
    demandFactor,
    demandFactorSource,
    storageFactor,
    storageFactorSource,
    probableMaxDemandGph,
    coldWaterTempF,
    storageTempF,
    deliveryTempF,
    tempRiseF,
    hotWaterFraction,
    storageDemandGph,
    usableStorageFraction: u,
    requiredStorageGal,
    usableStorageGal,
    requiredRecoveryGph,
    firstHourDeliveryGal,
    recoveryOutputBtuh,
    recirculationLossBtuh,
    standbyLossBtuh,
    standbyLossPct,
    totalOutputBtuh,
    totalOutputMbh,
    totalOutputKw,
    fuelType: raw.fuel_type,
    fuelLabel: fuelDef.label,
    efficiencyOrCop,
    isHeatPumpCop: fuelDef.isCop,
    factorSource,
    totalInputBtuh,
    totalInputMbh,
    totalInputKw,
    gasHeatingValueBtuPerCf,
    gasInputCfh,
    voltageV,
    phase,
    powerFactor,
    electricAmps,
    redundancy,
    proposedCheck,
    pass,
  };

  return { values, steps, issues, detail };
}

export const WATER_HEATER_SIZING_EXAMPLE: WaterHeaterSizingInput = {
  building_type: "office",
  fixtures: [
    { fixture_type: "lavatory_public", quantity: 20 },
    { fixture_type: "kitchen_sink", quantity: 2 },
    { fixture_type: "service_sink", quantity: 2 },
    { fixture_type: "shower", quantity: 2 },
  ],
  cold_water_temp_f: 50,
  storage_temp_f: 140,
  usable_storage_fraction: 0.7,
  fuel_type: "gas_condensing",
  redundancy: "N",
};

export const waterHeaterSizingCalc = defineCalc({
  id: WATER_HEATER_SIZING_CALC_ID,
  version: WATER_HEATER_SIZING_CALC_VERSION,
  domain: "plumbing",
  title: "Commercial DHW water heater & storage tank sizing (ASHRAE Ch. 50 / ASPE Vol. 2)",
  summary:
    "Sizes commercial domestic hot water (DHW) heater recovery rate (GPH), storage tank capacity (gal), thermal duty (BTU/h, MBH, kW), fuel/electric input (CFH, kW, A), and N / N+1 / 2x67% / 3x50% redundancy per ASHRAE HVAC Applications Chapter 50 Table 7 and ASPE PEDH Vol. 2. Supports fixture-count and direct/multi-hour demand modes, mixing-valve dilution, recirculation & standby losses, Legionella/scald warnings, and proposed tank/heater verification.",
  codeFamily: null,
  needsModel: false,
  input: waterHeaterSizingInputSchema,
  example: WATER_HEATER_SIZING_EXAMPLE,
  references: WATER_HEATER_SIZING_REFERENCES,
  run: (input) => runWaterHeaterSizing(input),
});
