// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round } from "@permitzip/bim-calc";
import type { CalcIssue, CalcStep, CalcValue, Citation } from "@permitzip/bim-calc";
import { EXPANSION_TANK_SIZING_CALC_ID } from "./expansion-tank-sizing-id";
import { EXPANSION_TANK_SIZING_REFERENCES } from "./expansion-tank-sizing-references";

/**
 * Thermal expansion tank sizing for:
 *  1. Potable domestic hot water (`potable_dhw`) — IPC 2021 §607.3 / ASPE Plumbing Engineering Design Handbook
 *  2. Closed-loop hydronic heating or chilled water (`hydronic_closed`) — ASHRAE Handbook—HVAC Systems and Equipment Ch. 13
 *
 * Uses IAPWS-95 saturated liquid water density (32–250 °F, matching ASHRAE Fundamentals to < 0.01%),
 * ASHRAE Fundamentals Ch. 31 aqueous propylene/ethylene glycol densities (0–50% by volume),
 * ASHRAE Ch. 13 Eq. 12 piping thermal expansion offset (3 * alpha * dT), standard atmosphere
 * barometric adjustment vs site elevation, Boyle's law acceptance factors for both precharged
 * diaphragm/bladder tanks and plain steel compression tanks, static head verification, and
 * ASME BPVC Section VIII / IPC relief-valve margin checks.
 */

export type ExpansionTankSystemMode = "potable_dhw" | "hydronic_closed";
export type ExpansionTankFluid = "water" | "propylene_glycol" | "ethylene_glycol";
export type ExpansionTankPipeMaterial = "steel" | "copper" | "none";
export type ExpansionTankType = "diaphragm_bladder" | "plain_steel";
export type ReliefValveStatus = "ok" | "tight_margin" | "fail" | "not_checked";

const KG_M3_PER_LB_FT3 = 16.01846337396;
const STANDARD_ATM_PSIA = 14.696;
const DEFAULT_MIN_TOP_PSIG = 4.0;
const RELIEF_VALVE_RECOMMENDED_RATIO = 0.9;
const PLAIN_STEEL_DISSOLVED_AIR_FRACTION = 0.02;

/** Linear thermal expansion coefficients alpha (in/in/°F) per ASHRAE Handbook—HVAC Systems and Equipment Ch. 13. */
export const PIPE_LINEAR_EXPANSION_ALPHA_PER_F: Readonly<Record<ExpansionTankPipeMaterial, number>> = {
  steel: 6.5e-6,
  copper: 9.5e-6,
  none: 0,
};

// IAPWS-95 saturated liquid water density constants (Wagner & Pruss 2002 Eq. 2.6).
const WATER_TC_K = 647.096;
const WATER_RHOC_KG_M3 = 322.0;
const WATER_B = [1.99274064, 1.09965342, -0.510839303, -1.75493479, -45.5170352, -6.7469445e5] as const;
const WATER_EXP = [1 / 3, 2 / 3, 5 / 3, 16 / 3, 43 / 3, 110 / 3] as const;

// ASHRAE Handbook—Fundamentals Ch. 31 aqueous glycol excess density tables (lb/ft³ above pure water)
// for volume concentrations [0, 10, 20, 30, 40, 50]% across temperatures [32..250] °F.
const GLYCOL_TEMP_GRID_F = [32, 40, 60, 80, 100, 120, 140, 160, 180, 200, 220, 250] as const;
const GLYCOL_CONC_GRID_PCT = [0, 10, 20, 30, 40, 50] as const;

const ETHYLENE_GLYCOL_DELTA_LB_FT3: readonly (readonly number[])[] = [
  [0, 0.85, 1.65, 2.35, 2.91, 3.38], // 32 °F
  [0, 0.81, 1.57, 2.24, 2.78, 3.24], // 40 °F
  [0, 0.72, 1.40, 2.02, 2.53, 2.96], // 60 °F
  [0, 0.65, 1.27, 1.86, 2.33, 2.73], // 80 °F
  [0, 0.60, 1.18, 1.74, 2.17, 2.54], // 100 °F
  [0, 0.56, 1.10, 1.62, 2.03, 2.35], // 120 °F
  [0, 0.52, 1.03, 1.52, 1.89, 2.19], // 140 °F
  [0, 0.48, 0.96, 1.42, 1.75, 2.02], // 160 °F
  [0, 0.45, 0.89, 1.33, 1.63, 1.86], // 180 °F
  [0, 0.42, 0.83, 1.25, 1.51, 1.71], // 200 °F
  [0, 0.39, 0.77, 1.16, 1.39, 1.56], // 220 °F
  [0, 0.35, 0.69, 1.03, 1.22, 1.34], // 250 °F
];

const PROPYLENE_GLYCOL_DELTA_LB_FT3: readonly (readonly number[])[] = [
  [0, 0.75, 1.48, 2.16, 2.74, 3.16], // 32 °F
  [0, 0.70, 1.38, 2.02, 2.57, 2.97], // 40 °F
  [0, 0.60, 1.19, 1.76, 2.24, 2.59], // 60 °F
  [0, 0.52, 1.03, 1.54, 1.97, 2.28], // 80 °F
  [0, 0.46, 0.91, 1.37, 1.75, 2.04], // 100 °F
  [0, 0.41, 0.81, 1.22, 1.56, 1.82], // 120 °F
  [0, 0.37, 0.72, 1.09, 1.39, 1.63], // 140 °F
  [0, 0.33, 0.64, 0.97, 1.24, 1.45], // 160 °F
  [0, 0.29, 0.57, 0.86, 1.10, 1.28], // 180 °F
  [0, 0.26, 0.50, 0.76, 0.97, 1.12], // 200 °F
  [0, 0.23, 0.44, 0.66, 0.84, 0.96], // 220 °F
  [0, 0.19, 0.36, 0.52, 0.65, 0.72], // 250 °F
];

