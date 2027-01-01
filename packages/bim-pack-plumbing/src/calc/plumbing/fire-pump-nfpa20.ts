// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round } from "@permitzip/bim-calc";
import type { CalcIssue, CalcStep, CalcValue, Citation } from "@permitzip/bim-calc";
import { FIRE_PUMP_NFPA20_CALC_ID, FIRE_PUMP_NFPA20_CALC_VERSION } from "./fire-pump-nfpa20-id";
import { FIRE_PUMP_NFPA20_REFERENCES } from "./fire-pump-nfpa20-references";

/**
 * NFPA 20-2022 Stationary Pumps for Fire Protection:
 * - Standard UL/FM pump rating selection (Table 4.28(a)) and operating-range verification (§4.10.2 / §6.2.1)
 * - Suction supply pressure via direct static/residual inputs or hydrant flow test (Hazen–Williams Q^1.85)
 * - Three-point quadratic performance curve P(Q) through 0% churn, 100% rated, and 150% overload (§6.2)
 * - Maximum system working pressure at churn vs component rating (§4.7.6 / §4.18)
 * - Electric motor (Ch. 9, 1.15 SF, FLA, LRA, NEC Art. 695 125% feeder) or diesel engine
 *   (Ch. 11, §11.2.2 altitude/ambient temperature derating & §11.4.2.2 fuel tank capacity)
 * - NFPA 20 Table 4.28(a) minimum pipe/fitting/valve sizes and §4.15.3.1 15 ft/s suction velocity check
 * - NFPA 20 §4.26 / Annex A.4.26 jockey (pressure maintenance) pump sizing and controller pressure setpoints
 */

// ------------------------------------------------------------------ citations

const CITE_NFPA20_RATING: Citation = methodCite("NFPA 20-2022", "§4.10.2 & Table 4.28(a)", "Standard rated fire pump capacities and operating range");
const CITE_NFPA20_CURVE: Citation = methodCite("NFPA 20-2022", "§6.2.1 & §6.2.2", "Pump curve: >= 65% rated pressure at 150% flow; <= 140% rated pressure at churn");
const CITE_NFPA20_CHURN: Citation = methodCite("NFPA 20-2022", "§4.7.6 & §4.18", "Maximum system working pressure at churn (suction static + churn) vs component pressure rating");
const CITE_NFPA20_SUCTION_P: Citation = methodCite("NFPA 20-2022", "§4.15.3.2", "Positive suction gauge pressure (>= 0 psi) at 150% rated flow");
const CITE_NFPA20_SUCTION_V: Citation = methodCite("NFPA 20-2022", "§4.15.3.1", "Suction pipe velocity <= 15 ft/s at 150% rated capacity");
const CITE_NFPA20_TABLE_4_28: Citation = methodCite("NFPA 20-2022", "Table 4.28(a)", "Summary of stationary fire pump minimum pipe, valve, meter, and test header sizes");
const CITE_NFPA20_ELECTRIC: Citation = methodCite("NFPA 20-2022", "§9.5.1.1 & NEC Art. 695", "Electric motor nameplate HP with service factor, FLA, LRA, and 125% feeder ampacity");
const CITE_NFPA20_DIESEL_DERATE: Citation = methodCite("NFPA 20-2022", "§11.2.2", "Diesel engine derating: 3% per 1,000 ft above 300 ft elevation and 1% per 10 °F above 77 °F");
const CITE_NFPA20_DIESEL_FUEL: Citation = methodCite("NFPA 20-2022", "§11.4.2.2", "Diesel fuel tank capacity: 1 gal/hp plus 5% expansion and 5% sump (1.10 gal/hp)");
const CITE_NFPA20_JOCKEY: Citation = methodCite("NFPA 20-2022", "§4.26 & Annex A.4.26", "Pressure maintenance (jockey) pump sizing and controller start/stop pressure setpoints");
const CITE_NFPA291_HYDRANT: Citation = methodCite("NFPA 291 / Hazen–Williams", "Q^1.85 supply curve", "P(Q) = P_static − (P_static − P_residual) × (Q / Q_test)^1.85");
const CITE_HYDRAULIC_BHP: Citation = methodCite("Hydraulic power", "WHP = Q × ΔP / 1714.3", "BHP = WHP / η_pump evaluated at 100% rated and 150% overload");
const CITE_GIVEN: Citation = methodCite("Given", "input value");

export const FIRE_PUMP_NFPA20_INPUTS_NOTE =
  "System demand flow/pressure, suction supply (direct static/residual or hydrant flow test), driver parameters, and component working-pressure rating are engineer-supplied inputs.";
export const FIRE_PUMP_NFPA20_SCOPE_NOTE =
  "Does not verify UL/FM pump cut-sheet certification, NPSHa vs NPSHr cavitation margin, suction intake vortexing, NEC Art. 695 voltage-drop/breaker coordination, controller transfer switch sizing, or seismic restraint.";

// ------------------------------------------------------------------ NFPA 20 tables & constants

/** Exact hydraulic conversion constant: 33,000 (ft·lbf/min/hp) / (144 × 231 / 1728 ft·lbf/min per gpm·psi) = 1714.2857... */
const HYDRAULIC_HP_DIVISOR = 33_000 / 19.25;
/** Continuity velocity factor: V (ft/s) = VELOCITY_FACTOR * Q (gpm) / d_in^2. */
const VELOCITY_FACTOR = (144 * 4) / (448.831 * Math.PI);
const WATTS_PER_HP = 745.7;
const SQRT3 = Math.sqrt(3);

export const NFPA20_RATED_FLOWS_GPM = [
  25, 50, 100, 150, 200, 250, 300, 400, 450, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000,
] as const;

export type Nfpa20RatedFlowGpm = (typeof NFPA20_RATED_FLOWS_GPM)[number];

export interface Nfpa20PipeTableRow {
  readonly ratedFlowGpm: Nfpa20RatedFlowGpm;
  readonly suctionIn: number;
  readonly dischargeIn: number;
  readonly reliefValveIn: number;
  readonly reliefDischargeIn: number;
  readonly meterDeviceIn: number;
  readonly hoseValveCount: number;
  readonly hoseValveSizeIn: number;
  readonly testHeaderSupplyIn: number;
}

