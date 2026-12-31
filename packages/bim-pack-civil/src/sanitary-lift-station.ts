// SPDX-License-Identifier: Apache-2.0
import { defineCalc, harmonPeakingFactor, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { SANITARY_LIFT_STATION_REFERENCES } from "./sanitary-lift-station-references";

/**
 * Sanitary sewer lift station wet well & force main sizing per Ten States
 * Standards (GLUMRB Recommended Standards for Wastewater Facilities, Ch. 40:
 * §42.2 wet well volume/retention/buoyancy, §42.31 pump redundancy, §49 force
 * mains) and WEF Manual of Practice FD-4 (`civil.sanitary_lift_station`).
 *
 * Pure pack calculation (`needsModel: false`, `codeFamily: null`) with a live
 * `CALC_SHEET_POINT` block (`sanitary-lift-station-sheet.ts`) and script-kit
 * helpers (`civil.sanitaryLiftStation`, `civil.sanitaryLiftStationBlock`).
 */

export const SANITARY_LIFT_STATION_CALC_ID = "civil.sanitary_lift_station" as const;
export const SANITARY_LIFT_STATION_CALC_VERSION = "1.0.0" as const;

/** Exact US gallons per cubic foot (231 in³ per US gal). */
export const GAL_PER_FT3 = 7.480519480519481;
/** Exact minutes per day. */
const MIN_PER_DAY = 1440;
/** Standard gravitational acceleration (ft/s²). */
const GRAVITY_FT_S2 = 32.174;
/** Velocity factor: V (ft/s) = (4 * 144) / (pi * 448.8311688) * Q_gpm / d_in^2 = 0.408498 * Q / d^2. */
export const VELOCITY_GPM_IN2_FACTOR = 0.4085;
/** Unit weight of normal-weight reinforced concrete (kips/ft³). */
export const CONCRETE_UNIT_WEIGHT_KCF = 0.15;
/** Unit weight of fresh water at 60 degF (kips/ft³). */
export const WATER_UNIT_WEIGHT_KCF = 0.0624;
/** Standard NEMA three-phase induction motor horsepower ratings. */
export const NEMA_MOTOR_HP_TABLE = [
  0.5, 0.75, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100,
  125, 150, 200, 250, 300, 350, 400, 450, 500,
] as const;

export const LIFT_STATION_PUMP_CONFIGS = ["duplex_100_100", "triplex_50_50_50", "simplex"] as const;
export type LiftStationPumpConfig = (typeof LIFT_STATION_PUMP_CONFIGS)[number];

export const LIFT_STATION_WASTEWATER_TYPES = ["raw_sewage", "grinder_effluent"] as const;
export type LiftStationWastewaterType = (typeof LIFT_STATION_WASTEWATER_TYPES)[number];

export const FORCE_MAIN_PIPE_MATERIALS = ["pvc_c900", "pvc_sdr21", "dip_class52", "hdpe_dr11"] as const;
export type ForceMainPipeMaterial = (typeof FORCE_MAIN_PIPE_MATERIALS)[number];

export type LiftStationStatus = "PASS" | "FAIL";

export const LIFT_STATION_SCOPE_NOTE =
  "Preliminary lift station sizing only; not for permit or construction without licensed engineering review. Does not check pump curve NPSHa/NPSHr, hydraulic transient surge analysis, electrical MCC/generator sizing, odor-control chemical dosing, or structural wall bending/crack control.";

export const TEN_STATES_LIFT_STATION_CITATION: CivilCitation = {
  source: "code",
  code: "Ten States Standards (GLUMRB Recommended Standards for Wastewater Facilities)",
  edition: "2014",
  clause: "Ch. 40 (§42.2, §42.22, §42.23, §42.31, §49.1, §49.4)",
  detail:
    "Duplex firm capacity redundancy (§42.31), wet well active volume, <= 30 min average-flow retention (§42.23), flotation safety factor >= 1.25 (§42.22), >= 4 in. raw-sewage force main diameter and >= 2.0 ft/s scouring velocity (§49.1), and high-point air-release valves (§49.4).",
  text: "Ten States Standards (2014) Ch. 40 wastewater pumping stations and force mains",
};

export const WEF_MOP_FD4_CITATION: CivilCitation = {
  source: "method",
  code: "WEF Manual of Practice FD-4, Design of Wastewater and Stormwater Pumping Stations",
  edition: "1993",
  clause: "Wet well cycle-time sizing, Hazen-Williams system head envelope, and pump power",
  detail:
    "Governing minimum cycle time T_min = 4·V_active/Q_pump (10 min for <= 6 starts/hr; 15 min for motors >= 50 HP), dual Hazen-Williams C-factor envelope (C_aged for TDH, C_new for runout head), minor losses K·V²/(2g), and 1.15 non-overloading NEMA motor margin.",
  text: "WEF MOP FD-4 wet well cycle-time volume, system head envelope, and pump motor sizing",
};

export const HARMON_LIFT_STATION_CITATION: CivilCitation = {
  source: "method",
  code: "Ten States Standards (GLUMRB Recommended Standards for Wastewater Facilities)",
  edition: "2014",
  clause: "§11.243, Harmon peaking factor",
  detail: "PF = 1 + 14 / (4 + sqrt(P_thousands)), bounded 1.5–4.0 per Ten States Standards.",
  text: "Harmon peaking factor PF = 1 + 14 / (4 + sqrt(P_thousands)), Ten States Standards §11.243",
};

/**
 * Standard internal diameters (inches) for common force main pipe materials:
 * - pvc_c900: AWWA C900 DR18 CIOD
 * - pvc_sdr21: ASTM D2241 SDR21 IPS
 * - dip_class52: AWWA C151 / C104 Class 52 cement-mortar lined ductile iron
 * - hdpe_dr11: AWWA C906 DR11 (IPS <= 3 in., DIPS >= 4 in.)
 */
export const FORCE_MAIN_ID_TABLE: Readonly<Record<ForceMainPipeMaterial, Readonly<Record<number, number>>>> = {
  pvc_c900: {
    4: 4.266,
    6: 6.134,
    8: 8.044,
    10: 9.866,
    12: 11.734,
    14: 13.6,
    16: 15.466,
    18: 17.334,
    20: 19.2,
    24: 22.934,
  },
  pvc_sdr21: {
    2: 2.149,
    3: 3.166,
    4: 4.072,
    6: 5.993,
    8: 7.805,
    10: 9.728,
    12: 11.538,
  },
  dip_class52: {
    4: 4.1,
    6: 6.16,
    8: 8.27,
    10: 10.28,
    12: 12.34,
    14: 14.33,
    16: 16.41,
    18: 18.49,
    20: 20.57,
    24: 24.73,
  },
  hdpe_dr11: {
    2: 1.943,
    3: 2.864,
    4: 3.928,
    6: 5.646,
    8: 7.404,
    10: 9.082,
    12: 10.8,
    14: 12.518,
    16: 14.236,
    18: 15.954,
    20: 17.672,
    24: 21.11,
  },
};

export function resolveForceMainIdIn(
  nominalDiameterIn: number,
  material: ForceMainPipeMaterial,
  explicitIdIn?: number,
): { readonly pipeIdIn: number; readonly basis: string } {
  if (explicitIdIn !== undefined) {
    return { pipeIdIn: explicitIdIn, basis: `Explicit internal diameter (${explicitIdIn.toFixed(3)} in)` };
  }
  const table = FORCE_MAIN_ID_TABLE[material];
  const rounded = Math.round(nominalDiameterIn);
  if (Math.abs(nominalDiameterIn - rounded) < 1e-6 && table[rounded] !== undefined) {
    return {
      pipeIdIn: table[rounded],
      basis: `${material.toUpperCase().replace(/_/g, " ")} nominal ${rounded} in. standard ID`,
    };
  }
  // Fallback ratio for non-tabulated sizes (e.g., 2 in. grinder with C900 default -> SDR21 ratio).
  const ratio =
    material === "hdpe_dr11"
      ? 1 - 2 / 11
      : material === "pvc_sdr21"
        ? 1 - 2 / 21
        : material === "dip_class52"
          ? 1.02
          : 1 - 2 / 18;
  const approx = nominalDiameterIn * ratio;
  return {
    pipeIdIn: approx,
    basis: `${material.toUpperCase().replace(/_/g, " ")} nominal ${nominalDiameterIn} in. DR/wall estimate (supply pipe_id_in for exact ID)`,
  };
}

export function selectNemaMotorHp(requiredHp: number): number {
  for (const rating of NEMA_MOTOR_HP_TABLE) {
    if (rating >= requiredHp - 1e-9) return rating;
  }
  // Above 500 HP, round up to next 50 HP increment.
  return Math.ceil(requiredHp / 50) * 50;
}

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

export const sanitaryLiftStationInput = z
  .object({
    /** Optional station mark / designation (e.g. "LS-1"). */
    mark: z.string().trim().min(1).max(64).optional(),

    // --- Design Flows (provide either explicit peak+average GPM OR average_daily_flow_gpd) ---
    peak_flow_gpm: z.number().positive().optional(),
    average_flow_gpm: z.number().positive().optional(),
    average_daily_flow_gpd: z.number().positive().optional(),
    /** Equivalent service population (persons) for Harmon peaking factor when average_daily_flow_gpd is given. */
    population: z.number().positive().optional(),
    /** Explicit peaking factor override when average_daily_flow_gpd is given (default Harmon if population given, else 3.0). */
    peaking_factor: z.number().min(1).max(10).optional(),
    /** Infiltration/inflow (I/I) allowance added to peak sanitary flow (gpm, default 0). */
    ii_allowance_gpm: z.number().nonnegative().default(0),

    // --- Pump Configuration & Redundancy ---
    pump_configuration: z.enum(LIFT_STATION_PUMP_CONFIGS).default("duplex_100_100"),
    /** Optional per-pump design capacity override (gpm). Defaults to firm sizing for the chosen configuration. */
    pump_capacity_gpm: z.number().positive().optional(),

    // --- Force Main Hydraulics ---
    wastewater_type: z.enum(LIFT_STATION_WASTEWATER_TYPES).default("raw_sewage"),
    force_main_length_ft: z.number().positive(),
    force_main_diameter_in: z.number().positive(),
    pipe_material: z.enum(FORCE_MAIN_PIPE_MATERIALS).default("pvc_c900"),
    /** Explicit force main internal diameter override (in). */
    pipe_id_in: z.number().positive().optional(),
    /** Aged/design Hazen-Williams C-factor used for governing TDH (default 120). */
    c_factor: z.number().min(60).max(160).default(120),
    /** Smooth/new-pipe Hazen-Williams C-factor for low-head runout envelope (default max(130, c_factor)). */
    c_factor_new: z.number().min(60).max(160).optional(),
    /** Total minor loss coefficient K across check/plug valves, bends, and exit (default 4.5). */
    minor_loss_k: z.number().nonnegative().default(4.5),

    // --- Pump Efficiency & Motor ---
    /** Submersible non-clog pump hydraulic efficiency (fraction 0.20–0.95, default 0.62). */
    pump_efficiency: z.number().min(0.2).max(0.95).default(0.62),
    /** Electric motor efficiency (fraction 0.50–0.98, default 0.90). */
    motor_efficiency: z.number().min(0.5).max(0.98).default(0.9),

    // --- Wet Well Geometry & Cycle Time ---
    /** Circular wet well inside diameter (ft). Provide either wet_well_diameter_ft or wet_well_area_ft2. */
    wet_well_diameter_ft: z.number().positive().optional(),
    /** Rectangular/custom wet well interior plan area (ft²). Provide either wet_well_diameter_ft or wet_well_area_ft2. */
    wet_well_area_ft2: z.number().positive().optional(),
    /** Proposed active drawdown depth between Pump-Off and Lead-On (ft). Auto-sized if omitted. */
    active_depth_ft: z.number().positive().optional(),
    /** Governing minimum cycle time (min). Auto-selected as 10 min (< 50 HP) or 15 min (>= 50 HP) if omitted. */
    min_cycle_minutes: z.number().min(5).max(60).optional(),

    // --- Elevation Schedule (ft, common vertical datum) ---
    bottom_elev_ft: z.number().finite(),
    /** Pump-Off elevation (ft). Defaults to bottom_elev_ft + min_submergence_ft. */
    pump_off_elev_ft: z.number().finite().optional(),
    /** Minimum volute submergence above wet well bottom (ft, default 1.5). */
    min_submergence_ft: z.number().positive().default(1.5),
    /** Vertical separation between Lead-On and Lag-On floats (ft, default 1.0). */
    lag_offset_ft: z.number().nonnegative().default(1.0),
    /** Vertical separation between Lag-On (or Lead-On for simplex) and High-Water Alarm (ft, default 1.0). */
    alarm_offset_ft: z.number().positive().default(1.0),
    /** Incoming gravity sewer invert elevation (ft). */
    influent_invert_elev_ft: z.number().finite(),
    /** Force main discharge invert elevation (ft). */
    discharge_invert_ft: z.number().finite(),
    /** Optional intermediate force main summit elevation (ft) for static lift and ARV check. */
    high_point_elev_ft: z.number().finite().optional(),
    /** Top slab / rim elevation (ft), required when auto-estimating wet well weight for buoyancy. */
    rim_elev_ft: z.number().finite().optional(),

    // --- Buoyancy / Anti-Flotation (optional; evaluated when groundwater_elev_ft is given) ---
    groundwater_elev_ft: z.number().finite().optional(),
    /** Explicit empty concrete structure dead weight (kips). Auto-estimated from wall/base/top thicknesses if omitted. */
    structure_weight_kips: z.number().positive().optional(),
    /** Concrete wet well wall thickness (in, default 8). */
    wall_thickness_in: z.number().positive().default(8),
    /** Concrete base slab thickness (in, default 12). */
    base_thickness_in: z.number().positive().default(12),
    /** Concrete top slab thickness (in, default 8). */
    top_thickness_in: z.number().positive().default(8),
    /** Anti-flotation base slab lip projection beyond outer wall face (in, default 0). */
    base_projection_in: z.number().nonnegative().default(0),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasExplicitPeak = v.peak_flow_gpm !== undefined || v.average_flow_gpm !== undefined;
    const hasAdf = v.average_daily_flow_gpd !== undefined;
    if (hasExplicitPeak && hasAdf) {
      ctx.addIssue({
        code: "custom",
        path: ["average_daily_flow_gpd"],
        message: "Provide either explicit peak_flow_gpm + average_flow_gpm OR average_daily_flow_gpd, not both.",
      });
    } else if (!hasExplicitPeak && !hasAdf) {
      ctx.addIssue({
        code: "custom",
        path: ["peak_flow_gpm"],
        message: "Provide either peak_flow_gpm + average_flow_gpm OR average_daily_flow_gpd.",
      });
    } else if (hasExplicitPeak) {
      if (v.peak_flow_gpm === undefined || v.average_flow_gpm === undefined) {
        ctx.addIssue({
          code: "custom",
          path: [v.peak_flow_gpm === undefined ? "peak_flow_gpm" : "average_flow_gpm"],
          message: "Explicit flow mode requires both peak_flow_gpm and average_flow_gpm.",
        });
      } else if (v.average_flow_gpm > v.peak_flow_gpm) {
        ctx.addIssue({
          code: "custom",
          path: ["average_flow_gpm"],
          message: "average_flow_gpm cannot exceed peak_flow_gpm.",
        });
      }
    }

    if ((v.wet_well_diameter_ft === undefined) === (v.wet_well_area_ft2 === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["wet_well_diameter_ft"],
        message: "Provide either wet_well_diameter_ft (circular) or wet_well_area_ft2 (rectangular), not both or neither.",
      });
    }

    if (v.influent_invert_elev_ft <= v.bottom_elev_ft) {
      ctx.addIssue({
        code: "custom",
        path: ["influent_invert_elev_ft"],
        message: "influent_invert_elev_ft must be above bottom_elev_ft.",
      });
    }

    const pumpOff = v.pump_off_elev_ft ?? v.bottom_elev_ft + v.min_submergence_ft;
    if (pumpOff < v.bottom_elev_ft) {
      ctx.addIssue({
        code: "custom",
        path: ["pump_off_elev_ft"],
        message: "pump_off_elev_ft cannot be below bottom_elev_ft.",
      });
    }
    const governingDischarge = Math.max(v.discharge_invert_ft, v.high_point_elev_ft ?? v.discharge_invert_ft);
    if (governingDischarge < pumpOff) {
      ctx.addIssue({
        code: "custom",
        path: ["discharge_invert_ft"],
        message: "discharge_invert_ft (or high_point_elev_ft) must be at or above pump_off_elev_ft for pumped lift.",
      });
    }

    if (v.rim_elev_ft !== undefined && v.rim_elev_ft <= v.influent_invert_elev_ft) {
      ctx.addIssue({
        code: "custom",
        path: ["rim_elev_ft"],
        message: "rim_elev_ft must be above influent_invert_elev_ft.",
      });
    }

    if (v.groundwater_elev_ft !== undefined && v.structure_weight_kips === undefined && v.rim_elev_ft === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["rim_elev_ft"],
        message: "Provide rim_elev_ft (to auto-estimate wet well concrete dead weight) or explicit structure_weight_kips when groundwater_elev_ft is set.",
      });
    }
  });

