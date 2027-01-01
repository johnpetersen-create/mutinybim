// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { PLATE_HEAT_EXCHANGER_CALC_ID, PLATE_HEAT_EXCHANGER_VERSION } from "./plate-heat-exchanger-id";
import { PLATE_HEAT_EXCHANGER_REFERENCES } from "./plate-heat-exchanger-references";

/**
 * AHRI Standard 400 / ASHRAE Handbook—HVAC Systems and Equipment Ch. 44
 * plate-and-frame liquid-to-liquid heat exchanger thermal and hydraulic sizing calculator (`mech.plate_heat_exchanger`).
 *
 * Covers:
 * - Application modes (`waterside_economizer`, `hydronic_isolation`,
 *   `district_energy`, `domestic_hot_water`, `custom`), each with its own default limits.
 * - Temperature- and concentration-adjusted specific heat `cp`, specific gravity
 *   `SG`, and dynamic viscosity for water, ethylene glycol, and propylene glycol
 *   (ASHRAE Fundamentals Ch. 31 secondary coolants).
 * - Exact hydronic energy balance `Q = 500 * SG * cp * GPM * dT` solving missing
 *   flow rate or leaving temperature with strict Second-Law temperature crossover
 *   refusal.
 * - Counterflow LMTD (smooth L'Hopital limit when `|dT1 - dT2| < 1e-6`),
 *   heat capacity ratio `Cr`, thermal effectiveness `epsilon`, and exact
 *   counterflow NTU (`epsilon / (1 - epsilon)` when `Cr -> 1`).
 * - Approach check: no end closer than 1 °F, and a waterside economizer's cold end
 *   (chilled water leaving minus tower water entering) within 3 °F by default. A
 *   close hot end says nothing about how cold the chilled water gets, so it never
 *   satisfies that limit. The other applications test the closest end.
 * - Clean vs fouled overall heat transfer coefficient (`U_clean`, `U_design`),
 *   AHRI 400 / TEMA fouling resistance, surface overdesign margin, thermal and
 *   total plate counts, and provided-area adequacy check.
 * - Chevron channel velocity, port nozzle sizing (`<= 15 fps`), and hydraulic
 *   head loss check (`<= 25 ft` unless the caller sets a limit; a default, not a code limit).
 */

export const PLATE_HX_APPLICATIONS = [
  "waterside_economizer",
  "hydronic_isolation",
  "district_energy",
  "domestic_hot_water",
  "custom",
] as const;
export type PlateHxApplication = (typeof PLATE_HX_APPLICATIONS)[number];

/** Which end `max_approach_f` is tested at: the cold end for a waterside economizer, else the closer end. */
export type PlateHxApproachEnd = "cold_end" | "closest_end";

export const PLATE_HX_FLUIDS = ["water", "ethylene_glycol", "propylene_glycol"] as const;
export type PlateHxFluid = (typeof PLATE_HX_FLUIDS)[number];

export const DEFAULT_CLEAN_U_WATER_BTUH_SF_F = 1000;
export const DEFAULT_CLEAN_U_GLYCOL_BTUH_SF_F = 750;
export const DEFAULT_FOULING_CLOSED_RF = 0.0001;
export const DEFAULT_FOULING_OPEN_RF = 0.00025;
export const DEFAULT_SURFACE_MARGIN_PCT = 10;
export const DEFAULT_EFFECTIVE_AREA_PER_PLATE_SF = 6.0;
export const DEFAULT_MAX_HEAD_LOSS_FT = 25.0;
export const DEFAULT_MAX_NOZZLE_VELOCITY_FPS = 15.0;
export const DEFAULT_ECONOMIZER_MAX_APPROACH_F = 3.0;
export const MIN_PRACTICAL_APPROACH_F = 1.0;

const HYDRONIC_FACTOR = 500; // 60 min/hr * 8.3333 lb/gal at standard water density
const BTUH_PER_MBH = 1000;
const BTUH_PER_TON = 12000;
const FT_WATER_PER_PSI = 2.307;
const GRAVITY_FT_S2 = 32.174;
const GPM_PER_CFS = 448.831;
const CHEVRON_ASPECT_RATIO = 2.5; // L / W for commercial HVAC chevron plates
const CHEVRON_GAP_FT = 0.14 / 12; // 0.14 in typical plate spacing
const CHEVRON_ENLARGEMENT_FACTOR = 1.17;
const PORT_MANIFOLD_LOSS_K = 1.4; // Shah & Sekulic port entrance/exit manifold coefficient
const ENERGY_BALANCE_REL_LIMIT = 0.02;
const L_HOPITAL_EPS = 1e-6;
const FIXED_POINT_ITERS = 5;

/** ANSI/ASME B36.10 Schedule 40 standard nozzle nominal sizes (in) and exact IDs (in). */
export const STANDARD_NOZZLE_SIZES: readonly { readonly nominalIn: number; readonly idIn: number }[] = [
  { nominalIn: 1, idIn: 1.049 },
  { nominalIn: 1.25, idIn: 1.38 },
  { nominalIn: 1.5, idIn: 1.61 },
  { nominalIn: 2, idIn: 2.067 },
  { nominalIn: 2.5, idIn: 2.469 },
  { nominalIn: 3, idIn: 3.068 },
  { nominalIn: 4, idIn: 4.026 },
  { nominalIn: 5, idIn: 5.047 },
  { nominalIn: 6, idIn: 6.065 },
  { nominalIn: 8, idIn: 7.981 },
  { nominalIn: 10, idIn: 10.02 },
  { nominalIn: 12, idIn: 11.938 },
  { nominalIn: 14, idIn: 13.124 },
  { nominalIn: 16, idIn: 15.0 },
  { nominalIn: 18, idIn: 16.876 },
  { nominalIn: 20, idIn: 18.814 },
  { nominalIn: 24, idIn: 22.626 },
];

export interface FluidProperties {
  readonly fluid: PlateHxFluid;
  readonly glycolPct: number;
  readonly meanTempF: number;
  readonly specificHeat: number;
  readonly specificGravity: number;
  readonly viscosityCp: number;
}

/**
 * Temperature- and concentration-adjusted liquid properties (`cp`, `SG`, dynamic
 * viscosity in cP) calibrated to ASHRAE Handbook—Fundamentals Ch. 31 secondary
 * coolant tables over 20–220 °F and 0–60% glycol by weight.
 */
export function fluidPropertiesAt(fluid: PlateHxFluid, glycolPct: number, meanTempF: number): FluidProperties {
  const w = fluid === "water" ? 0 : glycolPct / 100;
  const dt60 = meanTempF - 60;
  const dt50 = meanTempF - 50;

  const cpWater = 1.0005 - 1.1e-4 * dt60 + 1.15e-6 * dt60 * dt60;
  const sgWater = 1.0 - 6.0e-5 * dt50 - 1.2e-6 * dt50 * dt50;
  const tVisc = Math.max(32, meanTempF);
  const dt32 = tVisc - 32;
  const viscWaterCp = 1.787 / (1 + 0.0187 * dt32 + 7.2e-5 * dt32 * dt32);

  if (fluid === "water" || w <= 0) {
    return {
      fluid: "water",
      glycolPct: 0,
      meanTempF,
      specificHeat: cpWater,
      specificGravity: sgWater,
      viscosityCp: viscWaterCp,
    };
  }

  if (fluid === "ethylene_glycol") {
    const specificHeat = cpWater - w * (0.375 - 0.00065 * dt60) - 0.06 * w * w;
    const specificGravity = sgWater + w * (0.155 - 0.00025 * dt60) - 0.03 * w * w;
    const viscosityCp = viscWaterCp * Math.exp(w * (2.6 + 0.012 * Math.max(0, 100 - meanTempF)));
    return { fluid, glycolPct, meanTempF, specificHeat, specificGravity, viscosityCp };
  }

  const specificHeat = cpWater - w * (0.215 - 0.0007 * dt60) - 0.16 * w * w;
  const specificGravity = sgWater + w * (0.095 - 0.0003 * dt60) - 0.03 * w * w;
  const viscosityCp = viscWaterCp * Math.exp(w * (3.6 + 0.018 * Math.max(0, 100 - meanTempF)));
  return { fluid, glycolPct, meanTempF, specificHeat, specificGravity, viscosityCp };
}