/** NFPA 20-2022 Table 4.28(a) Summary of Stationary Fire Pump Data (nominal pipe sizes in inches). */
export const NFPA20_TABLE_4_28_A: readonly Nfpa20PipeTableRow[] = [
  { ratedFlowGpm: 25, suctionIn: 1, dischargeIn: 1, reliefValveIn: 0.75, reliefDischargeIn: 1, meterDeviceIn: 1.25, hoseValveCount: 1, hoseValveSizeIn: 1.5, testHeaderSupplyIn: 1 },
  { ratedFlowGpm: 50, suctionIn: 1.5, dischargeIn: 1.25, reliefValveIn: 1.25, reliefDischargeIn: 1.5, meterDeviceIn: 2, hoseValveCount: 1, hoseValveSizeIn: 1.5, testHeaderSupplyIn: 1.5 },
  { ratedFlowGpm: 100, suctionIn: 2, dischargeIn: 2, reliefValveIn: 1.5, reliefDischargeIn: 2, meterDeviceIn: 2.5, hoseValveCount: 1, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 2.5 },
  { ratedFlowGpm: 150, suctionIn: 2.5, dischargeIn: 2.5, reliefValveIn: 2, reliefDischargeIn: 2.5, meterDeviceIn: 3, hoseValveCount: 1, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 2.5 },
  { ratedFlowGpm: 200, suctionIn: 3, dischargeIn: 3, reliefValveIn: 2, reliefDischargeIn: 2.5, meterDeviceIn: 3, hoseValveCount: 1, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 2.5 },
  { ratedFlowGpm: 250, suctionIn: 3.5, dischargeIn: 3, reliefValveIn: 2, reliefDischargeIn: 2.5, meterDeviceIn: 3.5, hoseValveCount: 1, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 3 },
  { ratedFlowGpm: 300, suctionIn: 4, dischargeIn: 4, reliefValveIn: 2.5, reliefDischargeIn: 3.5, meterDeviceIn: 3.5, hoseValveCount: 1, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 3 },
  { ratedFlowGpm: 400, suctionIn: 4, dischargeIn: 4, reliefValveIn: 3, reliefDischargeIn: 5, meterDeviceIn: 4, hoseValveCount: 2, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 4 },
  { ratedFlowGpm: 450, suctionIn: 5, dischargeIn: 5, reliefValveIn: 3, reliefDischargeIn: 5, meterDeviceIn: 4, hoseValveCount: 2, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 4 },
  { ratedFlowGpm: 500, suctionIn: 5, dischargeIn: 5, reliefValveIn: 3, reliefDischargeIn: 5, meterDeviceIn: 5, hoseValveCount: 2, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 4 },
  { ratedFlowGpm: 750, suctionIn: 6, dischargeIn: 6, reliefValveIn: 4, reliefDischargeIn: 6, meterDeviceIn: 5, hoseValveCount: 3, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 6 },
  { ratedFlowGpm: 1000, suctionIn: 8, dischargeIn: 6, reliefValveIn: 4, reliefDischargeIn: 8, meterDeviceIn: 6, hoseValveCount: 4, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 6 },
  { ratedFlowGpm: 1250, suctionIn: 8, dischargeIn: 8, reliefValveIn: 6, reliefDischargeIn: 8, meterDeviceIn: 6, hoseValveCount: 6, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 8 },
  { ratedFlowGpm: 1500, suctionIn: 8, dischargeIn: 8, reliefValveIn: 6, reliefDischargeIn: 8, meterDeviceIn: 8, hoseValveCount: 6, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 8 },
  { ratedFlowGpm: 2000, suctionIn: 10, dischargeIn: 10, reliefValveIn: 6, reliefDischargeIn: 10, meterDeviceIn: 8, hoseValveCount: 6, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 8 },
  { ratedFlowGpm: 2500, suctionIn: 10, dischargeIn: 10, reliefValveIn: 6, reliefDischargeIn: 10, meterDeviceIn: 8, hoseValveCount: 8, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 10 },
  { ratedFlowGpm: 3000, suctionIn: 12, dischargeIn: 12, reliefValveIn: 8, reliefDischargeIn: 12, meterDeviceIn: 8, hoseValveCount: 12, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 10 },
  { ratedFlowGpm: 3500, suctionIn: 12, dischargeIn: 12, reliefValveIn: 8, reliefDischargeIn: 12, meterDeviceIn: 10, hoseValveCount: 12, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 12 },
  { ratedFlowGpm: 4000, suctionIn: 14, dischargeIn: 12, reliefValveIn: 8, reliefDischargeIn: 14, meterDeviceIn: 10, hoseValveCount: 16, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 12 },
  { ratedFlowGpm: 4500, suctionIn: 16, dischargeIn: 14, reliefValveIn: 8, reliefDischargeIn: 14, meterDeviceIn: 10, hoseValveCount: 16, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 12 },
  { ratedFlowGpm: 5000, suctionIn: 16, dischargeIn: 14, reliefValveIn: 8, reliefDischargeIn: 14, meterDeviceIn: 10, hoseValveCount: 20, hoseValveSizeIn: 2.5, testHeaderSupplyIn: 12 },
];

/** ASME B36.10M Schedule 40 steel pipe inside diameters (inches). */
export const SCH40_STEEL_PIPE_IDS: readonly { readonly nominalIn: number; readonly idIn: number }[] = [
  { nominalIn: 1, idIn: 1.049 },
  { nominalIn: 1.25, idIn: 1.38 },
  { nominalIn: 1.5, idIn: 1.61 },
  { nominalIn: 2, idIn: 2.067 },
  { nominalIn: 2.5, idIn: 2.469 },
  { nominalIn: 3, idIn: 3.068 },
  { nominalIn: 3.5, idIn: 3.548 },
  { nominalIn: 4, idIn: 4.026 },
  { nominalIn: 5, idIn: 5.047 },
  { nominalIn: 6, idIn: 6.065 },
  { nominalIn: 8, idIn: 7.981 },
  { nominalIn: 10, idIn: 10.02 },
  { nominalIn: 12, idIn: 11.938 },
  { nominalIn: 14, idIn: 13.124 },
  { nominalIn: 16, idIn: 15.0 },
  { nominalIn: 18, idIn: 16.876 },
  { nominalIn: 20, idIn: 18.812 },
  { nominalIn: 24, idIn: 22.624 },
];

export const STANDARD_NEMA_HP = [
  5, 7.5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1250, 1500,
] as const;

export const STANDARD_DIESEL_HP = [
  25, 30, 40, 50, 60, 75, 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500, 550, 600, 700, 800, 900, 1000, 1200, 1500, 2000,
] as const;

export const STANDARD_ELECTRIC_VOLTAGES = [208, 230, 460, 480, 575, 2300, 4160] as const;

// ------------------------------------------------------------------ input schema

const flowTestSchema = z
  .object({
    static_psi: z.number().min(0).max(300).describe("Hydrant or supply flow-test static pressure at 0 gpm (psi)."),
    residual_psi: z.number().min(0).max(300).describe("Hydrant or supply flow-test residual pressure at test_flow_gpm (psi)."),
    test_flow_gpm: z.number().positive().max(20_000).describe("Measured hydrant flow-test discharge rate (gpm)."),
  })
  .strict();