const CITE_GIVEN: Citation = methodCite("Given", "input value");
const CITE_IPC_607_3: Citation = {
  source: "code",
  code: "IPC",
  edition: "2021",
  clause: "607.3",
  detail: "Thermal expansion control for closed potable water heating systems",
  text: "IPC 2021 §607.3 — Thermal expansion control for closed potable water heating systems",
};
const CITE_ASHRAE_WATER: Citation = methodCite(
  "ASHRAE Fundamentals (IAPWS-95)",
  "Saturated liquid water density and specific volume v(T), 32–250 °F",
);
const CITE_ASHRAE_GLYCOL: Citation = methodCite(
  "ASHRAE Fundamentals Ch. 31",
  "Physical properties of inhibited aqueous propylene and ethylene glycol solutions (0–50% by volume)",
);
const CITE_ASHRAE_CH13_EXP: Citation = methodCite(
  "ASHRAE HVAC Systems & Equipment Ch. 13",
  "Eq. 12 net thermal expansion V_e = V_s * [(v_2/v_1 - 1) - 3*alpha*dT]",
);
const CITE_ASHRAE_CH13_DIAPHRAGM: Citation = methodCite(
  "ASHRAE HVAC Systems & Equipment Ch. 13",
  "Precharged diaphragm/bladder tank acceptance factor F_a = 1 - (P_f + P_atm) / (P_max + P_atm)",
);
const CITE_ASHRAE_CH13_PLAIN: Citation = methodCite(
  "ASHRAE HVAC Systems & Equipment Ch. 13",
  "Eq. 12 plain steel compression tank F_a = P_atm/(P_f + P_atm) - P_atm/(P_max + P_atm) - 0.02*(V_s/V_t)",
);
const CITE_ASHRAE_ATM: Citation = methodCite(
  "ASHRAE Fundamentals Ch. 1",
  "Eq. 3 standard atmosphere barometric pressure P_atm = 14.696 * (1 - 6.8754e-6 * Z)^5.2559 psia",
);
const CITE_ASHRAE_STATIC: Citation = methodCite(
  "ASHRAE HVAC Systems & Equipment Ch. 13",
  "Minimum fill pressure P_f >= static head (H * rho / 144) + minimum positive top pressure (default 4 psig)",
);
const CITE_ASME_RELIEF: Citation = methodCite(
  "ASME BPVC Section VIII / ASHRAE Ch. 13",
  "Maximum operating pressure at relief valve must not exceed relief setting (recommended <= 90% of relief setting)",
);

/** Saturated liquid water density in lb/ft³ (IAPWS-95 Eq. 2.6), valid 32–250 °F. */
export function saturatedWaterDensityLbFt3(tempF: number): number {
  const tempK = ((tempF - 32) * 5) / 9 + 273.15;
  const theta = 1 - tempK / WATER_TC_K;
  let ratio = 1;
  for (let i = 0; i < WATER_B.length; i++) {
    const coeff = WATER_B[i];
    const exponent = WATER_EXP[i];
    if (coeff !== undefined && exponent !== undefined) {
      ratio += coeff * Math.pow(theta, exponent);
    }
  }
  return (WATER_RHOC_KG_M3 * ratio) / KG_M3_PER_LB_FT3;
}

/** Fluid density in lb/ft³ for pure water or 0–50% vol aqueous propylene/ethylene glycol, 32–250 °F. */
export function hydronicFluidDensityLbFt3(tempF: number, fluid: ExpansionTankFluid, glycolPct: number): number {
  const waterRho = saturatedWaterDensityLbFt3(tempF);
  if (fluid === "water" || glycolPct === 0) return waterRho;
  const table = fluid === "propylene_glycol" ? PROPYLENE_GLYCOL_DELTA_LB_FT3 : ETHYLENE_GLYCOL_DELTA_LB_FT3;
  let ti = 0;
  while (ti < GLYCOL_TEMP_GRID_F.length - 2 && tempF > (GLYCOL_TEMP_GRID_F[ti + 1] ?? 250)) ti++;
  const t0 = GLYCOL_TEMP_GRID_F[ti] ?? 32;
  const t1 = GLYCOL_TEMP_GRID_F[ti + 1] ?? 250;
  const ft = t1 === t0 ? 0 : (tempF - t0) / (t1 - t0);

  let ci = 0;
  while (ci < GLYCOL_CONC_GRID_PCT.length - 2 && glycolPct > (GLYCOL_CONC_GRID_PCT[ci + 1] ?? 50)) ci++;
  const c0 = GLYCOL_CONC_GRID_PCT[ci] ?? 0;
  const c1 = GLYCOL_CONC_GRID_PCT[ci + 1] ?? 50;
  const fc = c1 === c0 ? 0 : (glycolPct - c0) / (c1 - c0);

  const row0 = table[ti] ?? [];
  const row1 = table[ti + 1] ?? [];
  const d00 = row0[ci] ?? 0;
  const d01 = row0[ci + 1] ?? d00;
  const d10 = row1[ci] ?? 0;
  const d11 = row1[ci + 1] ?? d10;
  const d0 = d00 + fc * (d01 - d00);
  const d1 = d10 + fc * (d11 - d10);
  return waterRho + d0 + ft * (d1 - d0);
}

/** Fluid specific volume in ft³/lb_m at tempF (32–250 °F). */
export function hydronicFluidSpecificVolumeFt3Lb(tempF: number, fluid: ExpansionTankFluid, glycolPct: number): number {
  return 1 / hydronicFluidDensityLbFt3(tempF, fluid, glycolPct);
}