function solveLeavingTempF(
  side: "hot" | "cold",
  fluid: PlateHxFluid,
  glycolPct: number,
  enteringTempF: number,
  gpm: number,
  dutyBtuh: number,
): number {
  const sign = side === "hot" ? -1 : 1;
  let leaving = enteringTempF + sign * (dutyBtuh / (HYDRONIC_FACTOR * gpm));
  for (let i = 0; i < FIXED_POINT_ITERS; i += 1) {
    const meanT = (enteringTempF + leaving) / 2;
    const props = fluidPropertiesAt(fluid, glycolPct, meanT);
    leaving = enteringTempF + sign * (dutyBtuh / (HYDRONIC_FACTOR * props.specificGravity * props.specificHeat * gpm));
  }
  return leaving;
}

function sideDutyBtuh(
  side: "hot" | "cold",
  fluid: PlateHxFluid,
  glycolPct: number,
  enteringTempF: number,
  leavingTempF: number,
  gpm: number,
): number {
  const deltaT = side === "hot" ? enteringTempF - leavingTempF : leavingTempF - enteringTempF;
  const props = fluidPropertiesAt(fluid, glycolPct, (enteringTempF + leavingTempF) / 2);
  return HYDRONIC_FACTOR * props.specificGravity * props.specificHeat * gpm * deltaT;
}

const trimmedText = (max: number) => z.string().trim().min(1).max(max);
const tempF = z.number().finite().min(-40, "Temperature must be >= -40 °F").max(400, "Temperature must be <= 400 °F");
const glycolPctField = z.number().finite().min(0, "Glycol concentration must be between 0% and 60%").max(60, "Glycol concentration must be between 0% and 60%");

