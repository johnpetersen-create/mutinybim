// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { CHILLER_PLANT_CALC_ID } from "./chiller-plant-id";
import { CHILLER_PLANT_REFERENCES } from "./chiller-plant-references";

/**
 * `mech.chiller_plant`: Commercial chiller plant sizing, AHRI 550/590 IPLV/NPLV
 * calculation, ASHRAE 90.1-2022 Table 6.8.1-3 minimum efficiency compliance
 * (Path A & Path B), evaporator (CHW) hydronic flow with optional propylene
 * glycol correction, condenser (CW) heat rejection and flow, and peak plant
 * electrical demand.
 *
 * Standards:
 * - ASHRAE Handbook—HVAC Systems and Equipment, Ch. 43 (Liquid-Chilling Systems)
 * - AHRI Standard 550/590 (I-P) (Performance Rating of Water-Chilling Packages)
 * - ANSI/ASHRAE/IES Standard 90.1-2022, Table 6.8.1-3 (Water-Chilling Packages
 *   — Minimum Efficiency Requirements, Path A & Path B)
 * - ASHRAE Handbook—Fundamentals (Physical Properties of Secondary Coolants —
 *   aqueous propylene glycol specific heat and specific gravity)
 */

export const CHILLER_TYPES = [
  "air_cooled_with_condenser",
  "water_cooled_positive_displacement",
  "water_cooled_centrifugal",
] as const;
export type ChillerType = (typeof CHILLER_TYPES)[number];

export const CHILLER_REDUNDANCY_MODES = ["N", "N+1", "2x67%", "3x50%"] as const;
export type ChillerRedundancy = (typeof CHILLER_REDUNDANCY_MODES)[number];

export const CHILLER_COMPLIANCE_PATHS = ["path_a", "path_b"] as const;
export type ChillerCompliancePath = (typeof CHILLER_COMPLIANCE_PATHS)[number];

export type ChillerEfficiencyInputMode =
  | "direct_kw_per_ton"
  | "direct_eer"
  | "four_point_kw_per_ton"
  | "four_point_eer";

export type ChillerRatingBasis = "IPLV" | "NPLV";

export const BTUH_PER_TON = 12_000;
export const MBH_PER_TON = 12;
export const BTUH_PER_KW = 3412.14;
export const KW_THERMAL_PER_TON = 12_000 / 3412.141633; // 3.516852842 kW/ton
export const WATER_FLOW_FACTOR = 500; // BTU/(h·gpm·°F)
const SQRT3 = Math.sqrt(3);
const TOL = 1e-9;

/** AHRI 550/590 standard part-load weighting factors (100%, 75%, 50%, 25%). */
export const AHRI_550_590_WEIGHTS = {
  load100: 0.01,
  load75: 0.42,
  load50: 0.45,
  load25: 0.12,
} as const;

export interface Ashrae901ChillerLimit {
  readonly chillerType: ChillerType;
  readonly capacityBracket: string;
  readonly compliancePath: ChillerCompliancePath;
  /** Metric used by ASHRAE 90.1-2022 Table 6.8.1-3 for this chiller type. */
  readonly metric: "eer" | "kw_per_ton";
  /** Minimum EER (air-cooled) or maximum kW/ton (water-cooled) at full load. */
  readonly flLimit: number;
  /** Minimum EER (air-cooled) or maximum kW/ton (water-cooled) for IPLV/NPLV. */
  readonly iplvLimit: number;
}

interface LimitTier {
  readonly maxExclusiveTons: number;
  readonly bracket: string;
  readonly pathA: { readonly fl: number; readonly iplv: number };
  readonly pathB: { readonly fl: number; readonly iplv: number };
}

/**
 * ANSI/ASHRAE/IES Standard 90.1-2022 Table 6.8.1-3 (I-P units):
 * - Air-cooled with condenser: minimum EER (higher is better)
 * - Water-cooled positive displacement & centrifugal: maximum kW/ton (lower is better)
 */
const AIR_COOLED_TIERS: readonly LimitTier[] = [
  { maxExclusiveTons: 150, bracket: "< 150 tons", pathA: { fl: 10.1, iplv: 13.7 }, pathB: { fl: 9.7, iplv: 15.8 } },
  { maxExclusiveTons: Number.POSITIVE_INFINITY, bracket: ">= 150 tons", pathA: { fl: 10.1, iplv: 14.0 }, pathB: { fl: 9.7, iplv: 16.1 } },
];

const WATER_COOLED_PD_TIERS: readonly LimitTier[] = [
  { maxExclusiveTons: 75, bracket: "< 75 tons", pathA: { fl: 0.75, iplv: 0.6 }, pathB: { fl: 0.78, iplv: 0.5 } },
  { maxExclusiveTons: 150, bracket: "75 to < 150 tons", pathA: { fl: 0.72, iplv: 0.56 }, pathB: { fl: 0.75, iplv: 0.49 } },
  { maxExclusiveTons: 300, bracket: "150 to < 300 tons", pathA: { fl: 0.66, iplv: 0.54 }, pathB: { fl: 0.68, iplv: 0.44 } },
  { maxExclusiveTons: 600, bracket: "300 to < 600 tons", pathA: { fl: 0.61, iplv: 0.52 }, pathB: { fl: 0.625, iplv: 0.41 } },
  { maxExclusiveTons: Number.POSITIVE_INFINITY, bracket: ">= 600 tons", pathA: { fl: 0.56, iplv: 0.5 }, pathB: { fl: 0.585, iplv: 0.38 } },
];

const WATER_COOLED_CENTRIFUGAL_TIERS: readonly LimitTier[] = [
  { maxExclusiveTons: 150, bracket: "< 150 tons", pathA: { fl: 0.61, iplv: 0.55 }, pathB: { fl: 0.695, iplv: 0.44 } },
  { maxExclusiveTons: 300, bracket: "150 to < 300 tons", pathA: { fl: 0.61, iplv: 0.55 }, pathB: { fl: 0.635, iplv: 0.4 } },
  { maxExclusiveTons: 400, bracket: "300 to < 400 tons", pathA: { fl: 0.56, iplv: 0.52 }, pathB: { fl: 0.595, iplv: 0.39 } },
  { maxExclusiveTons: 600, bracket: "400 to < 600 tons", pathA: { fl: 0.56, iplv: 0.5 }, pathB: { fl: 0.585, iplv: 0.38 } },
  { maxExclusiveTons: Number.POSITIVE_INFINITY, bracket: ">= 600 tons", pathA: { fl: 0.56, iplv: 0.5 }, pathB: { fl: 0.585, iplv: 0.38 } },
];

