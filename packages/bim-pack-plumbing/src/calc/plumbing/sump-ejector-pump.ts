// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { hazenWilliamsPsiPer100Ft, WATER_STATIC_PSI_PER_FT } from "../../routing/pipe/hydraulics";
import { SUMP_EJECTOR_PUMP_CALC_ID, SUMP_EJECTOR_PUMP_CALC_VERSION } from "./sump-ejector-pump-id";
import { SUMP_EJECTOR_PUMP_REFERENCES } from "./sump-ejector-pump-references";

/**
 * `plumbing.sump_ejector_pump`: IPC 2021 §712, ASPE Plumbing Engineering
 * Design Handbook Vol. 2, Hydraulic Institute, and ASME A17.1 commercial sump
 * and sewage ejector pit sizing, duplex pump GPM/TDH, motor power, detention
 * storage, and motor starts/hour cycle-time calculation.
 */

export { SUMP_EJECTOR_PUMP_CALC_ID, SUMP_EJECTOR_PUMP_CALC_VERSION, SUMP_EJECTOR_PUMP_SHEET_ID } from "./sump-ejector-pump-id";

export const SUMP_VELOCITY_CONST = 0.4085;
export const SUMP_GRAVITY_FT_S2 = 32.174;
export const SUMP_GAL_PER_CF = 7.48052;
export const SUMP_KW_PER_HP = 0.7457;
export const SUMP_ELEVATOR_PIT_GPM = 50;
export const SUMP_DEFAULT_SUBSOIL_RATE_GPM_PER_1000SF = 2.0;
export const SUMP_SEWAGE_MIN_SCOUR_FPS = 2.0;
export const SUMP_MAX_VELOCITY_FPS = 8.0;
export const SUMP_SEWAGE_MIN_FLOW_GPM = 15;
export const SUMP_MIN_RUN_TIME_MIN = 1.0;
export const SUMP_SEWAGE_DETENTION_WARN_MIN = 30;
export const SUMP_IPC_MIN_DIAMETER_IN = 18;
export const SUMP_IPC_MIN_DEPTH_IN = 24;
export const SUMP_STANDARD_NEMA_HP = [0.5, 0.75, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 25, 30] as const;

export const SUMP_SERVICE_TYPES = ["sewage_ejector", "clear_water_sump"] as const;
export type SumpServiceType = (typeof SUMP_SERVICE_TYPES)[number];

export const SUMP_PUMP_ARRANGEMENTS = ["simplex", "duplex"] as const;
export type SumpPumpArrangement = (typeof SUMP_PUMP_ARRANGEMENTS)[number];

export const SUMP_DISCHARGE_PIPES_IN = [1.5, 2, 2.5, 3, 4, 6] as const;
export type SumpDischargePipeIn = (typeof SUMP_DISCHARGE_PIPES_IN)[number];

export const SUMP_DISCHARGE_MATERIALS = ["sch40_pvc", "cast_iron", "sch40_steel", "copper_l"] as const;
export type SumpDischargeMaterial = (typeof SUMP_DISCHARGE_MATERIALS)[number];

export const SUMP_MATERIAL_LABELS: Readonly<Record<SumpDischargeMaterial, string>> = {
  sch40_pvc: "Sch 40 PVC (ASTM D1785)",
  cast_iron: "Cast Iron (CISPI 301)",
  sch40_steel: "Sch 40 Steel (ASME B36.10M)",
  copper_l: "Copper Type L (ASTM B88)",
};

export const SUMP_MATERIAL_HAZEN_C: Readonly<Record<SumpDischargeMaterial, number>> = {
  sch40_pvc: 150,
  cast_iron: 100,
  sch40_steel: 120,
  copper_l: 140,
};

/** Actual pipe inside diameters (in) by discharge material and nominal pipe size. */
export const SUMP_PIPE_ACTUAL_ID_IN: Readonly<Record<SumpDischargeMaterial, Readonly<Record<SumpDischargePipeIn, number>>>> = {
  sch40_pvc: { 1.5: 1.610, 2: 2.067, 2.5: 2.469, 3: 3.068, 4: 4.026, 6: 6.065 },
  cast_iron: { 1.5: 1.500, 2: 1.960, 2.5: 2.460, 3: 2.960, 4: 3.940, 6: 5.940 },
  sch40_steel: { 1.5: 1.610, 2: 2.067, 2.5: 2.469, 3: 3.068, 4: 4.026, 6: 6.065 },
  copper_l: { 1.5: 1.505, 2: 1.985, 2.5: 2.465, 3: 2.945, 4: 3.905, 6: 5.845 },
};

/**
 * ASPE Vol. 2 / IPC Table E103.3(3) commercial flushometer-valve fixture-unit
 * to peak gpm conversion table (DFU -> peak gpm).
 */
export const ASPE_DFU_TO_GPM_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 3],
  [5, 15],
  [10, 27],
  [15, 31],
  [20, 35],
  [25, 38],
  [30, 42],
  [40, 46],
  [50, 51],
  [60, 54],
  [70, 58],
  [80, 61],
  [90, 64],
  [100, 67],
  [120, 73],
  [140, 77],
  [160, 82],
  [200, 91],
  [300, 108],
  [500, 143],
  [1000, 208],
  [2000, 321],
  [5000, 600],
];

const ipc = (clause: string, detail: string): Citation => ({
  source: "code",
  code: "IPC",
  edition: "2021",
  clause,
  detail,
  text: `IPC 2021 ${clause}: ${detail}`,
});

const method = (code: string, clause: string, detail: string): Citation => ({
  source: "method",
  code,
  edition: null,
  clause,
  detail,
  text: `${code} ${clause}: ${detail}`,
});