export const plateHeatExchangerInputSchema = z
  .object({
    application: z
      .enum(PLATE_HX_APPLICATIONS)
      .optional()
      .describe(
        'HVAC application mode ("waterside_economizer", "hydronic_isolation", "district_energy", "domestic_hot_water", "custom"; default "hydronic_isolation").',
      ),
    hot_fluid: z
      .enum(PLATE_HX_FLUIDS)
      .optional()
      .describe('Hot-side liquid ("water", "ethylene_glycol", "propylene_glycol"; default "water").'),
    hot_glycol_pct: glycolPctField
      .optional()
      .describe("Hot-side glycol weight percentage (0–60%). Must be 0 or omitted for water; > 0 for glycol."),
    cold_fluid: z
      .enum(PLATE_HX_FLUIDS)
      .optional()
      .describe('Cold-side liquid ("water", "ethylene_glycol", "propylene_glycol"; default "water").'),
    cold_glycol_pct: glycolPctField
      .optional()
      .describe("Cold-side glycol weight percentage (0–60%). Must be 0 or omitted for water; > 0 for glycol."),
    hot_entering_temp_f: tempF.describe("Hot-side entering fluid temperature T_h,in (°F)."),
    hot_leaving_temp_f: tempF
      .optional()
      .describe("Hot-side leaving fluid temperature T_h,out (°F). Solved from duty and hot_gpm if omitted."),
    cold_entering_temp_f: tempF.describe("Cold-side entering fluid temperature T_c,in (°F)."),
    cold_leaving_temp_f: tempF
      .optional()
      .describe("Cold-side leaving fluid temperature T_c,out (°F). Solved from duty and cold_gpm if omitted."),
    duty_mbh: z
      .number()
      .finite()
      .positive("Duty must be positive (MBH).")
      .optional()
      .describe("Thermal heat transfer duty in MBH (1,000 Btu/hr). Mutually exclusive with duty_tons."),
    duty_tons: z
      .number()
      .finite()
      .positive("Duty must be positive (tons).")
      .optional()
      .describe("Thermal heat transfer duty in refrigeration tons (1 ton = 12 MBH). Mutually exclusive with duty_mbh."),
    hot_gpm: z
      .number()
      .finite()
      .positive("Hot-side flow rate must be positive (GPM).")
      .optional()
      .describe("Hot-side flow rate in GPM. Solved from duty and hot_leaving_temp_f if omitted."),
    cold_gpm: z
      .number()
      .finite()
      .positive("Cold-side flow rate must be positive (GPM).")
      .optional()
      .describe("Cold-side flow rate in GPM. Solved from duty and cold_leaving_temp_f if omitted."),
    clean_u_btuh_sf_f: z
      .number()
      .finite()
      .positive("Clean overall heat transfer coefficient U_clean must be positive (Btu/(hr·ft²·°F)).")
      .max(5000, "Clean U exceeds physical plate-and-frame liquid range (5,000 Btu/(hr·ft²·°F)).")
      .optional()
      .describe("Clean overall heat transfer coefficient U_clean in Btu/(hr·ft²·°F) (default 1,000 water-water, 750 glycol-water)."),
    hot_fouling_rf: z
      .number()
      .finite()
      .nonnegative("Hot-side fouling resistance must be >= 0 (hr·ft²·°F/Btu).")
      .max(0.02, "Hot-side fouling resistance exceeds 0.02 hr·ft²·°F/Btu.")
      .optional()
      .describe("Hot-side AHRI 400 / TEMA fouling resistance in hr·ft²·°F/Btu (default 0.00010 closed loop)."),
    cold_fouling_rf: z
      .number()
      .finite()
      .nonnegative("Cold-side fouling resistance must be >= 0 (hr·ft²·°F/Btu).")
      .max(0.02, "Cold-side fouling resistance exceeds 0.02 hr·ft²·°F/Btu.")
      .optional()
      .describe("Cold-side AHRI 400 / TEMA fouling resistance in hr·ft²·°F/Btu (default 0.00025 open condenser/DHW, 0.00010 closed loop)."),
    surface_margin_pct: z
      .number()
      .finite()
      .min(0, "Surface margin must be >= 0%.")
      .max(100, "Surface margin must be <= 100%.")
      .optional()
      .describe("Surface area overdesign margin percentage (default 10%)."),
    effective_area_per_plate_sf: z
      .number()
      .finite()
      .positive("Effective area per plate must be positive (ft²).")
      .max(60, "Effective area per plate exceeds 60 ft².")
      .optional()
      .describe("Effective heat-transfer surface area per thermal plate in ft² (default 6.0 ft²/plate)."),
    provided_surface_area_sf: z
      .number()
      .finite()
      .positive("Provided surface area must be positive (ft²).")
      .optional()
      .describe("Optional provided heat-transfer surface area (ft²) to verify against required fouled design area."),
    hot_nozzle_in: z
      .number()
      .finite()
      .positive("Hot nozzle nominal size must be positive (in).")
      .max(36, "Hot nozzle nominal size exceeds 36 in.")
      .optional()
      .describe("Optional hot-side port nozzle nominal pipe diameter (in). Auto-sized <= 15 fps if omitted."),
    cold_nozzle_in: z
      .number()
      .finite()
      .positive("Cold nozzle nominal size must be positive (in).")
      .max(36, "Cold nozzle nominal size exceeds 36 in.")
      .optional()
      .describe("Optional cold-side port nozzle nominal pipe diameter (in). Auto-sized <= 15 fps if omitted."),
    max_head_loss_ft: z
      .number()
      .finite()
      .positive("Maximum allowable hydraulic head loss must be positive (ft).")
      .optional()
      .describe("Maximum allowable hydraulic head loss per side in ft w.g. Set the project's own limit here; the default 25.0 ft (10.8 psi) is not a code limit."),
    max_nozzle_velocity_fps: z
      .number()
      .finite()
      .positive("Maximum allowable nozzle velocity must be positive (fps).")
      .optional()
      .describe("Maximum allowable port nozzle velocity in ft/s (default 15.0 fps)."),
    max_approach_f: z
      .number()
      .finite()
      .positive("Maximum allowable approach temperature must be positive (°F).")
      .optional()
      .describe(
        "Maximum allowable approach temperature in °F. For waterside_economizer it is tested at the cold end, chilled water leaving minus tower water entering (default 3.0 °F, a design guideline); every other application tests the closest approach and has no default.",
      ),
    mark: trimmedText(80).optional().describe('Optional equipment mark for reporting (e.g. "HX-1").'),
    basis: trimmedText(400).optional().describe("Optional project design basis note."),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hotFluid = data.hot_fluid ?? "water";
    const coldFluid = data.cold_fluid ?? "water";
    const hotGlycol = data.hot_glycol_pct ?? 0;
    const coldGlycol = data.cold_glycol_pct ?? 0;

    if (hotFluid === "water" && hotGlycol > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hot_glycol_pct"],
        message: 'hot_glycol_pct must be 0 or omitted when hot_fluid is "water".',
      });
    }
    if (hotFluid !== "water" && hotGlycol <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hot_glycol_pct"],
        message: `hot_glycol_pct must be > 0% when hot_fluid is "${hotFluid}".`,
      });
    }
    if (coldFluid === "water" && coldGlycol > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cold_glycol_pct"],
        message: 'cold_glycol_pct must be 0 or omitted when cold_fluid is "water".',
      });
    }
    if (coldFluid !== "water" && coldGlycol <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cold_glycol_pct"],
        message: `cold_glycol_pct must be > 0% when cold_fluid is "${coldFluid}".`,
      });
    }

    if (data.duty_mbh !== undefined && data.duty_tons !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["duty_tons"],
        message: "Provide either duty_mbh or duty_tons, not both.",
      });
    }

    // Second-Law thermodynamics: hot entering must exceed cold entering.
    if (data.hot_entering_temp_f <= data.cold_entering_temp_f) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hot_entering_temp_f"],
        message: `Second-Law violation: hot_entering_temp_f (${data.hot_entering_temp_f} °F) must be strictly greater than cold_entering_temp_f (${data.cold_entering_temp_f} °F).`,
      });
      return;
    }

    if (data.hot_leaving_temp_f !== undefined) {
      if (data.hot_leaving_temp_f >= data.hot_entering_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["hot_leaving_temp_f"],
          message: `Second-Law violation: hot_leaving_temp_f (${data.hot_leaving_temp_f} °F) must be strictly less than hot_entering_temp_f (${data.hot_entering_temp_f} °F).`,
        });
      }
      if (data.hot_leaving_temp_f <= data.cold_entering_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["hot_leaving_temp_f"],
          message: `Second-Law temperature crossover: hot_leaving_temp_f (${data.hot_leaving_temp_f} °F) cannot be <= cold_entering_temp_f (${data.cold_entering_temp_f} °F).`,
        });
      }
    }

    if (data.cold_leaving_temp_f !== undefined) {
      if (data.cold_leaving_temp_f <= data.cold_entering_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["cold_leaving_temp_f"],
          message: `Second-Law violation: cold_leaving_temp_f (${data.cold_leaving_temp_f} °F) must be strictly greater than cold_entering_temp_f (${data.cold_entering_temp_f} °F).`,
        });
      }
      if (data.cold_leaving_temp_f >= data.hot_entering_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["cold_leaving_temp_f"],
          message: `Second-Law temperature crossover: cold_leaving_temp_f (${data.cold_leaving_temp_f} °F) cannot be >= hot_entering_temp_f (${data.hot_entering_temp_f} °F).`,
        });
      }
    }

    // Check energy-balance completeness and solve any inferred leaving temperatures to guard crossovers.
    const explicitDutyBtuh =
      data.duty_mbh !== undefined
        ? data.duty_mbh * BTUH_PER_MBH
        : data.duty_tons !== undefined
          ? data.duty_tons * BTUH_PER_TON
          : null;

    const hotOut = data.hot_leaving_temp_f;
    const hotFlow = data.hot_gpm;
    const coldOut = data.cold_leaving_temp_f;
    const coldFlow = data.cold_gpm;
    const hasHotBoth = hotOut !== undefined && hotFlow !== undefined;
    const hasColdBoth = coldOut !== undefined && coldFlow !== undefined;

    if (explicitDutyBtuh === null && !hasHotBoth && !hasColdBoth) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["duty_mbh"],
        message: "Provide duty_mbh (or duty_tons), or specify both leaving temperature and GPM on at least one side to establish thermal duty.",
      });
      return;
    }

    let resolvedDutyBtuh = explicitDutyBtuh;
    if (resolvedDutyBtuh === null) {
      if (hotOut !== undefined && hotFlow !== undefined && hotOut < data.hot_entering_temp_f) {
        resolvedDutyBtuh = sideDutyBtuh("hot", hotFluid, hotGlycol, data.hot_entering_temp_f, hotOut, hotFlow);
      } else if (coldOut !== undefined && coldFlow !== undefined && coldOut > data.cold_entering_temp_f) {
        resolvedDutyBtuh = sideDutyBtuh("cold", coldFluid, coldGlycol, data.cold_entering_temp_f, coldOut, coldFlow);
      }
    }
    if (resolvedDutyBtuh === null || !Number.isFinite(resolvedDutyBtuh) || resolvedDutyBtuh <= 0) return;

    if (hotOut === undefined && hotFlow === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hot_leaving_temp_f"],
        message: "Provide hot_leaving_temp_f or hot_gpm so hot-side energy balance is determined.",
      });
    }
    if (coldOut === undefined && coldFlow === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cold_leaving_temp_f"],
        message: "Provide cold_leaving_temp_f or cold_gpm so cold-side energy balance is determined.",
      });
    }

    if (hotOut !== undefined && hotFlow !== undefined && hotOut < data.hot_entering_temp_f) {
      const qHot = sideDutyBtuh("hot", hotFluid, hotGlycol, data.hot_entering_temp_f, hotOut, hotFlow);
      const relErr = Math.abs(qHot - resolvedDutyBtuh) / Math.max(qHot, resolvedDutyBtuh);
      if (relErr > ENERGY_BALANCE_REL_LIMIT) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["hot_gpm"],
          message: `Hot-side energy balance mismatch: hot_gpm and hot_leaving_temp_f imply ${(qHot / 1000).toFixed(1)} MBH vs ${(resolvedDutyBtuh / 1000).toFixed(1)} MBH design duty (> 2% difference).`,
        });
      }
    }
    if (coldOut !== undefined && coldFlow !== undefined && coldOut > data.cold_entering_temp_f) {
      const qCold = sideDutyBtuh("cold", coldFluid, coldGlycol, data.cold_entering_temp_f, coldOut, coldFlow);
      const relErr = Math.abs(qCold - resolvedDutyBtuh) / Math.max(qCold, resolvedDutyBtuh);
      if (relErr > ENERGY_BALANCE_REL_LIMIT) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["cold_gpm"],
          message: `Cold-side energy balance mismatch: cold_gpm and cold_leaving_temp_f imply ${(qCold / 1000).toFixed(1)} MBH vs ${(resolvedDutyBtuh / 1000).toFixed(1)} MBH design duty (> 2% difference).`,
        });
      }
    }

    // Verify solved leaving temperatures do not cause Second-Law temperature crossover.
    if (data.hot_leaving_temp_f === undefined && data.hot_gpm !== undefined) {
      const solvedHotOut = solveLeavingTempF("hot", hotFluid, hotGlycol, data.hot_entering_temp_f, data.hot_gpm, resolvedDutyBtuh);
      if (solvedHotOut <= data.cold_entering_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["hot_gpm"],
          message: `Second-Law temperature crossover: solved hot_leaving_temp_f (${solvedHotOut.toFixed(2)} °F) is <= cold_entering_temp_f (${data.cold_entering_temp_f} °F). Increase hot_gpm or reduce duty.`,
        });
      }
    }
    if (data.cold_leaving_temp_f === undefined && data.cold_gpm !== undefined) {
      const solvedColdOut = solveLeavingTempF("cold", coldFluid, coldGlycol, data.cold_entering_temp_f, data.cold_gpm, resolvedDutyBtuh);
      if (solvedColdOut >= data.hot_entering_temp_f) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["cold_gpm"],
          message: `Second-Law temperature crossover: solved cold_leaving_temp_f (${solvedColdOut.toFixed(2)} °F) is >= hot_entering_temp_f (${data.hot_entering_temp_f} °F). Increase cold_gpm or reduce duty.`,
        });
      }
    }
  });

export type PlateHeatExchangerInput = z.infer<typeof plateHeatExchangerInputSchema>;

export interface PlateHxSideResult {
  readonly fluid: PlateHxFluid;
  readonly glycolPct: number;
  readonly enteringTempF: number;
  readonly leavingTempF: number;
  readonly meanTempF: number;
  readonly deltaTF: number;
  readonly gpm: number;
  readonly specificHeat: number;
  readonly specificGravity: number;
  readonly viscosityCp: number;
  readonly capacityRateBtuhF: number;
  readonly foulingRf: number;
  readonly foulingSource: string;
  readonly channels: number;
  readonly flowPerChannelGpm: number;
  readonly channelVelocityFps: number;
  readonly channelReynolds: number;
  readonly frictionFactor: number;
  readonly channelHeadLossFt: number;
  readonly portHeadLossFt: number;
  readonly totalHeadLossFt: number;
  readonly totalHeadLossPsi: number;
  readonly nozzleNominalIn: number;
  readonly nozzleIdIn: number;
  readonly nozzleAutoSelected: boolean;
  readonly nozzleVelocityFps: number;
}