export type SanitaryLiftStationInput = z.output<typeof sanitaryLiftStationInput>;
export type SanitaryLiftStationRawInput = z.input<typeof sanitaryLiftStationInput>;

export interface SanitaryLiftStationDetail {
  readonly mark: string | null;
  readonly status: LiftStationStatus;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];

  // Flows & Redundancy
  readonly flowInputMode: "explicit_gpm" | "adf_gpd";
  readonly averageDailyFlowGpd: number;
  readonly averageFlowGpm: number;
  readonly peakingFactor: number;
  readonly peakingBasis: string;
  readonly peakSanitaryGpm: number;
  readonly iiAllowanceGpm: number;
  readonly designPeakGpm: number;
  readonly pumpConfiguration: LiftStationPumpConfig;
  readonly totalPumpCount: number;
  readonly dutyPumpCount: number;
  readonly standbyPumpCount: number;
  readonly singlePumpCapacityGpm: number;
  readonly dutyTotalFlowGpm: number;
  readonly firmCapacityGpm: number;
  readonly redundancyOk: boolean;

  // Force Main Hydraulics
  readonly wastewaterType: LiftStationWastewaterType;
  readonly minNominalDiameterIn: number;
  readonly minDiameterOk: boolean;
  readonly forceMainLengthFt: number;
  readonly forceMainNominalIn: number;
  readonly pipeMaterial: ForceMainPipeMaterial;
  readonly pipeIdIn: number;
  readonly pipeIdBasis: string;
  readonly cFactorAged: number;
  readonly cFactorNew: number;
  readonly minorLossK: number;
  readonly velocitySingleFps: number;
  readonly velocityPeakFps: number;
  readonly scouringVelocityOk: boolean;
  readonly maxVelocityOk: boolean;
  readonly forceMainVolumeGal: number;
  readonly forceMainDetentionHr: number;
  readonly forceMainSepticityRisk: boolean;
  readonly dischargeStaticLiftFt: number;
  readonly governingStaticElevFt: number;
  readonly staticLiftFt: number;
  readonly airReleaseValveRequired: boolean;
  readonly frictionLossAgedFt: number;
  readonly frictionLossNewFt: number;
  readonly minorLossFt: number;
  readonly tdhAgedFt: number;
  readonly tdhNewFt: number;

  // Pump Power & Motor
  readonly pumpEfficiency: number;
  readonly motorEfficiency: number;
  readonly hydraulicWhp: number;
  readonly shaftBhp: number;
  readonly requiredMotorHp: number;
  readonly selectedMotorHp: number;
  readonly electricalPowerKw: number;
  readonly totalDutyPowerKw: number;

  // Wet Well Sizing & Elevations
  readonly wetWellShape: "circular" | "rectangular";
  readonly wetWellDiameterFt: number | null;
  readonly wetWellAreaFt2: number;
  readonly governingMinCycleMin: number;
  readonly minCycleBasis: string;
  readonly requiredActiveVolGal: number;
  readonly requiredActiveVolFt3: number;
  readonly requiredActiveDepthFt: number;
  readonly activeDepthAutoSized: boolean;
  readonly actualActiveDepthFt: number;
  readonly actualActiveVolFt3: number;
  readonly actualActiveVolGal: number;
  readonly actualMinCycleMin: number;
  readonly maxStartsPerHr: number;
  readonly cycleTimeOk: boolean;
  readonly retentionTimeMin: number;
  readonly retentionOk: boolean;

  readonly bottomElevFt: number;
  readonly pumpOffElevFt: number;
  readonly submergenceFt: number;
  readonly minSubmergenceFt: number;
  readonly submergenceOk: boolean;
  readonly leadOnElevFt: number;
  readonly lagOnElevFt: number;
  readonly highWaterAlarmElevFt: number;
  readonly influentInvertElevFt: number;
  readonly influentFreeboardFt: number;
  readonly noSurchargeOk: boolean;
  readonly dischargeInvertFt: number;
  readonly highPointElevFt: number | null;
  readonly rimElevFt: number | null;

  // Buoyancy / Flotation
  readonly buoyancyEvaluated: boolean;
  readonly groundwaterElevFt: number | null;
  readonly structureWeightKips: number | null;
  readonly structureWeightBasis: string | null;
  readonly submergedVolumeFt3: number | null;
  readonly buoyantForceKips: number | null;
  readonly flotationFs: number | null;
  readonly flotationOk: boolean | null;
  readonly requiredBallastKips: number | null;
  readonly requiredSubmergedConcreteCy: number | null;
}