/** Look up ASHRAE 90.1-2022 Table 6.8.1-3 efficiency limits for a single chiller package. */
export function lookupAshrae901ChillerLimit(
  chillerType: ChillerType,
  perChillerTons: number,
  compliancePath: ChillerCompliancePath,
): Ashrae901ChillerLimit {
  const tiers =
    chillerType === "air_cooled_with_condenser"
      ? AIR_COOLED_TIERS
      : chillerType === "water_cooled_positive_displacement"
        ? WATER_COOLED_PD_TIERS
        : WATER_COOLED_CENTRIFUGAL_TIERS;
  const fallbackTier = tiers[tiers.length - 1];
  const tier = tiers.find((t) => perChillerTons < t.maxExclusiveTons) ?? fallbackTier;
  if (!tier) throw new Error(`Missing ASHRAE 90.1 tier for ${chillerType}`);
  const lim = compliancePath === "path_a" ? tier.pathA : tier.pathB;
  return {
    chillerType,
    capacityBracket: tier.bracket,
    compliancePath,
    metric: chillerType === "air_cooled_with_condenser" ? "eer" : "kw_per_ton",
    flLimit: lim.fl,
    iplvLimit: lim.iplv,
  };
}

/**
 * Aqueous propylene glycol properties near chilled water design temperatures
 * (~45–50 °F) from ASHRAE Handbook—Fundamentals (Secondary Coolants).
 * Piecewise linear interpolation across 0–50% by volume.
 */
const PG_TABLE: readonly { readonly pct: number; readonly sg: number; readonly cp: number }[] = [
  { pct: 0, sg: 1.0, cp: 1.0 },
  { pct: 10, sg: 1.008, cp: 0.97 },
  { pct: 20, sg: 1.017, cp: 0.94 },
  { pct: 30, sg: 1.026, cp: 0.916 },
  { pct: 40, sg: 1.034, cp: 0.876 },
  { pct: 50, sg: 1.041, cp: 0.834 },
];

export interface GlycolProperties {
  readonly glycolPct: number;
  readonly specificGravity: number;
  readonly specificHeatBtuLbF: number;
  /** Effective hydronic factor = 500 * sg * cp (BTU/(h·gpm·°F)). */
  readonly fluidFactor: number;
}

export function propyleneGlycolProperties(glycolPct: number): GlycolProperties {
  const clamped = Math.max(0, Math.min(50, glycolPct));
  for (let i = 0; i < PG_TABLE.length - 1; i++) {
    const a = PG_TABLE[i];
    const b = PG_TABLE[i + 1];
    if (!a || !b) continue;
    if (clamped <= b.pct) {
      const t = (clamped - a.pct) / (b.pct - a.pct);
      const sg = a.sg + t * (b.sg - a.sg);
      const cp = a.cp + t * (b.cp - a.cp);
      return {
        glycolPct: clamped,
        specificGravity: sg,
        specificHeatBtuLbF: cp,
        fluidFactor: WATER_FLOW_FACTOR * sg * cp,
      };
    }
  }
  const last = PG_TABLE[PG_TABLE.length - 1] ?? { pct: 50, sg: 1.041, cp: 0.834 };
  return {
    glycolPct: last.pct,
    specificGravity: last.sg,
    specificHeatBtuLbF: last.cp,
    fluidFactor: WATER_FLOW_FACTOR * last.sg * last.cp,
  };
}

/**
 * AHRI 550/590 Eq. 2 for kW/ton (lower is better):
 *   IPLV (kW/ton) = 1 / (0.01/A + 0.42/B + 0.45/C + 0.12/D)
 */
export function computeIplvKwPerTon(a: number, b: number, c: number, d: number): number {
  const { load100, load75, load50, load25 } = AHRI_550_590_WEIGHTS;
  return 1 / (load100 / a + load75 / b + load50 / c + load25 / d);
}

/**
 * AHRI 550/590 Eq. 1 for EER or COP (higher is better):
 *   IPLV (EER or COP) = 0.01*A + 0.42*B + 0.45*C + 0.12*D
 */
export function computeIplvEer(a: number, b: number, c: number, d: number): number {
  const { load100, load75, load50, load25 } = AHRI_550_590_WEIGHTS;
  return load100 * a + load75 * b + load50 * c + load25 * d;
}