/** Standard atmosphere barometric pressure in psia from site elevation above sea level (ft). */
export function atmosphericPressurePsia(elevationFt: number): number {
  if (elevationFt === 0) return STANDARD_ATM_PSIA;
  return STANDARD_ATM_PSIA * Math.pow(1 - 6.8754e-6 * elevationFt, 5.2559);
}

export const expansionTankSizingInputSchema = z
  .object({
    system_mode: z
      .enum(["potable_dhw", "hydronic_closed"])
      .describe("potable_dhw (IPC §607.3 domestic hot water) or hydronic_closed (ASHRAE Ch. 13 chilled/heating loop)."),
    system_volume_gal: z
      .number()
      .positive()
      .max(1_000_000)
      .optional()
      .describe("Total heated/closed system fluid volume, US gal. Give either system_volume_gal or heater_volume_gal (+ optional piping_volume_gal)."),
    heater_volume_gal: z
      .number()
      .positive()
      .max(1_000_000)
      .optional()
      .describe("Water heater / boiler storage volume, US gal (alternative to system_volume_gal)."),
    piping_volume_gal: z
      .number()
      .min(0)
      .max(1_000_000)
      .optional()
      .describe("Additional heated piping volume, US gal (used with heater_volume_gal; default 0)."),
    fluid: z
      .enum(["water", "propylene_glycol", "ethylene_glycol"])
      .default("water")
      .describe("System fluid: water (required for potable_dhw), propylene_glycol, or ethylene_glycol."),
    glycol_pct: z
      .number()
      .min(0)
      .max(50)
      .default(0)
      .describe("Glycol concentration by volume (0–50%). Must be 0 for water and potable_dhw."),
    t_min_f: z
      .number()
      .min(32)
      .max(250)
      .describe("Minimum cold fill or incoming supply temperature, °F (32–250 °F)."),
    t_max_f: z
      .number()
      .min(32)
      .max(250)
      .describe("Maximum operating or standby fluid temperature, °F (must exceed t_min_f, <= 250 °F)."),
    pipe_material: z
      .enum(["steel", "copper", "none"])
      .optional()
      .describe("Piping material for ASHRAE Eq. 12 pipe expansion credit (3*alpha*dT): steel, copper, or none (default none)."),
    tank_type: z
      .enum(["diaphragm_bladder", "plain_steel"])
      .default("diaphragm_bladder")
      .describe("Expansion tank construction: diaphragm_bladder (precharged, default) or plain_steel (ASHRAE Eq. 12 compression tank)."),
    p_fill_psig: z
      .number()
      .positive()
      .max(1_000)
      .optional()
      .describe("Cold static fill / precharge pressure at the tank, psig. Optional in hydronic_closed when static_height_ft is given."),
    p_max_psig: z
      .number()
      .positive()
      .max(1_500)
      .describe("Maximum allowable operating pressure at the tank, psig (must exceed p_fill_psig)."),
    static_height_ft: z
      .number()
      .min(0)
      .max(2_000)
      .optional()
      .describe("Vertical height of highest point in closed system above expansion tank, ft (for static head check/fill calculation)."),
    min_top_psig: z
      .number()
      .min(0)
      .max(100)
      .optional()
      .describe("Minimum positive gauge pressure at top of system when static_height_ft is given, psig (default 4 psig)."),
    relief_valve_psig: z
      .number()
      .positive()
      .max(1_500)
      .optional()
      .describe("Safety / T&P relief valve set pressure, psig (e.g. 150 psig DHW, 30/50/75/125 psig hydronic)."),
    relief_elevation_diff_ft: z
      .number()
      .min(-500)
      .max(2_000)
      .default(0)
      .describe("Elevation of tank minus elevation of relief valve (z_tank - z_relief), ft. Positive when tank is above relief valve."),
    elevation_ft: z
      .number()
      .min(-1_000)
      .max(15_000)
      .default(0)
      .describe("Site elevation above sea level, ft (default 0 ft -> 14.696 psia)."),
    safety_factor_pct: z
      .number()
      .min(0)
      .max(100)
      .default(0)
      .describe("Optional explicit sizing safety factor, % (default 0%)."),
    selected_tank_gal: z
      .number()
      .positive()
      .max(1_000_000)
      .optional()
      .describe("Total volume of selected expansion tank, US gal (enables PASS/FAIL check)."),
    selected_acceptance_gal: z
      .number()
      .positive()
      .max(1_000_000)
      .optional()
      .describe("Manufacturer-rated acceptance volume of selected tank, US gal (enables acceptance PASS/FAIL check)."),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasTotal = data.system_volume_gal !== undefined;
    const hasHeater = data.heater_volume_gal !== undefined;
    const hasPiping = data.piping_volume_gal !== undefined;

    if (!hasTotal && !hasHeater) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["system_volume_gal"],
        message: "Provide system_volume_gal, or provide heater_volume_gal (with optional piping_volume_gal).",
      });
    }
    if (hasTotal && (hasHeater || hasPiping)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["system_volume_gal"],
        message: "Provide either system_volume_gal OR heater_volume_gal/piping_volume_gal, not both.",
      });
    }
    if (data.t_max_f <= data.t_min_f) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["t_max_f"],
        message: `t_max_f (${data.t_max_f} °F) must be strictly greater than t_min_f (${data.t_min_f} °F).`,
      });
    }
    if (data.system_mode === "potable_dhw" && (data.fluid !== "water" || data.glycol_pct > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fluid"],
        message: "Potable domestic hot water systems (potable_dhw) must use water with glycol_pct = 0 (IPC §607.3).",
      });
    }
    if (data.fluid === "water" && data.glycol_pct > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["glycol_pct"],
        message: "glycol_pct must be 0 when fluid is \"water\"; choose propylene_glycol or ethylene_glycol for glycol solutions.",
      });
    }
    if (data.fluid !== "water" && data.glycol_pct === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["glycol_pct"],
        message: `glycol_pct must be > 0 (up to 50%) when fluid is "${data.fluid}".`,
      });
    }
    if (data.p_fill_psig === undefined) {
      if (data.system_mode !== "hydronic_closed" || data.static_height_ft === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["p_fill_psig"],
          message: "p_fill_psig is required unless system_mode is hydronic_closed and static_height_ft is provided.",
        });
      }
    } else if (data.p_max_psig <= data.p_fill_psig) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["p_max_psig"],
        message: `p_max_psig (${data.p_max_psig} psig) must be strictly greater than p_fill_psig (${data.p_fill_psig} psig).`,
      });
    }
    if (data.p_fill_psig === undefined && data.static_height_ft !== undefined && data.system_mode === "hydronic_closed") {
      const rhoMin = hydronicFluidDensityLbFt3(data.t_min_f, data.fluid, data.glycol_pct);
      const minTop = data.min_top_psig ?? DEFAULT_MIN_TOP_PSIG;
      const computedFill = (data.static_height_ft * rhoMin) / 144 + minTop;
      if (computedFill <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["p_fill_psig"],
          message: "Computed fill pressure from static_height_ft + min_top_psig must be positive (> 0 psig).",
        });
      } else if (data.p_max_psig <= computedFill) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["p_max_psig"],
          message: `p_max_psig (${data.p_max_psig} psig) must exceed computed minimum fill pressure (${round(computedFill, 2)} psig from static_height_ft + min_top_psig).`,
        });
      }
    }
    if (
      data.selected_tank_gal !== undefined &&
      data.selected_acceptance_gal !== undefined &&
      data.selected_acceptance_gal > data.selected_tank_gal
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["selected_acceptance_gal"],
        message: `selected_acceptance_gal (${data.selected_acceptance_gal} gal) cannot exceed selected_tank_gal (${data.selected_tank_gal} gal).`,
      });
    }
  });

