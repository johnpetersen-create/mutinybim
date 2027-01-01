// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { IPC_E103_CURVE_POINTS, type DemandCurvePoint } from "../../routing/pipe/demand-curves";
import { interpolateTable } from "../../routing/pipe/hydraulics";
import { BOOSTER_PUMP_SIZING_CALC_ID, BOOSTER_PUMP_SIZING_CALC_VERSION } from "./booster-pump-sizing-id";
import { BOOSTER_PUMP_SIZING_REFERENCES } from "./booster-pump-sizing-references";

/**
 * `plumbing.booster_pump_sizing`: Domestic water booster pump system sizing
 * per ASPE Plumbing Engineering Design Handbook (Vol. 2, Ch. 5) and
 * IPC Sections 604.3 & 604.8.
 *
 * Covers:
 * - Peak demand flow (explicit GPM or WSFU via Hunter's curve / IPC Table E103.3(3)).
 * - Suction pressure at pump datum including static elevation and suction friction loss.
 * - Required discharge pressure, boost pressure, and Total Dynamic Head (TDH).
 * - IPC 604.8 maximum static pressure at lowest fixture & PRV / pressure-zone guidance.
 * - Multi-pump lead/lag staging (simplex, duplex 50/50, duplex 100/100, triplex 50/50/50,
 *   triplex 33/33/33), firm capacity, WHP, BHP, NEMA standard motor HP, and electrical kW.
 * - Cavitation margin (NPSHa vs NPSHr + safety margin) adjusted for altitude and water temp.
 * - Hydropneumatic / expansion pressure tank active drawdown and total diaphragm volume
 *   via Boyle's Law acceptance factor for low-flow pump shutdown cycling.
 */

export { BOOSTER_PUMP_SIZING_CALC_ID, BOOSTER_PUMP_SIZING_CALC_VERSION } from "./booster-pump-sizing-id";

/** Water static head gradient at 60 F (psi per ft of elevation). */
export const BOOSTER_WATER_PSI_PER_FT = 0.4335;
/** Water head conversion factor at 60 F (ft of head per psi). */
export const BOOSTER_WATER_FT_PER_PSI = 2.307;
/** Standard sea-level atmospheric pressure (psia). */
export const BOOSTER_STD_ATM_PSI = 14.696;
/** Mechanical horsepower to kilowatts conversion (kW / hp). */
const HP_TO_KW = 0.7457;
/** Hydraulic power denominator (gpm * ft / 3960 = WHP at SG = 1.0). */
const WHP_DENOMINATOR = 3960;

/** Standard NEMA motor horsepower ratings for booster pump selection. */
export const NEMA_MOTOR_HP_SIZES = [
  1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200,
] as const;

export const BOOSTER_SYSTEM_TYPES = ["flush_valve", "flush_tank"] as const;
export type BoosterSystemType = (typeof BOOSTER_SYSTEM_TYPES)[number];

export const BOOSTER_ARRANGEMENTS = [
  "simplex",
  "duplex_50_50",
  "duplex_100_100",
  "triplex_50_50_50",
  "triplex_33_33_33",
] as const;
export type BoosterArrangement = (typeof BOOSTER_ARRANGEMENTS)[number];

export type BoosterSizingStatus = "PASS" | "REVIEW";

export const BOOSTER_INPUTS_NOTE =
  "Inputs taken as given: design flow (or total WSFU), street residual/static pressures, fixture elevations, meter/RPZ/piping losses, pump efficiencies, and tank cycling settings are engineer-supplied design criteria; confirm street pressures from a current municipal hydrant flow test before equipment procurement.";

export const BOOSTER_SCOPE_NOTE =
  "Steady-state domestic cold water booster sizing (ASPE Vol. 2 Ch. 5; IPC 604.3 & 604.8). Outside this calculation: pump curve operating-point intersection, VFD affinity-law part-load efficiency curves, water-hammer surge arrestor sizing, seismic restraint, suction break-tank sizing, and electrical branch-circuit / feeder overcurrent protection (use nec.motor_circuit).";

const CITE_ASPE_CH5: Citation = methodCite(
  "ASPE Vol. 2 Ch. 5",
  "Domestic Water Booster Pump Systems (TDH, lead/lag staging, BHP, NPSHa, hydropneumatic tank)",
);
const CITE_IPC_604_3: Citation = methodCite(
  "IPC 604.3",
  "Minimum residual pressure at highest/most-remote fixture (Table 604.3)",
);
const CITE_IPC_604_8: Citation = methodCite(
  "IPC 604.8",
  "Maximum static water pressure limit (80 psi) requiring pressure-reducing valve (PRV)",
);
const CITE_HUNTER_E103: Citation = methodCite(
  "IPC Table E103.3(3)",
  "Hunter's curve WSFU-to-GPM demand conversion (flushometer valve / flush tank)",
);
const CITE_GIVEN: Citation = methodCite("Given", "engineer-supplied design input");

/** High-WSFU extension of IPC Table E103.3(3) above 500 WSFU (converges at 1000 WSFU per NBS BMS 65). */
const HIGH_WSFU_VALVE_EXT: readonly DemandCurvePoint[] = [
  { x: 750, y: 177 },
  { x: 1000, y: 208 },
  { x: 1250, y: 239 },
  { x: 1500, y: 269 },
  { x: 1750, y: 297 },
  { x: 2000, y: 325 },
  { x: 2500, y: 380 },
  { x: 3000, y: 433 },
  { x: 4000, y: 525 },
  { x: 5000, y: 593 },
];