export const firePumpNfpa20InputSchema = z
  .object({
    mark: z.string().trim().min(1).max(60).optional().describe("Optional equipment tag or mark (e.g. FP-1)."),
    demand_flow_gpm: z.number().positive().max(7_500).describe("Total system fire demand flow (sprinkler + hose allowance, gpm)."),
    demand_pressure_psi: z.number().positive().max(600).describe("Required discharge pressure at the fire pump discharge flange at demand_flow_gpm (psi)."),
    suction_static_psi: z.number().min(0).max(300).optional().describe("Static suction pressure at pump centerline (psi). Omit when using flow_test."),
    suction_residual_psi: z.number().min(0).max(300).optional().describe("Residual suction pressure at demand_flow_gpm (psi). Omit when using flow_test."),
    flow_test: flowTestSchema.optional().describe("Optional hydrant flow test; interpolates suction pressure along the Hazen–Williams Q^1.85 curve."),
    rated_flow_gpm: z
      .number()
      .refine((v): v is Nfpa20RatedFlowGpm => (NFPA20_RATED_FLOWS_GPM as readonly number[]).includes(v), {
        message: `must be a standard NFPA 20 Table 4.28(a) rating (${NFPA20_RATED_FLOWS_GPM.join(", ")} gpm)`,
      })
      .optional()
      .describe("Optional explicit standard NFPA 20 rated capacity (gpm). Omit to auto-select."),
    rated_pressure_psi: z.number().positive().max(500).optional().describe("Optional explicit rated net boost pressure at 100% rated flow (psi). Omit to auto-size."),
    max_operating_pct: z.number().min(50).max(150).default(140).describe("Design target maximum operating flow as % of rated flow (default 140% per NFPA 20 Annex A.4.10.2; hard limit 150%)."),
    churn_factor: z.number().min(1.05).max(1.4).default(1.2).describe("Shutoff (0% flow) churn pressure ratio P_churn / P_rated when churn_pressure_psi is omitted (default 1.20; NFPA 20 §6.2.2 max 1.40)."),
    overload_factor: z.number().min(0.65).max(0.99).default(0.65).describe("Overload (150% flow) pressure ratio P_150 / P_rated when overload_pressure_psi is omitted (default 0.65; NFPA 20 §6.2.1 min 0.65)."),
    churn_pressure_psi: z.number().positive().max(700).optional().describe("Optional explicit shutoff (0% flow) churn boost pressure from pump submittal curve (psi)."),
    overload_pressure_psi: z.number().positive().max(500).optional().describe("Optional explicit 150% overload boost pressure from pump submittal curve (psi)."),
    component_rating_psi: z.number().min(100).max(600).default(175).describe("Maximum working pressure rating of system piping, valves, and fittings (default 175 psi standard; 300 psi high-pressure)."),
    min_suction_150_psi: z.number().min(0).max(60).default(0).describe("Minimum allowable suction gauge pressure at 150% rated flow (default 0 psi per NFPA 20 §4.15.3.2; set 20 psi if water purveyor requires)."),
    suction_pipe_in: z.number().positive().max(24).optional().describe("Optional explicit nominal suction pipe size (in, Sch 40 steel) to verify against Table 4.28(a) and 15 ft/s velocity limit."),
    driver_type: z.enum(["electric", "diesel"]).default("electric").describe("Fire pump driver type: electric motor (Ch. 9) or diesel engine (Ch. 11)."),
    driver_hp: z.number().positive().max(3_000).optional().describe("Optional explicit driver nameplate HP to check instead of auto-selecting."),
    pump_efficiency_rated: z.number().min(0.3).max(0.95).default(0.72).describe("Pump hydraulic efficiency at 100% rated flow (default 0.72)."),
    pump_efficiency_overload: z.number().min(0.25).max(0.92).default(0.65).describe("Pump hydraulic efficiency at 150% rated flow (default 0.65)."),
    // Electric motor options (NFPA 20 Ch. 9 / NEC Art. 695)
    service_factor: z.number().min(1.0).max(1.25).default(1.15).describe("Electric motor service factor (default 1.15 per NFPA 20 §9.5.1.1)."),
    voltage_v: z
      .number()
      .refine((v) => (STANDARD_ELECTRIC_VOLTAGES as readonly number[]).includes(v), {
        message: `must be a standard 3-phase motor voltage (${STANDARD_ELECTRIC_VOLTAGES.join(", ")} V)`,
      })
      .default(480)
      .describe("Electric motor 3-phase line-to-line voltage (default 480 V)."),
    motor_efficiency: z.number().min(0.7).max(0.98).default(0.93).describe("Electric motor nominal efficiency (default 0.93)."),
    power_factor: z.number().min(0.6).max(0.99).default(0.85).describe("Electric motor full-load power factor (default 0.85)."),
    lra_multiplier: z.number().min(4.0).max(8.5).default(6.0).describe("Locked-rotor current multiplier relative to FLA for NEC Art. 695 feeder/generator checks (default 6.0)."),
    // Diesel engine options (NFPA 20 Ch. 11)
    elevation_ft: z.number().min(0).max(14_000).default(300).describe("Site elevation above sea level for diesel derating (default 300 ft; 3% per 1,000 ft above 300 ft)."),
    ambient_temp_f: z.number().min(-40).max(150).default(77).describe("Pump room ambient temperature for diesel derating (default 77 °F; 1% per 10 °F above 77 °F)."),
    // Jockey / controller setpoint offset
    fire_pump_start_offset_psi: z.number().min(5).max(10).default(5).describe("Pressure offset between jockey start and fire pump start (5–10 psi per NFPA 20 Annex A.4.26; default 5 psi)."),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasDirect = data.suction_static_psi !== undefined || data.suction_residual_psi !== undefined;
    const hasFlowTest = data.flow_test !== undefined;
    if (hasDirect && hasFlowTest) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["flow_test"],
        message: "provide either flow_test OR suction_static_psi/suction_residual_psi, not both",
      });
    }
    if (!hasDirect && !hasFlowTest) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["suction_static_psi"],
        message: "provide suction_static_psi and suction_residual_psi, or a hydrant flow_test",
      });
    }
    if (hasDirect) {
      if (data.suction_static_psi === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["suction_static_psi"], message: "suction_static_psi is required when flow_test is omitted" });
      }
      if (data.suction_residual_psi === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["suction_residual_psi"], message: "suction_residual_psi is required when flow_test is omitted" });
      }
      if (data.suction_static_psi !== undefined && data.suction_residual_psi !== undefined && data.suction_residual_psi > data.suction_static_psi) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["suction_residual_psi"],
          message: `suction_residual_psi (${data.suction_residual_psi}) cannot exceed suction_static_psi (${data.suction_static_psi})`,
        });
      }
    }
    if (data.flow_test && data.flow_test.residual_psi > data.flow_test.static_psi) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["flow_test", "residual_psi"],
        message: `residual_psi (${data.flow_test.residual_psi}) cannot exceed static_psi (${data.flow_test.static_psi})`,
      });
    }
    if (data.churn_pressure_psi !== undefined && data.rated_pressure_psi === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rated_pressure_psi"],
        message: "rated_pressure_psi is required when explicit churn_pressure_psi is supplied",
      });
    }
    if (data.overload_pressure_psi !== undefined && data.rated_pressure_psi === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rated_pressure_psi"],
        message: "rated_pressure_psi is required when explicit overload_pressure_psi is supplied",
      });
    }
  });

export type FirePumpNfpa20Input = z.input<typeof firePumpNfpa20InputSchema>;
export type FirePumpNfpa20Parsed = z.output<typeof firePumpNfpa20InputSchema>;

// ------------------------------------------------------------------ result types

export type FirePumpStatus = "PASS" | "FAIL";
export type FirePumpDriverType = "electric" | "diesel";
export type FirePumpSuctionSource = "direct" | "flow_test";

export interface FirePumpCurveCoefficients {
  /** Normalized quadratic P(x) = a*x^2 + b*x + c where x = Q / Q_rated, capped at P_churn for shutoff monotonicity. */
  readonly a: number;
  readonly b: number;
  readonly c: number;
}

export interface FirePumpNfpa20Result {
  readonly mark: string | null;
  readonly status: FirePumpStatus;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  // Demand & suction
  readonly demandFlowGpm: number;
  readonly demandPressurePsi: number;
  readonly suctionSource: FirePumpSuctionSource;
  readonly suctionStaticPsi: number;
  readonly suctionResidualPsi: number;
  readonly suctionPressure150Psi: number;
  readonly minSuction150Psi: number;
  readonly suctionPositiveOk: boolean;
  readonly netBoostRequiredPsi: number;
  // Rating & 3-point curve
  readonly ratedFlowGpm: Nfpa20RatedFlowGpm;
  readonly ratedFlowAutoSelected: boolean;
  readonly operatingPct: number;
  readonly maxOperatingPct: number;
  readonly operatingPointOk: boolean;
  readonly operatingWithinTarget: boolean;
  readonly ratedPressurePsi: number;
  readonly ratedPressureAutoSelected: boolean;
  readonly churnPressurePsi: number;
  readonly churnRatio: number;
  readonly churnRatioOk: boolean;
  readonly overloadFlowGpm: number;
  readonly overloadPressurePsi: number;
  readonly overloadRatio: number;
  readonly overloadRatioOk: boolean;
  readonly curve: FirePumpCurveCoefficients;
  readonly pumpBoostAtDemandPsi: number;
  readonly dischargePressureAtDemandPsi: number;
  readonly demandPressureMarginPsi: number;
  readonly demandPressureOk: boolean;
  // Churn overpressure check
  readonly maxSystemPressurePsi: number;
  readonly componentRatingPsi: number;
  readonly churnOverpressureOk: boolean;
  readonly pressureReliefOrHighRatingRequired: boolean;
  // Hydraulic power & driver sizing
  readonly driverType: FirePumpDriverType;
  readonly pumpEfficiencyRated: number;
  readonly pumpEfficiencyOverload: number;
  readonly bhpAt100: number;
  readonly bhpAt150: number;
  readonly bhpPeak: number;
  readonly peakBhpPoint: "100%" | "150%";
  readonly requiredDriverHp: number;
  readonly selectedDriverHp: number;
  readonly driverHpAutoSelected: boolean;
  readonly driverCapacityOk: boolean;
  // Electric driver outputs (null when diesel)
  readonly serviceFactor: number | null;
  readonly voltageV: number | null;
  readonly motorEfficiency: number | null;
  readonly powerFactor: number | null;
  readonly lraMultiplier: number | null;
  readonly fullLoadAmps: number | null;
  readonly lockedRotorAmps: number | null;
  readonly minFeederAmpacityA: number | null;
  // Diesel driver outputs (null when electric)
  readonly elevationFt: number | null;
  readonly ambientTempF: number | null;
  readonly elevationDeratePct: number | null;
  readonly temperatureDeratePct: number | null;
  readonly totalDeratePct: number | null;
  readonly dieselDerateFactor: number | null;
  readonly fuelUsableGal: number | null;
  readonly fuelExpansionGal: number | null;
  readonly fuelSumpGal: number | null;
  readonly minFuelTankGal: number | null;
  // Table 4.28(a) piping & suction velocity
  readonly tableRow: Nfpa20PipeTableRow;
  readonly selectedSuctionPipeIn: number;
  readonly suctionPipeIdIn: number;
  readonly suctionVelocity150Fps: number;
  readonly suctionSizeOk: boolean;
  readonly suctionVelocityOk: boolean;
  // Jockey pump & controller setpoints
  readonly jockeyFlowGpm: number;
  readonly jockeyHeadPsi: number;
  readonly jockeyStopPsi: number;
  readonly jockeyStartPsi: number;
  readonly firePumpStartPsi: number;
  readonly firePumpStartOffsetPsi: number;
  readonly firePumpStartMarginPsi: number;
}