export interface PlateHeatExchangerResult {
  readonly mark: string | null;
  readonly basis: string | null;
  readonly application: PlateHxApplication;
  readonly dutyBtuh: number;
  readonly dutyMbh: number;
  readonly dutyTons: number;
  readonly hot: PlateHxSideResult;
  readonly cold: PlateHxSideResult;
  readonly thermal: {
    readonly terminalDtHotEndF: number;
    readonly terminalDtColdEndF: number;
    readonly closestApproachF: number;
    readonly maxApproachF: number | null;
    /** The end tested against `maxApproachF`. */
    readonly limitedApproachEnd: PlateHxApproachEnd;
    /** The approach at that end, °F. */
    readonly limitedApproachF: number;
    readonly lmtdF: number;
    readonly lmtdUsedLimit: boolean;
    readonly cMinBtuhF: number;
    readonly cMaxBtuhF: number;
    readonly capacityRateRatio: number;
    readonly effectiveness: number;
    readonly ntu: number;
    readonly ntuUsedBalancedLimit: boolean;
    readonly requiredUaBtuhF: number;
  };
  readonly surface: {
    readonly cleanU: number;
    readonly cleanUSource: string;
    readonly totalFoulingRf: number;
    readonly designU: number;
    readonly foulingDeratePct: number;
    readonly surfaceMarginPct: number;
    readonly cleanAreaSf: number;
    readonly fouledAreaSf: number;
    readonly requiredDesignAreaSf: number;
    readonly effectiveAreaPerPlateSf: number;
    readonly requiredThermalPlates: number;
    readonly thermalPlateCount: number;
    readonly totalPlateCount: number;
    readonly providedAreaSf: number;
    readonly providedAreaExplicit: boolean;
    readonly utilizationPct: number;
  };
  readonly limits: {
    readonly maxHeadLossFt: number;
    readonly maxNozzleVelocityFps: number;
    readonly maxApproachF: number | null;
    readonly minApproachF: number;
  };
  readonly compliance: {
    readonly secondLawOk: boolean;
    /** `minApproachOk` and `maxApproachOk` together. */
    readonly approachOk: boolean;
    readonly minApproachOk: boolean;
    readonly maxApproachOk: boolean;
    readonly surfaceAreaOk: boolean;
    readonly headLossOk: boolean;
    readonly nozzleVelocityOk: boolean;
    readonly overallPass: boolean;
  };
  readonly assumptions: readonly string[];
}

const CITE_AHRI_400 = [
  methodCite("AHRI Standard 400", "Performance rating of liquid-to-liquid plate-and-frame heat exchangers, fouling resistance, and surface overdesign"),
];
const CITE_ASHRAE_44 = [
  methodCite("ASHRAE Handbook—HVAC Systems and Equipment Ch. 44", "Counterflow LMTD, epsilon-NTU effectiveness, and chevron plate thermal/hydraulic sizing"),
];
const CITE_ASHRAE_31 = [
  methodCite("ASHRAE Handbook—Fundamentals Ch. 31", "Temperature- and concentration-adjusted specific heat, specific gravity, and viscosity for water and glycol solutions"),
];
const CITE_HEAD_LOSS_LIMIT = [
  methodCite("Plate heat exchanger head loss limit", "The stated limit per side, or 25 ft w.g. by default. A default, not a code limit"),
];

const CITE_APPROACH = [
  methodCite(
    "Plate heat exchanger approach guideline",
    "Closest end >= 1.0 degF; waterside economizer cold end <= 3.0 degF by default. Design guideline, not a code limit",
  ),
];

function roundTo(value: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
}

function nozzleIdForNominal(nominalIn: number): number {
  const found = STANDARD_NOZZLE_SIZES.find((s) => Math.abs(s.nominalIn - nominalIn) < 1e-6);
  if (found) return found.idIn;
  return nominalIn;
}

function nozzleVelocityFps(gpm: number, idIn: number): number {
  return (0.408498 * gpm) / (idIn * idIn);
}

function resolveNozzle(
  gpm: number,
  explicitNominalIn: number | undefined,
  maxVelocityFps: number,
): { readonly nominalIn: number; readonly idIn: number; readonly velocityFps: number; readonly autoSelected: boolean } {
  if (explicitNominalIn !== undefined) {
    const idIn = nozzleIdForNominal(explicitNominalIn);
    return {
      nominalIn: explicitNominalIn,
      idIn,
      velocityFps: nozzleVelocityFps(gpm, idIn),
      autoSelected: false,
    };
  }
  for (const size of STANDARD_NOZZLE_SIZES) {
    const vel = nozzleVelocityFps(gpm, size.idIn);
    if (vel <= maxVelocityFps) {
      return { nominalIn: size.nominalIn, idIn: size.idIn, velocityFps: vel, autoSelected: true };
    }
  }
  const largest = STANDARD_NOZZLE_SIZES[STANDARD_NOZZLE_SIZES.length - 1] ?? { nominalIn: 24, idIn: 22.626 };
  return {
    nominalIn: largest.nominalIn,
    idIn: largest.idIn,
    velocityFps: nozzleVelocityFps(gpm, largest.idIn),
    autoSelected: true,
  };
}

function defaultFoulingFor(application: PlateHxApplication, side: "hot" | "cold"): { readonly rf: number; readonly source: string } {
  if (application === "waterside_economizer") {
    return side === "cold"
      ? { rf: DEFAULT_FOULING_OPEN_RF, source: "Default open cooling tower condenser water (AHRI 400 / TEMA 0.00025)" }
      : { rf: DEFAULT_FOULING_CLOSED_RF, source: "Default closed chilled water loop (AHRI 400 / TEMA 0.00010)" };
  }
  if (application === "domestic_hot_water") {
    return side === "cold"
      ? { rf: DEFAULT_FOULING_OPEN_RF, source: "Default potable domestic water scaling (AHRI 400 / TEMA 0.00025)" }
      : { rf: DEFAULT_FOULING_CLOSED_RF, source: "Default closed boiler heating water (AHRI 400 / TEMA 0.00010)" };
  }
  return { rf: DEFAULT_FOULING_CLOSED_RF, source: "Default closed treated hydronic loop (AHRI 400 / TEMA 0.00010)" };
}

function solveHydraulicsForSide(
  gpm: number,
  props: FluidProperties,
  channels: number,
  effectiveAreaPerPlateSf: number,
  explicitNozzleIn: number | undefined,
  maxNozzleVelocityFps: number,
): {
  readonly flowPerChannelGpm: number;
  readonly channelVelocityFps: number;
  readonly channelReynolds: number;
  readonly frictionFactor: number;
  readonly channelHeadLossFt: number;
  readonly portHeadLossFt: number;
  readonly totalHeadLossFt: number;
  readonly totalHeadLossPsi: number;
  readonly nozzleNominalIn: number;
  readonly nozzleIdIn: number;
  readonly nozzleAutoSelected: boolean;
  readonly nozzleVelocityFps: number;
} {
  const plateWidthFt = Math.sqrt(effectiveAreaPerPlateSf / CHEVRON_ASPECT_RATIO);
  const plateLengthFt = plateWidthFt * CHEVRON_ASPECT_RATIO;
  const channelAreaFt2 = plateWidthFt * CHEVRON_GAP_FT;
  const hydraulicDiameterFt = (2 * CHEVRON_GAP_FT) / CHEVRON_ENLARGEMENT_FACTOR;

  const flowPerChannelGpm = gpm / channels;
  const channelVelocityFps = flowPerChannelGpm / (GPM_PER_CFS * channelAreaFt2);
  // Re = rho * V * D_h / mu, with rho = 62.37 * SG lb/ft^3 and mu = viscosityCp * 6.71969e-4 lb/(ft·s)
  const channelReynolds = Math.max(10, (92817 * props.specificGravity * channelVelocityFps * hydraulicDiameterFt) / props.viscosityCp);
  const frictionFactor = 4.0 / Math.pow(channelReynolds, 0.25);

  const velocityHeadChFt = (channelVelocityFps * channelVelocityFps) / (2 * GRAVITY_FT_S2);
  const channelHeadFluidFt = frictionFactor * (plateLengthFt / hydraulicDiameterFt) * velocityHeadChFt;

  const nozzle = resolveNozzle(gpm, explicitNozzleIn, maxNozzleVelocityFps);
  const portHeadFluidFt = PORT_MANIFOLD_LOSS_K * ((nozzle.velocityFps * nozzle.velocityFps) / (2 * GRAVITY_FT_S2));

  // Report equivalent ft of water (ft w.g.) and psi accounting for fluid specific gravity.
  const channelHeadLossFt = channelHeadFluidFt * props.specificGravity;
  const portHeadLossFt = portHeadFluidFt * props.specificGravity;
  const totalHeadLossFt = channelHeadLossFt + portHeadLossFt;
  const totalHeadLossPsi = totalHeadLossFt / FT_WATER_PER_PSI;

  return {
    flowPerChannelGpm,
    channelVelocityFps,
    channelReynolds,
    frictionFactor,
    channelHeadLossFt,
    portHeadLossFt,
    totalHeadLossFt,
    totalHeadLossPsi,
    nozzleNominalIn: nozzle.nominalIn,
    nozzleIdIn: nozzle.idIn,
    nozzleAutoSelected: nozzle.autoSelected,
    nozzleVelocityFps: nozzle.velocityFps,
  };
}