const HIGH_WSFU_TANK_EXT: readonly DemandCurvePoint[] = [
  { x: 750, y: 170 },
  { x: 1000, y: 208 },
  { x: 1250, y: 239 },
  { x: 1500, y: 269 },
  { x: 1750, y: 297 },
  { x: 2000, y: 325 },
  { x: 2500, y: 380 },
  { x: 3000, y: 433 },
  { x: 4000, y: 525 },
  { x: 5000, y: 593 },
];

const HUNTER_CURVES: Readonly<Record<BoosterSystemType, readonly DemandCurvePoint[]>> = {
  flush_valve: [...IPC_E103_CURVE_POINTS.ipc_e_valve, ...HIGH_WSFU_VALVE_EXT],
  flush_tank: [...IPC_E103_CURVE_POINTS.ipc_e_tank, ...HIGH_WSFU_TANK_EXT],
};

/** ASME saturated water vapor pressure table (degF -> psia) for cavitation NPSHa check. */
const WATER_VAPOR_PRESSURE_PSIA: readonly DemandCurvePoint[] = [
  { x: 32, y: 0.0886 },
  { x: 40, y: 0.1217 },
  { x: 50, y: 0.178 },
  { x: 60, y: 0.2563 },
  { x: 70, y: 0.3632 },
  { x: 80, y: 0.5073 },
  { x: 100, y: 0.9503 },
  { x: 120, y: 1.6945 },
  { x: 140, y: 2.892 },
  { x: 160, y: 4.745 },
  { x: 180, y: 7.515 },
  { x: 200, y: 11.529 },
  { x: 212, y: 14.696 },
];

/** Standard barometric atmospheric pressure (psia) at site elevation above sea level (ft). */
export function atmosphericPressurePsi(elevationFt: number): number {
  return BOOSTER_STD_ATM_PSI * (1 - 6.8755856e-6 * elevationFt) ** 5.2558797;
}

/** Saturated water vapor pressure (psia) at water temperature (degF), linearly interpolated from ASME steam tables. */
export function waterVaporPressurePsi(tempF: number): number {
  return interpolateTable(WATER_VAPOR_PRESSURE_PSIA, tempF) ?? 0.2563;
}

/** Convert WSFU to peak GPM using Hunter's curve (IPC Table E103.3(3)). */
export function hunterDemandGpm(wsfu: number, systemType: BoosterSystemType): { readonly gpm: number; readonly beyondRange: boolean } {
  const curve = HUNTER_CURVES[systemType];
  const last = curve[curve.length - 1];
  const maxWsfu = last?.x ?? 5000;
  const gpm = interpolateTable(curve, wsfu) ?? 0;
  return { gpm, beyondRange: wsfu > maxWsfu + 1e-9 };
}

interface ArrangementSpec {
  readonly label: string;
  readonly totalPumps: number;
  readonly dutyPumps: number;
  readonly standbyPumps: number;
  readonly flowFraction: number;
  readonly firmFraction: number;
}

const ARRANGEMENT_TABLE: Readonly<Record<BoosterArrangement, ArrangementSpec>> = {
  simplex: {
    label: "Simplex (1 x 100%, no standby)",
    totalPumps: 1,
    dutyPumps: 1,
    standbyPumps: 0,
    flowFraction: 1,
    firmFraction: 0,
  },
  duplex_50_50: {
    label: "Duplex 50/50 (2 x 50%, 50% firm capacity)",
    totalPumps: 2,
    dutyPumps: 2,
    standbyPumps: 0,
    flowFraction: 0.5,
    firmFraction: 0.5,
  },
  duplex_100_100: {
    label: "Duplex 100/100 (1 duty + 1 standby, 100% firm capacity)",
    totalPumps: 2,
    dutyPumps: 1,
    standbyPumps: 1,
    flowFraction: 1,
    firmFraction: 1,
  },
  triplex_50_50_50: {
    label: "Triplex 50/50/50 (2 duty + 1 standby, 100% firm capacity)",
    totalPumps: 3,
    dutyPumps: 2,
    standbyPumps: 1,
    flowFraction: 0.5,
    firmFraction: 1,
  },
  triplex_33_33_33: {
    label: "Triplex 33/33/33 (3 x 33.3%, 66.7% firm capacity)",
    totalPumps: 3,
    dutyPumps: 3,
    standbyPumps: 0,
    flowFraction: 1 / 3,
    firmFraction: 2 / 3,
  },
};