// ------------------------------------------------------------------ pure math helpers

function tableRowFor(ratedFlowGpm: Nfpa20RatedFlowGpm): Nfpa20PipeTableRow {
  const row = NFPA20_TABLE_4_28_A.find((r) => r.ratedFlowGpm === ratedFlowGpm);
  if (!row) throw new Error(`No NFPA 20 Table 4.28(a) row for ${ratedFlowGpm} gpm`);
  return row;
}

function sch40InsideDiameterIn(nominalIn: number): number {
  const exact = SCH40_STEEL_PIPE_IDS.find((r) => Math.abs(r.nominalIn - nominalIn) < 1e-6);
  if (exact) return exact.idIn;
  // Interpolate smoothly between nearest standard sizes if a non-standard nominal diameter was passed
  const sorted = SCH40_STEEL_PIPE_IDS;
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) return nominalIn;
  if (nominalIn <= first.nominalIn) return nominalIn * (first.idIn / first.nominalIn);
  if (nominalIn >= last.nominalIn) return nominalIn * (last.idIn / last.nominalIn);
  for (let i = 0; i < sorted.length - 1; i++) {
    const lo = sorted[i];
    const hi = sorted[i + 1];
    if (lo && hi && nominalIn >= lo.nominalIn && nominalIn <= hi.nominalIn) {
      const t = (nominalIn - lo.nominalIn) / (hi.nominalIn - lo.nominalIn);
      return lo.idIn + t * (hi.idIn - lo.idIn);
    }
  }
  return nominalIn;
}

function velocityFps(flowGpm: number, idIn: number): number {
  return (VELOCITY_FACTOR * flowGpm) / (idIn * idIn);
}

/** Exact 3-point Lagrange quadratic through (0, p0), (1, p1), (1.5, p15). */
function quadraticCurveCoeffs(p0: number, p1: number, p15: number): FirePumpCurveCoefficients {
  const c = p0;
  const a = (2 / 3) * p0 - 2 * p1 + (4 / 3) * p15;
  const b = (-5 / 3) * p0 + 3 * p1 - (4 / 3) * p15;
  return { a, b, c };
}

function evalPumpCurve(coeffs: FirePumpCurveCoefficients, x: number, pChurn: number): number {
  if (x <= 0) return pChurn;
  const raw = coeffs.a * x * x + coeffs.b * x + coeffs.c;
  // Enforce monotonic shutoff cap so low-flow points never exceed shutoff churn pressure
  return Math.min(pChurn, raw);
}

function supplyPressureAt(staticPsi: number, residualPsi: number, refFlowGpm: number, targetFlowGpm: number): number {
  if (targetFlowGpm <= 0 || staticPsi <= residualPsi) return staticPsi;
  const drop = staticPsi - residualPsi;
  return staticPsi - drop * Math.pow(targetFlowGpm / refFlowGpm, 1.85);
}

function selectStandardFlow(demandFlowGpm: number, maxOperatingPct: number): Nfpa20RatedFlowGpm | null {
  const factor = maxOperatingPct / 100;
  for (const q of NFPA20_RATED_FLOWS_GPM) {
    if (demandFlowGpm <= q * factor + 1e-9) return q;
  }
  // Fall back to 150% ceiling if demand fits 5000 gpm under 150% but exceeded maxOperatingPct
  if (demandFlowGpm <= 5000 * 1.5 + 1e-9) return 5000;
  return null;
}

function selectStandardHp(requiredHp: number, ladder: readonly number[]): number {
  for (const hp of ladder) {
    if (hp >= requiredHp - 1e-9) return hp;
  }
  // Above catalog ladder: round up to next 100 hp increment
  return Math.ceil(requiredHp / 100) * 100;
}

function selectSuctionPipeIn(minTableIn: number, overloadFlowGpm: number): { nominalIn: number; idIn: number; velocityFps: number } {
  for (const row of SCH40_STEEL_PIPE_IDS) {
    if (row.nominalIn < minTableIn - 1e-6) continue;
    const v = velocityFps(overloadFlowGpm, row.idIn);
    if (v <= 15.0 + 1e-9) return { nominalIn: row.nominalIn, idIn: row.idIn, velocityFps: v };
  }
  const last = SCH40_STEEL_PIPE_IDS[SCH40_STEEL_PIPE_IDS.length - 1] ?? { nominalIn: 24, idIn: 22.624 };
  return { nominalIn: last.nominalIn, idIn: last.idIn, velocityFps: velocityFps(overloadFlowGpm, last.idIn) };
}

// ------------------------------------------------------------------ core engine