const CITE_IPC_VALVES = ipc("§712.2", "Check valve and full-open gate or ball isolation valve on pump discharge");
const CITE_IPC_PIT = ipc("§712.3.2", "Sump/ejector pit minimum 18 in. diameter by 24 in. depth; gas-tight cover and vent for sewage");
const CITE_IPC_DISCHARGE = ipc("§712.3.3.1", "Minimum 2 in. discharge for sewage ejector (3 in. serving water closets unless grinder pump); 1.5 in. clear water");
const CITE_IPC_PUMP = ipc("§712.4.2", "Sump/ejector capacity, head, solids handling, and high-water alarm");
const CITE_ASPE_DEMAND = method("ASPE Vol. 2 / IPC Table E103.3(3)", "Hunter Demand", "DFU-to-GPM peak inflow and subsoil drainage estimation");
const CITE_ASME_ELEV = {
  source: "code" as const,
  code: "ASME A17.1",
  edition: "2022",
  clause: "§2.2.2.5",
  detail: "Elevator pit sump capacity of 3,000 gal/hr (50 gpm) per elevator",
  text: "ASME A17.1 (2022) §2.2.2.5: Elevator pit sump capacity of 3,000 gal/hr (50 gpm) per elevator",
};
const CITE_VELOCITY = method("ASPE Vol. 2 / HI", "Scouring Velocity", "V = 0.4085 * Q / d^2 (2.0 fps min scouring for sewage, 8.0 fps max)");
const CITE_HAZEN = method("Hazen-Williams", "Friction Head", "hf = (4.52 Q^1.852 / (C^1.852 d^4.8704)) * L / 0.433 ft");
const CITE_MINOR = method("Darcy / HI", "Minor Losses", "hm = K_total * V^2 / (2g) ft");
const CITE_POWER = method("Hydraulic Institute", "Pump Power", "BHP = (Q * TDH) / (3960 * eta_pump), kW = BHP * 0.7457 / eta_motor");
const CITE_CYCLE = method("Hydraulic Institute / ASPE Vol. 2", "Basin Cycling", "V_min = Q_pump * t_cycle / 4 (simplex) or / 8 (duplex alternating); t_run >= 1.0 min");
const CITE_DETENTION = method("ASPE Vol. 2", "Detention Storage", "Detention time V_work / Q_avg; sewage detention > 30 min risks septic odor");

export class SumpEjectorInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SumpEjectorInputError";
  }
}

export const sumpEjectorPumpInputSchema = z
  .object({
    service_type: z
      .enum(SUMP_SERVICE_TYPES)
      .describe('Service type: "sewage_ejector" (sanitary solids handling) or "clear_water_sump" (subsoil/elevator/drainage).'),
    inflow_gpm: z.number().positive().max(10_000).optional().describe("Explicit peak inflow into the basin (gpm)."),
    drainage_fixture_units_dfu: z
      .number()
      .min(0)
      .max(50_000)
      .optional()
      .describe("Drainage fixture units (DFU) draining to the basin; converted to peak gpm via ASPE/Hunter curve."),
    subsoil_area_sf: z
      .number()
      .min(0)
      .max(1_000_000)
      .optional()
      .describe("Subsoil foundation drainage area (ft2), converted at subsoil_rate_gpm_per_1000sf (default 2.0 gpm / 1,000 sf)."),
    subsoil_rate_gpm_per_1000sf: z
      .number()
      .positive()
      .max(50)
      .optional()
      .describe("Subsoil infiltration rate (gpm per 1,000 ft2; default 2.0)."),
    elevator_pit_count: z
      .number()
      .int()
      .min(0)
      .max(50)
      .optional()
      .describe("Number of elevator pits draining to this sump (50 gpm per elevator per ASME A17.1)."),
    average_inflow_gpm: z
      .number()
      .positive()
      .max(10_000)
      .optional()
      .describe("Average inflow (gpm) used for detention time check; defaults to 25% of peak inflow."),
    pump_arrangement: z
      .enum(SUMP_PUMP_ARRANGEMENTS)
      .optional()
      .describe('Pump arrangement: "simplex" or "duplex" (default "duplex").'),
    pump_design_gpm: z
      .number()
      .positive()
      .max(10_000)
      .optional()
      .describe("Explicit pump design flow per pump (gpm); otherwise sized >= max(1.25 * peak_inflow, min_scour_gpm)."),
    serves_water_closet: z
      .boolean()
      .optional()
      .describe("Whether a sewage ejector serves water closets (defaults true for sewage_ejector; requires 3 in. discharge unless grinder pump)."),
    is_grinder_pump: z
      .boolean()
      .optional()
      .describe("Grinder pump exception under IPC 712.3.3.1 allowing discharge smaller than 3 in. when serving water closets."),
    discharge_pipe_in: z
      .union([z.literal(1.5), z.literal(2), z.literal(2.5), z.literal(3), z.literal(4), z.literal(6)])
      .describe("Nominal discharge pipe size (in): 1.5, 2, 2.5, 3, 4, or 6."),
    discharge_material: z
      .enum(SUMP_DISCHARGE_MATERIALS)
      .optional()
      .describe('Discharge piping material (default "sch40_pvc"): sch40_pvc, cast_iron, sch40_steel, copper_l.'),
    static_lift_ft: z.number().min(0).max(500).describe("Vertical static lift from pump-off water level to discharge high point (ft)."),
    discharge_length_ft: z.number().positive().max(5_000).describe("Total developed length of discharge piping (ft)."),
    minor_loss_k_total: z
      .number()
      .min(0)
      .max(100)
      .optional()
      .describe("Sum of minor loss K coefficients for check valve, isolation valve, elbows, and exit (default 5.0)."),
    pit_diameter_in: z
      .number()
      .positive()
      .max(240)
      .optional()
      .describe("Basin inside diameter (in); defaults to 36 in. for duplex and 24 in. for simplex (IPC 712.3.2 min 18 in.)."),
    inlet_invert_below_rim_ft: z
      .number()
      .min(0.5)
      .max(50)
      .describe("Depth from finished floor / pit rim down to lowest gravity inlet pipe invert (ft)."),
    drawdown_depth_ft: z
      .number()
      .positive()
      .max(30)
      .optional()
      .describe("Operating storage band between pump-on and pump-off levels (ft; default 1.5 ft)."),
    bottom_dead_depth_ft: z
      .number()
      .min(0)
      .max(20)
      .optional()
      .describe("Minimum submergence / dead depth below pump-off level (ft; default 1.0 ft)."),
    alarm_clearance_ft: z
      .number()
      .min(0)
      .max(10)
      .optional()
      .describe("High-water alarm clearance between inlet invert and pump-on level (ft; default 0.5 ft = 6 in.)."),
    max_starts_per_hour: z
      .number()
      .positive()
      .max(30)
      .optional()
      .describe("Maximum allowable motor starts/hour per pump (default 10 for <= 5 HP, 6 for > 5 HP)."),
    pump_efficiency: z.number().gt(0.05).max(0.95).optional().describe("Pump hydraulic efficiency (default 0.55)."),
    motor_efficiency: z.number().gt(0.1).max(0.99).optional().describe("Motor electrical efficiency (default 0.85)."),
    has_check_valve: z.boolean().optional().describe("Discharge check valve installed per IPC 712.2 (default true)."),
    has_isolation_valve: z.boolean().optional().describe("Full-open gate or ball isolation valve installed per IPC 712.2 (default true)."),
    has_gas_tight_cover: z.boolean().optional().describe("Gas-tight cover installed per IPC 712.3.2 for sewage ejector (default true)."),
    has_dedicated_vent: z.boolean().optional().describe("Dedicated basin vent installed per IPC 712.3.2/712.3.3 for sewage ejector (default true)."),
    has_high_water_alarm: z.boolean().optional().describe("High-water alarm installed per IPC 712.4.2 / ASPE (default true)."),
  })
  .strict();