export const chillerPlantInputSchema = z
  .object({
    design_cooling_tons: z.number().positive().max(100_000).optional().describe("Gross building design cooling load in refrigeration tons (1 ton = 12 MBH). Provide either design_cooling_tons or design_cooling_mbh."),
    design_cooling_mbh: z.number().positive().max(1_200_000).optional().describe("Gross building design cooling load in MBH (1,000 BTU/h). Converted via 12 MBH/ton. Provide either design_cooling_tons or design_cooling_mbh."),
    diversity_factor: z.number().min(0.5).max(1.0).default(1.0).describe("Block load diversity factor (0.50 to 1.00, default 1.00). Net design load = gross load x diversity_factor."),
    redundancy: z.enum(CHILLER_REDUNDANCY_MODES).default("N").describe('Plant redundancy scheme: "N" (no standby), "N+1" (1 standby unit), "2x67%" (two 67% units), or "3x50%" (three 50% units).'),
    chiller_count: z.number().int().min(1).max(20).optional().describe('Total installed chillers (optional). For "N+1", must be >= 2 (default 3 = 2 active + 1 standby). For "2x67%" must be 2; for "3x50%" must be 3.'),
    per_chiller_tons: z.number().positive().max(25_000).optional().describe("Explicit selected nominal capacity per chiller in tons. Omit to auto-size from net design load and redundancy mode."),
    chiller_type: z.enum(CHILLER_TYPES).describe("ASHRAE 90.1-2022 Table 6.8.1-3 water-chilling package category."),
    compliance_path: z.enum(CHILLER_COMPLIANCE_PATHS).default("path_a").describe('ASHRAE 90.1-2022 Table 6.8.1-3 compliance path: "path_a" (full-load optimized) or "path_b" (VSD / part-load optimized).'),
    full_load_kw_per_ton: z.number().positive().max(5).optional().describe("Full-load (100%) chiller efficiency in kW/ton (direct kW/ton mode; pair with iplv_kw_per_ton)."),
    iplv_kw_per_ton: z.number().positive().max(5).optional().describe("Integrated or Non-Standard Part-Load Value in kW/ton (direct kW/ton mode; pair with full_load_kw_per_ton)."),
    full_load_eer: z.number().positive().max(60).optional().describe("Full-load (100%) chiller efficiency in EER (Btu/(W·h)) (direct EER mode; pair with iplv_eer)."),
    iplv_eer: z.number().positive().max(80).optional().describe("Integrated or Non-Standard Part-Load Value in EER (direct EER mode; pair with full_load_eer)."),
    kw_per_ton_100: z.number().positive().max(5).optional().describe("AHRI 550/590 point A (100% load) rating in kW/ton (4-point kW/ton mode)."),
    kw_per_ton_75: z.number().positive().max(5).optional().describe("AHRI 550/590 point B (75% load) rating in kW/ton (4-point kW/ton mode)."),
    kw_per_ton_50: z.number().positive().max(5).optional().describe("AHRI 550/590 point C (50% load) rating in kW/ton (4-point kW/ton mode)."),
    kw_per_ton_25: z.number().positive().max(5).optional().describe("AHRI 550/590 point D (25% load) rating in kW/ton (4-point kW/ton mode)."),
    eer_100: z.number().positive().max(60).optional().describe("AHRI 550/590 point A (100% load) rating in EER (4-point EER mode)."),
    eer_75: z.number().positive().max(80).optional().describe("AHRI 550/590 point B (75% load) rating in EER (4-point EER mode)."),
    eer_50: z.number().positive().max(100).optional().describe("AHRI 550/590 point C (50% load) rating in EER (4-point EER mode)."),
    eer_25: z.number().positive().max(120).optional().describe("AHRI 550/590 point D (25% load) rating in EER (4-point EER mode)."),
    chw_supply_f: z.number().min(15).max(65).default(44).describe("Leaving chilled water supply temperature in °F (AHRI 550/590 standard = 44 °F)."),
    chw_return_f: z.number().min(20).max(85).default(56).describe("Entering chilled water return temperature in °F (default 56 °F -> 12 °F ΔT)."),
    glycol_pct: z.number().min(0).max(50).default(0).describe("Propylene glycol concentration in CHW loop, % by volume (0 to 50%, default 0% pure water)."),
    cw_entering_f: z.number().min(55).max(110).default(85).describe("Entering condenser water temperature in °F for water-cooled chillers (AHRI 550/590 standard = 85 °F)."),
    cw_leaving_f: z.number().min(60).max(125).default(95).describe("Leaving condenser water temperature in °F for water-cooled chillers (default 95 °F -> 10 °F ΔT)."),
    ambient_db_f: z.number().min(40).max(135).default(95).describe("Design outdoor ambient dry-bulb temperature in °F for air-cooled chillers (AHRI 550/590 standard = 95 °F)."),
    power_factor: z.number().min(0.5).max(1.0).optional().describe("Optional chiller power factor (0.50–1.00) to compute apparent power (kVA) and 3-phase amps."),
    voltage_v: z.number().min(120).max(15_000).optional().describe("Optional 3-phase line-to-line voltage (V, e.g. 480 or 4160) to compute 3-phase amps (requires power_factor)."),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.design_cooling_tons === undefined && v.design_cooling_mbh === undefined) {
      ctx.addIssue({ code: "custom", path: ["design_cooling_tons"], message: "Provide either design_cooling_tons or design_cooling_mbh." });
    }
    if (v.design_cooling_tons !== undefined && v.design_cooling_mbh !== undefined) {
      ctx.addIssue({ code: "custom", path: ["design_cooling_mbh"], message: "Provide either design_cooling_tons or design_cooling_mbh, not both." });
    }
    if (v.redundancy === "N+1" && v.chiller_count !== undefined && v.chiller_count < 2) {
      ctx.addIssue({ code: "custom", path: ["chiller_count"], message: 'Redundancy "N+1" requires chiller_count >= 2 (at least 1 active + 1 standby).' });
    }
    if (v.redundancy === "2x67%" && v.chiller_count !== undefined && v.chiller_count !== 2) {
      ctx.addIssue({ code: "custom", path: ["chiller_count"], message: 'Redundancy "2x67%" fixes chiller_count at 2.' });
    }
    if (v.redundancy === "3x50%" && v.chiller_count !== undefined && v.chiller_count !== 3) {
      ctx.addIssue({ code: "custom", path: ["chiller_count"], message: 'Redundancy "3x50%" fixes chiller_count at 3.' });
    }
    if (v.chw_return_f <= v.chw_supply_f) {
      ctx.addIssue({ code: "custom", path: ["chw_return_f"], message: "chw_return_f must be greater than chw_supply_f." });
    }
    if (v.chiller_type !== "air_cooled_with_condenser" && v.cw_leaving_f <= v.cw_entering_f) {
      ctx.addIssue({ code: "custom", path: ["cw_leaving_f"], message: "cw_leaving_f must be greater than cw_entering_f for water-cooled chillers." });
    }

    const hasDirectKw = v.full_load_kw_per_ton !== undefined || v.iplv_kw_per_ton !== undefined;
    const hasDirectEer = v.full_load_eer !== undefined || v.iplv_eer !== undefined;
    const has4PtKw =
      v.kw_per_ton_100 !== undefined || v.kw_per_ton_75 !== undefined || v.kw_per_ton_50 !== undefined || v.kw_per_ton_25 !== undefined;
    const has4PtEer =
      v.eer_100 !== undefined || v.eer_75 !== undefined || v.eer_50 !== undefined || v.eer_25 !== undefined;

    const modesUsed = [hasDirectKw, hasDirectEer, has4PtKw, has4PtEer].filter(Boolean).length;
    if (modesUsed === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["full_load_kw_per_ton"],
        message: "Provide efficiency ratings via (full_load_kw_per_ton + iplv_kw_per_ton), (full_load_eer + iplv_eer), 4-point kw_per_ton_100/75/50/25, or 4-point eer_100/75/50/25.",
      });
      return;
    }
    if (modesUsed > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["full_load_kw_per_ton"],
        message: "Provide only one efficiency input mode (direct kW/ton, direct EER, 4-point kW/ton, or 4-point EER).",
      });
      return;
    }
    if (hasDirectKw && (v.full_load_kw_per_ton === undefined || v.iplv_kw_per_ton === undefined)) {
      ctx.addIssue({ code: "custom", path: ["iplv_kw_per_ton"], message: "Direct kW/ton mode requires both full_load_kw_per_ton and iplv_kw_per_ton." });
    }
    if (hasDirectEer && (v.full_load_eer === undefined || v.iplv_eer === undefined)) {
      ctx.addIssue({ code: "custom", path: ["iplv_eer"], message: "Direct EER mode requires both full_load_eer and iplv_eer." });
    }
    if (has4PtKw && (v.kw_per_ton_100 === undefined || v.kw_per_ton_75 === undefined || v.kw_per_ton_50 === undefined || v.kw_per_ton_25 === undefined)) {
      ctx.addIssue({ code: "custom", path: ["kw_per_ton_100"], message: "4-point kW/ton mode requires all four points: kw_per_ton_100, kw_per_ton_75, kw_per_ton_50, kw_per_ton_25." });
    }
    if (has4PtEer && (v.eer_100 === undefined || v.eer_75 === undefined || v.eer_50 === undefined || v.eer_25 === undefined)) {
      ctx.addIssue({ code: "custom", path: ["eer_100"], message: "4-point EER mode requires all four points: eer_100, eer_75, eer_50, eer_25." });
    }
  });