export const boosterPumpSizingInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    /** Peak domestic cold water demand flow, gpm. Provide either design_flow_gpm or total_wsfu + system_type. */
    design_flow_gpm: z.number().finite().positive().max(100_000).optional(),
    /** Total water supply fixture units (WSFU) for Hunter's curve sizing. Requires system_type. */
    total_wsfu: z.number().finite().positive().max(100_000).optional(),
    /** Fixture flush type for Hunter's curve demand (flush_valve or flush_tank). */
    system_type: z.enum(BOOSTER_SYSTEM_TYPES).optional(),
    /** Minimum street main residual pressure at street datum, psig. */
    min_suction_psi: z.number().finite().nonnegative().max(300),
    /** Maximum street main static pressure at street datum, psig (defaults to min_suction_psi). */
    max_suction_psi: z.number().finite().nonnegative().max(300).optional(),
    /** Elevation of booster pump suction relative to street main datum, ft (positive = above main). */
    pump_elevation_ft: z.number().finite().min(-500).max(2000).default(0),
    /** Suction piping, strainer, and valve friction loss between street main and pump suction flange, psi. */
    suction_friction_loss_psi: z.number().finite().nonnegative().max(100).default(0),
    /** Highest / most-remote fixture static elevation above pump discharge datum, ft. */
    highest_fixture_elevation_ft: z.number().finite().nonnegative().max(2000),
    /** Minimum required residual pressure at highest fixture, psi (IPC Table 604.3: 25 flush_valve, 15 flush_tank). */
    min_fixture_residual_psi: z.number().finite().positive().max(200).optional(),
    /** Water meter pressure loss at peak demand, psi. */
    meter_loss_psi: z.number().finite().nonnegative().max(100).default(0),
    /** Backflow preventer / RPZ pressure loss at peak demand, psi. */
    rpz_loss_psi: z.number().finite().nonnegative().max(100).default(0),
    /** Distribution piping & fittings friction loss along critical path, psi. */
    piping_friction_loss_psi: z.number().finite().nonnegative().max(200).default(0),
    /** Optional design safety margin, psi. */
    safety_margin_psi: z.number().finite().nonnegative().max(100).default(0),
    /** Lowest served fixture elevation relative to pump datum, ft (for IPC 604.8 max static pressure). */
    lowest_fixture_elevation_ft: z.number().finite().min(-500).max(2000).default(0),
    /** Maximum allowed static pressure at lowest fixture, psi (IPC 604.8 default 80 psi). */
    max_allowed_pressure_psi: z.number().finite().min(15).max(200).default(80),
    /** Multi-pump lead/lag staging arrangement. */
    arrangement: z.enum(BOOSTER_ARRANGEMENTS).default("duplex_50_50"),
    /** Hydraulic pump efficiency at design point (0.20..0.95). */
    pump_efficiency: z.number().finite().min(0.2).max(0.95).default(0.7),
    /** Electric motor efficiency (0.50..0.98). */
    motor_efficiency: z.number().finite().min(0.5).max(0.98).default(0.9),
    /** Sizing multiplier applied to BHP before selecting next NEMA motor HP (1.0..1.5). */
    service_factor_margin: z.number().finite().min(1.0).max(1.5).default(1.0),
    /** Project site elevation above sea level, ft (for atmospheric head in NPSHa and tank sizing). */
    site_elevation_ft: z.number().finite().min(-500).max(14_000).default(0),
    /** Domestic water temperature at pump suction, degF (for vapor pressure in NPSHa). */
    water_temp_f: z.number().finite().min(35).max(180).default(60),
    /** Pump Net Positive Suction Head Required (NPSHr) at design flow, ft. */
    npshr_ft: z.number().finite().min(0.5).max(100).default(10),
    /** Minimum NPSHa - NPSHr cavitation safety margin, ft (ASPE default 2.0 ft). */
    npsh_margin_ft: z.number().finite().min(0).max(30).default(2.0),
    /** Minimum pump cycle duration for low-flow shutdown hydropneumatic tank sizing, minutes. */
    min_cycle_minutes: z.number().finite().min(0.5).max(60).default(4),
    /** Optional low-flow shutdown rate (gpm) for VFD pump cycling (defaults to per-pump design flow). */
    low_flow_shutdown_gpm: z.number().finite().positive().max(100_000).optional(),
    /** Hydropneumatic tank cut-in pressure, psig (defaults to required discharge pressure). */
    cut_in_psi: z.number().finite().positive().max(400).optional(),
    /** Hydropneumatic tank cut-out (maximum) pressure, psig (defaults to cut_in_psi + 15). */
    cut_out_psi: z.number().finite().positive().max(450).optional(),
    /** Hydropneumatic diaphragm tank air precharge pressure, psig (defaults to cut_in_psi). */
    precharge_psi: z.number().finite().nonnegative().max(400).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    const hasFlow = i.design_flow_gpm !== undefined;
    const hasWsfu = i.total_wsfu !== undefined;
    if (!hasFlow && !hasWsfu) {
      ctx.addIssue({
        code: "custom",
        path: ["design_flow_gpm"],
        message: "Provide either design_flow_gpm or total_wsfu (with system_type).",
      });
    }
    if (hasFlow && hasWsfu) {
      ctx.addIssue({
        code: "custom",
        path: ["total_wsfu"],
        message: "Provide either design_flow_gpm or total_wsfu, not both.",
      });
    }
    if (hasWsfu && i.system_type === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["system_type"],
        message: "system_type ('flush_valve' or 'flush_tank') is required when sizing from total_wsfu.",
      });
    }
    if (i.max_suction_psi !== undefined && i.max_suction_psi < i.min_suction_psi) {
      ctx.addIssue({
        code: "custom",
        path: ["max_suction_psi"],
        message: "max_suction_psi must be greater than or equal to min_suction_psi.",
      });
    }
    if (i.cut_in_psi !== undefined && i.cut_out_psi !== undefined && i.cut_out_psi <= i.cut_in_psi) {
      ctx.addIssue({
        code: "custom",
        path: ["cut_out_psi"],
        message: "cut_out_psi must be greater than cut_in_psi.",
      });
    }
    if (i.precharge_psi !== undefined && i.cut_out_psi !== undefined && i.precharge_psi >= i.cut_out_psi) {
      ctx.addIssue({
        code: "custom",
        path: ["precharge_psi"],
        message: "precharge_psi must be less than cut_out_psi.",
      });
    }
    if (i.lowest_fixture_elevation_ft > i.highest_fixture_elevation_ft) {
      ctx.addIssue({
        code: "custom",
        path: ["lowest_fixture_elevation_ft"],
        message: "lowest_fixture_elevation_ft cannot exceed highest_fixture_elevation_ft.",
      });
    }
  });