export type SumpEjectorPumpInput = z.infer<typeof sumpEjectorPumpInputSchema>;

export interface SumpComplianceCheck {
  readonly code: string;
  readonly label: string;
  readonly citation: string;
  readonly required: string;
  readonly actual: string;
  readonly status: "PASS" | "FAIL" | "WARN";
  readonly message: string;
}

export interface SumpEjectorPumpDetail {
  readonly serviceType: SumpServiceType;
  readonly pumpArrangement: SumpPumpArrangement;
  readonly servesWaterCloset: boolean;
  readonly isGrinderPump: boolean;
  readonly inflow: {
    readonly dfu: number;
    readonly dfuGpm: number;
    readonly subsoilAreaSf: number;
    readonly subsoilRateGpmPer1000Sf: number;
    readonly subsoilGpm: number;
    readonly elevatorPitCount: number;
    readonly elevatorGpm: number;
    readonly explicitInflowGpm: number | null;
    readonly peakInflowGpm: number;
    readonly averageInflowGpm: number;
    readonly basis: string;
  };
  readonly hydraulics: {
    readonly pumpDesignGpm: number;
    readonly pumpAutoSized: boolean;
    readonly minScourGpm: number;
    readonly dischargePipeIn: SumpDischargePipeIn;
    readonly dischargeMaterial: SumpDischargeMaterial;
    readonly dischargeMaterialLabel: string;
    readonly insideDiameterIn: number;
    readonly hazenC: number;
    readonly dischargeVelocityFps: number;
    readonly velocityMinFps: number | null;
    readonly velocityMaxFps: number;
    readonly staticLiftFt: number;
    readonly dischargeLengthFt: number;
    readonly frictionLossPer100Ft: number;
    readonly frictionLossFt: number;
    readonly minorLossKTotal: number;
    readonly minorLossFt: number;
    readonly tdhFt: number;
  };
  readonly power: {
    readonly waterHp: number;
    readonly hydraulicBhp: number;
    readonly motorHp: number;
    readonly pumpEfficiency: number;
    readonly motorEfficiency: number;
    readonly electricalKw: number;
    readonly nameplateKw: number;
  };
  readonly basin: {
    readonly pitDiameterIn: number;
    readonly pitAreaSqft: number;
    readonly inletInvertBelowRimFt: number;
    readonly alarmClearanceFt: number;
    readonly drawdownDepthFt: number;
    readonly bottomDeadDepthFt: number;
    readonly pumpOnBelowRimFt: number;
    readonly pumpOffBelowRimFt: number;
    readonly totalPitDepthFt: number;
    readonly totalPitDepthIn: number;
    readonly workingVolumeGal: number;
    readonly maxStartsPerHour: number;
    readonly minWorkingVolumeSimplexGal: number;
    readonly minWorkingVolumeDuplexGal: number;
    readonly minWorkingVolumeGal: number;
    readonly minCycleTimeSimplexMin: number;
    readonly minCycleTimeDuplexMin: number;
    readonly worstCaseStartsSimplexPerHr: number;
    readonly worstCaseStartsDuplexPerHr: number;
    readonly worstCaseStartsPerHr: number;
    readonly minRunTimeMin: number;
    readonly avgInflowRunTimeMin: number | null;
    readonly peakInflowRunTimeMin: number | null;
    readonly detentionMin: number;
  };
  readonly checks: readonly SumpComplianceCheck[];
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
  readonly status: "PASS" | "FAIL";
}

/** Piecewise-linear ASPE Vol. 2 / IPC Table E103.3(3) DFU-to-GPM conversion. */
export function dfuToPeakGpm(dfu: number): { readonly gpm: number; readonly extrapolated: boolean } {
  if (!Number.isFinite(dfu) || dfu <= 0) return { gpm: 0, extrapolated: false };
  const pts = ASPE_DFU_TO_GPM_POINTS;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    if (prev && curr && dfu <= curr[0]) {
      const t = (dfu - prev[0]) / (curr[0] - prev[0]);
      return { gpm: prev[1] + t * (curr[1] - prev[1]), extrapolated: false };
    }
  }
  const secondLast = pts[pts.length - 2];
  const last = pts[pts.length - 1];
  if (!secondLast || !last) return { gpm: 0, extrapolated: false };
  const slope = (last[1] - secondLast[1]) / (last[0] - secondLast[0]);
  return { gpm: last[1] + (dfu - last[0]) * slope, extrapolated: true };
}

/** Selects the smallest standard NEMA motor horsepower >= required BHP. */
export function selectNemaMotorHp(bhp: number): { readonly hp: number; readonly aboveTable: boolean } {
  for (const hp of SUMP_STANDARD_NEMA_HP) {
    if (hp >= bhp - 1e-9) return { hp, aboveTable: false };
  }
  return { hp: Math.ceil(bhp), aboveTable: true };
}