export type ChillerPlantInput = z.input<typeof chillerPlantInputSchema>;
export type ChillerPlantParsedInput = z.output<typeof chillerPlantInputSchema>;

export interface ChillerPlantResult {
  readonly grossDesignTons: number;
  readonly grossDesignMbh: number;
  readonly diversityFactor: number;
  readonly netDesignTons: number;
  readonly netDesignMbh: number;
  readonly redundancy: ChillerRedundancy;
  readonly activeChillers: number;
  readonly standbyChillers: number;
  readonly totalChillers: number;
  readonly perChillerTons: number;
  readonly installedCapacityTons: number;
  readonly firmCapacityTons: number;
  readonly firmCapacityRatio: number;
  readonly installedCapacityRatio: number;
  readonly capacityAdequate: boolean;
  readonly chillerType: ChillerType;
  readonly compliancePath: ChillerCompliancePath;
  readonly efficiencyInputMode: ChillerEfficiencyInputMode;
  readonly ratingBasis: ChillerRatingBasis;
  readonly fullLoadKwPerTon: number;
  readonly iplvKwPerTon: number;
  readonly fullLoadEer: number;
  readonly iplvEer: number;
  readonly fullLoadCop: number;
  readonly iplvCop: number;
  readonly partLoadPointsKwPerTon: { readonly load100: number; readonly load75: number; readonly load50: number; readonly load25: number } | null;
  readonly limit: Ashrae901ChillerLimit;
  readonly flPasses: boolean;
  readonly iplvPasses: boolean;
  readonly passes: boolean;
  readonly perChillerKw: number;
  readonly peakKw: number;
  readonly installedKw: number;
  readonly powerFactor: number | null;
  readonly voltageV: number | null;
  readonly perChillerKva: number | null;
  readonly peakKva: number | null;
  readonly perChillerAmps3Ph: number | null;
  readonly peakAmps3Ph: number | null;
  readonly chwSupplyF: number;
  readonly chwReturnF: number;
  readonly chwDeltaTF: number;
  readonly glycol: GlycolProperties;
  readonly chwGpmPerTon: number;
  readonly perChillerChwGpm: number;
  readonly plantChwGpm: number;
  readonly heatRejBtuhPerTon: number;
  readonly perChillerHeatRejMbh: number;
  readonly plantHeatRejMbh: number;
  readonly cwEnteringF: number | null;
  readonly cwLeavingF: number | null;
  readonly cwDeltaTF: number | null;
  readonly cwGpmPerTon: number | null;
  readonly perChillerCwGpm: number | null;
  readonly plantCwGpm: number | null;
  readonly ambientDbF: number | null;
  readonly highAmbientDerateApplies: boolean;
}

export const CHILLER_TYPE_LABELS: Readonly<Record<ChillerType, string>> = {
  air_cooled_with_condenser: "Air-cooled with condenser",
  water_cooled_positive_displacement: "Water-cooled positive displacement (screw/scroll)",
  water_cooled_centrifugal: "Water-cooled centrifugal",
};

export const CHILLER_PLANT_BASIS_NOTE =
  "ASHRAE Handbook—HVAC Systems & Equipment Ch. 43 (heat rejection & hydronics), AHRI 550/590 (IPLV/NPLV 1%/42%/45%/12% weighting), and ANSI/ASHRAE/IES 90.1-2022 Table 6.8.1-3 (Path A & Path B minimum efficiency by per-chiller capacity).";

const CITE_CH43: Citation = methodCite("ASHRAE Handbook—HVAC Systems and Equipment", "Ch. 43, Liquid-Chilling Systems (plant sizing, redundancy, CHW/CW hydronics, heat rejection)");
const CITE_AHRI: Citation = methodCite("AHRI Standard 550/590 (I-P)", "Section 5.4.1.2, IPLV/NPLV 0.01/0.42/0.45/0.12 part-load weighting");
const CITE_901: Citation = {
  source: "code",
  code: "ANSI/ASHRAE/IES 90.1",
  edition: "2022",
  clause: "Table 6.8.1-3",
  detail: "Water-Chilling Packages — Minimum Efficiency Requirements (Path A & Path B)",
  text: "ANSI/ASHRAE/IES 90.1-2022 Table 6.8.1-3, Water-Chilling Packages — Minimum Efficiency Requirements (Path A & Path B)",
};
const CITE_GLYCOL: Citation = methodCite("ASHRAE Handbook—Fundamentals", "Physical Properties of Secondary Coolants (aqueous propylene glycol cp and sg)");
const CITE_ELEC: Citation = methodCite("Electrical Power Balance", "kW = tons x kW/ton; kVA = kW / PF; I_3ph = kVA x 1000 / (sqrt(3) x V)");