export function solvePlateHeatExchanger(input: PlateHeatExchangerInput): CalcOutput<PlateHeatExchangerResult> {
  const application: PlateHxApplication = input.application ?? "hydronic_isolation";
  const hotFluid: PlateHxFluid = input.hot_fluid ?? "water";
  const coldFluid: PlateHxFluid = input.cold_fluid ?? "water";
  const hotGlycolPct = hotFluid === "water" ? 0 : (input.hot_glycol_pct ?? 0);
  const coldGlycolPct = coldFluid === "water" ? 0 : (input.cold_glycol_pct ?? 0);

  // 1. Resolve thermal duty Q (Btu/hr) and any missing leaving temperature or flow rate.
  let dutyBtuh: number;
  if (input.duty_mbh !== undefined) {
    dutyBtuh = input.duty_mbh * BTUH_PER_MBH;
  } else if (input.duty_tons !== undefined) {
    dutyBtuh = input.duty_tons * BTUH_PER_TON;
  } else if (input.hot_leaving_temp_f !== undefined && input.hot_gpm !== undefined) {
    dutyBtuh = sideDutyBtuh("hot", hotFluid, hotGlycolPct, input.hot_entering_temp_f, input.hot_leaving_temp_f, input.hot_gpm);
  } else if (input.cold_leaving_temp_f !== undefined && input.cold_gpm !== undefined) {
    dutyBtuh = sideDutyBtuh(
      "cold",
      coldFluid,
      coldGlycolPct,
      input.cold_entering_temp_f,
      input.cold_leaving_temp_f,
      input.cold_gpm,
    );
  } else {
    throw new Error("Plate heat exchanger inputs must establish thermal duty via duty_mbh, duty_tons, or flow + leaving temperature.");
  }

  let hotLeavingTempF: number;
  if (input.hot_leaving_temp_f !== undefined) {
    hotLeavingTempF = input.hot_leaving_temp_f;
  } else if (input.hot_gpm !== undefined) {
    hotLeavingTempF = solveLeavingTempF("hot", hotFluid, hotGlycolPct, input.hot_entering_temp_f, input.hot_gpm, dutyBtuh);
  } else {
    throw new Error("Plate heat exchanger requires hot_leaving_temp_f or hot_gpm.");
  }

  let coldLeavingTempF: number;
  if (input.cold_leaving_temp_f !== undefined) {
    coldLeavingTempF = input.cold_leaving_temp_f;
  } else if (input.cold_gpm !== undefined) {
    coldLeavingTempF = solveLeavingTempF("cold", coldFluid, coldGlycolPct, input.cold_entering_temp_f, input.cold_gpm, dutyBtuh);
  } else {
    throw new Error("Plate heat exchanger requires cold_leaving_temp_f or cold_gpm.");
  }

  const hotMeanTempF = (input.hot_entering_temp_f + hotLeavingTempF) / 2;
  const coldMeanTempF = (input.cold_entering_temp_f + coldLeavingTempF) / 2;
  const hotProps = fluidPropertiesAt(hotFluid, hotGlycolPct, hotMeanTempF);
  const coldProps = fluidPropertiesAt(coldFluid, coldGlycolPct, coldMeanTempF);

  const hotDeltaTF = input.hot_entering_temp_f - hotLeavingTempF;
  const coldDeltaTF = coldLeavingTempF - input.cold_entering_temp_f;

  const hotGpm =
    input.hot_gpm !== undefined
      ? input.hot_gpm
      : dutyBtuh / (HYDRONIC_FACTOR * hotProps.specificGravity * hotProps.specificHeat * hotDeltaTF);
  const coldGpm =
    input.cold_gpm !== undefined
      ? input.cold_gpm
      : dutyBtuh / (HYDRONIC_FACTOR * coldProps.specificGravity * coldProps.specificHeat * coldDeltaTF);

  const dutyMbh = dutyBtuh / BTUH_PER_MBH;
  const dutyTons = dutyBtuh / BTUH_PER_TON;

  // 2. Counterflow LMTD, epsilon-NTU effectiveness, and approach temperatures.
  const terminalDtHotEndF = input.hot_entering_temp_f - coldLeavingTempF;
  const terminalDtColdEndF = hotLeavingTempF - input.cold_entering_temp_f;
  const closestApproachF = Math.min(terminalDtHotEndF, terminalDtColdEndF);
  const secondLawOk =
    input.hot_entering_temp_f > input.cold_entering_temp_f &&
    hotDeltaTF > 0 &&
    coldDeltaTF > 0 &&
    terminalDtHotEndF > 0 &&
    terminalDtColdEndF > 0;

  const lmtdUsedLimit = Math.abs(terminalDtHotEndF - terminalDtColdEndF) < L_HOPITAL_EPS;
  const lmtdF = lmtdUsedLimit
    ? (terminalDtHotEndF + terminalDtColdEndF) / 2
    : (terminalDtHotEndF - terminalDtColdEndF) / Math.log(terminalDtHotEndF / terminalDtColdEndF);

  const hotCapacityRate = HYDRONIC_FACTOR * hotProps.specificGravity * hotProps.specificHeat * hotGpm;
  const coldCapacityRate = HYDRONIC_FACTOR * coldProps.specificGravity * coldProps.specificHeat * coldGpm;
  const cMinBtuhF = Math.min(hotCapacityRate, coldCapacityRate);
  const cMaxBtuhF = Math.max(hotCapacityRate, coldCapacityRate);
  const capacityRateRatio = cMinBtuhF / cMaxBtuhF;

  const qMaxBtuh = cMinBtuhF * (input.hot_entering_temp_f - input.cold_entering_temp_f);
  const effectiveness = dutyBtuh / qMaxBtuh;
  const ntuUsedBalancedLimit = Math.abs(1 - capacityRateRatio) < L_HOPITAL_EPS;
  const ntu = ntuUsedBalancedLimit
    ? effectiveness / (1 - effectiveness)
    : (1 / (capacityRateRatio - 1)) * Math.log((effectiveness - 1) / (effectiveness * capacityRateRatio - 1));
  const requiredUaBtuhF = dutyBtuh / lmtdF;

  // 3. Clean vs fouled overall U-value, fouling derate, and plate area / plate count.
  const hasGlycol = hotGlycolPct > 0 || coldGlycolPct > 0;
  const cleanU = input.clean_u_btuh_sf_f ?? (hasGlycol ? DEFAULT_CLEAN_U_GLYCOL_BTUH_SF_F : DEFAULT_CLEAN_U_WATER_BTUH_SF_F);
  const cleanUSource =
    input.clean_u_btuh_sf_f !== undefined
      ? "Explicit user-specified clean U"
      : hasGlycol
        ? "Default glycol-water plate HX U_clean (750 Btu/(hr·ft²·°F), ASHRAE Ch. 44)"
        : "Default water-to-water plate HX U_clean (1,000 Btu/(hr·ft²·°F), ASHRAE Ch. 44)";

  const defaultHotFouling = defaultFoulingFor(application, "hot");
  const defaultColdFouling = defaultFoulingFor(application, "cold");
  const hotFoulingRf = input.hot_fouling_rf ?? defaultHotFouling.rf;
  const coldFoulingRf = input.cold_fouling_rf ?? defaultColdFouling.rf;
  const hotFoulingSource = input.hot_fouling_rf !== undefined ? "Explicit hot-side fouling resistance" : defaultHotFouling.source;
  const coldFoulingSource = input.cold_fouling_rf !== undefined ? "Explicit cold-side fouling resistance" : defaultColdFouling.source;

  const totalFoulingRf = hotFoulingRf + coldFoulingRf;
  const designU = 1 / (1 / cleanU + totalFoulingRf);
  const foulingDeratePct = (1 - designU / cleanU) * 100;

  const surfaceMarginPct = input.surface_margin_pct ?? DEFAULT_SURFACE_MARGIN_PCT;
  const effectiveAreaPerPlateSf = input.effective_area_per_plate_sf ?? DEFAULT_EFFECTIVE_AREA_PER_PLATE_SF;

  const cleanAreaSf = dutyBtuh / (cleanU * lmtdF);
  const fouledAreaSf = dutyBtuh / (designU * lmtdF);
  const requiredDesignAreaSf = fouledAreaSf * (1 + surfaceMarginPct / 100);
  const requiredThermalPlates = Math.max(1, Math.ceil(requiredDesignAreaSf / effectiveAreaPerPlateSf - 1e-9));

  const explicitProvidedArea = input.provided_surface_area_sf;
  const providedAreaExplicit = explicitProvidedArea !== undefined;
  const thermalPlateCount =
    explicitProvidedArea !== undefined
      ? Math.max(1, Math.round(explicitProvidedArea / effectiveAreaPerPlateSf))
      : requiredThermalPlates;
  const providedAreaSf =
    explicitProvidedArea !== undefined
      ? explicitProvidedArea
      : thermalPlateCount * effectiveAreaPerPlateSf;
  const totalPlateCount = thermalPlateCount + 2; // Active thermal plates + 2 outer end plates
  const totalChannels = totalPlateCount - 1;
  const hotChannels = Math.ceil(totalChannels / 2);
  const coldChannels = Math.max(1, Math.floor(totalChannels / 2));
  const surfaceAreaUtilizationPct = (requiredDesignAreaSf / providedAreaSf) * 100;

  // 4. Hydraulics: channel velocity, port nozzle sizing, and head loss checks.
  const maxHeadLossFt = input.max_head_loss_ft ?? DEFAULT_MAX_HEAD_LOSS_FT;
  const maxNozzleVelocityFps = input.max_nozzle_velocity_fps ?? DEFAULT_MAX_NOZZLE_VELOCITY_FPS;
  const maxApproachF =
    input.max_approach_f !== undefined
      ? input.max_approach_f
      : application === "waterside_economizer"
        ? DEFAULT_ECONOMIZER_MAX_APPROACH_F
        : null;

  const hotHyd = solveHydraulicsForSide(
    hotGpm,
    hotProps,
    hotChannels,
    effectiveAreaPerPlateSf,
    input.hot_nozzle_in,
    maxNozzleVelocityFps,
  );
  const coldHyd = solveHydraulicsForSide(
    coldGpm,
    coldProps,
    coldChannels,
    effectiveAreaPerPlateSf,
    input.cold_nozzle_in,
    maxNozzleVelocityFps,
  );

  // 5. Compliance flags.
  const limitedApproachEnd: PlateHxApproachEnd = application === "waterside_economizer" ? "cold_end" : "closest_end";
  const limitedApproachF = limitedApproachEnd === "cold_end" ? terminalDtColdEndF : closestApproachF;
  const minApproachOk = closestApproachF >= MIN_PRACTICAL_APPROACH_F - 1e-6;
  const maxApproachOk = maxApproachF === null || limitedApproachF <= maxApproachF + 1e-6;
  const approachOk = minApproachOk && maxApproachOk;
  const surfaceAreaOk = providedAreaSf >= requiredDesignAreaSf - 1e-6;
  const headLossOk = hotHyd.totalHeadLossFt <= maxHeadLossFt + 1e-6 && coldHyd.totalHeadLossFt <= maxHeadLossFt + 1e-6;
  const nozzleVelocityOk =
    hotHyd.nozzleVelocityFps <= maxNozzleVelocityFps + 1e-6 && coldHyd.nozzleVelocityFps <= maxNozzleVelocityFps + 1e-6;
  const overallPass = secondLawOk && approachOk && surfaceAreaOk && headLossOk && nozzleVelocityOk;

  // 6. Issues & engineering assumptions.
  const issues: CalcIssue[] = [];
  if (!minApproachOk) {
    issues.push({
      severity: "error",
      message: `Closest approach temperature (${closestApproachF.toFixed(2)} °F) is below minimum practical plate-and-frame approach (${MIN_PRACTICAL_APPROACH_F.toFixed(1)} °F).`,
      cite: CITE_ASHRAE_44,
    });
  }
  if (!maxApproachOk && maxApproachF !== null) {
    const subject =
      limitedApproachEnd === "cold_end"
        ? `Cold-end approach (chilled water leaving at ${hotLeavingTempF.toFixed(1)} °F minus tower water entering at ${input.cold_entering_temp_f.toFixed(1)} °F = ${limitedApproachF.toFixed(2)} °F)`
        : `Closest approach temperature (${limitedApproachF.toFixed(2)} °F)`;
    issues.push({
      severity: "error",
      message: `${subject} exceeds maximum allowable approach (${maxApproachF.toFixed(1)} °F) for ${application}.`,
      cite: CITE_APPROACH,
    });
  }
  if (!surfaceAreaOk) {
    issues.push({
      severity: "error",
      message: `Provided surface area (${providedAreaSf.toFixed(1)} ft²) is below required fouled design area (${requiredDesignAreaSf.toFixed(1)} ft² including ${surfaceMarginPct}% margin; utilization ${surfaceAreaUtilizationPct.toFixed(1)}%).`,
      cite: CITE_AHRI_400,
    });
  }
  if (!headLossOk) {
    issues.push({
      severity: "error",
      message: `Estimated plate hydraulic head loss (hot ${hotHyd.totalHeadLossFt.toFixed(2)} ft, cold ${coldHyd.totalHeadLossFt.toFixed(2)} ft) exceeds limit (${maxHeadLossFt.toFixed(1)} ft w.g.). Increase plate count, plate size, or nozzle diameter.`,
      cite: CITE_HEAD_LOSS_LIMIT,
    });
  }
  if (!nozzleVelocityOk) {
    issues.push({
      severity: "error",
      message: `Port nozzle velocity (hot ${hotHyd.nozzleVelocityFps.toFixed(2)} fps at ${hotHyd.nozzleNominalIn} in, cold ${coldHyd.nozzleVelocityFps.toFixed(2)} fps at ${coldHyd.nozzleNominalIn} in) exceeds ${maxNozzleVelocityFps.toFixed(1)} fps guideline.`,
      cite: CITE_AHRI_400,
    });
  }
  if (foulingDeratePct >= 30) {
    issues.push({
      severity: "warning",
      message: `Fouling resistance (total Rf = ${totalFoulingRf.toFixed(5)} hr·ft²·°F/Btu) derates overall U by ${foulingDeratePct.toFixed(1)}%; verify water treatment, strainer filtration, and plate cleaning allowance.`,
      cite: CITE_AHRI_400,
    });
  }

  const assumptions: string[] = [
    "Single-pass pure counterflow chevron plate-and-frame arrangement (Ft = 1.0).",
    `${cleanUSource}.`,
    `Hot-side fouling: ${hotFoulingRf.toFixed(5)} hr·ft²·°F/Btu (${hotFoulingSource}).`,
    `Cold-side fouling: ${coldFoulingRf.toFixed(5)} hr·ft²·°F/Btu (${coldFoulingSource}).`,
    `Surface area overdesign margin: ${surfaceMarginPct}% over fouled area; effective area ${effectiveAreaPerPlateSf.toFixed(2)} ft²/plate (+ 2 end plates).`,
    "Hydraulic head loss combines medium-chevron channel friction (f_D = 4.0 / Re^0.25) and port manifold losses (K = 1.4); confirm final plate pattern with manufacturer AHRI 400 certified selection software.",
  ];

  const steps: CalcStep[] = [
    {
      label: "Fluid properties and hydronic energy balance",
      detail: `Q = ${dutyMbh.toFixed(1)} MBH (${dutyTons.toFixed(1)} tons). Hot (${hotFluid}${hotGlycolPct > 0 ? ` ${hotGlycolPct}%` : ""}, Tm=${hotMeanTempF.toFixed(1)} °F): cp=${hotProps.specificHeat.toFixed(4)}, SG=${hotProps.specificGravity.toFixed(4)}, ${hotGpm.toFixed(1)} GPM (${input.hot_entering_temp_f.toFixed(1)} -> ${hotLeavingTempF.toFixed(1)} °F). Cold (${coldFluid}${coldGlycolPct > 0 ? ` ${coldGlycolPct}%` : ""}, Tm=${coldMeanTempF.toFixed(1)} °F): cp=${coldProps.specificHeat.toFixed(4)}, SG=${coldProps.specificGravity.toFixed(4)}, ${coldGpm.toFixed(1)} GPM (${input.cold_entering_temp_f.toFixed(1)} -> ${coldLeavingTempF.toFixed(1)} °F).`,
      cite: CITE_ASHRAE_31,
    },
    {
      label: "Counterflow LMTD, effectiveness, and NTU",
      detail: `dT_hot_end = ${terminalDtHotEndF.toFixed(2)} °F, dT_cold_end = ${terminalDtColdEndF.toFixed(2)} °F -> LMTD = ${lmtdF.toFixed(3)} °F${lmtdUsedLimit ? " (L'Hopital balanced limit)" : ""}, closest approach = ${closestApproachF.toFixed(2)} °F. Cr = ${capacityRateRatio.toFixed(4)}, effectiveness = ${effectiveness.toFixed(4)}, NTU = ${ntu.toFixed(4)}${ntuUsedBalancedLimit ? " (balanced Cr = 1 limit)" : ""}.`,
      cite: CITE_ASHRAE_44,
    },
    {
      label: "Clean vs fouled overall U-value and plate surface area",
      detail: `U_clean = ${cleanU.toFixed(1)} -> U_design = ${designU.toFixed(2)} Btu/(hr·ft²·°F) (Rf_total = ${totalFoulingRf.toFixed(5)}, ${foulingDeratePct.toFixed(1)}% fouling derate). A_clean = ${cleanAreaSf.toFixed(1)} ft², A_fouled = ${fouledAreaSf.toFixed(1)} ft², A_design (+${surfaceMarginPct}%) = ${requiredDesignAreaSf.toFixed(1)} ft² vs provided ${providedAreaSf.toFixed(1)} ft² (${thermalPlateCount} thermal plates / ${totalPlateCount} total plates).`,
      cite: CITE_AHRI_400,
    },
    {
      label: "Channel hydraulics, port nozzle sizing, and head loss",
      detail: `Hot: ${hotChannels} channels (${hotHyd.channelVelocityFps.toFixed(2)} fps), ${hotHyd.nozzleNominalIn} in nozzle (${hotHyd.nozzleVelocityFps.toFixed(2)} fps), head loss = ${hotHyd.totalHeadLossFt.toFixed(2)} ft (${hotHyd.totalHeadLossPsi.toFixed(2)} psi). Cold: ${coldChannels} channels (${coldHyd.channelVelocityFps.toFixed(2)} fps), ${coldHyd.nozzleNominalIn} in nozzle (${coldHyd.nozzleVelocityFps.toFixed(2)} fps), head loss = ${coldHyd.totalHeadLossFt.toFixed(2)} ft (${coldHyd.totalHeadLossPsi.toFixed(2)} psi) vs ${maxHeadLossFt.toFixed(1)} ft limit.`,
      cite: CITE_ASHRAE_44,
    },
  ];

  // Strictly alphabetical snake_case keys with ZERO digits (secret-scan safe).
  const values: CalcValue[] = [
    { key: "overall_pass", label: "Overall plate heat exchanger sizing pass", value: overallPass, unit: null, cite: CITE_AHRI_400 },
    { key: "second_law_ok", label: "Second-Law thermodynamics check (no crossover)", value: secondLawOk, unit: null, cite: CITE_ASHRAE_44 },
    { key: "approach_ok", label: "Approach temperature check", value: approachOk, unit: null, cite: CITE_APPROACH },
    { key: "surface_area_ok", label: "Thermal surface area adequacy check", value: surfaceAreaOk, unit: null, cite: CITE_AHRI_400 },
    { key: "head_loss_ok", label: "Hydraulic head loss check", value: headLossOk, unit: null, cite: CITE_HEAD_LOSS_LIMIT },
    { key: "nozzle_velocity_ok", label: "Port nozzle velocity check", value: nozzleVelocityOk, unit: null, cite: CITE_AHRI_400 },
    { key: "duty_mbh", label: "Thermal duty (MBH)", value: roundTo(dutyMbh, 3), unit: "MBH", cite: CITE_AHRI_400 },
    { key: "duty_tons", label: "Thermal duty (tons)", value: roundTo(dutyTons, 3), unit: "ton_r", cite: CITE_AHRI_400 },
    { key: "hot_gpm", label: "Hot-side flow rate", value: roundTo(hotGpm, 2), unit: "gpm", cite: CITE_ASHRAE_31 },
    { key: "cold_gpm", label: "Cold-side flow rate", value: roundTo(coldGpm, 2), unit: "gpm", cite: CITE_ASHRAE_31 },
    { key: "hot_entering_temp_f", label: "Hot-side entering temperature", value: roundTo(input.hot_entering_temp_f, 2), unit: "degF", cite: CITE_AHRI_400 },
    { key: "hot_leaving_temp_f", label: "Hot-side leaving temperature", value: roundTo(hotLeavingTempF, 2), unit: "degF", cite: CITE_AHRI_400 },
    { key: "cold_entering_temp_f", label: "Cold-side entering temperature", value: roundTo(input.cold_entering_temp_f, 2), unit: "degF", cite: CITE_AHRI_400 },
    { key: "cold_leaving_temp_f", label: "Cold-side leaving temperature", value: roundTo(coldLeavingTempF, 2), unit: "degF", cite: CITE_AHRI_400 },
    { key: "hot_delta_t_f", label: "Hot-side temperature drop", value: roundTo(hotDeltaTF, 2), unit: "delta_degF", cite: CITE_AHRI_400 },
    { key: "cold_delta_t_f", label: "Cold-side temperature rise", value: roundTo(coldDeltaTF, 2), unit: "delta_degF", cite: CITE_AHRI_400 },
    { key: "hot_specific_heat", label: "Hot-side specific heat cp", value: roundTo(hotProps.specificHeat, 4), unit: "Btu/lb.degF", cite: CITE_ASHRAE_31 },
    { key: "hot_specific_gravity", label: "Hot-side specific gravity SG", value: roundTo(hotProps.specificGravity, 4), unit: "1", cite: CITE_ASHRAE_31 },
    { key: "cold_specific_heat", label: "Cold-side specific heat cp", value: roundTo(coldProps.specificHeat, 4), unit: "Btu/lb.degF", cite: CITE_ASHRAE_31 },
    { key: "cold_specific_gravity", label: "Cold-side specific gravity SG", value: roundTo(coldProps.specificGravity, 4), unit: "1", cite: CITE_ASHRAE_31 },
    { key: "terminal_dt_hot_end_f", label: "Hot-end terminal temperature difference", value: roundTo(terminalDtHotEndF, 3), unit: "delta_degF", cite: CITE_ASHRAE_44 },
    { key: "terminal_dt_cold_end_f", label: "Cold-end terminal temperature difference", value: roundTo(terminalDtColdEndF, 3), unit: "delta_degF", cite: CITE_ASHRAE_44 },
    { key: "closest_approach_f", label: "Closest approach temperature", value: roundTo(closestApproachF, 3), unit: "delta_degF", cite: CITE_ASHRAE_44 },
    { key: "lmtd_f", label: "Counterflow log mean temperature difference (LMTD)", value: roundTo(lmtdF, 3), unit: "delta_degF", cite: CITE_ASHRAE_44 },
    { key: "capacity_rate_ratio", label: "Heat capacity rate ratio Cr", value: roundTo(capacityRateRatio, 4), unit: "1", cite: CITE_ASHRAE_44 },
    { key: "effectiveness", label: "Thermal effectiveness epsilon", value: roundTo(effectiveness, 4), unit: "1", cite: CITE_ASHRAE_44 },
    { key: "ntu", label: "Number of transfer units (NTU)", value: roundTo(ntu, 4), unit: "1", cite: CITE_ASHRAE_44 },
    { key: "clean_u_value", label: "Clean overall heat transfer coefficient U_clean", value: roundTo(cleanU, 2), unit: "Btu/h.ft2.degF", cite: CITE_AHRI_400 },
    { key: "design_u_value", label: "Design fouled overall U-value U_design", value: roundTo(designU, 2), unit: "Btu/h.ft2.degF", cite: CITE_AHRI_400 },
    { key: "total_fouling_rf", label: "Total fouling resistance Rf", value: roundTo(totalFoulingRf, 6), unit: "h.ft2.degF/Btu", cite: CITE_AHRI_400 },
    { key: "fouling_derate_pct", label: "Fouling heat-transfer derating", value: roundTo(foulingDeratePct, 2), unit: "%", cite: CITE_AHRI_400 },
    { key: "clean_area_sf", label: "Required clean thermal surface area", value: roundTo(cleanAreaSf, 2), unit: "ft2", cite: CITE_AHRI_400 },
    { key: "fouled_area_sf", label: "Required fouled thermal surface area", value: roundTo(fouledAreaSf, 2), unit: "ft2", cite: CITE_AHRI_400 },
    { key: "required_design_area_sf", label: "Required design surface area (with margin)", value: roundTo(requiredDesignAreaSf, 2), unit: "ft2", cite: CITE_AHRI_400 },
    { key: "provided_area_sf", label: "Provided thermal surface area", value: roundTo(providedAreaSf, 2), unit: "ft2", cite: CITE_AHRI_400 },
    { key: "surface_area_utilization_pct", label: "Surface area utilization", value: roundTo(surfaceAreaUtilizationPct, 2), unit: "%", cite: CITE_AHRI_400 },
    { key: "thermal_plate_count", label: "Active thermal plate count", value: thermalPlateCount, unit: "ea", cite: CITE_ASHRAE_44 },
    { key: "total_plate_count", label: "Total plate count (including 2 end plates)", value: totalPlateCount, unit: "ea", cite: CITE_ASHRAE_44 },
    { key: "hot_channels", label: "Hot-side flow channels", value: hotChannels, unit: "ea", cite: CITE_ASHRAE_44 },
    { key: "cold_channels", label: "Cold-side flow channels", value: coldChannels, unit: "ea", cite: CITE_ASHRAE_44 },
    { key: "hot_channel_velocity_fps", label: "Hot-side channel velocity", value: roundTo(hotHyd.channelVelocityFps, 3), unit: "ft/s", cite: CITE_ASHRAE_44 },
    { key: "cold_channel_velocity_fps", label: "Cold-side channel velocity", value: roundTo(coldHyd.channelVelocityFps, 3), unit: "ft/s", cite: CITE_ASHRAE_44 },
    { key: "hot_nozzle_in", label: "Hot-side port nozzle nominal size", value: hotHyd.nozzleNominalIn, unit: "in", cite: CITE_AHRI_400 },
    { key: "cold_nozzle_in", label: "Cold-side port nozzle nominal size", value: coldHyd.nozzleNominalIn, unit: "in", cite: CITE_AHRI_400 },
    { key: "hot_nozzle_velocity_fps", label: "Hot-side port nozzle velocity", value: roundTo(hotHyd.nozzleVelocityFps, 2), unit: "ft/s", cite: CITE_AHRI_400 },
    { key: "cold_nozzle_velocity_fps", label: "Cold-side port nozzle velocity", value: roundTo(coldHyd.nozzleVelocityFps, 2), unit: "ft/s", cite: CITE_AHRI_400 },
    { key: "hot_head_loss_ft", label: "Hot-side hydraulic head loss (ft w.g.)", value: roundTo(hotHyd.totalHeadLossFt, 2), unit: "ft", cite: CITE_ASHRAE_44 },
    { key: "cold_head_loss_ft", label: "Cold-side hydraulic head loss (ft w.g.)", value: roundTo(coldHyd.totalHeadLossFt, 2), unit: "ft", cite: CITE_ASHRAE_44 },
    { key: "hot_head_loss_psi", label: "Hot-side hydraulic head loss (psi)", value: roundTo(hotHyd.totalHeadLossPsi, 2), unit: "psi", cite: CITE_ASHRAE_44 },
    { key: "cold_head_loss_psi", label: "Cold-side hydraulic head loss (psi)", value: roundTo(coldHyd.totalHeadLossPsi, 2), unit: "psi", cite: CITE_ASHRAE_44 },
  ];

  const detail: PlateHeatExchangerResult = {
    mark: input.mark ?? null,
    basis: input.basis ?? null,
    application,
    dutyBtuh,
    dutyMbh,
    dutyTons,
    hot: {
      fluid: hotFluid,
      glycolPct: hotGlycolPct,
      enteringTempF: input.hot_entering_temp_f,
      leavingTempF: hotLeavingTempF,
      meanTempF: hotMeanTempF,
      deltaTF: hotDeltaTF,
      gpm: hotGpm,
      specificHeat: hotProps.specificHeat,
      specificGravity: hotProps.specificGravity,
      viscosityCp: hotProps.viscosityCp,
      capacityRateBtuhF: hotCapacityRate,
      foulingRf: hotFoulingRf,
      foulingSource: hotFoulingSource,
      channels: hotChannels,
      ...hotHyd,
    },
    cold: {
      fluid: coldFluid,
      glycolPct: coldGlycolPct,
      enteringTempF: input.cold_entering_temp_f,
      leavingTempF: coldLeavingTempF,
      meanTempF: coldMeanTempF,
      deltaTF: coldDeltaTF,
      gpm: coldGpm,
      specificHeat: coldProps.specificHeat,
      specificGravity: coldProps.specificGravity,
      viscosityCp: coldProps.viscosityCp,
      capacityRateBtuhF: coldCapacityRate,
      foulingRf: coldFoulingRf,
      foulingSource: coldFoulingSource,
      channels: coldChannels,
      ...coldHyd,
    },
    thermal: {
      terminalDtHotEndF,
      terminalDtColdEndF,
      closestApproachF,
      maxApproachF,
      limitedApproachEnd,
      limitedApproachF,
      lmtdF,
      lmtdUsedLimit,
      cMinBtuhF,
      cMaxBtuhF,
      capacityRateRatio,
      effectiveness,
      ntu,
      ntuUsedBalancedLimit,
      requiredUaBtuhF,
    },
    surface: {
      cleanU,
      cleanUSource,
      totalFoulingRf,
      designU,
      foulingDeratePct,
      surfaceMarginPct,
      cleanAreaSf,
      fouledAreaSf,
      requiredDesignAreaSf,
      effectiveAreaPerPlateSf,
      requiredThermalPlates,
      thermalPlateCount,
      totalPlateCount,
      providedAreaSf,
      providedAreaExplicit,
      utilizationPct: surfaceAreaUtilizationPct,
    },
    limits: {
      maxHeadLossFt,
      maxNozzleVelocityFps,
      maxApproachF,
      minApproachF: MIN_PRACTICAL_APPROACH_F,
    },
    compliance: {
      secondLawOk,
      approachOk,
      minApproachOk,
      maxApproachOk,
      surfaceAreaOk,
      headLossOk,
      nozzleVelocityOk,
      overallPass,
    },
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const plateHeatExchangerCalc = defineCalc({
  id: PLATE_HEAT_EXCHANGER_CALC_ID,
  version: PLATE_HEAT_EXCHANGER_VERSION,
  domain: "mechanical",
  title: "Plate-and-frame liquid-to-liquid heat exchanger sizing (AHRI 400 / ASHRAE Ch. 44)",
  summary:
    "Counterflow plate-and-frame liquid-to-liquid heat exchanger thermal and hydraulic sizing per AHRI Standard 400 and ASHRAE HVAC Systems & Equipment Ch. 44: solves hydronic energy balance with water/ethylene-glycol/propylene-glycol property derating, Second-Law crossover guard, exact counterflow LMTD and epsilon-NTU effectiveness, clean vs fouled overall U-value, required thermal plate count, port nozzle sizing, and channel hydraulic head loss.",
  codeFamily: null,
  needsModel: false,
  input: plateHeatExchangerInputSchema,
  example: {
    application: "waterside_economizer",
    mark: "HX-1",
    basis: "500-ton waterside economizer, 2.0 °F cold-end approach",
    duty_tons: 500,
    hot_fluid: "water",
    hot_entering_temp_f: 56,
    hot_leaving_temp_f: 44,
    cold_fluid: "water",
    cold_entering_temp_f: 42,
    cold_leaving_temp_f: 54,
    hot_fouling_rf: 0.0001,
    cold_fouling_rf: 0.00025,
    surface_margin_pct: 10,
  },
  references: PLATE_HEAT_EXCHANGER_REFERENCES,
  run(input) {
    return solvePlateHeatExchanger(input);
  },
});

export const PLATE_HEAT_EXCHANGER_CALCS = [plateHeatExchangerCalc] as const;