export function runSumpEjectorPump(rawInput: SumpEjectorPumpInput): CalcOutput<SumpEjectorPumpDetail> {
  const input = sumpEjectorPumpInputSchema.parse(rawInput);

  const serviceType = input.service_type;
  const isSewage = serviceType === "sewage_ejector";
  const pumpArrangement: SumpPumpArrangement = input.pump_arrangement ?? "duplex";
  const servesWaterCloset = input.serves_water_closet ?? isSewage;
  const isGrinderPump = input.is_grinder_pump ?? false;

  const material: SumpDischargeMaterial = input.discharge_material ?? "sch40_pvc";
  const dischargePipeIn: SumpDischargePipeIn = input.discharge_pipe_in;
  const insideDiameterIn = SUMP_PIPE_ACTUAL_ID_IN[material][dischargePipeIn];
  const hazenC = SUMP_MATERIAL_HAZEN_C[material];

  // 1. Inflow / DFU-to-GPM demand
  const dfu = input.drainage_fixture_units_dfu ?? 0;
  const dfuConv = dfuToPeakGpm(dfu);
  const dfuGpm = dfuConv.gpm;
  const subsoilAreaSf = input.subsoil_area_sf ?? 0;
  const subsoilRate = input.subsoil_rate_gpm_per_1000sf ?? SUMP_DEFAULT_SUBSOIL_RATE_GPM_PER_1000SF;
  const subsoilGpm = (subsoilAreaSf / 1000) * subsoilRate;
  const elevatorPitCount = input.elevator_pit_count ?? 0;
  const elevatorGpm = elevatorPitCount * SUMP_ELEVATOR_PIT_GPM;

  const computedInflowGpm = dfuGpm + subsoilGpm + elevatorGpm;
  const explicitInflowGpm = input.inflow_gpm ?? null;
  const peakInflowGpm = explicitInflowGpm !== null ? explicitInflowGpm : computedInflowGpm;
  if (peakInflowGpm <= 0) {
    throw new SumpEjectorInputError(
      "Provide a positive inflow_gpm or at least one positive demand source (drainage_fixture_units_dfu, subsoil_area_sf, or elevator_pit_count).",
    );
  }
  const averageInflowGpm = input.average_inflow_gpm ?? peakInflowGpm * 0.25;

  const inflowParts: string[] = [];
  if (explicitInflowGpm !== null) {
    inflowParts.push(`Explicit inflow ${round(explicitInflowGpm, 2)} gpm`);
  } else {
    if (dfu > 0) inflowParts.push(`${round(dfu, 1)} DFU -> ${round(dfuGpm, 2)} gpm (ASPE/IPC E103.3)`);
    if (subsoilAreaSf > 0) inflowParts.push(`${round(subsoilAreaSf, 0)} sf subsoil @ ${subsoilRate} gpm/1000 sf -> ${round(subsoilGpm, 2)} gpm`);
    if (elevatorPitCount > 0) inflowParts.push(`${elevatorPitCount} elevator pit(s) @ 50 gpm -> ${round(elevatorGpm, 1)} gpm (ASME A17.1)`);
  }
  const inflowBasis = inflowParts.join(" + ");

  // 2. Pump design flow, scouring velocity, TDH, and motor HP
  const minScourGpm = isSewage
    ? Math.max(SUMP_SEWAGE_MIN_FLOW_GPM, (SUMP_SEWAGE_MIN_SCOUR_FPS * insideDiameterIn * insideDiameterIn) / SUMP_VELOCITY_CONST)
    : 0;
  const pumpAutoSized = input.pump_design_gpm === undefined;
  const pumpDesignGpm = input.pump_design_gpm ?? Math.max(peakInflowGpm * 1.25, minScourGpm);

  const dischargeVelocityFps = (SUMP_VELOCITY_CONST * pumpDesignGpm) / (insideDiameterIn * insideDiameterIn);
  const frictionPsiPer100Ft = hazenWilliamsPsiPer100Ft(pumpDesignGpm, hazenC, insideDiameterIn);
  const frictionLossPer100Ft = frictionPsiPer100Ft / WATER_STATIC_PSI_PER_FT;
  const frictionLossFt = frictionLossPer100Ft * (input.discharge_length_ft / 100);
  const minorLossKTotal = input.minor_loss_k_total ?? 5.0;
  const minorLossFt = (minorLossKTotal * dischargeVelocityFps * dischargeVelocityFps) / (2 * SUMP_GRAVITY_FT_S2);
  const tdhFt = input.static_lift_ft + frictionLossFt + minorLossFt;

  const pumpEfficiency = input.pump_efficiency ?? 0.55;
  const motorEfficiency = input.motor_efficiency ?? 0.85;
  const waterHp = (pumpDesignGpm * tdhFt) / 3960;
  const hydraulicBhp = waterHp / pumpEfficiency;
  const nemaSel = selectNemaMotorHp(hydraulicBhp);
  const motorHp = nemaSel.hp;
  const electricalKw = (hydraulicBhp * SUMP_KW_PER_HP) / motorEfficiency;
  const nameplateKw = (motorHp * SUMP_KW_PER_HP) / motorEfficiency;

  // 3. Basin geometry, working volume, cycle times, motor starts/hr, detention
  const pitDiameterIn = input.pit_diameter_in ?? (pumpArrangement === "duplex" ? 36 : 24);
  const pitRadiusFt = pitDiameterIn / 24;
  const pitAreaSqft = Math.PI * pitRadiusFt * pitRadiusFt;
  const alarmClearanceFt = input.alarm_clearance_ft ?? 0.5;
  const drawdownDepthFt = input.drawdown_depth_ft ?? 1.5;
  const bottomDeadDepthFt = input.bottom_dead_depth_ft ?? 1.0;
  const pumpOnBelowRimFt = input.inlet_invert_below_rim_ft + alarmClearanceFt;
  const pumpOffBelowRimFt = pumpOnBelowRimFt + drawdownDepthFt;
  const totalPitDepthFt = pumpOffBelowRimFt + bottomDeadDepthFt;
  const totalPitDepthIn = totalPitDepthFt * 12;
  const workingVolumeGal = pitAreaSqft * drawdownDepthFt * SUMP_GAL_PER_CF;

  const maxStartsPerHour = input.max_starts_per_hour ?? (motorHp <= 5 ? 10 : 6);
  const minCycleTimeSimplexMin = (4 * workingVolumeGal) / pumpDesignGpm;
  const minCycleTimeDuplexMin = 2 * minCycleTimeSimplexMin;
  const worstCaseStartsSimplexPerHr = 60 / minCycleTimeSimplexMin;
  const worstCaseStartsDuplexPerHr = 60 / minCycleTimeDuplexMin;
  const worstCaseStartsPerHr = pumpArrangement === "duplex" ? worstCaseStartsDuplexPerHr : worstCaseStartsSimplexPerHr;

  const minWorkingVolumeSimplexGal = (pumpDesignGpm * (60 / maxStartsPerHour)) / 4;
  const minWorkingVolumeDuplexGal = (pumpDesignGpm * (60 / (2 * maxStartsPerHour))) / 4;
  const minWorkingVolumeGal = pumpArrangement === "duplex" ? minWorkingVolumeDuplexGal : minWorkingVolumeSimplexGal;

  const minRunTimeMin = workingVolumeGal / pumpDesignGpm;
  const avgInflowRunTimeMin = pumpDesignGpm > averageInflowGpm ? workingVolumeGal / (pumpDesignGpm - averageInflowGpm) : null;
  const peakInflowRunTimeMin = pumpDesignGpm > peakInflowGpm ? workingVolumeGal / (pumpDesignGpm - peakInflowGpm) : null;
  const detentionMin = workingVolumeGal / averageInflowGpm;

  // 4. Compliance checks (IPC §712, ASPE Vol. 2, HI)
  const checks: SumpComplianceCheck[] = [];
  const failures: string[] = [];
  const warnings: string[] = [];
  const issues: CalcIssue[] = [];

  const recordCheck = (check: SumpComplianceCheck, cite: readonly Citation[]) => {
    checks.push(check);
    if (check.status === "FAIL") {
      failures.push(check.message);
      issues.push({ severity: "warning", message: check.message, cite });
    } else if (check.status === "WARN") {
      warnings.push(check.message);
      issues.push({ severity: "warning", message: check.message, cite });
    }
  };

  // Pump capacity vs peak inflow
  const capacityOk = pumpDesignGpm >= peakInflowGpm - 1e-9 && (!isSewage || pumpDesignGpm >= SUMP_SEWAGE_MIN_FLOW_GPM - 1e-9);
  const minCapacityReq = isSewage ? Math.max(peakInflowGpm, SUMP_SEWAGE_MIN_FLOW_GPM) : peakInflowGpm;
  recordCheck(
    {
      code: "pump_capacity",
      label: "Pump capacity vs peak inflow",
      citation: "IPC 2021 §712.4.2",
      required: `>= ${round(minCapacityReq, 2)} gpm`,
      actual: `${round(pumpDesignGpm, 2)} gpm`,
      status: capacityOk ? "PASS" : "FAIL",
      message: capacityOk
        ? `Pump design flow ${round(pumpDesignGpm, 2)} gpm meets peak inflow ${round(peakInflowGpm, 2)} gpm.`
        : `Pump design flow ${round(pumpDesignGpm, 2)} gpm is below required ${round(minCapacityReq, 2)} gpm (IPC §712.4.2).`,
    },
    [CITE_IPC_PUMP],
  );

  // Minimum discharge pipe diameter (IPC §712.3.3.1)
  const minDischargePipeIn = isSewage ? (servesWaterCloset && !isGrinderPump ? 3 : 2) : 1.5;
  const pipeSizeOk = dischargePipeIn >= minDischargePipeIn - 1e-9;
  recordCheck(
    {
      code: "discharge_pipe_min_size",
      label: "Minimum discharge pipe size",
      citation: "IPC 2021 §712.3.3.1",
      required: `>= ${minDischargePipeIn} in.`,
      actual: `${dischargePipeIn} in.`,
      status: pipeSizeOk ? "PASS" : "FAIL",
      message: pipeSizeOk
        ? `${dischargePipeIn} in. discharge meets IPC §712.3.3.1 minimum (${minDischargePipeIn} in.).`
        : `${dischargePipeIn} in. discharge is smaller than IPC §712.3.3.1 minimum ${minDischargePipeIn} in.${isSewage && servesWaterCloset && !isGrinderPump ? " for a non-grinder sewage ejector serving water closets" : ""}.`,
    },
    [CITE_IPC_DISCHARGE],
  );

  // Scouring velocity (sewage only)
  if (isSewage) {
    const scourOk = dischargeVelocityFps >= SUMP_SEWAGE_MIN_SCOUR_FPS - 1e-9;
    recordCheck(
      {
        code: "scouring_velocity",
        label: "Minimum solids scouring velocity",
        citation: "ASPE Vol. 2 / HI",
        required: `>= ${SUMP_SEWAGE_MIN_SCOUR_FPS.toFixed(1)} fps`,
        actual: `${round(dischargeVelocityFps, 2)} fps`,
        status: scourOk ? "PASS" : "FAIL",
        message: scourOk
          ? `Sewage discharge velocity ${round(dischargeVelocityFps, 2)} fps meets >= 2.0 fps scouring minimum.`
          : `Sewage discharge velocity ${round(dischargeVelocityFps, 2)} fps is below 2.0 fps scouring minimum (solids-settling violation in ${dischargePipeIn} in. riser; needs >= ${round(minScourGpm, 1)} gpm or smaller discharge pipe).`,
      },
      [CITE_VELOCITY],
    );
  }

  // Maximum velocity
  const maxVelOk = dischargeVelocityFps <= SUMP_MAX_VELOCITY_FPS + 1e-9;
  recordCheck(
    {
      code: "max_velocity",
      label: "Maximum discharge velocity",
      citation: "ASPE Vol. 2",
      required: `<= ${SUMP_MAX_VELOCITY_FPS.toFixed(1)} fps`,
      actual: `${round(dischargeVelocityFps, 2)} fps`,
      status: maxVelOk ? "PASS" : "FAIL",
      message: maxVelOk
        ? `Discharge velocity ${round(dischargeVelocityFps, 2)} fps is within 8.0 fps water-hammer limit.`
        : `Discharge velocity ${round(dischargeVelocityFps, 2)} fps exceeds 8.0 fps limit (excessive friction and water hammer risk; upsize discharge pipe).`,
    },
    [CITE_VELOCITY],
  );

  // IPC §712.3.2 minimum pit dimensions
  const pitDimsOk = pitDiameterIn >= SUMP_IPC_MIN_DIAMETER_IN - 1e-9 && totalPitDepthIn >= SUMP_IPC_MIN_DEPTH_IN - 1e-9;
  recordCheck(
    {
      code: "pit_min_dimensions",
      label: "Minimum pit dimensions",
      citation: "IPC 2021 §712.3.2",
      required: `>= ${SUMP_IPC_MIN_DIAMETER_IN} in. dia x ${SUMP_IPC_MIN_DEPTH_IN} in. deep`,
      actual: `${round(pitDiameterIn, 1)} in. dia x ${round(totalPitDepthIn, 1)} in. deep`,
      status: pitDimsOk ? "PASS" : "FAIL",
      message: pitDimsOk
        ? `Pit dimensions (${round(pitDiameterIn, 1)} in. dia x ${round(totalPitDepthIn, 1)} in. deep) meet IPC §712.3.2 minimums.`
        : `Pit dimensions (${round(pitDiameterIn, 1)} in. dia x ${round(totalPitDepthIn, 1)} in. deep) violate IPC §712.3.2 minimum 18 in. diameter by 24 in. depth.`,
    },
    [CITE_IPC_PIT],
  );

  // Motor starts per hour (HI / ASPE)
  const startsOk = worstCaseStartsPerHr <= maxStartsPerHour + 1e-9;
  recordCheck(
    {
      code: "motor_starts_per_hour",
      label: `Worst-case motor starts/hr (${pumpArrangement})`,
      citation: "HI / ASPE Vol. 2",
      required: `<= ${round(maxStartsPerHour, 1)} starts/hr (V_work >= ${round(minWorkingVolumeGal, 1)} gal)`,
      actual: `${round(worstCaseStartsPerHr, 2)} starts/hr (V_work = ${round(workingVolumeGal, 1)} gal)`,
      status: startsOk ? "PASS" : "FAIL",
      message: startsOk
        ? `${pumpArrangement} worst-case cycling ${round(worstCaseStartsPerHr, 2)} starts/hr per pump is within ${maxStartsPerHour} starts/hr limit.`
        : `${pumpArrangement} worst-case cycling ${round(worstCaseStartsPerHr, 2)} starts/hr per pump exceeds ${maxStartsPerHour} starts/hr motor limit (basin working volume ${round(workingVolumeGal, 1)} gal < required ${round(minWorkingVolumeGal, 1)} gal).`,
    },
    [CITE_CYCLE],
  );

  // Minimum run time (ASPE >= 1.0 min)
  const runTimeOk = minRunTimeMin >= SUMP_MIN_RUN_TIME_MIN - 1e-9;
  recordCheck(
    {
      code: "min_run_time",
      label: "Minimum pump run time",
      citation: "ASPE Vol. 2",
      required: `>= ${SUMP_MIN_RUN_TIME_MIN.toFixed(1)} min`,
      actual: `${round(minRunTimeMin, 2)} min`,
      status: runTimeOk ? "PASS" : "FAIL",
      message: runTimeOk
        ? `Minimum drawdown run time ${round(minRunTimeMin, 2)} min meets >= 1.0 min ASPE anti-short-cycling requirement.`
        : `Minimum drawdown run time ${round(minRunTimeMin, 2)} min is below 1.0 min ASPE anti-short-cycling threshold (increase pit diameter or drawdown depth).`,
    },
    [CITE_CYCLE],
  );

  // IPC §712.2 / §712.3.2 / §712.4.2 required appurtenances
  const hasCheckValve = input.has_check_valve ?? true;
  const hasIsolationValve = input.has_isolation_valve ?? true;
  const hasHighWaterAlarm = input.has_high_water_alarm ?? true;
  const hasGasTightCover = input.has_gas_tight_cover ?? true;
  const hasDedicatedVent = input.has_dedicated_vent ?? true;

  const valvesOk = hasCheckValve && hasIsolationValve;
  recordCheck(
    {
      code: "discharge_valves",
      label: "Check valve & full-open isolation valve",
      citation: "IPC 2021 §712.2",
      required: "Check valve + gate/ball valve",
      actual: `${hasCheckValve ? "Check: Yes" : "Check: NO"}, ${hasIsolationValve ? "Isolation: Yes" : "Isolation: NO"}`,
      status: valvesOk ? "PASS" : "FAIL",
      message: valvesOk
        ? "Discharge check valve and full-open gate/ball isolation valve provided per IPC §712.2."
        : "IPC §712.2 requires both a check valve and a full-open gate or ball isolation valve on the pump discharge.",
    },
    [CITE_IPC_VALVES],
  );

  recordCheck(
    {
      code: "high_water_alarm",
      label: "High-water alarm",
      citation: "IPC 2021 §712.4.2 / ASPE",
      required: "Required",
      actual: hasHighWaterAlarm ? "Provided" : "Missing",
      status: hasHighWaterAlarm ? "PASS" : "FAIL",
      message: hasHighWaterAlarm
        ? "High-water alarm provided above pump-on level."
        : "High-water alarm is required for commercial sump and sewage ejector basins.",
    },
    [CITE_IPC_PUMP],
  );

  if (isSewage) {
    const coverVentOk = hasGasTightCover && hasDedicatedVent;
    recordCheck(
      {
        code: "sewage_cover_and_vent",
        label: "Gas-tight cover & dedicated basin vent",
        citation: "IPC 2021 §712.3.2 & §712.3.3",
        required: "Gas-tight cover + dedicated vent",
        actual: `${hasGasTightCover ? "Cover: Gas-tight" : "Cover: MISSING"}, ${hasDedicatedVent ? "Vent: Dedicated" : "Vent: MISSING"}`,
        status: coverVentOk ? "PASS" : "FAIL",
        message: coverVentOk
          ? "Gas-tight basin cover and dedicated vent provided per IPC §712.3.2/§712.3.3."
          : "IPC §712.3.2/§712.3.3 requires a gas-tight cover and dedicated vent for sanitary sewage ejector basins.",
      },
      [CITE_IPC_PIT],
    );

    if (pumpArrangement === "simplex") {
      recordCheck(
        {
          code: "commercial_duplex_recommendation",
          label: "Commercial duplex alternating pump advisory",
          citation: "IPC 2021 §712.4.2 / ASPE Vol. 2",
          required: "Duplex recommended for commercial sewage",
          actual: "Simplex",
          status: "WARN",
          message: "Simplex sewage ejector configured; IPC §712.4.2 / ASPE Vol. 2 recommend duplex alternating pumps for public/commercial sanitary sewage redundancy.",
        },
        [CITE_IPC_PUMP],
      );
    }

    if (detentionMin > SUMP_SEWAGE_DETENTION_WARN_MIN) {
      recordCheck(
        {
          code: "sewage_detention_advisory",
          label: "Sewage detention / septic odor advisory",
          citation: "ASPE Vol. 2",
          required: `<= ${SUMP_SEWAGE_DETENTION_WARN_MIN} min at average inflow`,
          actual: `${round(detentionMin, 1)} min`,
          status: "WARN",
          message: `Sewage basin detention time at average inflow (${round(detentionMin, 1)} min) exceeds 30 min ASPE advisory; review drawdown depth to limit septic odor and H2S generation.`,
        },
        [CITE_DETENTION],
      );
    }
  }

  if (dfuConv.extrapolated) {
    const msg = `DFU (${dfu}) exceeds ASPE/IPC E103.3 table ceiling (5,000 DFU); peak inflow linearly extrapolated.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_ASPE_DEMAND] });
  }
  if (nemaSel.aboveTable) {
    const msg = `Required brake power (${round(hydraulicBhp, 2)} BHP) exceeds 30 HP standard NEMA table; selected ${motorHp} HP—verify custom motor starter and starts/hr limit.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_POWER] });
  }

  const status: "PASS" | "FAIL" = failures.length === 0 ? "PASS" : "FAIL";

  const assumptions: string[] = [
    "Inflow conversion uses ASPE Vol. 2 / IPC Table E103.3(3) commercial flushometer curve for DFU, default 2.0 gpm/1,000 sf for subsoil area, and 50 gpm/elevator per ASME A17.1 §2.2.2.5.",
    "Discharge friction uses Hazen-Williams (C=150 Sch 40 PVC, C=100 Cast Iron, C=120 Sch 40 Steel, C=140 Copper Type L) with 0.433 psi/ft water head conversion; minor losses use K_total * V^2 / (2g).",
    "Cycle-time starts/hr evaluate worst-case inflow Q_in = Q_pump / 2 per Hydraulic Institute / ASPE Vol. 2; duplex alternating halves per-pump starts/hr.",
    "Total pit depth = inlet_invert_below_rim_ft + alarm_clearance_ft (default 0.5 ft = 6 in.) + drawdown_depth_ft + bottom_dead_depth_ft.",
  ];

  const steps: CalcStep[] = [
    {
      label: "Peak & average inflow demand",
      detail: `${inflowBasis} => Q_peak = ${round(peakInflowGpm, 2)} gpm, Q_avg = ${round(averageInflowGpm, 2)} gpm`,
      cite: elevatorPitCount > 0 ? [CITE_ASPE_DEMAND, CITE_ASME_ELEV] : [CITE_ASPE_DEMAND],
    },
    {
      label: "Pump flow & discharge velocity",
      detail: `Q_pump = ${round(pumpDesignGpm, 2)} gpm (${pumpAutoSized ? "auto-sized" : "entered"}) in ${dischargePipeIn}" ${SUMP_MATERIAL_LABELS[material]} (ID ${insideDiameterIn}", C=${hazenC}) => V = ${round(dischargeVelocityFps, 3)} fps`,
      cite: [CITE_IPC_DISCHARGE, CITE_VELOCITY],
    },
    {
      label: "Total dynamic head & motor power",
      detail: `Static ${round(input.static_lift_ft, 2)} ft + friction ${round(frictionLossFt, 2)} ft (${round(input.discharge_length_ft, 1)} ft) + minor ${round(minorLossFt, 2)} ft (K=${round(minorLossKTotal, 2)}) = TDH ${round(tdhFt, 2)} ft => ${round(hydraulicBhp, 3)} BHP -> ${motorHp} HP NEMA motor (${round(electricalKw, 2)} kW duty)`,
      cite: [CITE_HAZEN, CITE_MINOR, CITE_POWER],
    },
    {
      label: "Basin volume, cycling & detention",
      detail: `${round(pitDiameterIn, 1)}" dia (A=${round(pitAreaSqft, 2)} ft2) x ${round(drawdownDepthFt, 2)} ft drawdown => V_work = ${round(workingVolumeGal, 1)} gal, depth = ${round(totalPitDepthFt, 2)} ft; simplex=${round(worstCaseStartsSimplexPerHr, 2)} starts/hr, duplex=${round(worstCaseStartsDuplexPerHr, 2)} starts/hr (limit ${maxStartsPerHour}/hr); t_run_min=${round(minRunTimeMin, 2)} min, detention=${round(detentionMin, 1)} min => ${status}`,
      cite: [CITE_IPC_PIT, CITE_CYCLE, CITE_DETENTION],
    },
  ];

  const values: CalcValue[] = [
    { key: "peak_inflow_gpm", label: "Peak basin inflow", value: round(peakInflowGpm, 3), unit: "gpm", cite: elevatorPitCount > 0 ? [CITE_ASPE_DEMAND, CITE_ASME_ELEV] : [CITE_ASPE_DEMAND] },
    { key: "pump_design_gpm", label: "Pump design capacity (each)", value: round(pumpDesignGpm, 3), unit: "gpm", cite: [CITE_IPC_PUMP, CITE_VELOCITY] },
    { key: "discharge_velocity_fps", label: "Discharge pipe velocity", value: round(dischargeVelocityFps, 3), unit: "fps", cite: [CITE_VELOCITY] },
    { key: "friction_loss_ft", label: "Hazen-Williams friction loss", value: round(frictionLossFt, 3), unit: "ft", cite: [CITE_HAZEN] },
    { key: "minor_loss_ft", label: "Minor fitting & valve head loss", value: round(minorLossFt, 3), unit: "ft", cite: [CITE_MINOR] },
    { key: "tdh_ft", label: "Total dynamic head (TDH)", value: round(tdhFt, 3), unit: "ft", cite: [CITE_HAZEN, CITE_MINOR, CITE_IPC_PUMP] },
    { key: "hydraulic_bhp", label: "Required brake horsepower", value: round(hydraulicBhp, 3), unit: "hp", cite: [CITE_POWER] },
    { key: "motor_hp", label: "Selected NEMA motor horsepower", value: motorHp, unit: "hp", cite: [CITE_POWER] },
    { key: "electrical_kw", label: "Electrical input power at duty", value: round(electricalKw, 3), unit: "kW", cite: [CITE_POWER] },
    { key: "pit_area_sqft", label: "Basin cross-sectional area", value: round(pitAreaSqft, 3), unit: "ft2", cite: [CITE_IPC_PIT] },
    { key: "working_volume_gal", label: "Basin working storage volume", value: round(workingVolumeGal, 3), unit: "gal", cite: [CITE_CYCLE] },
    { key: "min_working_volume_gal", label: "Minimum working volume for cycle limit", value: round(minWorkingVolumeGal, 3), unit: "gal", cite: [CITE_CYCLE] },
    { key: "total_pit_depth_ft", label: "Total pit depth below rim", value: round(totalPitDepthFt, 3), unit: "ft", cite: [CITE_IPC_PIT] },
    { key: "worst_case_starts_per_hr", label: "Worst-case motor starts per hour (per pump)", value: round(worstCaseStartsPerHr, 3), unit: null, cite: [CITE_CYCLE] },
    { key: "min_run_time_min", label: "Minimum drawdown run time", value: round(minRunTimeMin, 3), unit: "min", cite: [CITE_CYCLE] },
    { key: "detention_min", label: "Average-inflow detention time", value: round(detentionMin, 3), unit: "min", cite: [CITE_DETENTION] },
    { key: "status", label: "Sump / ejector compliance status", value: status, unit: null, cite: [CITE_IPC_VALVES, CITE_IPC_PIT, CITE_IPC_DISCHARGE, CITE_IPC_PUMP, CITE_CYCLE] },
  ];

  const detail: SumpEjectorPumpDetail = {
    serviceType,
    pumpArrangement,
    servesWaterCloset,
    isGrinderPump,
    inflow: {
      dfu,
      dfuGpm: round(dfuGpm, 4),
      subsoilAreaSf,
      subsoilRateGpmPer1000Sf: subsoilRate,
      subsoilGpm: round(subsoilGpm, 4),
      elevatorPitCount,
      elevatorGpm: round(elevatorGpm, 4),
      explicitInflowGpm,
      peakInflowGpm: round(peakInflowGpm, 4),
      averageInflowGpm: round(averageInflowGpm, 4),
      basis: inflowBasis,
    },
    hydraulics: {
      pumpDesignGpm: round(pumpDesignGpm, 4),
      pumpAutoSized,
      minScourGpm: round(minScourGpm, 4),
      dischargePipeIn,
      dischargeMaterial: material,
      dischargeMaterialLabel: SUMP_MATERIAL_LABELS[material],
      insideDiameterIn,
      hazenC,
      dischargeVelocityFps: round(dischargeVelocityFps, 4),
      velocityMinFps: isSewage ? SUMP_SEWAGE_MIN_SCOUR_FPS : null,
      velocityMaxFps: SUMP_MAX_VELOCITY_FPS,
      staticLiftFt: input.static_lift_ft,
      dischargeLengthFt: input.discharge_length_ft,
      frictionLossPer100Ft: round(frictionLossPer100Ft, 4),
      frictionLossFt: round(frictionLossFt, 4),
      minorLossKTotal,
      minorLossFt: round(minorLossFt, 4),
      tdhFt: round(tdhFt, 4),
    },
    power: {
      waterHp: round(waterHp, 4),
      hydraulicBhp: round(hydraulicBhp, 4),
      motorHp,
      pumpEfficiency,
      motorEfficiency,
      electricalKw: round(electricalKw, 4),
      nameplateKw: round(nameplateKw, 4),
    },
    basin: {
      pitDiameterIn,
      pitAreaSqft: round(pitAreaSqft, 4),
      inletInvertBelowRimFt: input.inlet_invert_below_rim_ft,
      alarmClearanceFt,
      drawdownDepthFt,
      bottomDeadDepthFt,
      pumpOnBelowRimFt: round(pumpOnBelowRimFt, 4),
      pumpOffBelowRimFt: round(pumpOffBelowRimFt, 4),
      totalPitDepthFt: round(totalPitDepthFt, 4),
      totalPitDepthIn: round(totalPitDepthIn, 2),
      workingVolumeGal: round(workingVolumeGal, 4),
      maxStartsPerHour,
      minWorkingVolumeSimplexGal: round(minWorkingVolumeSimplexGal, 4),
      minWorkingVolumeDuplexGal: round(minWorkingVolumeDuplexGal, 4),
      minWorkingVolumeGal: round(minWorkingVolumeGal, 4),
      minCycleTimeSimplexMin: round(minCycleTimeSimplexMin, 4),
      minCycleTimeDuplexMin: round(minCycleTimeDuplexMin, 4),
      worstCaseStartsSimplexPerHr: round(worstCaseStartsSimplexPerHr, 4),
      worstCaseStartsDuplexPerHr: round(worstCaseStartsDuplexPerHr, 4),
      worstCaseStartsPerHr: round(worstCaseStartsPerHr, 4),
      minRunTimeMin: round(minRunTimeMin, 4),
      avgInflowRunTimeMin: avgInflowRunTimeMin === null ? null : round(avgInflowRunTimeMin, 4),
      peakInflowRunTimeMin: peakInflowRunTimeMin === null ? null : round(peakInflowRunTimeMin, 4),
      detentionMin: round(detentionMin, 4),
    },
    checks,
    failures,
    warnings,
    assumptions,
    status,
  };

  return { values, steps, issues, detail };
}