/** Pure deterministic solver shared by `CALC_POINT` and `CALC_SHEET_POINT`. */
export function runChillerPlant(input: ChillerPlantParsedInput): {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: ChillerPlantResult;
} {
  // 1. Cooling load & diversity
  const grossDesignTons =
    input.design_cooling_tons !== undefined
      ? input.design_cooling_tons
      : (input.design_cooling_mbh ?? 0) / MBH_PER_TON;
  const grossDesignMbh = grossDesignTons * MBH_PER_TON;
  const diversityFactor = input.diversity_factor;
  const netDesignTons = grossDesignTons * diversityFactor;
  const netDesignMbh = netDesignTons * MBH_PER_TON;

  // 2. Redundancy & unit sizing
  let activeChillers: number;
  let standbyChillers: number;
  let totalChillers: number;
  let autoPerChillerTons: number;

  switch (input.redundancy) {
    case "N": {
      totalChillers = input.chiller_count ?? 1;
      activeChillers = totalChillers;
      standbyChillers = 0;
      autoPerChillerTons = netDesignTons / activeChillers;
      break;
    }
    case "N+1": {
      totalChillers = input.chiller_count ?? 3;
      standbyChillers = 1;
      activeChillers = totalChillers - 1;
      autoPerChillerTons = netDesignTons / activeChillers;
      break;
    }
    case "2x67%": {
      totalChillers = 2;
      activeChillers = 2;
      standbyChillers = 0;
      autoPerChillerTons = netDesignTons * 0.67;
      break;
    }
    case "3x50%": {
      totalChillers = 3;
      activeChillers = 2;
      standbyChillers = 1;
      autoPerChillerTons = netDesignTons * 0.5;
      break;
    }
  }

  const perChillerTons = input.per_chiller_tons ?? autoPerChillerTons;
  const installedCapacityTons = totalChillers * perChillerTons;
  const firmCapacityTons = Math.max(0, totalChillers - 1) * perChillerTons;
  const firmCapacityRatio = firmCapacityTons / netDesignTons;
  const installedCapacityRatio = installedCapacityTons / netDesignTons;
  const capacityAdequate = installedCapacityTons >= netDesignTons * (1 - TOL);

  // 3. Efficiency & AHRI 550/590 IPLV/NPLV
  let efficiencyInputMode: ChillerEfficiencyInputMode;
  let fullLoadKwPerTon: number;
  let iplvKwPerTon: number;
  let fullLoadEer: number;
  let iplvEer: number;
  let partLoadPointsKwPerTon: { readonly load100: number; readonly load75: number; readonly load50: number; readonly load25: number } | null = null;

  if (input.full_load_kw_per_ton !== undefined && input.iplv_kw_per_ton !== undefined) {
    efficiencyInputMode = "direct_kw_per_ton";
    fullLoadKwPerTon = input.full_load_kw_per_ton;
    iplvKwPerTon = input.iplv_kw_per_ton;
    fullLoadEer = MBH_PER_TON / fullLoadKwPerTon;
    iplvEer = MBH_PER_TON / iplvKwPerTon;
  } else if (input.full_load_eer !== undefined && input.iplv_eer !== undefined) {
    efficiencyInputMode = "direct_eer";
    fullLoadEer = input.full_load_eer;
    iplvEer = input.iplv_eer;
    fullLoadKwPerTon = MBH_PER_TON / fullLoadEer;
    iplvKwPerTon = MBH_PER_TON / iplvEer;
  } else if (
    input.kw_per_ton_100 !== undefined &&
    input.kw_per_ton_75 !== undefined &&
    input.kw_per_ton_50 !== undefined &&
    input.kw_per_ton_25 !== undefined
  ) {
    efficiencyInputMode = "four_point_kw_per_ton";
    fullLoadKwPerTon = input.kw_per_ton_100;
    iplvKwPerTon = computeIplvKwPerTon(input.kw_per_ton_100, input.kw_per_ton_75, input.kw_per_ton_50, input.kw_per_ton_25);
    fullLoadEer = MBH_PER_TON / fullLoadKwPerTon;
    iplvEer = MBH_PER_TON / iplvKwPerTon;
    partLoadPointsKwPerTon = {
      load100: input.kw_per_ton_100,
      load75: input.kw_per_ton_75,
      load50: input.kw_per_ton_50,
      load25: input.kw_per_ton_25,
    };
  } else {
    const e100 = input.eer_100 ?? 12;
    const e75 = input.eer_75 ?? e100;
    const e50 = input.eer_50 ?? e100;
    const e25 = input.eer_25 ?? e100;
    efficiencyInputMode = "four_point_eer";
    fullLoadEer = e100;
    iplvEer = computeIplvEer(e100, e75, e50, e25);
    fullLoadKwPerTon = MBH_PER_TON / fullLoadEer;
    iplvKwPerTon = MBH_PER_TON / iplvEer;
    partLoadPointsKwPerTon = {
      load100: MBH_PER_TON / e100,
      load75: MBH_PER_TON / e75,
      load50: MBH_PER_TON / e50,
      load25: MBH_PER_TON / e25,
    };
  }

  const fullLoadCop = KW_THERMAL_PER_TON / fullLoadKwPerTon;
  const iplvCop = KW_THERMAL_PER_TON / iplvKwPerTon;

  // 4. ASHRAE 90.1-2022 Table 6.8.1-3 check (based on per-chiller capacity)
  const limit = lookupAshrae901ChillerLimit(input.chiller_type, perChillerTons, input.compliance_path);
  const flPasses =
    limit.metric === "eer" ? fullLoadEer >= limit.flLimit * (1 - TOL) : fullLoadKwPerTon <= limit.flLimit * (1 + TOL);
  const iplvPasses =
    limit.metric === "eer" ? iplvEer >= limit.iplvLimit * (1 - TOL) : iplvKwPerTon <= limit.iplvLimit * (1 + TOL);
  const passes = flPasses && iplvPasses && capacityAdequate;

  // 5. Electrical demand
  const perChillerKw = perChillerTons * fullLoadKwPerTon;
  const peakKw = netDesignTons * fullLoadKwPerTon;
  const installedKw = installedCapacityTons * fullLoadKwPerTon;
  const powerFactor = input.power_factor ?? null;
  const voltageV = input.voltage_v ?? null;
  const perChillerKva = powerFactor !== null ? perChillerKw / powerFactor : null;
  const peakKva = powerFactor !== null ? peakKw / powerFactor : null;
  const perChillerAmps3Ph = perChillerKva !== null && voltageV !== null ? (perChillerKva * 1000) / (SQRT3 * voltageV) : null;
  const peakAmps3Ph = peakKva !== null && voltageV !== null ? (peakKva * 1000) / (SQRT3 * voltageV) : null;

  // 6. Evaporator (CHW) hydronics with propylene glycol correction
  const chwSupplyF = input.chw_supply_f;
  const chwReturnF = input.chw_return_f;
  const chwDeltaTF = chwReturnF - chwSupplyF;
  const glycol = propyleneGlycolProperties(input.glycol_pct);
  const chwGpmPerTon = BTUH_PER_TON / (glycol.fluidFactor * chwDeltaTF);
  const perChillerChwGpm = perChillerTons * chwGpmPerTon;
  const plantChwGpm = netDesignTons * chwGpmPerTon;

  // 7. Heat rejection & Condenser (CW) hydronics
  const isAirCooled = input.chiller_type === "air_cooled_with_condenser";
  const heatRejBtuhPerTon = BTUH_PER_TON + fullLoadKwPerTon * BTUH_PER_KW;
  const perChillerHeatRejMbh = (perChillerTons * heatRejBtuhPerTon) / 1000;
  const plantHeatRejMbh = (netDesignTons * heatRejBtuhPerTon) / 1000;

  const cwEnteringF = isAirCooled ? null : input.cw_entering_f;
  const cwLeavingF = isAirCooled ? null : input.cw_leaving_f;
  const cwDeltaTF = isAirCooled ? null : input.cw_leaving_f - input.cw_entering_f;
  const cwGpmPerTon = cwDeltaTF !== null ? heatRejBtuhPerTon / (WATER_FLOW_FACTOR * cwDeltaTF) : null;
  const perChillerCwGpm = cwGpmPerTon !== null ? perChillerTons * cwGpmPerTon : null;
  const plantCwGpm = cwGpmPerTon !== null ? netDesignTons * cwGpmPerTon : null;

  const ambientDbF = isAirCooled ? input.ambient_db_f : null;
  const highAmbientDerateApplies = isAirCooled && input.ambient_db_f > 95;

  // 8. IPLV vs NPLV basis determination
  const isStandardRating =
    Math.abs(chwSupplyF - 44) < 1e-6 &&
    glycol.glycolPct === 0 &&
    (isAirCooled ? Math.abs(input.ambient_db_f - 95) < 1e-6 : Math.abs(input.cw_entering_f - 85) < 1e-6);
  const ratingBasis: ChillerRatingBasis = isStandardRating ? "IPLV" : "NPLV";

  const detail: ChillerPlantResult = {
    grossDesignTons,
    grossDesignMbh,
    diversityFactor,
    netDesignTons,
    netDesignMbh,
    redundancy: input.redundancy,
    activeChillers,
    standbyChillers,
    totalChillers,
    perChillerTons,
    installedCapacityTons,
    firmCapacityTons,
    firmCapacityRatio,
    installedCapacityRatio,
    capacityAdequate,
    chillerType: input.chiller_type,
    compliancePath: input.compliance_path,
    efficiencyInputMode,
    ratingBasis,
    fullLoadKwPerTon,
    iplvKwPerTon,
    fullLoadEer,
    iplvEer,
    fullLoadCop,
    iplvCop,
    partLoadPointsKwPerTon,
    limit,
    flPasses,
    iplvPasses,
    passes,
    perChillerKw,
    peakKw,
    installedKw,
    powerFactor,
    voltageV,
    perChillerKva,
    peakKva,
    perChillerAmps3Ph,
    peakAmps3Ph,
    chwSupplyF,
    chwReturnF,
    chwDeltaTF,
    glycol,
    chwGpmPerTon,
    perChillerChwGpm,
    plantChwGpm,
    heatRejBtuhPerTon,
    perChillerHeatRejMbh,
    plantHeatRejMbh,
    cwEnteringF,
    cwLeavingF,
    cwDeltaTF,
    cwGpmPerTon,
    perChillerCwGpm,
    plantCwGpm,
    ambientDbF,
    highAmbientDerateApplies,
  };

  // Issues & engineering warnings
  const issues: CalcIssue[] = [];
  if (!capacityAdequate) {
    issues.push({
      severity: "error",
      message: `Installed plant capacity (${round(installedCapacityTons, 1)} tons = ${totalChillers} x ${round(perChillerTons, 1)} tons) is below net design cooling load (${round(netDesignTons, 1)} tons).`,
      cite: [CITE_CH43],
    });
  }
  if (!flPasses) {
    const msg =
      limit.metric === "eer"
        ? `Full-load efficiency ${round(fullLoadEer, 3)} EER is below ASHRAE 90.1-2022 Table 6.8.1-3 ${input.compliance_path.toUpperCase()} minimum ${limit.flLimit.toFixed(3)} EER (${CHILLER_TYPE_LABELS[input.chiller_type]}, ${limit.capacityBracket}).`
        : `Full-load efficiency ${round(fullLoadKwPerTon, 4)} kW/ton exceeds ASHRAE 90.1-2022 Table 6.8.1-3 ${input.compliance_path.toUpperCase()} maximum ${limit.flLimit.toFixed(3)} kW/ton (${CHILLER_TYPE_LABELS[input.chiller_type]}, ${limit.capacityBracket}).`;
    issues.push({ severity: "error", message: msg, cite: [CITE_901] });
  }
  if (!iplvPasses) {
    const msg =
      limit.metric === "eer"
        ? `${ratingBasis} efficiency ${round(iplvEer, 3)} EER is below ASHRAE 90.1-2022 Table 6.8.1-3 ${input.compliance_path.toUpperCase()} minimum ${limit.iplvLimit.toFixed(3)} EER (${CHILLER_TYPE_LABELS[input.chiller_type]}, ${limit.capacityBracket}).`
        : `${ratingBasis} efficiency ${round(iplvKwPerTon, 4)} kW/ton exceeds ASHRAE 90.1-2022 Table 6.8.1-3 ${input.compliance_path.toUpperCase()} maximum ${limit.iplvLimit.toFixed(3)} kW/ton (${CHILLER_TYPE_LABELS[input.chiller_type]}, ${limit.capacityBracket}).`;
    issues.push({ severity: "error", message: msg, cite: [CITE_901, CITE_AHRI] });
  }
  if (highAmbientDerateApplies) {
    issues.push({
      severity: "warning",
      message: `Design ambient dry-bulb (${round(input.ambient_db_f, 1)} °F) exceeds the AHRI 550/590 95 °F standard rating point. Verify manufacturer high-ambient capacity and efficiency derating.`,
      cite: [CITE_CH43, CITE_AHRI],
    });
  }
  if (chwSupplyF < 38 && glycol.glycolPct === 0) {
    issues.push({
      severity: "warning",
      message: `Leaving CHW supply temperature (${round(chwSupplyF, 1)} °F) is below 38 °F with 0% glycol. Add freeze-protection glycol or raise leaving CHW temperature.`,
      cite: [CITE_CH43, CITE_GLYCOL],
    });
  }
  if (voltageV !== null && powerFactor === null) {
    issues.push({
      severity: "warning",
      message: "voltage_v was provided without power_factor; 3-phase amps and kVA are left null instead of assuming a power factor.",
      cite: [CITE_ELEC],
    });
  }
  if (ratingBasis === "NPLV") {
    issues.push({
      severity: "info",
      message: "Operating conditions differ from AHRI 550/590 standard IPLV conditions (44 °F CHW water, 85 °F ECW or 95 °F ambient); ratings apply on an NPLV basis and ASHRAE 90.1 Table 6.8.1-3 K_adj non-standard adjustments may apply.",
      cite: [CITE_AHRI, CITE_901],
    });
  }

  const chwCite = glycol.glycolPct > 0 ? [CITE_CH43, CITE_GLYCOL] : [CITE_CH43];
  const values: CalcValue[] = [
    { key: "gross_tons", label: "Gross design cooling load", value: round(grossDesignTons, 2), unit: "ton_r", cite: [CITE_CH43] },
    { key: "net_tons", label: "Net design cooling load (after diversity)", value: round(netDesignTons, 2), unit: "ton_r", cite: [CITE_CH43] },
    { key: "active_chillers", label: "Active chillers", value: activeChillers, unit: "ea", cite: [CITE_CH43] },
    { key: "standby_chillers", label: "Standby chillers", value: standbyChillers, unit: "ea", cite: [CITE_CH43] },
    { key: "total_chillers", label: "Total installed chillers", value: totalChillers, unit: "ea", cite: [CITE_CH43] },
    { key: "per_chiller_tons", label: "Nominal capacity per chiller", value: round(perChillerTons, 2), unit: "ton_r", cite: [CITE_CH43] },
    { key: "installed_tons", label: "Total installed capacity", value: round(installedCapacityTons, 2), unit: "ton_r", cite: [CITE_CH43] },
    { key: "firm_tons", label: "Firm capacity (N-1 largest unit out)", value: round(firmCapacityTons, 2), unit: "ton_r", cite: [CITE_CH43] },
    { key: "firm_ratio", label: "Firm capacity ratio (firm / net load)", value: round(firmCapacityRatio, 4), unit: "ratio", cite: [CITE_CH43] },
    { key: "fl_kw_per_ton", label: "Full-load efficiency (kW/ton)", value: round(fullLoadKwPerTon, 4), unit: null, cite: [CITE_AHRI] },
    { key: "iplv_kw_per_ton", label: `${ratingBasis} efficiency (kW/ton)`, value: round(iplvKwPerTon, 4), unit: null, cite: [CITE_AHRI] },
    { key: "fl_eer", label: "Full-load EER (Btu/(W·h))", value: round(fullLoadEer, 3), unit: null, cite: [CITE_AHRI] },
    { key: "iplv_eer", label: `${ratingBasis} EER (Btu/(W·h))`, value: round(iplvEer, 3), unit: null, cite: [CITE_AHRI] },
    { key: "fl_cop", label: "Full-load COP", value: round(fullLoadCop, 3), unit: "ratio", cite: [CITE_AHRI] },
    { key: "iplv_cop", label: `${ratingBasis} COP`, value: round(iplvCop, 3), unit: "ratio", cite: [CITE_AHRI] },
    { key: "limit_fl", label: `ASHRAE 90.1-2022 FL limit (${limit.metric === "eer" ? "min EER" : "max kW/ton"})`, value: limit.flLimit, unit: null, cite: [CITE_901] },
    { key: "limit_iplv", label: `ASHRAE 90.1-2022 IPLV limit (${limit.metric === "eer" ? "min EER" : "max kW/ton"})`, value: limit.iplvLimit, unit: null, cite: [CITE_901] },
    { key: "fl_passes", label: "Full-load efficiency compliant", value: flPasses, unit: null, cite: [CITE_901] },
    { key: "iplv_passes", label: `${ratingBasis} efficiency compliant`, value: iplvPasses, unit: null, cite: [CITE_901, CITE_AHRI] },
    { key: "passes", label: "Overall chiller plant compliant", value: passes, unit: null, cite: [CITE_901, CITE_CH43] },
    { key: "rating_basis", label: "Part-load rating basis", value: ratingBasis, unit: null, cite: [CITE_AHRI] },
    { key: "per_chiller_kw", label: "Full-load power per chiller", value: round(perChillerKw, 2), unit: "kW", cite: [CITE_ELEC] },
    { key: "peak_kw", label: "Peak plant electrical demand (at net design load)", value: round(peakKw, 2), unit: "kW", cite: [CITE_ELEC] },
    { key: "peak_kva", label: "Peak plant apparent power", value: peakKva !== null ? round(peakKva, 2) : null, unit: "kVA", cite: [CITE_ELEC] },
    { key: "peak_amps_3ph", label: "Peak plant 3-phase current", value: peakAmps3Ph !== null ? round(peakAmps3Ph, 1) : null, unit: "A", cite: [CITE_ELEC] },
    { key: "chw_delta_t_f", label: "Evaporator CHW temperature rise (ΔT)", value: round(chwDeltaTF, 2), unit: "delta_degF", cite: [CITE_CH43] },
    { key: "chw_gpm_per_ton", label: "CHW unit flow rate (gpm/ton)", value: round(chwGpmPerTon, 4), unit: null, cite: chwCite },
    { key: "per_chiller_chw_gpm", label: "CHW flow per chiller", value: round(perChillerChwGpm, 2), unit: "gpm", cite: chwCite },
    { key: "plant_chw_gpm", label: "Plant design CHW flow", value: round(plantChwGpm, 2), unit: "gpm", cite: chwCite },
    { key: "heat_rej_btuh_ton", label: "Total heat rejection per ton (BTU/h/ton)", value: round(heatRejBtuhPerTon, 2), unit: null, cite: [CITE_CH43] },
    { key: "plant_heat_rej_mbh", label: "Plant design total heat rejection", value: round(plantHeatRejMbh, 2), unit: "MBH", cite: [CITE_CH43] },
    { key: "cw_delta_t_f", label: "Condenser CW temperature rise (ΔT)", value: cwDeltaTF !== null ? round(cwDeltaTF, 2) : null, unit: "delta_degF", cite: [CITE_CH43] },
    { key: "cw_gpm_per_ton", label: "CW unit flow rate (gpm/ton)", value: cwGpmPerTon !== null ? round(cwGpmPerTon, 4) : null, unit: null, cite: [CITE_CH43] },
    { key: "per_chiller_cw_gpm", label: "CW flow per chiller", value: perChillerCwGpm !== null ? round(perChillerCwGpm, 2) : null, unit: "gpm", cite: [CITE_CH43] },
    { key: "plant_cw_gpm", label: "Plant design CW flow", value: plantCwGpm !== null ? round(plantCwGpm, 2) : null, unit: "gpm", cite: [CITE_CH43] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Design load and redundancy sizing",
      detail: `Gross ${round(grossDesignTons, 1)} tons (${round(grossDesignMbh, 1)} MBH) x diversity ${round(diversityFactor, 3)} = ${round(netDesignTons, 1)} net tons; ${input.redundancy} -> ${totalChillers} chillers (${activeChillers} active + ${standbyChillers} standby) @ ${round(perChillerTons, 1)} tons each; installed ${round(installedCapacityTons, 1)} tons, firm (N-1) ${round(firmCapacityTons, 1)} tons (${round(firmCapacityRatio * 100, 1)}%).`,
      cite: [CITE_CH43],
    },
    {
      label: `AHRI 550/590 ${ratingBasis} and efficiency conversions`,
      detail:
        partLoadPointsKwPerTon !== null
          ? `4-point ratings (100/75/50/25%): ${round(partLoadPointsKwPerTon.load100, 3)} / ${round(partLoadPointsKwPerTon.load75, 3)} / ${round(partLoadPointsKwPerTon.load50, 3)} / ${round(partLoadPointsKwPerTon.load25, 3)} kW/ton -> ${ratingBasis} = 1/(0.01/A + 0.42/B + 0.45/C + 0.12/D) = ${round(iplvKwPerTon, 4)} kW/ton (${round(iplvEer, 2)} EER, COP ${round(iplvCop, 2)}); FL = ${round(fullLoadKwPerTon, 4)} kW/ton (${round(fullLoadEer, 2)} EER, COP ${round(fullLoadCop, 2)}).`
          : `FL = ${round(fullLoadKwPerTon, 4)} kW/ton (${round(fullLoadEer, 2)} EER, COP ${round(fullLoadCop, 2)}); ${ratingBasis} = ${round(iplvKwPerTon, 4)} kW/ton (${round(iplvEer, 2)} EER, COP ${round(iplvCop, 2)}).`,
      cite: [CITE_AHRI],
    },
    {
      label: "ASHRAE 90.1-2022 Table 6.8.1-3 compliance",
      detail: `${CHILLER_TYPE_LABELS[input.chiller_type]}, ${limit.capacityBracket}, ${input.compliance_path.toUpperCase()}: FL ${limit.metric === "eer" ? `${round(fullLoadEer, 3)} >= ${limit.flLimit.toFixed(3)} EER` : `${round(fullLoadKwPerTon, 4)} <= ${limit.flLimit.toFixed(3)} kW/ton`} (${flPasses ? "PASS" : "FAIL"}), ${ratingBasis} ${limit.metric === "eer" ? `${round(iplvEer, 3)} >= ${limit.iplvLimit.toFixed(3)} EER` : `${round(iplvKwPerTon, 4)} <= ${limit.iplvLimit.toFixed(3)} kW/ton`} (${iplvPasses ? "PASS" : "FAIL"}).`,
      cite: [CITE_901],
    },
    {
      label: "Evaporator (CHW) hydronics",
      detail: `CHW ${round(chwSupplyF, 1)}/${round(chwReturnF, 1)} °F (ΔT = ${round(chwDeltaTF, 1)} °F), ${round(glycol.glycolPct, 1)}% PG (sg = ${round(glycol.specificGravity, 3)}, cp = ${round(glycol.specificHeatBtuLbF, 3)}, factor = ${round(glycol.fluidFactor, 2)}) -> ${round(chwGpmPerTon, 3)} gpm/ton, ${round(perChillerChwGpm, 1)} gpm/chiller, ${round(plantChwGpm, 1)} gpm plant.`,
      cite: chwCite,
    },
    {
      label: "Heat rejection and condenser (CW) hydronics",
      detail:
        isAirCooled || cwDeltaTF === null || cwGpmPerTon === null || perChillerCwGpm === null || plantCwGpm === null
          ? `Heat rejection = 12,000 + ${round(fullLoadKwPerTon, 4)} x 3,412.14 = ${round(heatRejBtuhPerTon, 1)} BTU/h/ton (${round(plantHeatRejMbh, 1)} MBH plant). Air-cooled condenser (CW flow N/A; design ambient ${round(input.ambient_db_f, 1)} °F).`
          : `Heat rejection = 12,000 + ${round(fullLoadKwPerTon, 4)} x 3,412.14 = ${round(heatRejBtuhPerTon, 1)} BTU/h/ton (${round(plantHeatRejMbh, 1)} MBH plant); CW ${round(input.cw_entering_f, 1)}/${round(input.cw_leaving_f, 1)} °F (ΔT = ${round(cwDeltaTF, 1)} °F) -> ${round(cwGpmPerTon, 3)} gpm/ton, ${round(perChillerCwGpm, 1)} gpm/chiller, ${round(plantCwGpm, 1)} gpm plant.`,
      cite: [CITE_CH43],
    },
    {
      label: "Electrical demand",
      detail: `Per chiller ${round(perChillerKw, 1)} kW, peak design plant demand ${round(peakKw, 1)} kW (installed nameplate ${round(installedKw, 1)} kW)${peakKva !== null && powerFactor !== null ? `, ${round(peakKva, 1)} kVA at PF ${round(powerFactor, 2)}` : ""}${peakAmps3Ph !== null && voltageV !== null ? `, ${round(peakAmps3Ph, 1)} A 3-phase at ${voltageV} V` : ""}.`,
      cite: [CITE_ELEC],
    },
  ];

  return { values, steps, issues, detail };
}