export function runFirePumpNfpa20(rawInput: FirePumpNfpa20Input): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: FirePumpNfpa20Result;
} {
  const i = firePumpNfpa20InputSchema.parse(rawInput);

  // 1. Suction pressure & hydrant curve interpolation
  let suctionSource: FirePumpSuctionSource;
  let suctionStaticPsi: number;
  let suctionResidualPsi: number;
  let supplyRefFlowGpm: number;
  let supplyRefResidualPsi: number;

  const flowTest = i.flow_test;
  if (flowTest) {
    suctionSource = "flow_test";
    suctionStaticPsi = flowTest.static_psi;
    supplyRefFlowGpm = flowTest.test_flow_gpm;
    supplyRefResidualPsi = flowTest.residual_psi;
    suctionResidualPsi = supplyPressureAt(suctionStaticPsi, supplyRefResidualPsi, supplyRefFlowGpm, i.demand_flow_gpm);
  } else {
    suctionSource = "direct";
    suctionStaticPsi = i.suction_static_psi ?? 0;
    suctionResidualPsi = i.suction_residual_psi ?? 0;
    supplyRefFlowGpm = i.demand_flow_gpm;
    supplyRefResidualPsi = suctionResidualPsi;
  }

  const netBoostRequiredPsi = Math.max(0, i.demand_pressure_psi - suctionResidualPsi);

  // 2. Standard NFPA 20 rated flow selection
  const ratedFlowAutoSelected = i.rated_flow_gpm === undefined;
  const ratedFlowGpm: Nfpa20RatedFlowGpm = i.rated_flow_gpm ?? selectStandardFlow(i.demand_flow_gpm, i.max_operating_pct) ?? 5000;
  const operatingPct = (i.demand_flow_gpm / ratedFlowGpm) * 100;
  const operatingPointOk = operatingPct <= 150 + 1e-6;
  const operatingWithinTarget = operatingPct <= i.max_operating_pct + 1e-6;
  const overloadFlowGpm = 1.5 * ratedFlowGpm;
  const xDemand = i.demand_flow_gpm / ratedFlowGpm;

  // 3. Suction gauge pressure at 150% rated flow (NFPA 20 §4.15.3.2)
  const suctionPressure150Psi = supplyPressureAt(suctionStaticPsi, supplyRefResidualPsi, supplyRefFlowGpm, overloadFlowGpm);
  const suctionPositiveOk = suctionPressure150Psi >= i.min_suction_150_psi - 1e-6;

  // 4. Rated boost pressure & 3-point curve
  const ratedPressureAutoSelected = i.rated_pressure_psi === undefined;
  let ratedPressurePsi: number;
  if (i.rated_pressure_psi !== undefined) {
    ratedPressurePsi = i.rated_pressure_psi;
  } else {
    // Normalized curve factor f(x) at demand flow using churn_factor & overload_factor
    const normCoeffs = quadraticCurveCoeffs(i.churn_factor, 1.0, i.overload_factor);
    const factorAtDemand = Math.max(0.1, evalPumpCurve(normCoeffs, Math.min(xDemand, 1.5), i.churn_factor));
    const exactRated = netBoostRequiredPsi / factorAtDemand;
    ratedPressurePsi = netBoostRequiredPsi <= 0 ? 40 : Math.ceil((exactRated - 1e-9) / 5) * 5;
  }

  const churnPressurePsi = i.churn_pressure_psi ?? i.churn_factor * ratedPressurePsi;
  const overloadPressurePsi = i.overload_pressure_psi ?? i.overload_factor * ratedPressurePsi;
  const churnRatio = churnPressurePsi / ratedPressurePsi;
  const overloadRatio = overloadPressurePsi / ratedPressurePsi;
  const churnRatioOk = churnRatio <= 1.4 + 1e-6;
  const overloadRatioOk = overloadRatio >= 0.65 - 1e-6;

  const curve = quadraticCurveCoeffs(churnPressurePsi, ratedPressurePsi, overloadPressurePsi);
  const pumpBoostAtDemandPsi = evalPumpCurve(curve, xDemand, churnPressurePsi);
  const dischargePressureAtDemandPsi = suctionResidualPsi + pumpBoostAtDemandPsi;
  const demandPressureMarginPsi = dischargePressureAtDemandPsi - i.demand_pressure_psi;
  const demandPressureOk = dischargePressureAtDemandPsi >= i.demand_pressure_psi - 1e-4;

  // 5. Maximum system working pressure at churn (NFPA 20 §4.7.6)
  const maxSystemPressurePsi = suctionStaticPsi + churnPressurePsi;
  const churnOverpressureOk = maxSystemPressurePsi <= i.component_rating_psi + 1e-6;
  const pressureReliefOrHighRatingRequired = !churnOverpressureOk;

  // 6. Hydraulic BHP & driver sizing (Electric Ch. 9 vs Diesel Ch. 11)
  const bhpAt100 = (ratedFlowGpm * ratedPressurePsi) / (HYDRAULIC_HP_DIVISOR * i.pump_efficiency_rated);
  const bhpAt150 = (overloadFlowGpm * overloadPressurePsi) / (HYDRAULIC_HP_DIVISOR * i.pump_efficiency_overload);
  const bhpPeak = Math.max(bhpAt100, bhpAt150);
  const peakBhpPoint: "100%" | "150%" = bhpAt150 >= bhpAt100 ? "150%" : "100%";

  let requiredDriverHp: number;
  let selectedDriverHp: number;
  const driverHpAutoSelected = i.driver_hp === undefined;

  let serviceFactor: number | null = null;
  let voltageV: number | null = null;
  let motorEfficiency: number | null = null;
  let powerFactor: number | null = null;
  let lraMultiplier: number | null = null;
  let fullLoadAmps: number | null = null;
  let lockedRotorAmps: number | null = null;
  let minFeederAmpacityA: number | null = null;

  let elevationFt: number | null = null;
  let ambientTempF: number | null = null;
  let elevationDeratePct: number | null = null;
  let temperatureDeratePct: number | null = null;
  let totalDeratePct: number | null = null;
  let dieselDerateFactor: number | null = null;
  let fuelUsableGal: number | null = null;
  let fuelExpansionGal: number | null = null;
  let fuelSumpGal: number | null = null;
  let minFuelTankGal: number | null = null;

  if (i.driver_type === "electric") {
    serviceFactor = i.service_factor;
    voltageV = i.voltage_v;
    motorEfficiency = i.motor_efficiency;
    powerFactor = i.power_factor;
    lraMultiplier = i.lra_multiplier;
    requiredDriverHp = bhpPeak / serviceFactor;
    selectedDriverHp = i.driver_hp ?? selectStandardHp(requiredDriverHp, STANDARD_NEMA_HP);
    fullLoadAmps = (selectedDriverHp * WATTS_PER_HP) / (SQRT3 * voltageV * motorEfficiency * powerFactor);
    lockedRotorAmps = fullLoadAmps * lraMultiplier;
    minFeederAmpacityA = 1.25 * fullLoadAmps;
  } else {
    elevationFt = i.elevation_ft;
    ambientTempF = i.ambient_temp_f;
    elevationDeratePct = Math.max(0, (elevationFt - 300) / 1000) * 3;
    temperatureDeratePct = Math.max(0, (ambientTempF - 77) / 10) * 1;
    totalDeratePct = elevationDeratePct + temperatureDeratePct;
    dieselDerateFactor = Math.max(0.1, 1 - totalDeratePct / 100);
    requiredDriverHp = bhpPeak / dieselDerateFactor;
    selectedDriverHp = i.driver_hp ?? selectStandardHp(requiredDriverHp, STANDARD_DIESEL_HP);
    fuelUsableGal = selectedDriverHp;
    fuelExpansionGal = 0.05 * selectedDriverHp;
    fuelSumpGal = 0.05 * selectedDriverHp;
    minFuelTankGal = 1.1 * selectedDriverHp;
  }
  const driverCapacityOk = selectedDriverHp >= requiredDriverHp - 1e-6;

  // 7. NFPA 20 Table 4.28(a) piping & §4.15.3.1 suction velocity at 150% rated flow
  const tableRow = tableRowFor(ratedFlowGpm);
  let selectedSuctionPipeIn: number;
  let suctionPipeIdIn: number;
  let suctionVelocity150Fps: number;
  if (i.suction_pipe_in !== undefined) {
    selectedSuctionPipeIn = i.suction_pipe_in;
    suctionPipeIdIn = sch40InsideDiameterIn(selectedSuctionPipeIn);
    suctionVelocity150Fps = velocityFps(overloadFlowGpm, suctionPipeIdIn);
  } else {
    const picked = selectSuctionPipeIn(tableRow.suctionIn, overloadFlowGpm);
    selectedSuctionPipeIn = picked.nominalIn;
    suctionPipeIdIn = picked.idIn;
    suctionVelocity150Fps = picked.velocityFps;
  }
  const suctionSizeOk = selectedSuctionPipeIn >= tableRow.suctionIn - 1e-6;
  const suctionVelocityOk = suctionVelocity150Fps <= 15.0 + 1e-6;

  // 8. Jockey (pressure maintenance) pump & controller setpoints (NFPA 20 §4.26 & Annex A.4.26)
  const jockeyFlowGpm = Math.max(10, 0.01 * ratedFlowGpm);
  const jockeyHeadPsi = churnPressurePsi;
  const jockeyStopPsi = maxSystemPressurePsi;
  const jockeyStartPsi = jockeyStopPsi - 10;
  const firePumpStartPsi = jockeyStartPsi - i.fire_pump_start_offset_psi;
  const firePumpStartMarginPsi = firePumpStartPsi - i.demand_pressure_psi;

  // 9. Collect checks, issues, warnings
  const failedChecks: string[] = [];
  const warnings: string[] = [];
  const issues: CalcIssue[] = [];

  if (!operatingPointOk) {
    failedChecks.push("operating_point");
    issues.push({
      severity: "error",
      message: `Demand flow ${round(i.demand_flow_gpm, 1)} gpm is ${round(operatingPct, 1)}% of rated ${ratedFlowGpm} gpm, exceeding the 150% NFPA 20 §6.2.1 limit.`,
      cite: [CITE_NFPA20_CURVE],
    });
  } else if (!operatingWithinTarget) {
    const msg = `Demand flow ${round(i.demand_flow_gpm, 1)} gpm is ${round(operatingPct, 1)}% of rated ${ratedFlowGpm} gpm, above the ${i.max_operating_pct}% design target (<= 150% hard limit).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_NFPA20_RATING] });
  }

  if (!churnRatioOk) {
    failedChecks.push("curve_churn_limit");
    issues.push({
      severity: "error",
      message: `Churn pressure ${round(churnPressurePsi, 1)} psi is ${round(churnRatio * 100, 1)}% of rated ${round(ratedPressurePsi, 1)} psi, exceeding the 140% NFPA 20 §6.2.2 maximum.`,
      cite: [CITE_NFPA20_CURVE],
    });
  }

  if (!overloadRatioOk) {
    failedChecks.push("curve_overload_limit");
    issues.push({
      severity: "error",
      message: `150% overload pressure ${round(overloadPressurePsi, 1)} psi is ${round(overloadRatio * 100, 1)}% of rated ${round(ratedPressurePsi, 1)} psi, below the 65% NFPA 20 §6.2.1 minimum.`,
      cite: [CITE_NFPA20_CURVE],
    });
  }

  if (!demandPressureOk) {
    failedChecks.push("demand_pressure_met");
    issues.push({
      severity: "error",
      message: `Pump discharge at demand (${round(dischargePressureAtDemandPsi, 1)} psi = ${round(suctionResidualPsi, 1)} suction + ${round(pumpBoostAtDemandPsi, 1)} boost) is below required ${round(i.demand_pressure_psi, 1)} psi.`,
      cite: [CITE_NFPA20_CURVE],
    });
  }

  if (pressureReliefOrHighRatingRequired) {
    failedChecks.push("churn_working_pressure");
    issues.push({
      severity: "error",
      message: `Maximum system working pressure at churn (${round(maxSystemPressurePsi, 1)} psi = ${round(suctionStaticPsi, 1)} static + ${round(churnPressurePsi, 1)} churn) exceeds the ${round(i.component_rating_psi, 0)} psi component rating. Upgrade system components (e.g. 300 psi) or provide a listed pressure relief valve / pressure-limiting control per NFPA 20 §4.7.6 & §4.18.`,
      cite: [CITE_NFPA20_CHURN],
    });
  }

  if (!suctionPositiveOk) {
    failedChecks.push("suction_positive_pressure");
    issues.push({
      severity: "error",
      message: `Suction gauge pressure at 150% rated flow (${round(overloadFlowGpm, 0)} gpm) drops to ${round(suctionPressure150Psi, 2)} psi, below the ${round(i.min_suction_150_psi, 1)} psi minimum (NFPA 20 §4.15.3.2).`,
      cite: [CITE_NFPA20_SUCTION_P],
    });
  }

  if (!suctionSizeOk) {
    failedChecks.push("suction_pipe_size");
    issues.push({
      severity: "error",
      message: `Suction pipe ${selectedSuctionPipeIn} in is smaller than NFPA 20 Table 4.28(a) minimum ${tableRow.suctionIn} in for a ${ratedFlowGpm} gpm pump.`,
      cite: [CITE_NFPA20_TABLE_4_28],
    });
  }

  if (!suctionVelocityOk) {
    failedChecks.push("suction_velocity");
    const rec = selectSuctionPipeIn(tableRow.suctionIn, overloadFlowGpm);
    issues.push({
      severity: "error",
      message: `Suction pipe velocity at 150% rated flow (${round(overloadFlowGpm, 0)} gpm) in ${selectedSuctionPipeIn} in Sch 40 pipe is ${round(suctionVelocity150Fps, 2)} ft/s, exceeding the 15.0 ft/s NFPA 20 §4.15.3.1 limit (upsize to ${rec.nominalIn} in for ${round(rec.velocityFps, 2)} ft/s).`,
      cite: [CITE_NFPA20_SUCTION_V],
    });
  } else if (selectedSuctionPipeIn > tableRow.suctionIn && i.suction_pipe_in === undefined) {
    const msg = `Auto-selected ${selectedSuctionPipeIn} in suction pipe (above Table 4.28(a) ${tableRow.suctionIn} in floor) to satisfy the <= 15.0 ft/s NFPA 20 §4.15.3.1 velocity limit at 150% rated flow.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_NFPA20_SUCTION_V, CITE_NFPA20_TABLE_4_28] });
  }

  if (!driverCapacityOk) {
    failedChecks.push("driver_capacity");
    issues.push({
      severity: "error",
      message: `Specified ${selectedDriverHp} hp ${i.driver_type} driver is below required ${round(requiredDriverHp, 2)} hp for peak hydraulic load ${round(bhpPeak, 2)} bhp at ${peakBhpPoint} flow.`,
      cite: [i.driver_type === "electric" ? CITE_NFPA20_ELECTRIC : CITE_NFPA20_DIESEL_DERATE],
    });
  }

  if (netBoostRequiredPsi === 0) {
    const msg = `Residual suction pressure (${round(suctionResidualPsi, 1)} psi) already meets or exceeds demand pressure (${round(i.demand_pressure_psi, 1)} psi); verify whether a fire pump is required.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_NFPA20_RATING] });
  }

  if (firePumpStartMarginPsi < 0) {
    const msg = `Controller fire-pump start setpoint (${round(firePumpStartPsi, 1)} psi) is ${round(Math.abs(firePumpStartMarginPsi), 1)} psi below system demand pressure (${round(i.demand_pressure_psi, 1)} psi); verify static-to-residual pressure margin and controller start delay.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_NFPA20_JOCKEY] });
  }

  const status: FirePumpStatus = failedChecks.length === 0 ? "PASS" : "FAIL";

  const detail: FirePumpNfpa20Result = {
    mark: i.mark ?? null,
    status,
    failedChecks,
    warnings,
    demandFlowGpm: i.demand_flow_gpm,
    demandPressurePsi: i.demand_pressure_psi,
    suctionSource,
    suctionStaticPsi,
    suctionResidualPsi,
    suctionPressure150Psi,
    minSuction150Psi: i.min_suction_150_psi,
    suctionPositiveOk,
    netBoostRequiredPsi,
    ratedFlowGpm,
    ratedFlowAutoSelected,
    operatingPct,
    maxOperatingPct: i.max_operating_pct,
    operatingPointOk,
    operatingWithinTarget,
    ratedPressurePsi,
    ratedPressureAutoSelected,
    churnPressurePsi,
    churnRatio,
    churnRatioOk,
    overloadFlowGpm,
    overloadPressurePsi,
    overloadRatio,
    overloadRatioOk,
    curve,
    pumpBoostAtDemandPsi,
    dischargePressureAtDemandPsi,
    demandPressureMarginPsi,
    demandPressureOk,
    maxSystemPressurePsi,
    componentRatingPsi: i.component_rating_psi,
    churnOverpressureOk,
    pressureReliefOrHighRatingRequired,
    driverType: i.driver_type,
    pumpEfficiencyRated: i.pump_efficiency_rated,
    pumpEfficiencyOverload: i.pump_efficiency_overload,
    bhpAt100,
    bhpAt150,
    bhpPeak,
    peakBhpPoint,
    requiredDriverHp,
    selectedDriverHp,
    driverHpAutoSelected,
    driverCapacityOk,
    serviceFactor,
    voltageV,
    motorEfficiency,
    powerFactor,
    lraMultiplier,
    fullLoadAmps,
    lockedRotorAmps,
    minFeederAmpacityA,
    elevationFt,
    ambientTempF,
    elevationDeratePct,
    temperatureDeratePct,
    totalDeratePct,
    dieselDerateFactor,
    fuelUsableGal,
    fuelExpansionGal,
    fuelSumpGal,
    minFuelTankGal,
    tableRow,
    selectedSuctionPipeIn,
    suctionPipeIdIn,
    suctionVelocity150Fps,
    suctionSizeOk,
    suctionVelocityOk,
    jockeyFlowGpm,
    jockeyHeadPsi,
    jockeyStopPsi,
    jockeyStartPsi,
    firePumpStartPsi,
    firePumpStartOffsetPsi: i.fire_pump_start_offset_psi,
    firePumpStartMarginPsi,
  };

  // 10. Structured values (concise keys, valid bim-calc/bim-units codes, every value cited)
  const values: CalcValue[] = [
    { key: "status", label: "Overall NFPA 20 compliance", value: status, unit: null, cite: [CITE_NFPA20_RATING, CITE_NFPA20_CURVE, CITE_NFPA20_CHURN] },
    { key: "rated_flow_gpm", label: "Rated fire pump flow", value: ratedFlowGpm, unit: "gpm", cite: [CITE_NFPA20_RATING] },
    { key: "rated_pressure_psi", label: "Rated net boost pressure", value: round(ratedPressurePsi, 2), unit: "psi", cite: [CITE_NFPA20_CURVE] },
    { key: "operating_pct", label: "Operating flow (% of rated)", value: round(operatingPct, 1), unit: "pct", cite: [CITE_NFPA20_RATING] },
    { key: "suction_static_psi", label: "Suction static pressure", value: round(suctionStaticPsi, 2), unit: "psi", cite: [suctionSource === "flow_test" ? CITE_NFPA291_HYDRANT : CITE_GIVEN] },
    { key: "suction_residual_psi", label: "Suction residual pressure at demand", value: round(suctionResidualPsi, 2), unit: "psi", cite: [suctionSource === "flow_test" ? CITE_NFPA291_HYDRANT : CITE_GIVEN] },
    { key: "suction_pressure_150_psi", label: "Suction gauge pressure at 150% flow", value: round(suctionPressure150Psi, 2), unit: "psi", cite: [CITE_NFPA20_SUCTION_P, CITE_NFPA291_HYDRANT] },
    { key: "net_boost_psi", label: "Required net boost at demand", value: round(netBoostRequiredPsi, 2), unit: "psi", cite: [CITE_NFPA20_RATING] },
    { key: "churn_pressure_psi", label: "Churn (shutoff) boost pressure", value: round(churnPressurePsi, 2), unit: "psi", cite: [CITE_NFPA20_CURVE] },
    { key: "overload_pressure_psi", label: "150% overload boost pressure", value: round(overloadPressurePsi, 2), unit: "psi", cite: [CITE_NFPA20_CURVE] },
    { key: "discharge_pressure_psi", label: "Pump discharge pressure at demand", value: round(dischargePressureAtDemandPsi, 2), unit: "psi", cite: [CITE_NFPA20_CURVE] },
    { key: "max_system_pressure_psi", label: "Max system working pressure at churn", value: round(maxSystemPressurePsi, 2), unit: "psi", cite: [CITE_NFPA20_CHURN] },
    { key: "pressure_relief_or_high_rating_required", label: "Relief valve or high-pressure rating required", value: pressureReliefOrHighRatingRequired, unit: null, cite: [CITE_NFPA20_CHURN] },
    { key: "bhp_100", label: "Brake horsepower at 100% flow", value: round(bhpAt100, 2), unit: "hp", cite: [CITE_HYDRAULIC_BHP] },
    { key: "bhp_150", label: "Brake horsepower at 150% overload", value: round(bhpAt150, 2), unit: "hp", cite: [CITE_HYDRAULIC_BHP] },
    { key: "bhp_peak", label: "Governing peak brake horsepower", value: round(bhpPeak, 2), unit: "hp", cite: [CITE_HYDRAULIC_BHP] },
    { key: "required_driver_hp", label: "Required driver nameplate HP", value: round(requiredDriverHp, 2), unit: "hp", cite: [i.driver_type === "electric" ? CITE_NFPA20_ELECTRIC : CITE_NFPA20_DIESEL_DERATE] },
    { key: "driver_hp", label: "Selected driver HP", value: selectedDriverHp, unit: "hp", cite: [i.driver_type === "electric" ? CITE_NFPA20_ELECTRIC : CITE_NFPA20_DIESEL_DERATE] },
    ...(i.driver_type === "electric"
      ? [
          { key: "motor_fla_a", label: "Motor full-load current (FLA)", value: round(fullLoadAmps ?? 0, 2), unit: "A" as const, cite: [CITE_NFPA20_ELECTRIC] },
          { key: "motor_lra_a", label: "Motor locked-rotor current (LRA)", value: round(lockedRotorAmps ?? 0, 2), unit: "A" as const, cite: [CITE_NFPA20_ELECTRIC] },
          { key: "feeder_min_a", label: "Minimum feeder ampacity (125% FLA)", value: round(minFeederAmpacityA ?? 0, 2), unit: "A" as const, cite: [CITE_NFPA20_ELECTRIC] },
        ]
      : [
          { key: "diesel_derate_pct", label: "Total diesel site derating", value: round(totalDeratePct ?? 0, 2), unit: "pct" as const, cite: [CITE_NFPA20_DIESEL_DERATE] },
          { key: "fuel_tank_min_gal", label: "Minimum diesel fuel tank capacity", value: round(minFuelTankGal ?? 0, 1), unit: "gal" as const, cite: [CITE_NFPA20_DIESEL_FUEL] },
        ]),
    { key: "min_suction_pipe_in", label: "Table 4.28(a) min suction pipe", value: tableRow.suctionIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "suction_pipe_in", label: "Selected suction pipe", value: selectedSuctionPipeIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28, CITE_NFPA20_SUCTION_V] },
    { key: "suction_velocity_150_fps", label: "Suction velocity at 150% flow", value: round(suctionVelocity150Fps, 2), unit: "fps", cite: [CITE_NFPA20_SUCTION_V] },
    { key: "min_discharge_pipe_in", label: "Table 4.28(a) min discharge pipe", value: tableRow.dischargeIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "relief_valve_in", label: "Table 4.28(a) relief valve size", value: tableRow.reliefValveIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "relief_discharge_in", label: "Table 4.28(a) relief discharge pipe", value: tableRow.reliefDischargeIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "meter_device_in", label: "Table 4.28(a) flow meter device", value: tableRow.meterDeviceIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "hose_valve_count", label: "Table 4.28(a) hose valves", value: tableRow.hoseValveCount, unit: "ea", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "hose_valve_size_in", label: "Table 4.28(a) hose valve size", value: tableRow.hoseValveSizeIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "test_header_supply_in", label: "Table 4.28(a) test header supply", value: tableRow.testHeaderSupplyIn, unit: "in", cite: [CITE_NFPA20_TABLE_4_28] },
    { key: "jockey_flow_gpm", label: "Recommended jockey pump flow", value: round(jockeyFlowGpm, 1), unit: "gpm", cite: [CITE_NFPA20_JOCKEY] },
    { key: "jockey_head_psi", label: "Recommended jockey pump head", value: round(jockeyHeadPsi, 2), unit: "psi", cite: [CITE_NFPA20_JOCKEY] },
    { key: "jockey_stop_psi", label: "Jockey stop pressure", value: round(jockeyStopPsi, 2), unit: "psi", cite: [CITE_NFPA20_JOCKEY] },
    { key: "jockey_start_psi", label: "Jockey start pressure", value: round(jockeyStartPsi, 2), unit: "psi", cite: [CITE_NFPA20_JOCKEY] },
    { key: "fire_pump_start_psi", label: "Fire pump start pressure", value: round(firePumpStartPsi, 2), unit: "psi", cite: [CITE_NFPA20_JOCKEY] },
  ];

  // 11. Calculation steps in plain engineering prose
  const steps: CalcStep[] = [
    {
      label: "Suction supply & required boost",
      detail: flowTest
        ? `Hydrant flow test (${flowTest.static_psi} psi static, ${flowTest.residual_psi} psi at ${flowTest.test_flow_gpm} gpm) gives ${round(suctionResidualPsi, 2)} psi at ${i.demand_flow_gpm} gpm and ${round(suctionPressure150Psi, 2)} psi at ${round(overloadFlowGpm, 0)} gpm (150% rated); required boost = max(0, ${i.demand_pressure_psi} − ${round(suctionResidualPsi, 2)}) = ${round(netBoostRequiredPsi, 2)} psi.`
        : `Direct suction supply (${suctionStaticPsi} psi static, ${suctionResidualPsi} psi residual at ${i.demand_flow_gpm} gpm; ${round(suctionPressure150Psi, 2)} psi at ${round(overloadFlowGpm, 0)} gpm 150% rated); required boost = ${round(netBoostRequiredPsi, 2)} psi.`,
      cite: [suctionSource === "flow_test" ? CITE_NFPA291_HYDRANT : CITE_GIVEN, CITE_NFPA20_SUCTION_P],
    },
    {
      label: "Standard NFPA 20 rating & 3-point curve",
      detail: `${ratedFlowGpm} gpm rated (${round(operatingPct, 1)}% at ${i.demand_flow_gpm} gpm) × ${round(ratedPressurePsi, 1)} psi rated boost: 0% churn ${round(churnPressurePsi, 1)} psi (${round(churnRatio * 100, 1)}%), 150% overload ${round(overloadPressurePsi, 1)} psi (${round(overloadRatio * 100, 1)}%); discharge at demand = ${round(dischargePressureAtDemandPsi, 1)} psi (margin ${round(demandPressureMarginPsi, 1)} psi).`,
      cite: [CITE_NFPA20_RATING, CITE_NFPA20_CURVE],
    },
    {
      label: "Maximum system working pressure at churn",
      detail: `P_max = ${round(suctionStaticPsi, 1)} + ${round(churnPressurePsi, 1)} = ${round(maxSystemPressurePsi, 1)} psi vs ${round(i.component_rating_psi, 0)} psi component rating -> ${churnOverpressureOk ? "within rating" : "EXCEEDS RATING (relief valve or high-pressure components required)"}.`,
      cite: [CITE_NFPA20_CHURN],
    },
    {
      label: i.driver_type === "electric" ? "Electric motor sizing (NFPA 20 Ch. 9)" : "Diesel engine sizing & fuel tank (NFPA 20 Ch. 11)",
      detail:
        i.driver_type === "electric"
          ? `BHP at 100% = ${round(bhpAt100, 2)} hp, 150% = ${round(bhpAt150, 2)} hp -> peak ${round(bhpPeak, 2)} hp (${peakBhpPoint}); required nameplate >= ${round(bhpPeak, 2)} / ${serviceFactor ?? 1.15} = ${round(requiredDriverHp, 2)} hp -> ${selectedDriverHp} hp @ ${voltageV ?? 480} V 3ph (FLA ${round(fullLoadAmps ?? 0, 1)} A, LRA ${round(lockedRotorAmps ?? 0, 1)} A, 125% feeder ${round(minFeederAmpacityA ?? 0, 1)} A).`
          : `BHP at 100% = ${round(bhpAt100, 2)} hp, 150% = ${round(bhpAt150, 2)} hp -> peak ${round(bhpPeak, 2)} hp (${peakBhpPoint}); derating = ${round(elevationDeratePct ?? 0, 2)}% elev (${elevationFt ?? 300} ft) + ${round(temperatureDeratePct ?? 0, 2)}% temp (${ambientTempF ?? 77} °F) = ${round(totalDeratePct ?? 0, 2)}% (factor ${round(dieselDerateFactor ?? 1, 4)}) -> required ${round(requiredDriverHp, 2)} hp -> ${selectedDriverHp} hp engine, min fuel tank ${round(minFuelTankGal ?? 0, 1)} gal (${fuelUsableGal ?? 0} usable + ${round(fuelExpansionGal ?? 0, 1)} expansion + ${round(fuelSumpGal ?? 0, 1)} sump).`,
      cite: [CITE_HYDRAULIC_BHP, i.driver_type === "electric" ? CITE_NFPA20_ELECTRIC : CITE_NFPA20_DIESEL_DERATE, ...(i.driver_type === "diesel" ? [CITE_NFPA20_DIESEL_FUEL] : [])],
    },
    {
      label: "Table 4.28(a) piping & suction velocity",
      detail: `Table 4.28(a) for ${ratedFlowGpm} gpm: suction >= ${tableRow.suctionIn}", discharge >= ${tableRow.dischargeIn}", relief ${tableRow.reliefValveIn}" (discharge ${tableRow.reliefDischargeIn}"), meter ${tableRow.meterDeviceIn}", ${tableRow.hoseValveCount} × ${tableRow.hoseValveSizeIn}" hose valves on ${tableRow.testHeaderSupplyIn}" test header. Selected ${selectedSuctionPipeIn}" Sch 40 suction (ID ${round(suctionPipeIdIn, 3)}") velocity at ${round(overloadFlowGpm, 0)} gpm = ${round(suctionVelocity150Fps, 2)} ft/s (limit 15.0 ft/s).`,
      cite: [CITE_NFPA20_TABLE_4_28, CITE_NFPA20_SUCTION_V],
    },
    {
      label: "Jockey pump & controller setpoints",
      detail: `Jockey pump ${round(jockeyFlowGpm, 1)} gpm @ ${round(jockeyHeadPsi, 1)} psi; jockey stop ${round(jockeyStopPsi, 1)} psi, jockey start ${round(jockeyStartPsi, 1)} psi, fire pump start ${round(firePumpStartPsi, 1)} psi (offset ${i.fire_pump_start_offset_psi} psi; ${round(firePumpStartMarginPsi, 1)} psi vs demand pressure).`,
      cite: [CITE_NFPA20_JOCKEY],
    },
  ];

  return { values, steps, issues, detail };
}