export type ExpansionTankSizingInput = z.input<typeof expansionTankSizingInputSchema>;
export type ExpansionTankSizingParsed = z.output<typeof expansionTankSizingInputSchema>;

export interface ExpansionTankSizingResult {
  readonly systemMode: ExpansionTankSystemMode;
  readonly fluid: ExpansionTankFluid;
  readonly glycolPct: number;
  readonly pipeMaterial: ExpansionTankPipeMaterial;
  readonly tankType: ExpansionTankType;
  readonly systemVolumeGal: number;
  readonly heaterVolumeGal: number | null;
  readonly pipingVolumeGal: number | null;
  readonly tMinF: number;
  readonly tMaxF: number;
  readonly deltaTF: number;
  readonly densityMinLbFt3: number;
  readonly densityMaxLbFt3: number;
  readonly specificVolumeMinFt3Lb: number;
  readonly specificVolumeMaxFt3Lb: number;
  readonly fluidExpansionFraction: number;
  readonly waterReferenceExpansionFraction: number;
  readonly glycolExpansionMultiplier: number;
  readonly pipeAlphaPerF: number;
  readonly pipeExpansionFraction: number;
  readonly netExpansionFraction: number;
  readonly netExpansionGal: number;
  readonly elevationFt: number;
  readonly atmosphericPressurePsia: number;
  readonly staticHeightFt: number | null;
  readonly minTopPsig: number | null;
  readonly staticHeadPsig: number | null;
  readonly minFillFromStaticPsig: number | null;
  readonly fillPressureComputedFromStatic: boolean;
  readonly staticHeadPass: boolean | null;
  readonly pFillPsig: number;
  readonly pMaxPsig: number;
  readonly pFillPsia: number;
  readonly pMaxPsia: number;
  readonly recommendedPrechargePsig: number;
  readonly baseAcceptanceFactor: number;
  readonly acceptanceFactor: number;
  readonly plainSteelAirAllowanceGal: number;
  readonly safetyFactorPct: number;
  readonly requiredAcceptanceGal: number;
  readonly requiredTankGalUnfactored: number;
  readonly requiredTankGal: number;
  readonly reliefValvePsig: number | null;
  readonly reliefElevationDiffFt: number;
  readonly reliefElevationPressurePsig: number;
  readonly pressureAtReliefValvePsig: number;
  readonly maxAllowableAtTankPsig: number | null;
  readonly reliefValveMarginPct: number | null;
  readonly reliefValveStatus: ReliefValveStatus;
  readonly reliefValvePass: boolean | null;
  readonly selectedTankGal: number | null;
  readonly selectedAcceptanceGal: number | null;
  readonly tankVolumeUtilization: number | null;
  readonly acceptanceUtilization: number | null;
  readonly tankVolumePass: boolean | null;
  readonly acceptanceVolumePass: boolean | null;
  readonly passes: boolean | null;
}

export interface ExpansionTankSizingRunOutput {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: ExpansionTankSizingResult;
}