export type BoosterPumpSizingInput = z.input<typeof boosterPumpSizingInputSchema>;
export type BoosterPumpSizingParsed = z.output<typeof boosterPumpSizingInputSchema>;

export interface BoosterPumpSizingDetail {
  readonly mark: string | null;
  readonly status: BoosterSizingStatus;
  readonly flowSource: "explicit_gpm" | "hunter_wsfu";
  readonly totalWsfu: number | null;
  readonly systemType: BoosterSystemType | null;
  readonly designFlowGpm: number;
  readonly minSuctionPsi: number;
  readonly maxSuctionPsi: number;
  readonly pumpElevationFt: number;
  readonly suctionFrictionLossPsi: number;
  readonly minSuctionAtPumpPsi: number;
  readonly highestFixtureElevationFt: number;
  readonly staticHeadPsi: number;
  readonly minFixtureResidualPsi: number;
  readonly meterLossPsi: number;
  readonly rpzLossPsi: number;
  readonly pipingFrictionLossPsi: number;
  readonly safetyMarginPsi: number;
  readonly requiredDischargePsi: number;
  readonly boostRequired: boolean;
  readonly boostPsi: number;
  readonly tdhFt: number;
  readonly lowestFixtureElevationFt: number;
  readonly maxAllowedPressurePsi: number;
  readonly maxStaticLowestPsi: number;
  readonly overpressurePsi: number;
  readonly prvRequired: boolean;
  readonly prvThresholdElevationFt: number | null;
  readonly pressureZoneRecommendation: string;
  readonly arrangement: BoosterArrangement;
  readonly arrangementLabel: string;
  readonly totalPumps: number;
  readonly dutyPumps: number;
  readonly standbyPumps: number;
  readonly pumpFlowGpm: number;
  readonly firmCapacityGpm: number;
  readonly pumpEfficiency: number;
  readonly motorEfficiency: number;
  readonly serviceFactorMargin: number;
  readonly whpPerPump: number;
  readonly bhpPerPump: number;
  readonly requiredMotorHp: number;
  readonly selectedMotorHp: number | null;
  readonly motorInputKwPerPump: number;
  readonly totalDutyKw: number;
  readonly siteElevationFt: number;
  readonly waterTempF: number;
  readonly atmosphericPressurePsi: number;
  readonly vaporPressurePsi: number;
  readonly npshaFt: number;
  readonly npshrFt: number;
  readonly npshMarginRequiredFt: number;
  readonly cavitationMarginFt: number;
  readonly cavitationOk: boolean;
  readonly minCycleMinutes: number;
  readonly tankCycleFlowGpm: number;
  readonly cutInPsi: number;
  readonly cutOutPsi: number;
  readonly prechargePsi: number;
  readonly tankAcceptanceFactor: number;
  readonly tankDrawdownGal: number;
  readonly tankTotalGal: number;
  readonly warnings: readonly string[];
}

export interface BoosterPumpSizingOutput {
  readonly values: CalcValue[];
  readonly steps: CalcStep[];
  readonly issues: CalcIssue[];
  readonly detail: BoosterPumpSizingDetail;
}

function selectNemaMotorHp(requiredHp: number): number | null {
  if (requiredHp <= 0) return 0;
  for (const hp of NEMA_MOTOR_HP_SIZES) {
    if (hp >= requiredHp - 1e-9) return hp;
  }
  return null;
}