export function runSanitaryLiftStation(input: SanitaryLiftStationInput): CalcOutput<SanitaryLiftStationDetail> {
  // 1. Design flows & peaking factor
  const flowInputMode: "explicit_gpm" | "adf_gpd" =
    input.average_daily_flow_gpd !== undefined ? "adf_gpd" : "explicit_gpm";
  let averageFlowGpm: number;
  let averageDailyFlowGpd: number;
  let peakingFactor: number;
  let peakingBasis: string;
  let peakSanitaryGpm: number;
  const flowCites: CivilCitation[] = [TEN_STATES_LIFT_STATION_CITATION];

  if (input.average_daily_flow_gpd !== undefined) {
    averageDailyFlowGpd = input.average_daily_flow_gpd;
    averageFlowGpm = averageDailyFlowGpd / MIN_PER_DAY;
    if (input.peaking_factor !== undefined) {
      peakingFactor = input.peaking_factor;
      peakingBasis = `Explicit PF = ${peakingFactor.toFixed(2)}`;
    } else if (input.population !== undefined) {
      const h = harmonPeakingFactor(input.population);
      peakingFactor = h.clamped;
      peakingBasis = `Harmon PF (P = ${input.population.toLocaleString("en-US")} persons, raw ${h.raw.toFixed(3)}, bounded ${h.clamped.toFixed(3)})`;
      flowCites.push(HARMON_LIFT_STATION_CITATION);
    } else {
      peakingFactor = 3.0;
      peakingBasis = "Default PF = 3.00 (population omitted)";
    }
    peakSanitaryGpm = averageFlowGpm * peakingFactor;
  } else {
    averageFlowGpm = input.average_flow_gpm ?? 0;
    averageDailyFlowGpd = averageFlowGpm * MIN_PER_DAY;
    peakSanitaryGpm = input.peak_flow_gpm ?? 0;
    peakingFactor = peakSanitaryGpm / averageFlowGpm;
    peakingBasis = `Explicit flows (${peakSanitaryGpm.toFixed(1)} / ${averageFlowGpm.toFixed(1)} gpm = ${peakingFactor.toFixed(2)})`;
  }

  const iiAllowanceGpm = input.ii_allowance_gpm;
  const designPeakGpm = peakSanitaryGpm + iiAllowanceGpm;

  // 2. Pump configuration & Ten States §42.31 redundancy
  const pumpConfiguration = input.pump_configuration;
  const totalPumpCount = pumpConfiguration === "triplex_50_50_50" ? 3 : pumpConfiguration === "duplex_100_100" ? 2 : 1;
  const dutyPumpCount = pumpConfiguration === "triplex_50_50_50" ? 2 : 1;
  const standbyPumpCount = totalPumpCount - dutyPumpCount;

  const singlePumpCapacityGpm = input.pump_capacity_gpm ?? designPeakGpm / dutyPumpCount;
  const dutyTotalFlowGpm = singlePumpCapacityGpm * dutyPumpCount;
  // Firm capacity = total capacity with the single largest pump out of service.
  const firmCapacityGpm = (totalPumpCount - 1) * singlePumpCapacityGpm;
  const redundancyOk = pumpConfiguration !== "simplex" && firmCapacityGpm >= designPeakGpm - 1e-6;

  // 3. Force main hydraulics & scouring velocity (Ten States §49 & Hazen-Williams)
  const wastewaterType = input.wastewater_type;
  const minNominalDiameterIn = wastewaterType === "raw_sewage" ? 4 : 2;
  const minDiameterOk = input.force_main_diameter_in >= minNominalDiameterIn - 1e-9;

  const { pipeIdIn, basis: pipeIdBasis } = resolveForceMainIdIn(
    input.force_main_diameter_in,
    input.pipe_material,
    input.pipe_id_in,
  );
  const cFactorAged = input.c_factor;
  const cFactorNew = input.c_factor_new ?? Math.max(130, cFactorAged);
  const minorLossK = input.minor_loss_k;

  const velocitySingleFps = (VELOCITY_GPM_IN2_FACTOR * singlePumpCapacityGpm) / (pipeIdIn * pipeIdIn);
  const velocityPeakFps = (VELOCITY_GPM_IN2_FACTOR * dutyTotalFlowGpm) / (pipeIdIn * pipeIdIn);
  const scouringVelocityOk = velocitySingleFps >= 2.0 - 1e-6;
  const maxVelocityOk = velocityPeakFps <= 8.0 + 1e-6;

  const pipeAreaFt2 = (Math.PI * (pipeIdIn / 12) ** 2) / 4;
  const forceMainVolumeGal = pipeAreaFt2 * input.force_main_length_ft * GAL_PER_FT3;
  const forceMainDetentionHr = forceMainVolumeGal / (averageFlowGpm * 60);
  const forceMainSepticityRisk = forceMainDetentionHr > 2.0;

  const pumpOffElevFt = input.pump_off_elev_ft ?? input.bottom_elev_ft + input.min_submergence_ft;
  const submergenceFt = pumpOffElevFt - input.bottom_elev_ft;
  const submergenceOk = submergenceFt >= input.min_submergence_ft - 1e-6;

  const highPointElevFt = input.high_point_elev_ft ?? null;
  const airReleaseValveRequired = highPointElevFt !== null && highPointElevFt > input.discharge_invert_ft + 1e-6;
  const governingStaticElevFt = highPointElevFt !== null && airReleaseValveRequired ? highPointElevFt : input.discharge_invert_ft;
  const dischargeStaticLiftFt = input.discharge_invert_ft - pumpOffElevFt;
  const staticLiftFt = governingStaticElevFt - pumpOffElevFt;

  // Hazen-Williams head loss: h_f = 10.44 * L * Q^1.852 / (C^1.852 * d^4.8704)
  const hwBase = (10.44 * input.force_main_length_ft * dutyTotalFlowGpm ** 1.852) / pipeIdIn ** 4.8704;
  const frictionLossAgedFt = hwBase / cFactorAged ** 1.852;
  const frictionLossNewFt = hwBase / cFactorNew ** 1.852;
  const minorLossFt = (minorLossK * velocityPeakFps ** 2) / (2 * GRAVITY_FT_S2);

  const tdhAgedFt = staticLiftFt + frictionLossAgedFt + minorLossFt;
  const tdhNewFt = staticLiftFt + frictionLossNewFt + minorLossFt;

  // 4. Pump power & NEMA motor sizing (per pump at governing duty TDH)
  const hydraulicWhp = (singlePumpCapacityGpm * tdhAgedFt) / 3960;
  const shaftBhp = hydraulicWhp / input.pump_efficiency;
  const requiredMotorHp = shaftBhp * 1.15;
  const selectedMotorHp = selectNemaMotorHp(requiredMotorHp);
  const electricalPowerKw = (shaftBhp * 0.7457) / input.motor_efficiency;
  const totalDutyPowerKw = electricalPowerKw * dutyPumpCount;

  // 5. Wet well sizing, cycle time & retention time (Ten States §42.2 & WEF MOP FD-4)
  const wetWellShape: "circular" | "rectangular" = input.wet_well_diameter_ft !== undefined ? "circular" : "rectangular";
  const wetWellDiameterFt = input.wet_well_diameter_ft ?? null;
  const wetWellAreaFt2 =
    wetWellDiameterFt !== null
      ? (Math.PI * wetWellDiameterFt ** 2) / 4
      : (input.wet_well_area_ft2 ?? 1);

  const governingMinCycleMin = input.min_cycle_minutes ?? (selectedMotorHp >= 50 ? 15 : 10);
  const minCycleBasis =
    input.min_cycle_minutes !== undefined
      ? `Explicit ${governingMinCycleMin.toFixed(1)} min (${(60 / governingMinCycleMin).toFixed(1)} starts/hr max)`
      : selectedMotorHp >= 50
        ? `Auto 15.0 min (<= 4 starts/hr for >= 50 HP motor: ${selectedMotorHp} HP)`
        : `Auto 10.0 min (<= 6 starts/hr for < 50 HP motor: ${selectedMotorHp} HP)`;

  const requiredActiveVolGal = (singlePumpCapacityGpm * governingMinCycleMin) / 4;
  const requiredActiveVolFt3 = requiredActiveVolGal / GAL_PER_FT3;
  const requiredActiveDepthFt = requiredActiveVolFt3 / wetWellAreaFt2;

  const activeDepthAutoSized = input.active_depth_ft === undefined;
  const actualActiveDepthFt =
    input.active_depth_ft !== undefined
      ? input.active_depth_ft
      : Math.max(1.0, Math.ceil(requiredActiveDepthFt * 4) / 4);
  const actualActiveVolFt3 = wetWellAreaFt2 * actualActiveDepthFt;
  const actualActiveVolGal = actualActiveVolFt3 * GAL_PER_FT3;

  const actualMinCycleMin = (4 * actualActiveVolGal) / singlePumpCapacityGpm;
  const maxStartsPerHr = 60 / actualMinCycleMin;
  const cycleTimeOk = actualMinCycleMin >= governingMinCycleMin - 1e-6;

  const retentionTimeMin = actualActiveVolGal / averageFlowGpm;
  const retentionOk = retentionTimeMin <= 30.0 + 1e-6;

  // 6. Wet well elevation schedule & influent surcharge check
  const leadOnElevFt = pumpOffElevFt + actualActiveDepthFt;
  const lagOnElevFt = pumpConfiguration === "simplex" ? leadOnElevFt : leadOnElevFt + input.lag_offset_ft;
  const highWaterAlarmElevFt = lagOnElevFt + input.alarm_offset_ft;
  const influentFreeboardFt = input.influent_invert_elev_ft - highWaterAlarmElevFt;
  const noSurchargeOk = highWaterAlarmElevFt <= input.influent_invert_elev_ft + 1e-6;

  // 7. Buoyancy / anti-flotation safety factor (Ten States §42.22)
  const buoyancyEvaluated = input.groundwater_elev_ft !== undefined;
  let structureWeightKips: number | null = null;
  let structureWeightBasis: string | null = null;
  let submergedVolumeFt3: number | null = null;
  let buoyantForceKips: number | null = null;
  let flotationFs: number | null = null;
  let flotationOk: boolean | null = null;
  let requiredBallastKips: number | null = null;
  let requiredSubmergedConcreteCy: number | null = null;

  if (input.groundwater_elev_ft !== undefined) {
    const gwt = input.groundwater_elev_ft;
    const tWallFt = input.wall_thickness_in / 12;
    const tBaseFt = input.base_thickness_in / 12;
    const tTopFt = input.top_thickness_in / 12;
    const projFt = input.base_projection_in / 12;
    const baseBottomElevFt = input.bottom_elev_ft - tBaseFt;
    const topCapElevFt = input.rim_elev_ft ?? Math.max(gwt, input.influent_invert_elev_ft);

    let outerBarrelAreaFt2: number;
    let baseSlabAreaFt2: number;
    let wallRingAreaFt2: number;

    if (wetWellDiameterFt !== null) {
      const dOut = wetWellDiameterFt + 2 * tWallFt;
      const dBase = dOut + 2 * projFt;
      outerBarrelAreaFt2 = (Math.PI * dOut ** 2) / 4;
      baseSlabAreaFt2 = (Math.PI * dBase ** 2) / 4;
      wallRingAreaFt2 = outerBarrelAreaFt2 - wetWellAreaFt2;
    } else {
      const sIn = Math.sqrt(wetWellAreaFt2);
      const sOut = sIn + 2 * tWallFt;
      const sBase = sOut + 2 * projFt;
      outerBarrelAreaFt2 = sOut * sOut;
      baseSlabAreaFt2 = sBase * sBase;
      wallRingAreaFt2 = outerBarrelAreaFt2 - wetWellAreaFt2;
    }

    if (input.structure_weight_kips !== undefined) {
      structureWeightKips = input.structure_weight_kips;
      structureWeightBasis = `Explicit empty structure dead weight (${structureWeightKips.toFixed(2)} kips)`;
    } else {
      const rim = input.rim_elev_ft ?? input.influent_invert_elev_ft;
      const hClearFt = rim - input.bottom_elev_ft;
      const volWallFt3 = wallRingAreaFt2 * hClearFt;
      const volBaseFt3 = baseSlabAreaFt2 * tBaseFt;
      const volTopFt3 = outerBarrelAreaFt2 * tTopFt;
      structureWeightKips = (volWallFt3 + volBaseFt3 + volTopFt3) * CONCRETE_UNIT_WEIGHT_KCF;
      structureWeightBasis = `Auto-estimated concrete (150 pcf): ${input.wall_thickness_in}" wall, ${input.base_thickness_in}" base (${input.base_projection_in}" lip), ${input.top_thickness_in}" top, H=${hClearFt.toFixed(2)} ft`;
    }

    const hSubTotalFt = Math.max(0, Math.min(gwt, topCapElevFt) - baseBottomElevFt);
    const hSubBaseFt = Math.min(hSubTotalFt, tBaseFt);
    const hSubBarrelFt = Math.max(0, hSubTotalFt - tBaseFt);
    submergedVolumeFt3 = baseSlabAreaFt2 * hSubBaseFt + outerBarrelAreaFt2 * hSubBarrelFt;
    buoyantForceKips = submergedVolumeFt3 * WATER_UNIT_WEIGHT_KCF;

    if (buoyantForceKips <= 1e-9) {
      flotationFs = null;
      flotationOk = true;
      requiredBallastKips = 0;
      requiredSubmergedConcreteCy = 0;
    } else {
      flotationFs = structureWeightKips / buoyantForceKips;
      flotationOk = flotationFs >= 1.25 - 1e-6;
      const deficitKips = Math.max(0, 1.25 * buoyantForceKips - structureWeightKips);
      requiredBallastKips = deficitKips;
      // Effective submerged concrete resistance at FS = 1.25: (gamma_c - 1.25 * gamma_w) = 0.150 - 0.078 = 0.072 kcf.
      const netSubmergedConcreteKcf = CONCRETE_UNIT_WEIGHT_KCF - 1.25 * WATER_UNIT_WEIGHT_KCF;
      requiredSubmergedConcreteCy = deficitKips > 0 ? deficitKips / (netSubmergedConcreteKcf * 27) : 0;
    }
  }

  // 8. Checks, warnings & overall status
  const failedChecks: string[] = [];
  const warnings: string[] = [];
  const issues: CalcOutput<SanitaryLiftStationDetail>["issues"][number][] = [];
  const allCites: CivilCitation[] = [TEN_STATES_LIFT_STATION_CITATION, WEF_MOP_FD4_CITATION];

  if (!redundancyOk) {
    failedChecks.push("ten_states_redundancy");
    const msg =
      pumpConfiguration === "simplex"
        ? "Simplex configuration is residential/grinder only and fails Ten States §42.31 municipal minimum duplex redundancy (0 gpm firm capacity with 1 pump out of service)."
        : `Firm capacity (${firmCapacityGpm.toFixed(1)} gpm) is below design peak flow (${designPeakGpm.toFixed(1)} gpm); fails Ten States §42.31 redundancy.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [TEN_STATES_LIFT_STATION_CITATION] });
  }

  if (!minDiameterOk) {
    failedChecks.push("min_force_main_diameter");
    const msg = `Force main nominal diameter (${input.force_main_diameter_in} in.) is below the ${minNominalDiameterIn} in. minimum for ${wastewaterType === "raw_sewage" ? "raw sewage (Ten States §49.1)" : "grinder/effluent service"}.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [TEN_STATES_LIFT_STATION_CITATION] });
  }

  if (!scouringVelocityOk) {
    failedChecks.push("scouring_velocity");
    const msg = `Single-pump force main velocity (${velocitySingleFps.toFixed(2)} ft/s at ${singlePumpCapacityGpm.toFixed(1)} gpm) is below the 2.0 ft/s scouring minimum (Ten States §49.1).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [TEN_STATES_LIFT_STATION_CITATION] });
  }

  if (!maxVelocityOk) {
    failedChecks.push("max_velocity");
    const msg = `Peak force main velocity (${velocityPeakFps.toFixed(2)} ft/s at ${dutyTotalFlowGpm.toFixed(1)} gpm) exceeds the 8.0 ft/s maximum erosion/surge limit.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [WEF_MOP_FD4_CITATION] });
  }

  if (forceMainSepticityRisk) {
    const msg = `Force main detention time at average flow (${forceMainDetentionHr.toFixed(2)} hr) exceeds 2.0 hr; septicity / H2S odor and crown-corrosion risk.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [WEF_MOP_FD4_CITATION] });
  }

  if (airReleaseValveRequired && highPointElevFt !== null) {
    const msg = `Force main summit (${highPointElevFt.toFixed(2)} ft) exceeds discharge invert (${input.discharge_invert_ft.toFixed(2)} ft); install a sewage air-release / combination air-vacuum valve at the high point (Ten States §49.4).`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [TEN_STATES_LIFT_STATION_CITATION] });
  }

  if (!cycleTimeOk) {
    failedChecks.push("cycle_time");
    const msg = `Minimum pump cycle time (${actualMinCycleMin.toFixed(2)} min, ${maxStartsPerHr.toFixed(2)} starts/hr) is shorter than the ${governingMinCycleMin.toFixed(1)} min requirement (${(60 / governingMinCycleMin).toFixed(1)} starts/hr max).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [WEF_MOP_FD4_CITATION] });
  }

  if (!retentionOk) {
    failedChecks.push("retention_time");
    const msg = `Wet well retention time at average flow (${retentionTimeMin.toFixed(1)} min) exceeds the 30 min Ten States §42.23 septicity limit.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [TEN_STATES_LIFT_STATION_CITATION] });
  }

  if (!submergenceOk) {
    failedChecks.push("submergence");
    const msg = `Pump-Off submergence (${submergenceFt.toFixed(2)} ft) is less than the ${input.min_submergence_ft.toFixed(2)} ft minimum volute submergence.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [WEF_MOP_FD4_CITATION] });
  }

  if (!noSurchargeOk) {
    failedChecks.push("influent_surcharge");
    const msg = `High-water alarm (${highWaterAlarmElevFt.toFixed(2)} ft) exceeds incoming gravity invert (${input.influent_invert_elev_ft.toFixed(2)} ft) by ${Math.abs(influentFreeboardFt).toFixed(2)} ft; incoming sewer surcharges.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [TEN_STATES_LIFT_STATION_CITATION] });
  }

  if (flotationOk === false && flotationFs !== null && requiredBallastKips !== null && requiredSubmergedConcreteCy !== null) {
    failedChecks.push("flotation_safety");
    const msg = `Anti-flotation safety factor (${flotationFs.toFixed(2)}) is below the 1.25 minimum (Ten States §42.22); add ${requiredBallastKips.toFixed(1)} kips dry ballast or ${requiredSubmergedConcreteCy.toFixed(2)} yd³ submerged base concrete.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [TEN_STATES_LIFT_STATION_CITATION] });
  }

  issues.push({ severity: "info", message: LIFT_STATION_SCOPE_NOTE, cite: allCites });

  const status: LiftStationStatus = failedChecks.length === 0 ? "PASS" : "FAIL";

  const detail: SanitaryLiftStationDetail = {
    mark: input.mark ?? null,
    status,
    failedChecks,
    warnings,
    flowInputMode,
    averageDailyFlowGpd,
    averageFlowGpm,
    peakingFactor,
    peakingBasis,
    peakSanitaryGpm,
    iiAllowanceGpm,
    designPeakGpm,
    pumpConfiguration,
    totalPumpCount,
    dutyPumpCount,
    standbyPumpCount,
    singlePumpCapacityGpm,
    dutyTotalFlowGpm,
    firmCapacityGpm,
    redundancyOk,
    wastewaterType,
    minNominalDiameterIn,
    minDiameterOk,
    forceMainLengthFt: input.force_main_length_ft,
    forceMainNominalIn: input.force_main_diameter_in,
    pipeMaterial: input.pipe_material,
    pipeIdIn,
    pipeIdBasis,
    cFactorAged,
    cFactorNew,
    minorLossK,
    velocitySingleFps,
    velocityPeakFps,
    scouringVelocityOk,
    maxVelocityOk,
    forceMainVolumeGal,
    forceMainDetentionHr,
    forceMainSepticityRisk,
    dischargeStaticLiftFt,
    governingStaticElevFt,
    staticLiftFt,
    airReleaseValveRequired,
    frictionLossAgedFt,
    frictionLossNewFt,
    minorLossFt,
    tdhAgedFt,
    tdhNewFt,
    pumpEfficiency: input.pump_efficiency,
    motorEfficiency: input.motor_efficiency,
    hydraulicWhp,
    shaftBhp,
    requiredMotorHp,
    selectedMotorHp,
    electricalPowerKw,
    totalDutyPowerKw,
    wetWellShape,
    wetWellDiameterFt,
    wetWellAreaFt2,
    governingMinCycleMin,
    minCycleBasis,
    requiredActiveVolGal,
    requiredActiveVolFt3,
    requiredActiveDepthFt,
    activeDepthAutoSized,
    actualActiveDepthFt,
    actualActiveVolFt3,
    actualActiveVolGal,
    actualMinCycleMin,
    maxStartsPerHr,
    cycleTimeOk,
    retentionTimeMin,
    retentionOk,
    bottomElevFt: input.bottom_elev_ft,
    pumpOffElevFt,
    submergenceFt,
    minSubmergenceFt: input.min_submergence_ft,
    submergenceOk,
    leadOnElevFt,
    lagOnElevFt,
    highWaterAlarmElevFt,
    influentInvertElevFt: input.influent_invert_elev_ft,
    influentFreeboardFt,
    noSurchargeOk,
    dischargeInvertFt: input.discharge_invert_ft,
    highPointElevFt,
    rimElevFt: input.rim_elev_ft ?? null,
    buoyancyEvaluated,
    groundwaterElevFt: input.groundwater_elev_ft ?? null,
    structureWeightKips,
    structureWeightBasis,
    submergedVolumeFt3,
    buoyantForceKips,
    flotationFs,
    flotationOk,
    requiredBallastKips,
    requiredSubmergedConcreteCy,
  };

  const values: CalcOutput<SanitaryLiftStationDetail>["values"][number][] = [
    { key: "avg_flow_gpm", label: "Average dry-weather flow", value: roundTo(averageFlowGpm, 2), unit: "gpm", cite: flowCites },
    { key: "peaking_factor", label: "Peaking factor", value: roundTo(peakingFactor, 3), unit: "1", cite: flowCites },
    { key: "design_peak_gpm", label: "Design peak flow", value: roundTo(designPeakGpm, 2), unit: "gpm", cite: flowCites },
    { key: "pump_flow_gpm", label: "Single-pump capacity", value: roundTo(singlePumpCapacityGpm, 2), unit: "gpm", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    { key: "firm_cap_gpm", label: "Firm station capacity", value: roundTo(firmCapacityGpm, 2), unit: "gpm", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    { key: "pipe_id_in", label: "Force main internal diameter", value: roundTo(pipeIdIn, 3), unit: "in", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    { key: "vel_single_fps", label: "Single-pump scouring velocity", value: roundTo(velocitySingleFps, 3), unit: "ft/s", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    { key: "vel_peak_fps", label: "Peak-duty force main velocity", value: roundTo(velocityPeakFps, 3), unit: "ft/s", cite: [WEF_MOP_FD4_CITATION] },
    { key: "fm_detention_hr", label: "Force main detention time (avg flow)", value: roundTo(forceMainDetentionHr, 3), unit: "h", cite: [WEF_MOP_FD4_CITATION] },
    { key: "static_lift_ft", label: "Static lift", value: roundTo(staticLiftFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "hf_aged_ft", label: `Friction head loss (C=${cFactorAged})`, value: roundTo(frictionLossAgedFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "hf_new_ft", label: `Friction head loss (C=${cFactorNew})`, value: roundTo(frictionLossNewFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "hm_ft", label: "Minor head losses", value: roundTo(minorLossFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "tdh_aged_ft", label: `Design TDH (C=${cFactorAged})`, value: roundTo(tdhAgedFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "tdh_new_ft", label: `New-pipe TDH (C=${cFactorNew})`, value: roundTo(tdhNewFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "whp", label: "Hydraulic power (per pump)", value: roundTo(hydraulicWhp, 3), unit: "hp", cite: [WEF_MOP_FD4_CITATION] },
    { key: "bhp", label: "Shaft brake horsepower (per pump)", value: roundTo(shaftBhp, 3), unit: "hp", cite: [WEF_MOP_FD4_CITATION] },
    { key: "motor_hp", label: "Selected NEMA motor (per pump)", value: selectedMotorHp, unit: "hp", cite: [WEF_MOP_FD4_CITATION] },
    { key: "power_kw", label: "Electrical input power (per pump)", value: roundTo(electricalPowerKw, 3), unit: "kW", cite: [WEF_MOP_FD4_CITATION] },
    { key: "ww_area_ft2", label: "Wet well plan area", value: roundTo(wetWellAreaFt2, 2), unit: "ft2", cite: [WEF_MOP_FD4_CITATION] },
    { key: "v_req_gal", label: "Required active volume", value: roundTo(requiredActiveVolGal, 1), unit: "gal", cite: [WEF_MOP_FD4_CITATION] },
    { key: "h_req_ft", label: "Required active depth", value: roundTo(requiredActiveDepthFt, 3), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "h_act_ft", label: "Actual active depth", value: roundTo(actualActiveDepthFt, 3), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "v_act_gal", label: "Actual active volume", value: roundTo(actualActiveVolGal, 1), unit: "gal", cite: [WEF_MOP_FD4_CITATION] },
    { key: "t_cycle_min", label: "Actual minimum cycle time", value: roundTo(actualMinCycleMin, 2), unit: "min", cite: [WEF_MOP_FD4_CITATION] },
    { key: "starts_per_hr", label: "Max starts per hour", value: roundTo(maxStartsPerHr, 2), unit: null, cite: [WEF_MOP_FD4_CITATION] },
    { key: "t_ret_min", label: "Wet well retention time (avg flow)", value: roundTo(retentionTimeMin, 2), unit: "min", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    { key: "pump_off_ft", label: "Pump-Off elevation", value: roundTo(pumpOffElevFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "lead_on_ft", label: "Lead-On elevation", value: roundTo(leadOnElevFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "lag_on_ft", label: "Lag-On elevation", value: roundTo(lagOnElevFt, 2), unit: "ft", cite: [WEF_MOP_FD4_CITATION] },
    { key: "hwa_ft", label: "High-water alarm elevation", value: roundTo(highWaterAlarmElevFt, 2), unit: "ft", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    { key: "freeboard_ft", label: "Influent invert freeboard", value: roundTo(influentFreeboardFt, 2), unit: "ft", cite: [TEN_STATES_LIFT_STATION_CITATION] },
  ];
  if (
    buoyancyEvaluated &&
    structureWeightKips !== null &&
    buoyantForceKips !== null &&
    requiredBallastKips !== null &&
    requiredSubmergedConcreteCy !== null
  ) {
    values.push(
      { key: "w_dead_kip", label: "Empty wet well dead weight", value: roundTo(structureWeightKips, 2), unit: "kip", cite: [TEN_STATES_LIFT_STATION_CITATION] },
      { key: "f_buoy_kip", label: "Buoyant uplift force", value: roundTo(buoyantForceKips, 2), unit: "kip", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    );
    if (flotationFs !== null) {
      values.push({ key: "fs_float", label: "Anti-flotation safety factor", value: roundTo(flotationFs, 3), unit: "1", cite: [TEN_STATES_LIFT_STATION_CITATION] });
    }
    values.push(
      { key: "ballast_kip", label: "Additional dry ballast required", value: roundTo(requiredBallastKips, 2), unit: "kip", cite: [TEN_STATES_LIFT_STATION_CITATION] },
      { key: "ballast_cy", label: "Additional submerged base concrete required", value: roundTo(requiredSubmergedConcreteCy, 2), unit: "yd3", cite: [TEN_STATES_LIFT_STATION_CITATION] },
    );
  }
  values.push({ key: "status", label: "Overall compliance status", value: status, unit: null, cite: allCites });

  const steps: CalcOutput<SanitaryLiftStationDetail>["steps"][number][] = [
    {
      label: "Design flows & redundancy",
      detail: `Q_avg = ${averageFlowGpm.toFixed(1)} gpm (${Math.round(averageDailyFlowGpd).toLocaleString("en-US")} gpd); ${peakingBasis}; I/I = ${iiAllowanceGpm.toFixed(1)} gpm -> Q_peak = ${designPeakGpm.toFixed(1)} gpm. Config ${pumpConfiguration} (${dutyPumpCount} duty + ${standbyPumpCount} standby @ ${singlePumpCapacityGpm.toFixed(1)} gpm/pump): firm capacity = ${firmCapacityGpm.toFixed(1)} gpm (${redundancyOk ? "PASS" : "FAIL"} Ten States §42.31).`,
      cite: flowCites,
    },
    {
      label: "Force main hydraulics & scouring velocity",
      detail: `${input.force_main_diameter_in} in. ${input.pipe_material} (ID = ${pipeIdIn.toFixed(3)} in, L = ${input.force_main_length_ft} ft): V_single = ${velocitySingleFps.toFixed(2)} ft/s (>= 2.0 ${scouringVelocityOk ? "PASS" : "FAIL"}), V_peak = ${velocityPeakFps.toFixed(2)} ft/s (<= 8.0 ${maxVelocityOk ? "PASS" : "FAIL"}); FM volume = ${forceMainVolumeGal.toFixed(0)} gal, detention = ${forceMainDetentionHr.toFixed(2)} hr${forceMainSepticityRisk ? " (> 2.0 hr septicity risk)" : ""}.`,
      cite: allCites,
    },
    {
      label: "Total dynamic head envelope (Hazen-Williams)",
      detail: `H_static = ${governingStaticElevFt.toFixed(2)} - ${pumpOffElevFt.toFixed(2)} = ${staticLiftFt.toFixed(2)} ft${airReleaseValveRequired ? " (governed by high point; ARV required)" : ""}; h_m (K=${minorLossK}) = ${minorLossFt.toFixed(2)} ft; aged C=${cFactorAged}: h_f = ${frictionLossAgedFt.toFixed(2)} ft -> TDH = ${tdhAgedFt.toFixed(2)} ft; new C=${cFactorNew}: h_f = ${frictionLossNewFt.toFixed(2)} ft -> TDH = ${tdhNewFt.toFixed(2)} ft.`,
      cite: [WEF_MOP_FD4_CITATION],
    },
    {
      label: "Pump power & NEMA motor sizing",
      detail: `Per pump at ${singlePumpCapacityGpm.toFixed(1)} gpm & ${tdhAgedFt.toFixed(2)} ft TDH: WHP = ${hydraulicWhp.toFixed(2)} hp, BHP = ${shaftBhp.toFixed(2)} hp (eta_p=${(input.pump_efficiency * 100).toFixed(0)}%), 1.15x margin = ${requiredMotorHp.toFixed(2)} hp -> ${selectedMotorHp} HP NEMA motor (${electricalPowerKw.toFixed(2)} kW/pump, ${totalDutyPowerKw.toFixed(2)} kW total duty at eta_m=${(input.motor_efficiency * 100).toFixed(0)}%).`,
      cite: [WEF_MOP_FD4_CITATION],
    },
    {
      label: "Wet well volume, cycle time & retention",
      detail: `Area = ${wetWellAreaFt2.toFixed(2)} ft² (${wetWellShape === "circular" ? `D = ${wetWellDiameterFt} ft` : "rectangular"}); ${minCycleBasis} -> V_req = ${requiredActiveVolGal.toFixed(0)} gal (h_req = ${requiredActiveDepthFt.toFixed(2)} ft). Actual h = ${actualActiveDepthFt.toFixed(2)} ft (${activeDepthAutoSized ? "auto-sized" : "specified"}) -> V_act = ${actualActiveVolGal.toFixed(0)} gal, T_min = ${actualMinCycleMin.toFixed(2)} min (${maxStartsPerHr.toFixed(2)} starts/hr, ${cycleTimeOk ? "PASS" : "FAIL"}), avg retention = ${retentionTimeMin.toFixed(1)} min (<= 30 min ${retentionOk ? "PASS" : "FAIL"}).`,
      cite: allCites,
    },
    {
      label: "Wet well elevation schedule",
      detail: `Bottom ${input.bottom_elev_ft.toFixed(2)} -> Pump-Off ${pumpOffElevFt.toFixed(2)} (subm. ${submergenceFt.toFixed(2)} ft) -> Lead-On ${leadOnElevFt.toFixed(2)} -> Lag-On ${lagOnElevFt.toFixed(2)} -> HWA ${highWaterAlarmElevFt.toFixed(2)} vs Influent Invert ${input.influent_invert_elev_ft.toFixed(2)} ft (freeboard ${influentFreeboardFt.toFixed(2)} ft, ${noSurchargeOk ? "PASS" : "FAIL"}).`,
      cite: allCites,
    },
    ...(input.groundwater_elev_ft !== undefined &&
    structureWeightKips !== null &&
    submergedVolumeFt3 !== null &&
    buoyantForceKips !== null &&
    requiredBallastKips !== null &&
    requiredSubmergedConcreteCy !== null
      ? [
          {
            label: "Anti-flotation / buoyancy check (Ten States §42.22)",
            detail: `GWT ${input.groundwater_elev_ft.toFixed(2)} ft: W_dead = ${structureWeightKips.toFixed(2)} kips (${structureWeightBasis ?? ""}), V_sub = ${submergedVolumeFt3.toFixed(1)} ft³, F_buoy = ${buoyantForceKips.toFixed(2)} kips -> FS = ${flotationFs === null ? "no uplift" : flotationFs.toFixed(2)} (>= 1.25 ${flotationOk ? "PASS" : `FAIL; add ${requiredBallastKips.toFixed(1)} kips dry ballast or ${requiredSubmergedConcreteCy.toFixed(2)} yd³ submerged base concrete`}).`,
            cite: [TEN_STATES_LIFT_STATION_CITATION],
          },
        ]
      : []),
  ];

  return { values, steps, issues, detail };
}

export const SANITARY_LIFT_STATION_EXAMPLE: SanitaryLiftStationRawInput = {
  mark: "LS-1",
  peak_flow_gpm: 300,
  average_flow_gpm: 100,
  pump_configuration: "duplex_100_100",
  wastewater_type: "raw_sewage",
  force_main_length_ft: 1200,
  force_main_diameter_in: 6,
  pipe_material: "pvc_c900",
  c_factor: 120,
  minor_loss_k: 4.5,
  wet_well_diameter_ft: 8,
  active_depth_ft: 2.5,
  bottom_elev_ft: 80,
  pump_off_elev_ft: 82,
  influent_invert_elev_ft: 87.5,
  discharge_invert_ft: 112,
  rim_elev_ft: 98,
  groundwater_elev_ft: 90,
  wall_thickness_in: 8,
  base_thickness_in: 12,
  top_thickness_in: 8,
  base_projection_in: 12,
};

export const SANITARY_LIFT_STATION_CALC = defineCalc({
  id: SANITARY_LIFT_STATION_CALC_ID,
  version: SANITARY_LIFT_STATION_CALC_VERSION,
  domain: "civil",
  title: "Sanitary sewer lift station wet well & force main sizing (Ten States / WEF MOP FD-4)",
  summary:
    "Sizes a sanitary sewer lift station wet well, submersible pump duty/motor HP, elevation schedule, anti-flotation buoyancy factor, and force main Hazen-Williams total dynamic head and scouring velocity per Ten States Standards Ch. 40 and WEF MOP FD-4.",
  codeFamily: null,
  needsModel: false,
  input: sanitaryLiftStationInput,
  example: SANITARY_LIFT_STATION_EXAMPLE,
  references: SANITARY_LIFT_STATION_REFERENCES,
  run: (input) => runSanitaryLiftStation(input),
});