/** Pure thermal expansion tank sizing solver shared by `CALC_POINT` and `CALC_SHEET_POINT`. */
export function runExpansionTankSizing(input: ExpansionTankSizingParsed): ExpansionTankSizingRunOutput {
  const heaterVolumeGal = input.heater_volume_gal ?? null;
  const pipingVolumeGal = input.heater_volume_gal !== undefined ? (input.piping_volume_gal ?? 0) : null;
  const systemVolumeGal =
    input.system_volume_gal !== undefined
      ? input.system_volume_gal
      : (input.heater_volume_gal ?? 0) + (input.piping_volume_gal ?? 0);

  const pipeMaterial: ExpansionTankPipeMaterial = input.pipe_material ?? "none";
  const pipeAlphaPerF = PIPE_LINEAR_EXPANSION_ALPHA_PER_F[pipeMaterial];
  const deltaTF = input.t_max_f - input.t_min_f;

  // Fluid properties at t_min_f and t_max_f.
  const densityMinLbFt3 = hydronicFluidDensityLbFt3(input.t_min_f, input.fluid, input.glycol_pct);
  const densityMaxLbFt3 = hydronicFluidDensityLbFt3(input.t_max_f, input.fluid, input.glycol_pct);
  const specificVolumeMinFt3Lb = 1 / densityMinLbFt3;
  const specificVolumeMaxFt3Lb = 1 / densityMaxLbFt3;

  // Water contracts slightly from 32 °F to 39.2 °F; thermal expansion volume cannot be negative.
  const fluidExpansionFraction = Math.max(0, specificVolumeMaxFt3Lb / specificVolumeMinFt3Lb - 1);
  const waterRhoMin = saturatedWaterDensityLbFt3(input.t_min_f);
  const waterRhoMax = saturatedWaterDensityLbFt3(input.t_max_f);
  const waterReferenceExpansionFraction = Math.max(0, waterRhoMin / waterRhoMax - 1);
  const glycolExpansionMultiplier =
    input.fluid === "water" || input.glycol_pct === 0
      ? 1.0
      : waterReferenceExpansionFraction > 0
        ? fluidExpansionFraction / waterReferenceExpansionFraction
        : 1.0;

  const pipeExpansionFraction = 3 * pipeAlphaPerF * deltaTF;
  const netExpansionFraction = Math.max(0, fluidExpansionFraction - pipeExpansionFraction);
  const netExpansionGal = systemVolumeGal * netExpansionFraction;

  // Site barometric pressure and static head / fill pressure.
  const pAtmPsia = atmosphericPressurePsia(input.elevation_ft);
  const staticHeightFt = input.static_height_ft ?? null;
  const minTopPsig = staticHeightFt !== null ? (input.min_top_psig ?? DEFAULT_MIN_TOP_PSIG) : null;
  const staticHeadPsig = staticHeightFt !== null ? (staticHeightFt * densityMinLbFt3) / 144 : null;
  const minFillFromStaticPsig = staticHeadPsig !== null && minTopPsig !== null ? staticHeadPsig + minTopPsig : null;
  const fillPressureComputedFromStatic = input.p_fill_psig === undefined && minFillFromStaticPsig !== null;
  const pFillPsig = input.p_fill_psig ?? (minFillFromStaticPsig ?? 0);
  const pMaxPsig = input.p_max_psig;
  const staticHeadPass = minFillFromStaticPsig !== null ? pFillPsig >= minFillFromStaticPsig - 1e-6 : null;

  const pFillPsia = pFillPsig + pAtmPsia;
  const pMaxPsia = pMaxPsig + pAtmPsia;

  // Tank acceptance factor and required total volume.
  let baseAcceptanceFactor: number;
  let acceptanceFactor: number;
  let plainSteelAirAllowanceGal = 0;
  let requiredTankGalUnfactored: number;

  if (input.tank_type === "diaphragm_bladder") {
    // F_a = 1 - P_1 / P_2 = (P_max - P_fill) / (P_max + P_atm)
    baseAcceptanceFactor = (pMaxPsig - pFillPsig) / pMaxPsia;
    acceptanceFactor = baseAcceptanceFactor;
    requiredTankGalUnfactored = netExpansionGal / acceptanceFactor;
  } else {
    // ASHRAE Ch. 13 Eq. 12 plain steel compression tank:
    // F_a = P_atm/P_1 - P_atm/P_2 - 0.02*(V_s/V_t)  <=>  V_t = (V_e + 0.02*V_s) / (P_atm/P_1 - P_atm/P_2)
    baseAcceptanceFactor = pAtmPsia / pFillPsia - pAtmPsia / pMaxPsia;
    plainSteelAirAllowanceGal = PLAIN_STEEL_DISSOLVED_AIR_FRACTION * systemVolumeGal;
    requiredTankGalUnfactored = (netExpansionGal + plainSteelAirAllowanceGal) / baseAcceptanceFactor;
    acceptanceFactor =
      requiredTankGalUnfactored > 0
        ? baseAcceptanceFactor - (PLAIN_STEEL_DISSOLVED_AIR_FRACTION * systemVolumeGal) / requiredTankGalUnfactored
        : baseAcceptanceFactor;
  }

  const sfMultiplier = 1 + input.safety_factor_pct / 100;
  const requiredAcceptanceGal = netExpansionGal * sfMultiplier;
  const requiredTankGal = requiredTankGalUnfactored * sfMultiplier;
  const recommendedPrechargePsig = input.tank_type === "diaphragm_bladder" ? pFillPsig : 0;

  // Relief valve margin & elevation check.
  const reliefElevationPressurePsig = (input.relief_elevation_diff_ft * densityMinLbFt3) / 144;
  const pressureAtReliefValvePsig = pMaxPsig + reliefElevationPressurePsig;
  const reliefValvePsig = input.relief_valve_psig ?? null;
  const maxAllowableAtTankPsig = reliefValvePsig !== null ? reliefValvePsig - reliefElevationPressurePsig : null;
  const reliefValveMarginPct =
    reliefValvePsig !== null ? ((reliefValvePsig - pressureAtReliefValvePsig) / reliefValvePsig) * 100 : null;

  let reliefValveStatus: ReliefValveStatus = "not_checked";
  let reliefValvePass: boolean | null = null;
  if (reliefValvePsig !== null) {
    if (pressureAtReliefValvePsig > reliefValvePsig + 1e-9) {
      reliefValveStatus = "fail";
      reliefValvePass = false;
    } else if (pressureAtReliefValvePsig > RELIEF_VALVE_RECOMMENDED_RATIO * reliefValvePsig + 1e-9) {
      reliefValveStatus = "tight_margin";
      reliefValvePass = true;
    } else {
      reliefValveStatus = "ok";
      reliefValvePass = true;
    }
  }

  // Selected tank capacity checks.
  const selectedTankGal = input.selected_tank_gal ?? null;
  const selectedAcceptanceGal = input.selected_acceptance_gal ?? null;
  const tankVolumeUtilization = selectedTankGal !== null ? requiredTankGal / selectedTankGal : null;
  const acceptanceUtilization = selectedAcceptanceGal !== null ? requiredAcceptanceGal / selectedAcceptanceGal : null;
  const tankVolumePass = selectedTankGal !== null ? selectedTankGal >= requiredTankGal - 1e-9 : null;
  const acceptanceVolumePass = selectedAcceptanceGal !== null ? selectedAcceptanceGal >= requiredAcceptanceGal - 1e-9 : null;

  const checkResults = [tankVolumePass, acceptanceVolumePass, reliefValvePass, staticHeadPass].filter(
    (v): v is boolean => v !== null,
  );
  const passes = checkResults.length === 0 ? null : checkResults.every(Boolean);

  // Build citations, steps, and issues.
  const fluidCite = input.fluid === "water" ? CITE_ASHRAE_WATER : CITE_ASHRAE_GLYCOL;
  const modeCite = input.system_mode === "potable_dhw" ? CITE_IPC_607_3 : CITE_ASHRAE_CH13_EXP;
  const tankCite = input.tank_type === "diaphragm_bladder" ? CITE_ASHRAE_CH13_DIAPHRAGM : CITE_ASHRAE_CH13_PLAIN;

  const issues: CalcIssue[] = [];
  if (input.system_mode === "potable_dhw" && input.tank_type === "plain_steel") {
    issues.push({
      severity: "warning",
      message: "Potable DHW systems normally use a lined diaphragm/bladder expansion tank (NSF 61 / IPC §607.3) rather than an unlined plain steel tank.",
      cite: [CITE_IPC_607_3],
    });
  }
  if (input.system_mode === "potable_dhw" && input.t_max_f > 212) {
    issues.push({
      severity: "warning",
      message: `Maximum DHW temperature (${input.t_max_f} °F) exceeds 212 °F; verify T&P relief protection and scald/mixing controls.`,
      cite: [CITE_IPC_607_3],
    });
  }
  if (staticHeadPass === false && minFillFromStaticPsig !== null && staticHeightFt !== null) {
    issues.push({
      severity: "error",
      message: `Fill pressure (${round(pFillPsig, 2)} psig) is below required static head + top pressure (${round(minFillFromStaticPsig, 2)} psig for ${staticHeightFt} ft height + ${minTopPsig} psig top margin).`,
      cite: [CITE_ASHRAE_STATIC],
    });
  }
  if (reliefValveStatus === "fail" && reliefValvePsig !== null) {
    issues.push({
      severity: "error",
      message: `Maximum pressure at relief valve (${round(pressureAtReliefValvePsig, 2)} psig) exceeds relief valve setting (${reliefValvePsig} psig). Lower p_max_psig below ${round((maxAllowableAtTankPsig ?? reliefValvePsig) * RELIEF_VALVE_RECOMMENDED_RATIO, 1)} psig.`,
      cite: [CITE_ASME_RELIEF],
    });
  } else if (reliefValveStatus === "tight_margin" && reliefValvePsig !== null && reliefValveMarginPct !== null) {
    issues.push({
      severity: "warning",
      message: `Pressure at relief valve (${round(pressureAtReliefValvePsig, 2)} psig) leaves only ${round(reliefValveMarginPct, 1)}% margin below the ${reliefValvePsig} psig relief setting (recommended <= 90%, >= 10% margin to prevent weeping).`,
      cite: [CITE_ASME_RELIEF],
    });
  }
  if (tankVolumePass === false && selectedTankGal !== null) {
    issues.push({
      severity: "error",
      message: `Selected tank total volume (${round(selectedTankGal, 2)} gal) is smaller than required total tank volume (${round(requiredTankGal, 2)} gal).`,
      cite: [tankCite],
    });
  }
  if (acceptanceVolumePass === false && selectedAcceptanceGal !== null) {
    issues.push({
      severity: "error",
      message: `Selected tank acceptance volume (${round(selectedAcceptanceGal, 2)} gal) is smaller than required acceptance volume (${round(requiredAcceptanceGal, 2)} gal).`,
      cite: [modeCite, tankCite],
    });
  }

  const fluidLabel =
    input.fluid === "water"
      ? "Water (0% glycol)"
      : `${input.glycol_pct}% ${input.fluid === "propylene_glycol" ? "propylene glycol" : "ethylene glycol"}`;

  const steps: CalcStep[] = [
    {
      label: "System & fluid properties",
      detail: `${input.system_mode === "potable_dhw" ? "Potable DHW" : "Closed hydronic"}, V_s = ${round(systemVolumeGal, 2)} gal, ${fluidLabel}, ${input.t_min_f} °F -> ${input.t_max_f} °F (v_1 = ${round(specificVolumeMinFt3Lb, 6)} ft³/lb, v_2 = ${round(specificVolumeMaxFt3Lb, 6)} ft³/lb).`,
      cite: [CITE_GIVEN, fluidCite],
    },
    {
      label: "Net thermal expansion volume",
      detail: `Fluid growth = ${round(fluidExpansionFraction * 100, 4)}%${input.fluid !== "water" ? ` (${round(glycolExpansionMultiplier, 2)}x pure water)` : ""}; pipe credit (${pipeMaterial}, 3*alpha*dT) = ${round(pipeExpansionFraction * 100, 4)}%; net = ${round(netExpansionFraction * 100, 4)}% -> V_e = ${round(netExpansionGal, 3)} gal.`,
      cite: [modeCite, CITE_ASHRAE_CH13_EXP],
    },
    {
      label: "Atmospheric & operating pressures",
      detail: `Elevation ${input.elevation_ft} ft -> P_atm = ${round(pAtmPsia, 3)} psia; P_fill = ${round(pFillPsig, 2)} psig (${round(pFillPsia, 2)} psia)${fillPressureComputedFromStatic ? " [computed from static height]" : ""}; P_max = ${round(pMaxPsig, 2)} psig (${round(pMaxPsia, 2)} psia).`,
      cite: [CITE_ASHRAE_ATM, ...(staticHeightFt !== null ? [CITE_ASHRAE_STATIC] : [])],
    },
    {
      label: input.tank_type === "diaphragm_bladder" ? "Acceptance factor (diaphragm/bladder)" : "Acceptance factor (plain steel)",
      detail:
        input.tank_type === "diaphragm_bladder"
          ? `F_a = 1 - ${round(pFillPsia, 3)} / ${round(pMaxPsia, 3)} = ${round(acceptanceFactor, 5)}; V_t,req = ${round(netExpansionGal, 3)} / ${round(acceptanceFactor, 5)} = ${round(requiredTankGalUnfactored, 2)} gal${input.safety_factor_pct > 0 ? ` (x ${round(sfMultiplier, 3)} SF -> ${round(requiredTankGal, 2)} gal)` : ""}.`
          : `F_a,base = P_atm/P_1 - P_atm/P_2 = ${round(baseAcceptanceFactor, 5)}; dissolved air 0.02*V_s = ${round(plainSteelAirAllowanceGal, 2)} gal; V_t,req = (${round(netExpansionGal, 3)} + ${round(plainSteelAirAllowanceGal, 2)}) / ${round(baseAcceptanceFactor, 5)} = ${round(requiredTankGalUnfactored, 2)} gal (F_a,eff = ${round(acceptanceFactor, 5)})${input.safety_factor_pct > 0 ? ` (x ${round(sfMultiplier, 3)} SF -> ${round(requiredTankGal, 2)} gal)` : ""}.`,
      cite: [tankCite],
    },
    ...(reliefValvePsig !== null
      ? [
          {
            label: "Relief valve margin check",
            detail: `Pressure at relief valve = ${round(pMaxPsig, 2)} + (${round(reliefElevationPressurePsig, 2)} elev) = ${round(pressureAtReliefValvePsig, 2)} psig vs ${reliefValvePsig} psig setting -> margin ${round(reliefValveMarginPct ?? 0, 1)}% (${reliefValveStatus}).`,
            cite: [CITE_ASME_RELIEF],
          },
        ]
      : []),
    ...(selectedTankGal !== null || selectedAcceptanceGal !== null
      ? [
          {
            label: "Selected tank verification",
            detail: [
              selectedTankGal !== null
                ? `Total tank ${round(selectedTankGal, 2)} gal vs req ${round(requiredTankGal, 2)} gal (${round((tankVolumeUtilization ?? 0) * 100, 1)}%, ${tankVolumePass ? "PASS" : "FAIL"})`
                : null,
              selectedAcceptanceGal !== null
                ? `Acceptance ${round(selectedAcceptanceGal, 2)} gal vs req ${round(requiredAcceptanceGal, 2)} gal (${round((acceptanceUtilization ?? 0) * 100, 1)}%, ${acceptanceVolumePass ? "PASS" : "FAIL"})`
                : null,
            ]
              .filter(Boolean)
              .join("; "),
            cite: [tankCite],
          },
        ]
      : []),
  ];

  const values: CalcValue[] = [
    { key: "system_volume_gal", label: "System fluid volume", value: round(systemVolumeGal, 2), unit: "gal", cite: [CITE_GIVEN] },
    { key: "specific_volume_min_ft3_lb", label: "Specific volume at T_min", value: round(specificVolumeMinFt3Lb, 6), unit: "ft3/lb", cite: [fluidCite] },
    { key: "specific_volume_max_ft3_lb", label: "Specific volume at T_max", value: round(specificVolumeMaxFt3Lb, 6), unit: "ft3/lb", cite: [fluidCite] },
    { key: "fluid_expansion_pct", label: "Fluid thermal expansion", value: round(fluidExpansionFraction * 100, 4), unit: "pct", cite: [fluidCite] },
    { key: "pipe_expansion_pct", label: "Pipe thermal expansion offset", value: round(pipeExpansionFraction * 100, 4), unit: "pct", cite: [CITE_ASHRAE_CH13_EXP] },
    { key: "net_expansion_pct", label: "Net expansion percentage", value: round(netExpansionFraction * 100, 4), unit: "pct", cite: [modeCite, CITE_ASHRAE_CH13_EXP] },
    { key: "glycol_expansion_multiplier", label: "Glycol expansion multiplier vs water", value: round(glycolExpansionMultiplier, 3), unit: "ratio", cite: [fluidCite] },
    { key: "net_expansion_gal", label: "Net thermal expansion volume V_e", value: round(netExpansionGal, 3), unit: "gal", cite: [modeCite, CITE_ASHRAE_CH13_EXP] },
    { key: "atmospheric_pressure_psia", label: "Site atmospheric pressure P_atm", value: round(pAtmPsia, 3), unit: "psi", cite: [CITE_ASHRAE_ATM] },
    { key: "fill_pressure_psig", label: "Fill / minimum pressure P_f", value: round(pFillPsig, 2), unit: "psi", cite: [fillPressureComputedFromStatic ? CITE_ASHRAE_STATIC : CITE_GIVEN] },
    { key: "max_pressure_psig", label: "Maximum operating pressure P_max", value: round(pMaxPsig, 2), unit: "psi", cite: [CITE_GIVEN] },
    { key: "recommended_precharge_psig", label: "Recommended tank air precharge", value: round(recommendedPrechargePsig, 2), unit: "psi", cite: [tankCite] },
    { key: "acceptance_factor", label: "Tank acceptance factor F_a", value: round(acceptanceFactor, 5), unit: "ratio", cite: [tankCite] },
    { key: "required_acceptance_gal", label: "Required acceptance volume", value: round(requiredAcceptanceGal, 3), unit: "gal", cite: [modeCite, tankCite] },
    { key: "required_tank_gal", label: "Required total tank volume V_t", value: round(requiredTankGal, 2), unit: "gal", cite: [modeCite, tankCite] },
    { key: "relief_valve_margin_pct", label: "Relief valve pressure margin", value: reliefValveMarginPct !== null ? round(reliefValveMarginPct, 2) : null, unit: "pct", cite: [CITE_ASME_RELIEF] },
    { key: "relief_valve_status", label: "Relief valve check status", value: reliefValveStatus, unit: null, cite: [CITE_ASME_RELIEF] },
    { key: "tank_volume_utilization", label: "Selected tank volume utilization", value: tankVolumeUtilization !== null ? round(tankVolumeUtilization, 4) : null, unit: "ratio", cite: [tankCite] },
    { key: "acceptance_utilization", label: "Selected acceptance utilization", value: acceptanceUtilization !== null ? round(acceptanceUtilization, 4) : null, unit: "ratio", cite: [tankCite] },
    { key: "passes", label: "Meets tank and pressure checks", value: passes, unit: null, cite: [modeCite, tankCite, CITE_ASME_RELIEF] },
  ];

  const detail: ExpansionTankSizingResult = {
    systemMode: input.system_mode,
    fluid: input.fluid,
    glycolPct: input.glycol_pct,
    pipeMaterial,
    tankType: input.tank_type,
    systemVolumeGal,
    heaterVolumeGal,
    pipingVolumeGal,
    tMinF: input.t_min_f,
    tMaxF: input.t_max_f,
    deltaTF,
    densityMinLbFt3,
    densityMaxLbFt3,
    specificVolumeMinFt3Lb,
    specificVolumeMaxFt3Lb,
    fluidExpansionFraction,
    waterReferenceExpansionFraction,
    glycolExpansionMultiplier,
    pipeAlphaPerF,
    pipeExpansionFraction,
    netExpansionFraction,
    netExpansionGal,
    elevationFt: input.elevation_ft,
    atmosphericPressurePsia: pAtmPsia,
    staticHeightFt,
    minTopPsig,
    staticHeadPsig,
    minFillFromStaticPsig,
    fillPressureComputedFromStatic,
    staticHeadPass,
    pFillPsig,
    pMaxPsig,
    pFillPsia,
    pMaxPsia,
    recommendedPrechargePsig,
    baseAcceptanceFactor,
    acceptanceFactor,
    plainSteelAirAllowanceGal,
    safetyFactorPct: input.safety_factor_pct,
    requiredAcceptanceGal,
    requiredTankGalUnfactored,
    requiredTankGal,
    reliefValvePsig,
    reliefElevationDiffFt: input.relief_elevation_diff_ft,
    reliefElevationPressurePsig,
    pressureAtReliefValvePsig,
    maxAllowableAtTankPsig,
    reliefValveMarginPct,
    reliefValveStatus,
    reliefValvePass,
    selectedTankGal,
    selectedAcceptanceGal,
    tankVolumeUtilization,
    acceptanceUtilization,
    tankVolumePass,
    acceptanceVolumePass,
    passes,
  };

  return { values, steps, issues, detail };
}

export const expansionTankSizingCalc = defineCalc({
  id: EXPANSION_TANK_SIZING_CALC_ID,
  version: "1.0.0",
  domain: "plumbing",
  title: "Thermal expansion tank sizing (IPC §607.3 / ASHRAE Ch. 13)",
  summary:
    "Sizes thermal expansion tanks for potable domestic hot water (IPC §607.3) and closed-loop hydronic water or glycol systems (ASHRAE Ch. 13), computing fluid expansion, pipe expansion offset, barometric-adjusted acceptance factor (diaphragm/bladder or plain steel), static head, relief-valve margin, and selected tank verification.",
  codeFamily: null,
  needsModel: false,
  input: expansionTankSizingInputSchema,
  example: {
    system_mode: "potable_dhw",
    heater_volume_gal: 100,
    piping_volume_gal: 0,
    t_min_f: 50,
    t_max_f: 140,
    p_fill_psig: 60,
    p_max_psig: 135,
    relief_valve_psig: 150,
    selected_tank_gal: 4.5,
    selected_acceptance_gal: 2.5,
  },
  references: EXPANSION_TANK_SIZING_REFERENCES,
  run: (input) => runExpansionTankSizing(input),
});