export const SUMP_EJECTOR_PUMP_EXAMPLE: SumpEjectorPumpInput = {
  service_type: "sewage_ejector",
  drainage_fixture_units_dfu: 60,
  pump_arrangement: "duplex",
  discharge_pipe_in: 3,
  discharge_material: "sch40_pvc",
  static_lift_ft: 18,
  discharge_length_ft: 65,
  minor_loss_k_total: 5.0,
  pit_diameter_in: 48,
  inlet_invert_below_rim_ft: 3.0,
  drawdown_depth_ft: 1.5,
  bottom_dead_depth_ft: 1.0,
};

export const sumpEjectorPumpCalc = defineCalc({
  id: SUMP_EJECTOR_PUMP_CALC_ID,
  version: SUMP_EJECTOR_PUMP_CALC_VERSION,
  domain: "plumbing",
  title: "Commercial sump & sewage ejector pit sizing, duplex pump TDH & cycle time (IPC §712)",
  summary:
    "IPC 2021 §712, ASPE Vol. 2, Hydraulic Institute, and ASME A17.1 commercial sump and sewage ejector sizing: DFU/subsoil/elevator inflow demand, discharge scouring velocity, Hazen-Williams TDH and NEMA motor HP, basin working volume, simplex/duplex worst-case starts/hr, run time, detention storage, and §712 compliance checks.",
  codeFamily: null,
  needsModel: false,
  input: sumpEjectorPumpInputSchema,
  example: SUMP_EJECTOR_PUMP_EXAMPLE,
  references: SUMP_EJECTOR_PUMP_REFERENCES,
  run: (input): CalcOutput<SumpEjectorPumpDetail | null> => {
    try {
      return runSumpEjectorPump(input);
    } catch (error) {
      if (error instanceof SumpEjectorInputError) {
        return {
          values: [],
          steps: [],
          issues: [{ severity: "error", message: error.message, cite: [CITE_IPC_PUMP] }],
          detail: null,
        };
      }
      throw error;
    }
  },
});