export const chillerPlantCalc = defineCalc({
  id: CHILLER_PLANT_CALC_ID,
  version: "1.0.0",
  domain: "mechanical",
  title: "Commercial chiller plant sizing, IPLV/NPLV & ASHRAE 90.1-2022 compliance",
  summary:
    "Sizes a commercial chiller plant per ASHRAE Handbook—HVAC Systems & Equipment Ch. 43, computes AHRI 550/590 IPLV/NPLV from 4-point ratings or direct inputs, checks full-load and part-load compliance against ANSI/ASHRAE/IES 90.1-2022 Table 6.8.1-3 (Path A & Path B, air-cooled and water-cooled positive displacement or centrifugal), computes evaporator CHW flow with optional propylene glycol cp/sg correction, condenser heat rejection and CW flow, and peak electrical demand (kW, kVA, 3-phase amps).",
  codeFamily: null,
  needsModel: false,
  input: chillerPlantInputSchema,
  example: {
    design_cooling_tons: 1000,
    diversity_factor: 1.0,
    redundancy: "N+1",
    chiller_count: 3,
    chiller_type: "water_cooled_centrifugal",
    compliance_path: "path_b",
    kw_per_ton_100: 0.56,
    kw_per_ton_75: 0.44,
    kw_per_ton_50: 0.34,
    kw_per_ton_25: 0.28,
    chw_supply_f: 44,
    chw_return_f: 56,
    glycol_pct: 0,
    cw_entering_f: 85,
    cw_leaving_f: 95,
    power_factor: 0.92,
    voltage_v: 480,
  },
  references: CHILLER_PLANT_REFERENCES,
  run: (input) => runChillerPlant(input),
});