/** Pure deterministic solver shared by the `CALC_POINT` calc, script-kit helper, and live sheet block. */
export function runBoosterPumpSizing(input: BoosterPumpSizingParsed): BoosterPumpSizingOutput {
  const issues: CalcIssue[] = [];
  const warnings: string[] = [];
  const addWarn = (message: string, cite: Citation[]) => {
    warnings.push(message);
    issues.push({ severity: "warning", message, cite });
  };

  // 1. Demand flow
  let designFlowGpm: number;
  let flowSource: "explicit_gpm" | "hunter_wsfu";
  const flowCite: Citation[] = [];
  if (input.design_flow_gpm !== undefined) {
    designFlowGpm = input.design_flow_gpm;
    flowSource = "explicit_gpm";
    flowCite.push(CITE_GIVEN);
  } else {
    const wsfu = input.total_wsfu ?? 0;
    const sysType = input.system_type ?? "flush_valve";
    const reading = hunterDemandGpm(wsfu, sysType);
    designFlowGpm = reading.gpm;
    flowSource = "hunter_wsfu";
    flowCite.push(CITE_HUNTER_E103);
    if (reading.beyondRange) {
      addWarn(
        `${wsfu} WSFU exceeds IPC Table E103.3(3) 5000 WSFU upper limit; flow held at ${round(designFlowGpm, 1)} gpm. Supply explicit design_flow_gpm for larger complexes.`,
        [CITE_HUNTER_E103],
      );
    }
  }

  // 2. Suction & Discharge Pressures / TDH
  const maxSuctionPsi = input.max_suction_psi ?? input.min_suction_psi;
  const minSuctionAtPumpPsi =
    input.min_suction_psi - input.pump_elevation_ft * BOOSTER_WATER_PSI_PER_FT - input.suction_friction_loss_psi;

  if (minSuctionAtPumpPsi < 0) {
    addWarn(
      `Minimum suction pressure at pump flange is negative (${round(minSuctionAtPumpPsi, 2)} psig); potable booster pumps must not draw vacuum on a street main. Provide a break tank or lower pump elevation.`,
      [CITE_ASPE_CH5],
    );
  } else if (minSuctionAtPumpPsi < 10) {
    addWarn(
      `Minimum suction pressure at pump flange (${round(minSuctionAtPumpPsi, 2)} psig) is below typical 10–20 psig municipal low-suction cutoff; verify utility requirements and low-suction shutdown switch.`,
      [CITE_ASPE_CH5],
    );
  }

  const minFixtureResidualPsi =
    input.min_fixture_residual_psi ?? (input.system_type === "flush_tank" ? 15 : 25);
  const staticHeadPsi = input.highest_fixture_elevation_ft * BOOSTER_WATER_PSI_PER_FT;
  const requiredDischargePsi =
    staticHeadPsi +
    minFixtureResidualPsi +
    input.meter_loss_psi +
    input.rpz_loss_psi +
    input.piping_friction_loss_psi +
    input.safety_margin_psi;

  const boostRequired = requiredDischargePsi > minSuctionAtPumpPsi;
  const boostPsi = Math.max(0, requiredDischargePsi - minSuctionAtPumpPsi);
  const tdhFt = boostPsi * BOOSTER_WATER_FT_PER_PSI;

  if (!boostRequired) {
    addWarn(
      `Street main minimum suction at pump (${round(minSuctionAtPumpPsi, 2)} psi) meets or exceeds required discharge pressure (${round(requiredDischargePsi, 2)} psi); a booster pump is not required under these conditions.`,
      [CITE_ASPE_CH5],
    );
  }

  // 3. IPC 604.8 Max Static Pressure & PRV Zone Check
  const maxDischargePsi = boostRequired
    ? requiredDischargePsi + (maxSuctionPsi - input.min_suction_psi)
    : maxSuctionPsi - input.pump_elevation_ft * BOOSTER_WATER_PSI_PER_FT;
  const maxStaticLowestPsi = maxDischargePsi - input.lowest_fixture_elevation_ft * BOOSTER_WATER_PSI_PER_FT;
  const overpressurePsi = Math.max(0, maxStaticLowestPsi - input.max_allowed_pressure_psi);
  const prvRequired = maxStaticLowestPsi > input.max_allowed_pressure_psi;
  const prvThresholdElevationFt = prvRequired
    ? Math.max(0, (maxDischargePsi - input.max_allowed_pressure_psi) / BOOSTER_WATER_PSI_PER_FT)
    : null;

  let pressureZoneRecommendation: string;
  if (!prvRequired) {
    pressureZoneRecommendation = `Single pressure zone: max static pressure (${round(maxStaticLowestPsi, 1)} psi) is within the ${input.max_allowed_pressure_psi} psi IPC 604.8 limit.`;
  } else if (maxStaticLowestPsi <= 150) {
    pressureZoneRecommendation = `PRV required (IPC 604.8): install branch/floor PRVs on fixtures below ${round(prvThresholdElevationFt ?? 0, 1)} ft above pump, or split into 2 pressure zones (low street-fed + high boosted).`;
  } else {
    pressureZoneRecommendation = `Multi-zone PRV station required (IPC 604.8 / ASPE Vol. 2 Ch. 5): max static (${round(maxStaticLowestPsi, 1)} psi) exceeds 150 psi; split building into dedicated high/low pressure zones or use two-stage PRVs below ${round(prvThresholdElevationFt ?? 0, 1)} ft.`;
  }

  if (prvRequired) {
    addWarn(
      `Maximum static pressure at lowest fixture (${round(maxStaticLowestPsi, 2)} psi) exceeds ${input.max_allowed_pressure_psi} psi limit by ${round(overpressurePsi, 2)} psi (IPC 604.8); PRV or multi-zone piping required.`,
      [CITE_IPC_604_8],
    );
  }

  // 4. Multi-pump Lead/Lag Staging & Motor Sizing
  const arr = ARRANGEMENT_TABLE[input.arrangement];
  const pumpFlowGpm = designFlowGpm * arr.flowFraction;
  const firmCapacityGpm = designFlowGpm * arr.firmFraction;
  const whpPerPump = boostRequired ? (pumpFlowGpm * tdhFt) / WHP_DENOMINATOR : 0;
  const bhpPerPump = boostRequired ? whpPerPump / input.pump_efficiency : 0;
  const requiredMotorHp = boostRequired ? bhpPerPump * input.service_factor_margin : 0;
  const selectedMotorHp = selectNemaMotorHp(requiredMotorHp);
  const motorInputKwPerPump = boostRequired ? (bhpPerPump * HP_TO_KW) / input.motor_efficiency : 0;
  const totalDutyKw = motorInputKwPerPump * arr.dutyPumps;

  if (input.arrangement === "simplex" && boostRequired) {
    addWarn("Simplex arrangement provides 0 gpm firm capacity when the pump is out of service; ASPE Vol. 2 Ch. 5 recommends duplex or triplex staging for domestic water service.", [CITE_ASPE_CH5]);
  }
  if (selectedMotorHp === null) {
    addWarn(
      `Required motor size (${round(requiredMotorHp, 2)} hp) exceeds standard 200 hp NEMA table; split into additional parallel pumps or pressure zones.`,
      [CITE_ASPE_CH5],
    );
  }

  // 5. Cavitation Check (NPSHa vs NPSHr)
  const atmPsi = atmosphericPressurePsi(input.site_elevation_ft);
  const vaporPsi = waterVaporPressurePsi(input.water_temp_f);
  const npshaFt = (atmPsi + minSuctionAtPumpPsi - vaporPsi) * BOOSTER_WATER_FT_PER_PSI;
  const cavitationMarginFt = npshaFt - input.npshr_ft;
  const cavitationOk = npshaFt >= input.npshr_ft + input.npsh_margin_ft;

  if (!cavitationOk) {
    addWarn(
      `Cavitation risk: NPSHa (${round(npshaFt, 2)} ft) is below NPSHr + ${input.npsh_margin_ft} ft margin (${round(input.npshr_ft + input.npsh_margin_ft, 2)} ft). Lower pump elevation, reduce suction losses, or select a lower-NPSHr pump.`,
      [CITE_ASPE_CH5],
    );
  }

  // 6. Hydropneumatic / Expansion Pressure Tank Sizing (Boyle's Law)
  const cutInPsi = input.cut_in_psi ?? Math.max(15, round(requiredDischargePsi, 1));
  const cutOutPsi = input.cut_out_psi ?? round(cutInPsi + 15, 1);
  const prechargePsi = input.precharge_psi ?? cutInPsi;

  if (cutOutPsi <= cutInPsi) {
    addWarn(
      `Tank cut-out pressure (${round(cutOutPsi, 1)} psi) is not above cut-in pressure (${round(cutInPsi, 1)} psi); tank acceptance factor cannot be computed cleanly.`,
      [CITE_ASPE_CH5],
    );
  }
  if (prechargePsi > cutInPsi) {
    addWarn(
      `Tank precharge (${round(prechargePsi, 1)} psi) exceeds cut-in pressure (${round(cutInPsi, 1)} psi); set diaphragm precharge at or 2 psi below cut-in pressure to avoid water-hammer and short cycling.`,
      [CITE_ASPE_CH5],
    );
  }

  const tankCycleFlowGpm = input.low_flow_shutdown_gpm ?? pumpFlowGpm;
  const tankDrawdownGal = boostRequired ? (tankCycleFlowGpm * input.min_cycle_minutes) / 4 : 0;
  const rawAcceptance =
    cutOutPsi > prechargePsi
      ? 1 - (prechargePsi + atmPsi) / (cutOutPsi + atmPsi)
      : 0;
  const tankAcceptanceFactor = Math.max(0, rawAcceptance);
  const tankTotalGal =
    boostRequired && tankAcceptanceFactor > 1e-6 ? tankDrawdownGal / tankAcceptanceFactor : 0;

  if (boostRequired && tankAcceptanceFactor <= 1e-6) {
    addWarn(
      `Hydropneumatic tank acceptance factor is zero (precharge ${round(prechargePsi, 1)} psi >= cut-out ${round(cutOutPsi, 1)} psi); adjust tank pressure band.`,
      [CITE_ASPE_CH5],
    );
  }

  const status: BoosterSizingStatus =
    cavitationOk && minSuctionAtPumpPsi >= 0 && selectedMotorHp !== null && (!boostRequired || tankAcceptanceFactor > 1e-6)
      ? "PASS"
      : "REVIEW";

  const values: CalcValue[] = [
    { key: "design_flow_gpm", label: "Peak domestic demand flow", value: round(designFlowGpm, 2), unit: "gpm", cite: flowCite },
    { key: "suction_at_pump_psi", label: "Min suction pressure at pump", value: round(minSuctionAtPumpPsi, 2), unit: "psi", cite: [CITE_ASPE_CH5] },
    { key: "static_head_psi", label: "Static elevation head", value: round(staticHeadPsi, 2), unit: "psi", cite: [CITE_ASPE_CH5] },
    { key: "discharge_psi", label: "Required discharge pressure", value: round(requiredDischargePsi, 2), unit: "psi", cite: [CITE_ASPE_CH5, CITE_IPC_604_3] },
    { key: "boost_required", label: "Booster pump required", value: boostRequired, unit: null, cite: [CITE_ASPE_CH5] },
    { key: "boost_psi", label: "Required boost pressure", value: round(boostPsi, 2), unit: "psi", cite: [CITE_ASPE_CH5] },
    { key: "tdh_ft", label: "Total dynamic head (TDH)", value: round(tdhFt, 2), unit: "ft", cite: [CITE_ASPE_CH5] },
    { key: "max_lowest_psi", label: "Max static pressure at lowest fixture", value: round(maxStaticLowestPsi, 2), unit: "psi", cite: [CITE_IPC_604_8] },
    { key: "overpressure_psi", label: "Overpressure above IPC 604.8 limit", value: round(overpressurePsi, 2), unit: "psi", cite: [CITE_IPC_604_8] },
    { key: "prv_required", label: "PRV / pressure zoning required", value: prvRequired, unit: null, cite: [CITE_IPC_604_8] },
    { key: "duty_pumps", label: "Duty pumps", value: arr.dutyPumps, unit: null, cite: [CITE_ASPE_CH5] },
    { key: "standby_pumps", label: "Standby pumps", value: arr.standbyPumps, unit: null, cite: [CITE_ASPE_CH5] },
    { key: "pump_flow_gpm", label: "Per-pump design flow", value: round(pumpFlowGpm, 2), unit: "gpm", cite: [CITE_ASPE_CH5] },
    { key: "firm_capacity_gpm", label: "Firm capacity (1 pump out)", value: round(firmCapacityGpm, 2), unit: "gpm", cite: [CITE_ASPE_CH5] },
    { key: "whp", label: "Water horsepower (per pump)", value: round(whpPerPump, 3), unit: "hp", cite: [CITE_ASPE_CH5] },
    { key: "bhp", label: "Brake horsepower (per pump)", value: round(bhpPerPump, 3), unit: "hp", cite: [CITE_ASPE_CH5] },
    { key: "motor_hp", label: "Selected NEMA motor (per pump)", value: selectedMotorHp, unit: "hp", cite: [CITE_ASPE_CH5] },
    { key: "motor_kw", label: "Electrical input power (per pump)", value: round(motorInputKwPerPump, 3), unit: "kW", cite: [CITE_ASPE_CH5] },
    { key: "total_duty_kw", label: "Peak duty electrical input", value: round(totalDutyKw, 3), unit: "kW", cite: [CITE_ASPE_CH5] },
    { key: "npsha_ft", label: "NPSH available (NPSHa)", value: round(npshaFt, 2), unit: "ft", cite: [CITE_ASPE_CH5] },
    { key: "cavitation_margin_ft", label: "NPSH margin (NPSHa - NPSHr)", value: round(cavitationMarginFt, 2), unit: "ft", cite: [CITE_ASPE_CH5] },
    { key: "cavitation_ok", label: "Cavitation margin satisfied", value: cavitationOk, unit: null, cite: [CITE_ASPE_CH5] },
    { key: "tank_acceptance", label: "Tank Boyle's Law acceptance factor", value: round(tankAcceptanceFactor, 4), unit: "1", cite: [CITE_ASPE_CH5] },
    { key: "tank_drawdown_gal", label: "Hydropneumatic active drawdown", value: round(tankDrawdownGal, 2), unit: "gal", cite: [CITE_ASPE_CH5] },
    { key: "tank_total_gal", label: "Hydropneumatic total tank volume", value: round(tankTotalGal, 1), unit: "gal", cite: [CITE_ASPE_CH5] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Demand flow",
      detail:
        flowSource === "explicit_gpm"
          ? `Explicit peak demand: ${round(designFlowGpm, 2)} gpm`
          : `${input.total_wsfu} WSFU (${input.system_type}) via IPC Table E103.3(3): ${round(designFlowGpm, 2)} gpm`,
      cite: flowCite,
    },
    {
      label: "Discharge pressure & TDH",
      detail: `Static ${round(staticHeadPsi, 2)} + residual ${minFixtureResidualPsi} + meter ${input.meter_loss_psi} + RPZ ${input.rpz_loss_psi} + friction ${input.piping_friction_loss_psi} + safety ${input.safety_margin_psi} = ${round(requiredDischargePsi, 2)} psi; suction at pump = ${round(minSuctionAtPumpPsi, 2)} psi -> boost ${round(boostPsi, 2)} psi (${round(tdhFt, 2)} ft TDH)`,
      cite: [CITE_ASPE_CH5, CITE_IPC_604_3],
    },
    {
      label: "IPC 604.8 max static pressure",
      detail: `Max static at lowest fixture (${input.lowest_fixture_elevation_ft} ft) = ${round(maxStaticLowestPsi, 2)} psi vs ${input.max_allowed_pressure_psi} psi limit -> ${prvRequired ? `PRV required (+${round(overpressurePsi, 2)} psi)` : "within limit"}`,
      cite: [CITE_IPC_604_8],
    },
    {
      label: "Pump staging & motor sizing",
      detail: `${arr.label}: ${round(pumpFlowGpm, 2)} gpm/pump, WHP ${round(whpPerPump, 3)} hp, BHP ${round(bhpPerPump, 3)} hp (eta_p ${input.pump_efficiency}) -> ${selectedMotorHp !== null ? `${selectedMotorHp} hp NEMA motor` : "exceeds 200 hp"}, ${round(motorInputKwPerPump, 2)} kW/pump (${round(totalDutyKw, 2)} kW peak)`,
      cite: [CITE_ASPE_CH5],
    },
    {
      label: "Cavitation (NPSHa vs NPSHr)",
      detail: `P_atm ${round(atmPsi, 3)} psia (${input.site_elevation_ft} ft), P_vap ${round(vaporPsi, 4)} psia (${input.water_temp_f} F), P_suc ${round(minSuctionAtPumpPsi, 2)} psig -> NPSHa = ${round(npshaFt, 2)} ft vs NPSHr ${input.npshr_ft} ft + ${input.npsh_margin_ft} ft margin (${cavitationOk ? "OK" : "FAIL"})`,
      cite: [CITE_ASPE_CH5],
    },
    {
      label: "Hydropneumatic pressure tank",
      detail: `Drawdown (${round(tankCycleFlowGpm, 1)} gpm x ${input.min_cycle_minutes} min / 4) = ${round(tankDrawdownGal, 2)} gal; A = 1 - (${round(prechargePsi, 1)} + ${round(atmPsi, 2)})/(${round(cutOutPsi, 1)} + ${round(atmPsi, 2)}) = ${round(tankAcceptanceFactor, 4)} -> total volume ${round(tankTotalGal, 1)} gal`,
      cite: [CITE_ASPE_CH5],
    },
  ];

  const detail: BoosterPumpSizingDetail = {
    mark: input.mark ?? null,
    status,
    flowSource,
    totalWsfu: input.total_wsfu ?? null,
    systemType: input.system_type ?? null,
    designFlowGpm: round(designFlowGpm, 4),
    minSuctionPsi: input.min_suction_psi,
    maxSuctionPsi,
    pumpElevationFt: input.pump_elevation_ft,
    suctionFrictionLossPsi: input.suction_friction_loss_psi,
    minSuctionAtPumpPsi: round(minSuctionAtPumpPsi, 4),
    highestFixtureElevationFt: input.highest_fixture_elevation_ft,
    staticHeadPsi: round(staticHeadPsi, 4),
    minFixtureResidualPsi,
    meterLossPsi: input.meter_loss_psi,
    rpzLossPsi: input.rpz_loss_psi,
    pipingFrictionLossPsi: input.piping_friction_loss_psi,
    safetyMarginPsi: input.safety_margin_psi,
    requiredDischargePsi: round(requiredDischargePsi, 4),
    boostRequired,
    boostPsi: round(boostPsi, 4),
    tdhFt: round(tdhFt, 4),
    lowestFixtureElevationFt: input.lowest_fixture_elevation_ft,
    maxAllowedPressurePsi: input.max_allowed_pressure_psi,
    maxStaticLowestPsi: round(maxStaticLowestPsi, 4),
    overpressurePsi: round(overpressurePsi, 4),
    prvRequired,
    prvThresholdElevationFt: prvThresholdElevationFt !== null ? round(prvThresholdElevationFt, 2) : null,
    pressureZoneRecommendation,
    arrangement: input.arrangement,
    arrangementLabel: arr.label,
    totalPumps: arr.totalPumps,
    dutyPumps: arr.dutyPumps,
    standbyPumps: arr.standbyPumps,
    pumpFlowGpm: round(pumpFlowGpm, 4),
    firmCapacityGpm: round(firmCapacityGpm, 4),
    pumpEfficiency: input.pump_efficiency,
    motorEfficiency: input.motor_efficiency,
    serviceFactorMargin: input.service_factor_margin,
    whpPerPump: round(whpPerPump, 4),
    bhpPerPump: round(bhpPerPump, 4),
    requiredMotorHp: round(requiredMotorHp, 4),
    selectedMotorHp,
    motorInputKwPerPump: round(motorInputKwPerPump, 4),
    totalDutyKw: round(totalDutyKw, 4),
    siteElevationFt: input.site_elevation_ft,
    waterTempF: input.water_temp_f,
    atmosphericPressurePsi: round(atmPsi, 4),
    vaporPressurePsi: round(vaporPsi, 4),
    npshaFt: round(npshaFt, 4),
    npshrFt: input.npshr_ft,
    npshMarginRequiredFt: input.npsh_margin_ft,
    cavitationMarginFt: round(cavitationMarginFt, 4),
    cavitationOk,
    minCycleMinutes: input.min_cycle_minutes,
    tankCycleFlowGpm: round(tankCycleFlowGpm, 4),
    cutInPsi: round(cutInPsi, 2),
    cutOutPsi: round(cutOutPsi, 2),
    prechargePsi: round(prechargePsi, 2),
    tankAcceptanceFactor: round(tankAcceptanceFactor, 6),
    tankDrawdownGal: round(tankDrawdownGal, 4),
    tankTotalGal: round(tankTotalGal, 4),
    warnings,
  };

  return { values, steps, issues, detail };
}