export const firePumpNfpa20Calc = defineCalc({
  id: FIRE_PUMP_NFPA20_CALC_ID,
  version: FIRE_PUMP_NFPA20_CALC_VERSION,
  domain: "plumbing",
  title: "Stationary fire pump sizing (NFPA 20-2022)",
  summary:
    "Sizes a stationary fire pump per NFPA 20-2022: standard Table 4.28(a) rating selection, hydrant Q^1.85 suction interpolation, 3-point curve & churn overpressure check (§4.7.6 / §6.2), electric motor (FLA/LRA) or altitude/temperature-derated diesel engine + fuel tank (Ch. 9 / Ch. 11), Table 4.28(a) pipe/valve minimums with 15 ft/s suction velocity check (§4.15.3.1), and jockey pump / controller pressure setpoints (§4.26).",
  codeFamily: null,
  needsModel: false,
  input: firePumpNfpa20InputSchema,
  example: {
    mark: "FP-1",
    demand_flow_gpm: 750,
    demand_pressure_psi: 125,
    suction_static_psi: 55,
    suction_residual_psi: 40,
    driver_type: "electric",
    voltage_v: 480,
    component_rating_psi: 175,
  },
  references: FIRE_PUMP_NFPA20_REFERENCES,
  run: (input) => runFirePumpNfpa20(input),
});