export const boosterPumpSizingCalc = defineCalc({
  id: BOOSTER_PUMP_SIZING_CALC_ID,
  version: BOOSTER_PUMP_SIZING_CALC_VERSION,
  domain: "plumbing",
  title: "Domestic water booster pump system sizing (ASPE / IPC)",
  summary:
    "Sizes a domestic cold water booster pump package per ASPE Vol. 2 Ch. 5 and IPC 604.3/604.8: required discharge pressure and TDH, IPC 604.8 PRV zoning limit, simplex/duplex/triplex lead-lag staging, firm capacity, WHP/BHP, NEMA motor HP, electrical kW, cavitation NPSHa vs NPSHr, and hydropneumatic pressure tank volume.",
  codeFamily: null,
  needsModel: false,
  input: boosterPumpSizingInputSchema,
  example: {
    mark: "BP-1",
    design_flow_gpm: 180,
    min_suction_psi: 45,
    max_suction_psi: 60,
    suction_friction_loss_psi: 2,
    highest_fixture_elevation_ft: 110,
    min_fixture_residual_psi: 25,
    meter_loss_psi: 6,
    rpz_loss_psi: 12,
    piping_friction_loss_psi: 15,
    safety_margin_psi: 5,
    arrangement: "triplex_50_50_50",
  },
  references: BOOSTER_PUMP_SIZING_REFERENCES,
  run: (input) => runBoosterPumpSizing(input),
});
