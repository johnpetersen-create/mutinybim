// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { SENSIBLE_HEAT_FACTOR } from "./balance/makeup-air";
import { KITCHEN_HOOD_EXHAUST_CALC_ID, KITCHEN_HOOD_EXHAUST_VERSION } from "./kitchen-hood-exhaust-id";
import { KITCHEN_HOOD_EXHAUST_REFERENCES } from "./kitchen-hood-exhaust-references";

/**
 * Commercial kitchen exhaust hood, grease duct velocity, and makeup air balance
 * calculator (`mech.kitchen_hood_exhaust`, v1.0.0) per:
 * - IMC 2021 §506.3.4 (grease duct minimum velocity >= 500 fpm)
 * - IMC 2021 §507 (prescriptive exhaust airflow by hood type & duty)
 * - IMC 2021 §508.1 & §508.1.1 (makeup air balance and <= 10 °F tempering delta)
 * - NFPA 96 (welded black/stainless steel grease duct construction & transport velocity)
 * - ASHRAE Handbook—HVAC Applications Ch. 34 (1,500–2,000 fpm design duct velocity, 80–90% MUA)
 * - ASHRAE 90.1-2022 §6.5.7.1 (> 5,000 cfm commercial kitchen exhaust DCKV / transfer air trigger)
 *
 * Reuses `SENSIBLE_HEAT_FACTOR` (1.08) from `./balance/makeup-air` so makeup air
 * sensible heating/cooling loads share one source of truth across the Mechanical pack.
 */

export const KITCHEN_HOOD_TYPES = [
  "type_i_wall_canopy",
  "type_i_single_island",
  "type_i_double_island",
  "type_i_eyebrow",
  "type_i_backshelf",
  "type_ii_condensate_heat",
] as const;
export type KitchenHoodType = (typeof KITCHEN_HOOD_TYPES)[number];

export const COOKING_DUTY_CATEGORIES = [
  "light_duty",
  "medium_duty",
  "heavy_duty",
  "extra_heavy_duty",
] as const;
export type CookingDutyCategory = (typeof COOKING_DUTY_CATEGORIES)[number];

export const HOOD_TYPE_LABELS: Readonly<Record<KitchenHoodType, string>> = {
  type_i_wall_canopy: "Type I Wall-Mounted Canopy",
  type_i_single_island: "Type I Single-Island Canopy",
  type_i_double_island: "Type I Double-Island Canopy (per side)",
  type_i_eyebrow: "Type I Eyebrow",
  type_i_backshelf: "Type I Backshelf / Pass-Over",
  type_ii_condensate_heat: "Type II Condensate / Heat",
};

export const DUTY_CATEGORY_LABELS: Readonly<Record<CookingDutyCategory, string>> = {
  light_duty: "Light-Duty (ovens, steamers, kettles)",
  medium_duty: "Medium-Duty (griddles, fryers, ranges, braising pans)",
  heavy_duty: "Heavy-Duty (charbroilers, woks, upright broilers)",
  extra_heavy_duty: "Extra-Heavy-Duty (solid fuel: wood, charcoal, mesquite)",
};

/**
 * IMC 2021 §507 prescriptive minimum exhaust rates in cfm per linear
 * foot of hood length. `null` denotes a hood/duty pairing that is NOT PERMITTED
 * under IMC §507. Double-island canopy rates are per side (2 sides).
 */
export const IMC_TABLE_507_12_1_CFM_PER_FT: Readonly<
  Record<Exclude<KitchenHoodType, "type_ii_condensate_heat">, Readonly<Record<CookingDutyCategory, number | null>>>
> = {
  type_i_wall_canopy: { light_duty: 200, medium_duty: 300, heavy_duty: 400, extra_heavy_duty: 550 },
  type_i_single_island: { light_duty: 400, medium_duty: 500, heavy_duty: 600, extra_heavy_duty: 700 },
  type_i_double_island: { light_duty: 250, medium_duty: 300, heavy_duty: 400, extra_heavy_duty: 550 },
  type_i_eyebrow: { light_duty: 250, medium_duty: 250, heavy_duty: null, extra_heavy_duty: null },
  type_i_backshelf: { light_duty: 250, medium_duty: 300, heavy_duty: 400, extra_heavy_duty: null },
};

/** Type II condensate/heat hood prescriptive area rate (cfm/ft²) and linear floor (cfm/ft). */
export const TYPE_II_AREA_RATE_CFM_PER_SF = 100;
export const TYPE_II_MIN_RATE_CFM_PER_FT = 200;

/** @deprecated A panel alone provides no prescriptive credit. Use a tested listed rate. */
export const SIDE_PANEL_REDUCTION_FACTOR = 1;

/** IMC 2021 §506.3.4 / NFPA 96 mandatory minimum grease duct transport velocity (fpm). */
export const MIN_GREASE_DUCT_VELOCITY_FPM = 500;
/** ASHRAE Applications Ch. 34 preferred grease duct velocity range (fpm). */
export const PREFERRED_DUCT_VELOCITY_MIN_FPM = 1500;
export const PREFERRED_DUCT_VELOCITY_MAX_FPM = 2000;
export const TARGET_DUCT_VELOCITY_FPM = 1750;
/** Practical upper acoustic / friction velocity threshold (fpm). */
export const MAX_DUCT_VELOCITY_FPM = 2200;

/** IMC 2021 §508.1 / §508.1.1 makeup air balance and tempering limits. */
export const DEFAULT_MAKEUP_AIR_PCT = 85;
export const DEFAULT_KITCHEN_SPACE_TEMP_F = 75;
// Commercial exhaust requires replacement air. The domestic 400 cfm exception does not apply.
export const IMC_508_1_EXHAUST_THRESHOLD_CFM = 0;
export const IMC_508_1_1_MAX_TEMP_DIFF_F = 10;
export const RECOMMENDED_MIN_NEGATIVE_PCT = 10;
export const RECOMMENDED_MAX_NEGATIVE_PCT = 20;

/** ASHRAE 90.1-2022 §6.5.7.1 commercial kitchen exhaust DCKV / energy threshold (cfm). */
export const ASHRAE_90_1_DCKV_THRESHOLD_CFM = 5000;
export const BTU_PER_HR_PER_TON = 12_000;

const STANDARD_ROUND_DUCT_IN = [
  6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 48, 54, 60,
] as const;

const STANDARD_RECT_DIM_IN = [
  6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48, 52, 56, 60,
] as const;

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const kitchenHoodExhaustInputSchema = z
  .object({
    hood_name: trimmedText(160).optional().describe("Optional hood mark or name for reporting (e.g. 'KH-1 Main Cookline')."),
    basis: trimmedText(500).optional().describe("Optional design basis or equipment lineup note."),
    hood_type: z
      .enum(KITCHEN_HOOD_TYPES)
      .describe("Commercial kitchen hood type per IMC 2021 §507."),
    duty_category: z
      .enum(COOKING_DUTY_CATEGORIES)
      .describe("Cooking appliance duty category per IMC 2021 §507."),
    hood_length_ft: z
      .number()
      .finite()
      .positive("Hood length must be positive (ft).")
      .max(100, "Hood length must be <= 100 ft.")
      .describe("Hood capture length L in feet (> 0)."),
    hood_depth_ft: z
      .number()
      .finite()
      .positive("Hood depth must be positive (ft).")
      .max(20, "Hood depth must be <= 20 ft.")
      .describe("Hood capture depth D in feet (> 0)."),
    side_panels: z
      .boolean()
      .optional()
      .describe("Whether full side panels / end skirts are installed. For reduced airflow provide a listed rate for this configuration."),
    listed_exhaust_cfm_per_ft: z
      .number()
      .finite()
      .positive("UL 710 listed exhaust rate must be positive (cfm/ft).")
      .max(2000, "UL 710 listed exhaust rate must be <= 2,000 cfm/ft.")
      .optional()
      .describe("Optional UL 710 listed hood exhaust rate override in cfm/ft (per side for double-island hoods) per IMC §507 exception."),
    provided_exhaust_cfm: z
      .number()
      .finite()
      .positive("Provided exhaust airflow must be positive (cfm).")
      .max(200_000, "Provided exhaust airflow must be <= 200,000 cfm.")
      .optional()
      .describe("Optional scheduled/actual exhaust fan airflow (cfm) to verify against required exhaust and use for duct velocity & MUA balance."),
    provided_duct_width_in: z
      .number()
      .finite()
      .positive("Provided rectangular duct width must be positive (in.).")
      .max(120, "Provided duct width must be <= 120 in.")
      .optional()
      .describe("Optional rectangular grease duct interior width (in.). Provide with provided_duct_height_in."),
    provided_duct_height_in: z
      .number()
      .finite()
      .positive("Provided rectangular duct height must be positive (in.).")
      .max(120, "Provided duct height must be <= 120 in.")
      .optional()
      .describe("Optional rectangular grease duct interior height (in.). Provide with provided_duct_width_in."),
    provided_duct_dia_in: z
      .number()
      .finite()
      .positive("Provided round duct diameter must be positive (in.).")
      .max(120, "Provided duct diameter must be <= 120 in.")
      .optional()
      .describe("Optional round grease duct interior diameter (in.). Mutually exclusive with width/height."),
    makeup_air_pct: z
      .number()
      .finite()
      .min(0, "Makeup air percentage must be >= 0%.")
      .max(150, "Makeup air percentage must be <= 150%.")
      .optional()
      .describe("Target total replacement air percentage of design exhaust when direct_mua_cfm is omitted (default 85%; ASHRAE Ch. 34 typical 80–90%)."),
    transfer_air_cfm: z
      .number()
      .finite()
      .min(0, "Transfer air must be >= 0 cfm.")
      .max(200_000, "Transfer air must be <= 200,000 cfm.")
      .optional()
      .describe("Conditioned transfer air drawn from adjacent dining/occupied spaces (cfm, default 0)."),
    direct_mua_cfm: z
      .number()
      .finite()
      .min(0, "Direct makeup air must be >= 0 cfm.")
      .max(200_000, "Direct makeup air must be <= 200,000 cfm.")
      .optional()
      .describe("Explicit direct outdoor makeup air supplied by the MUA unit (cfm). Omit to auto-calculate from makeup_air_pct minus transfer_air_cfm."),
    kitchen_space_temp_f: z
      .number()
      .finite()
      .min(40, "Kitchen space temperature must be >= 40 °F.")
      .max(110, "Kitchen space temperature must be <= 110 °F.")
      .optional()
      .describe("Kitchen space design dry-bulb temperature (°F, default 75 °F) for IMC §508.1.1 10 °F differential check."),
    mua_supply_temp_f: z
      .number()
      .finite()
      .min(-40, "MUA supply temperature must be >= -40 °F.")
      .max(140, "MUA supply temperature must be <= 140 °F.")
      .optional()
      .describe("Delivered direct makeup air supply temperature (°F; defaults to kitchen_space_temp_f - 10 °F = 65 °F)."),
    outdoor_winter_db_f: z
      .number()
      .finite()
      .min(-60, "Outdoor winter dry-bulb must be >= -60 °F.")
      .max(100, "Outdoor winter dry-bulb must be <= 100 °F.")
      .optional()
      .describe("Outdoor winter heating design dry-bulb temperature (°F) to compute MUA tempering heating load (MBH)."),
    outdoor_summer_db_f: z
      .number()
      .finite()
      .min(40, "Outdoor summer dry-bulb must be >= 40 °F.")
      .max(140, "Outdoor summer dry-bulb must be <= 140 °F.")
      .optional()
      .describe("Outdoor summer cooling design dry-bulb temperature (°F) to compute MUA sensible cooling load (tons)."),
  })
  .strict()
  .superRefine((input, ctx) => {
    const hasW = input.provided_duct_width_in !== undefined;
    const hasH = input.provided_duct_height_in !== undefined;
    const hasDia = input.provided_duct_dia_in !== undefined;
    if (hasW !== hasH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: hasW ? ["provided_duct_height_in"] : ["provided_duct_width_in"],
        message: "Provide both provided_duct_width_in and provided_duct_height_in for a rectangular duct.",
      });
    }
    if ((hasW || hasH) && hasDia) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["provided_duct_dia_in"],
        message: "Provide either rectangular duct dimensions (width & height) or round provided_duct_dia_in, not both.",
      });
    }
  });

export type KitchenHoodExhaustInput = z.input<typeof kitchenHoodExhaustInputSchema>;
export type ParsedKitchenHoodExhaustInput = z.output<typeof kitchenHoodExhaustInputSchema>;

export type KitchenHoodStatus = "pass" | "fail";
export type DuctVelocityStatus = "pass" | "warning" | "fail" | "not_provided";
export type KitchenPressureState =
  | "negative_balanced"
  | "slightly_negative_tight"
  | "excessive_negative"
  | "positive_or_neutral"
  | "not_evaluated";

export interface RecommendedRectDuct {
  readonly widthIn: number;
  readonly heightIn: number;
  readonly label: string;
  readonly areaFt2: number;
  readonly velocityFpm: number;
  readonly aspectRatio: number;
}

export interface RecommendedRoundDuct {
  readonly diameterIn: number;
  readonly label: string;
  readonly areaFt2: number;
  readonly velocityFpm: number;
}

export interface KitchenHoodExhaustResult {
  readonly hoodName: string | null;
  readonly basis: string | null;
  readonly status: KitchenHoodStatus;
  readonly hood: {
    readonly hoodType: KitchenHoodType;
    readonly hoodTypeLabel: string;
    readonly isTypeI: boolean;
    readonly dutyCategory: CookingDutyCategory;
    readonly dutyCategoryLabel: string;
    readonly lengthFt: number;
    readonly depthFt: number;
    readonly areaFt2: number;
    readonly effectiveSides: 1 | 2;
    readonly sidePanels: boolean;
    readonly sidePanelReductionApplied: boolean;
    readonly listedRateCfmPerFt: number | null;
    readonly permitted: boolean;
  };
  readonly exhaust: {
    readonly prescriptiveRateCfmPerFt: number | null;
    readonly prescriptiveExhaustCfm: number | null;
    readonly governingBasis:
      | "imc_table_507_12_1"
      | "prescriptive_with_side_panels"
      | "ul_710_listed"
      | "type_ii_area_or_linear"
      | "not_permitted";
    readonly requiredExhaustCfm: number | null;
    readonly providedExhaustCfm: number | null;
    readonly designExhaustCfm: number | null;
    readonly exhaustCheckStatus: "pass" | "fail" | "not_evaluated";
    readonly exhaustMarginCfm: number | null;
  };
  readonly greaseDuct: {
    readonly constructionNote: string;
    readonly minVelocityFpm: number | null;
    readonly maxVelocityFpm: number;
    readonly providedShape: "rect" | "round" | null;
    readonly providedLabel: string | null;
    readonly providedAreaFt2: number | null;
    readonly providedVelocityFpm: number | null;
    readonly velocityStatus: DuctVelocityStatus;
    readonly recommendedRect: RecommendedRectDuct | null;
    readonly recommendedRound: RecommendedRoundDuct | null;
  };
  readonly makeupAir: {
    readonly requiredByCode: boolean;
    readonly targetMakeupAirPct: number;
    readonly directMuaCfm: number | null;
    readonly transferAirCfm: number;
    readonly totalMuaCfm: number | null;
    readonly totalMuaPct: number | null;
    readonly netNegativeCfm: number | null;
    readonly netNegativePct: number | null;
    readonly pressureState: KitchenPressureState;
    readonly kitchenSpaceTempF: number;
    readonly muaSupplyTempF: number;
    readonly muaTempDiffF: number;
    readonly temperingCompliant: boolean;
    readonly outdoorWinterDbF: number | null;
    readonly outdoorSummerDbF: number | null;
    readonly heatingLoadMbh: number | null;
    readonly coolingSensibleMbh: number | null;
    readonly coolingSensibleTons: number | null;
  };
  readonly energy: {
    readonly dckvThresholdCfm: number;
    readonly dckvAdvisory: boolean;
  };
  readonly assumptions: readonly string[];
}

const CITE_IMC_507 = [
  methodCite("IMC 2021 §507", "Commercial kitchen hood classification, duty categories, prescriptive minimum exhaust airflow (cfm/linear ft), side-panel and UL 710 listed hood exceptions"),
];
const CITE_IMC_506 = [
  methodCite("IMC 2021 §506.3.4 / NFPA 96", "Type I grease duct minimum air velocity (>= 500 fpm) and liquid-tight welded 16-ga carbon steel / 18-ga stainless steel construction"),
];
const CITE_ASHRAE_34 = [
  methodCite("ASHRAE Handbook—HVAC Applications Ch. 34", "Kitchen ventilation duct sizing (1,500–2,000 fpm preferred, <= 2,200 fpm upper bound) and makeup air balance (80–90% of exhaust)"),
];
const CITE_IMC_508 = [
  methodCite("IMC 2021 §508.1 & §508.1.1", "Commercial exhaust requires replacement air. Check the 10 °F differential or verify available HVAC capacity."),
];
const CITE_SENSIBLE = [
  methodCite("ASHRAE Handbook—Fundamentals, Psychrometrics", `Standard-air sensible load Q = ${SENSIBLE_HEAT_FACTOR} × cfm × ΔT (Btu/h), 12,000 Btu/h per ton`),
];
const CITE_ASHRAE_90_1 = [
  methodCite("ASHRAE 90.1-2022 §6.5.7.1", "Commercial kitchen exhaust systems > 5,000 cfm require transfer air, Demand-Controlled Kitchen Ventilation (DCKV), or energy recovery"),
];

function recommendRoundDuct(cfm: number): RecommendedRoundDuct {
  let best: RecommendedRoundDuct | null = null;
  let bestScore = Infinity;

  for (const d of STANDARD_ROUND_DUCT_IN) {
    const areaFt2 = (Math.PI * (d / 12) ** 2) / 4;
    const velocityFpm = cfm / areaFt2;
    const inPreferred = velocityFpm >= PREFERRED_DUCT_VELOCITY_MIN_FPM && velocityFpm <= PREFERRED_DUCT_VELOCITY_MAX_FPM;
    const inLegal = velocityFpm >= MIN_GREASE_DUCT_VELOCITY_FPM && velocityFpm <= MAX_DUCT_VELOCITY_FPM;
    const tierPenalty = inPreferred ? 0 : inLegal ? 10_000 : 1_000_000;
    const score = tierPenalty + Math.abs(velocityFpm - TARGET_DUCT_VELOCITY_FPM);
    if (score < bestScore) {
      bestScore = score;
      best = {
        diameterIn: d,
        label: `${d} in. dia.`,
        areaFt2: round(areaFt2, 4),
        velocityFpm: round(velocityFpm, 1),
      };
    }
  }
  return best ?? {
    diameterIn: 60,
    label: "60 in. dia.",
    areaFt2: round((Math.PI * 5 ** 2) / 4, 4),
    velocityFpm: round(cfm / ((Math.PI * 5 ** 2) / 4), 1),
  };
}

function recommendRectDuct(cfm: number): RecommendedRectDuct {
  let best: RecommendedRectDuct | null = null;
  let bestScore = Infinity;

  for (let hi = 0; hi < STANDARD_RECT_DIM_IN.length; hi++) {
    const h = STANDARD_RECT_DIM_IN[hi];
    if (h === undefined) continue;
    for (let wi = hi; wi < STANDARD_RECT_DIM_IN.length; wi++) {
      const w = STANDARD_RECT_DIM_IN[wi];
      if (w === undefined) continue;
      const aspectRatio = w / h;
      if (aspectRatio > 2.0) continue;
      const areaFt2 = (w * h) / 144;
      const velocityFpm = cfm / areaFt2;
      const inPreferred = velocityFpm >= PREFERRED_DUCT_VELOCITY_MIN_FPM && velocityFpm <= PREFERRED_DUCT_VELOCITY_MAX_FPM;
      const inLegal = velocityFpm >= MIN_GREASE_DUCT_VELOCITY_FPM && velocityFpm <= MAX_DUCT_VELOCITY_FPM;
      const tierPenalty = inPreferred ? 0 : inLegal ? 10_000 : 1_000_000;
      const score = tierPenalty + Math.abs(velocityFpm - TARGET_DUCT_VELOCITY_FPM) + (aspectRatio - 1) * 40;
      if (score < bestScore) {
        bestScore = score;
        best = {
          widthIn: w,
          heightIn: h,
          label: `${w}x${h} in.`,
          areaFt2: round(areaFt2, 4),
          velocityFpm: round(velocityFpm, 1),
          aspectRatio: round(aspectRatio, 3),
        };
      }
    }
  }
  return best ?? {
    widthIn: 60,
    heightIn: 60,
    label: "60x60 in.",
    areaFt2: 25,
    velocityFpm: round(cfm / 25, 1),
    aspectRatio: 1,
  };
}

/**
 * Pure IMC 2021 §506–§508 / NFPA 96 / ASHRAE Applications Ch. 34 commercial
 * kitchen hood exhaust, grease duct velocity, and makeup air solver.
 * Shared by `CALC_POINT` (`mech.kitchen_hood_exhaust`) and `CALC_SHEET_POINT`
 * so script and sheet outputs cannot diverge.
 */
export function solveKitchenHoodExhaust(
  input: ParsedKitchenHoodExhaustInput,
): CalcOutput<KitchenHoodExhaustResult> {
  const isTypeI = input.hood_type !== "type_ii_condensate_heat";
  const effectiveSides: 1 | 2 = input.hood_type === "type_i_double_island" ? 2 : 1;
  const sidePanels = input.side_panels ?? false;
  const hoodAreaFt2 = round(input.hood_length_ft * input.hood_depth_ft, 3);
  const issues: CalcIssue[] = [];
  const steps: CalcStep[] = [];

  // 1. Hood type & duty prescriptive exhaust lookup (IMC 2021 §507)
  let permitted = true;
  let prescriptiveRateCfmPerFt: number | null = null;
  let prescriptiveExhaustCfm: number | null = null;
  let requiredExhaustCfm: number | null = null;
  const sidePanelReductionApplied = false;
  let governingBasis: KitchenHoodExhaustResult["exhaust"]["governingBasis"] = "imc_table_507_12_1";

  if (input.hood_type === "type_ii_condensate_heat") {
    const areaCfm = TYPE_II_AREA_RATE_CFM_PER_SF * hoodAreaFt2;
    const linearFloorCfm = TYPE_II_MIN_RATE_CFM_PER_FT * input.hood_length_ft;
    prescriptiveExhaustCfm = round(Math.max(areaCfm, linearFloorCfm), 1);
    prescriptiveRateCfmPerFt = round(prescriptiveExhaustCfm / input.hood_length_ft, 2);
    if (input.duty_category === "heavy_duty" || input.duty_category === "extra_heavy_duty") {
      issues.push({
        severity: "warning",
        message: `Type II condensate/heat hoods are limited to non-grease heat, steam, or odor appliances (IMC §507.2). ${DUTY_CATEGORY_LABELS[input.duty_category]} appliances producing grease-laden vapor require a Type I grease hood.`,
        cite: CITE_IMC_507,
      });
    }
    if (input.listed_exhaust_cfm_per_ft !== undefined) {
      requiredExhaustCfm = round(input.listed_exhaust_cfm_per_ft * input.hood_length_ft, 1);
      governingBasis = "ul_710_listed";
    } else {
      requiredExhaustCfm = prescriptiveExhaustCfm;
      governingBasis = "type_ii_area_or_linear";
    }
    steps.push({
      label: "Type II hood exhaust airflow",
      detail: `max(${TYPE_II_AREA_RATE_CFM_PER_SF} cfm/ft² × ${hoodAreaFt2} ft² = ${round(areaCfm, 1)} cfm, ${TYPE_II_MIN_RATE_CFM_PER_FT} cfm/ft × ${input.hood_length_ft} ft = ${round(linearFloorCfm, 1)} cfm) = ${prescriptiveExhaustCfm} cfm${governingBasis === "ul_710_listed" ? `; listed override ${input.listed_exhaust_cfm_per_ft} cfm/ft -> ${requiredExhaustCfm} cfm` : ""}.`,
      cite: CITE_IMC_507,
    });
  } else {
    const rate = IMC_TABLE_507_12_1_CFM_PER_FT[input.hood_type][input.duty_category];
    if (rate === null) {
      permitted = false;
      governingBasis = "not_permitted";
      issues.push({
        severity: "error",
        message: `${DUTY_CATEGORY_LABELS[input.duty_category]} appliances are NOT PERMITTED under a ${HOOD_TYPE_LABELS[input.hood_type]} hood per IMC 2021 §507. Select a permitted canopy hood type.`,
        cite: CITE_IMC_507,
      });
      steps.push({
        label: "IMC §507 hood/duty permissibility check",
        detail: `${HOOD_TYPE_LABELS[input.hood_type]} + ${DUTY_CATEGORY_LABELS[input.duty_category]} = NOT PERMITTED per IMC 2021 §507.`,
        cite: CITE_IMC_507,
      });
    } else {
      prescriptiveRateCfmPerFt = rate;
      prescriptiveExhaustCfm = round(rate * input.hood_length_ft * effectiveSides, 1);

      if (input.listed_exhaust_cfm_per_ft !== undefined) {
        requiredExhaustCfm = round(input.listed_exhaust_cfm_per_ft * input.hood_length_ft * effectiveSides, 1);
        governingBasis = "ul_710_listed";
        if (input.listed_exhaust_cfm_per_ft < rate) {
          issues.push({
            severity: "info",
            message: `UL 710 listed hood exhaust rate (${input.listed_exhaust_cfm_per_ft} cfm/ft -> ${requiredExhaustCfm} cfm) is below IMC §507 prescriptive rate (${rate} cfm/ft -> ${prescriptiveExhaustCfm} cfm); verify UL 710 listing certificate and appliance overhang clearances per IMC §507.`,
            cite: CITE_IMC_507,
          });
        }
      } else {
        requiredExhaustCfm = prescriptiveExhaustCfm;
        governingBasis = "imc_table_507_12_1";
        if (sidePanels) {
          issues.push({
            severity: "info",
            message: "Side panels recorded. To claim a lower flow, provide the listed exhaust rate for this exact hood and panel configuration.",
            cite: CITE_IMC_507,
          });
        }
      }

      steps.push({
        label: "IMC §507 exhaust airflow",
        detail: `${HOOD_TYPE_LABELS[input.hood_type]}, ${input.duty_category}: ${rate} cfm/ft × ${input.hood_length_ft} ft${effectiveSides === 2 ? " × 2 sides" : ""} = ${prescriptiveExhaustCfm} cfm prescriptive; governing required exhaust = ${requiredExhaustCfm} cfm (${governingBasis}).`,
        cite: CITE_IMC_507,
      });
    }
  }

  const providedExhaustCfm = input.provided_exhaust_cfm ?? null;
  const designExhaustCfm = providedExhaustCfm ?? requiredExhaustCfm;
  let exhaustCheckStatus: KitchenHoodExhaustResult["exhaust"]["exhaustCheckStatus"] = "not_evaluated";
  let exhaustMarginCfm: number | null = null;

  if (requiredExhaustCfm !== null) {
    if (providedExhaustCfm !== null) {
      exhaustMarginCfm = round(providedExhaustCfm - requiredExhaustCfm, 1);
      if (providedExhaustCfm >= requiredExhaustCfm - 1e-6) {
        exhaustCheckStatus = "pass";
      } else {
        exhaustCheckStatus = "fail";
        issues.push({
          severity: "error",
          message: `Provided exhaust airflow (${providedExhaustCfm} cfm) is below required hood exhaust (${requiredExhaustCfm} cfm) by ${round(requiredExhaustCfm - providedExhaustCfm, 1)} cfm.`,
          cite: CITE_IMC_507,
        });
      }
    } else {
      exhaustCheckStatus = "pass";
      exhaustMarginCfm = 0;
    }
  }

  // 2. Grease duct velocity & recommended welded steel duct sizing (IMC §506.3.4 / NFPA 96 / ASHRAE Ch. 34)
  const constructionNote = isTypeI
    ? "Type I grease duct: min. 16-ga (0.055 in.) carbon steel or 18-ga (0.044 in.) stainless steel, continuous external liquid-tight welds, cleanouts per IMC §506.3 / NFPA 96."
    : "Type II exhaust duct: corrosion-resistant watertight duct sloped to drain per IMC §506.4 (500 fpm grease transport floor does not apply).";

  let providedShape: "rect" | "round" | null = null;
  let providedLabel: string | null = null;
  let providedAreaFt2: number | null = null;
  let providedVelocityFpm: number | null = null;
  let velocityStatus: DuctVelocityStatus = "not_provided";

  if (input.provided_duct_width_in !== undefined && input.provided_duct_height_in !== undefined) {
    providedShape = "rect";
    providedLabel = `${input.provided_duct_width_in}x${input.provided_duct_height_in} in.`;
    providedAreaFt2 = round((input.provided_duct_width_in * input.provided_duct_height_in) / 144, 4);
  } else if (input.provided_duct_dia_in !== undefined) {
    providedShape = "round";
    providedLabel = `${input.provided_duct_dia_in} in. dia.`;
    providedAreaFt2 = round((Math.PI * (input.provided_duct_dia_in / 12) ** 2) / 4, 4);
  }

  const recommendedRect = designExhaustCfm !== null ? recommendRectDuct(designExhaustCfm) : null;
  const recommendedRound = designExhaustCfm !== null ? recommendRoundDuct(designExhaustCfm) : null;

  if (providedAreaFt2 !== null && designExhaustCfm !== null) {
    providedVelocityFpm = round(designExhaustCfm / providedAreaFt2, 1);
    if (isTypeI && providedVelocityFpm < MIN_GREASE_DUCT_VELOCITY_FPM) {
      velocityStatus = "fail";
      issues.push({
        severity: "error",
        message: `Grease duct velocity (${providedVelocityFpm} fpm in ${providedLabel} duct) is below the ${MIN_GREASE_DUCT_VELOCITY_FPM} fpm mandatory minimum per IMC 2021 §506.3.4 / NFPA 96; grease accumulation fire hazard. Reduce duct area (recommended: ${recommendedRect?.label ?? "—"} or ${recommendedRound?.label ?? "—"}).`,
        cite: CITE_IMC_506,
      });
    } else if (providedVelocityFpm > MAX_DUCT_VELOCITY_FPM) {
      velocityStatus = "warning";
      issues.push({
        severity: "warning",
        message: `Exhaust duct velocity (${providedVelocityFpm} fpm in ${providedLabel} duct) exceeds the ${MAX_DUCT_VELOCITY_FPM} fpm upper acoustic/friction threshold (ASHRAE Ch. 34 recommends ${PREFERRED_DUCT_VELOCITY_MIN_FPM}–${PREFERRED_DUCT_VELOCITY_MAX_FPM} fpm). Consider ${recommendedRect?.label ?? "—"} or ${recommendedRound?.label ?? "—"}.`,
        cite: CITE_ASHRAE_34,
      });
    } else {
      velocityStatus = "pass";
      if (isTypeI && (providedVelocityFpm < PREFERRED_DUCT_VELOCITY_MIN_FPM || providedVelocityFpm > PREFERRED_DUCT_VELOCITY_MAX_FPM)) {
        issues.push({
          severity: "info",
          message: `Grease duct velocity (${providedVelocityFpm} fpm) meets IMC §506.3.4 (>= ${MIN_GREASE_DUCT_VELOCITY_FPM} fpm) but lies outside ASHRAE Ch. 34 preferred ${PREFERRED_DUCT_VELOCITY_MIN_FPM}–${PREFERRED_DUCT_VELOCITY_MAX_FPM} fpm range.`,
          cite: [...CITE_IMC_506, ...CITE_ASHRAE_34],
        });
      }
    }
    steps.push({
      label: "Grease duct velocity check (IMC §506.3.4 / ASHRAE Ch. 34)",
      detail: `Provided ${providedLabel} (A = ${providedAreaFt2} ft²): V = ${designExhaustCfm} / ${providedAreaFt2} = ${providedVelocityFpm} fpm (${velocityStatus.toUpperCase()}). Recommended auto-size: ${recommendedRect?.label ?? "—"} (${recommendedRect?.velocityFpm ?? "—"} fpm) or ${recommendedRound?.label ?? "—"} (${recommendedRound?.velocityFpm ?? "—"} fpm).`,
      cite: [...CITE_IMC_506, ...CITE_ASHRAE_34],
    });
  } else if (designExhaustCfm !== null) {
    steps.push({
      label: "Recommended grease duct sizing (ASHRAE Ch. 34)",
      detail: `No provided duct size entered. Auto-sized for ${designExhaustCfm} cfm targeting ${PREFERRED_DUCT_VELOCITY_MIN_FPM}–${PREFERRED_DUCT_VELOCITY_MAX_FPM} fpm: ${recommendedRect?.label ?? "—"} (${recommendedRect?.velocityFpm ?? "—"} fpm) or ${recommendedRound?.label ?? "—"} (${recommendedRound?.velocityFpm ?? "—"} fpm).`,
      cite: [...CITE_IMC_506, ...CITE_ASHRAE_34],
    });
  }

  // 3. Makeup air (MUA) balance, IMC §508.1.1 tempering check, and tempering loads
  const targetMakeupAirPct = input.makeup_air_pct ?? DEFAULT_MAKEUP_AIR_PCT;
  const transferAirCfm = round(input.transfer_air_cfm ?? 0, 1);
  const kitchenSpaceTempF = input.kitchen_space_temp_f ?? DEFAULT_KITCHEN_SPACE_TEMP_F;
  const muaSupplyTempF = input.mua_supply_temp_f ?? kitchenSpaceTempF - IMC_508_1_1_MAX_TEMP_DIFF_F;
  const muaTempDiffF = Math.abs(muaSupplyTempF - kitchenSpaceTempF);
  const outdoorWinterDbF = input.outdoor_winter_db_f ?? null;
  const outdoorSummerDbF = input.outdoor_summer_db_f ?? null;

  let directMuaCfm: number | null = null;
  let totalMuaCfm: number | null = null;
  let totalMuaPct: number | null = null;
  let netNegativeCfm: number | null = null;
  let netNegativePct: number | null = null;
  let pressureState: KitchenPressureState = "not_evaluated";
  let requiredByCode = false;
  let temperingCompliant = true;
  let heatingLoadMbh: number | null = null;
  let coolingSensibleMbh: number | null = null;
  let coolingSensibleTons: number | null = null;

  if (designExhaustCfm !== null) {
    requiredByCode = designExhaustCfm > IMC_508_1_EXHAUST_THRESHOLD_CFM;
    if (input.direct_mua_cfm !== undefined) {
      directMuaCfm = round(input.direct_mua_cfm, 1);
    } else {
      const targetTotalMua = (designExhaustCfm * targetMakeupAirPct) / 100;
      directMuaCfm = round(Math.max(0, targetTotalMua - transferAirCfm), 1);
    }
    totalMuaCfm = round(directMuaCfm + transferAirCfm, 1);
    totalMuaPct = round((totalMuaCfm / designExhaustCfm) * 100, 2);
    netNegativeCfm = round(designExhaustCfm - totalMuaCfm, 1);
    netNegativePct = round((netNegativeCfm / designExhaustCfm) * 100, 2);

    if (netNegativeCfm <= 0) {
      pressureState = "positive_or_neutral";
      issues.push({
        severity: "warning",
        message: `Kitchen is neutrally or positively pressurized (net offset ${netNegativeCfm} cfm, ${totalMuaPct}% total MUA >= 100% of exhaust). Check odor migration and kitchen pressure while maintaining the building air balance.`,
        cite: [...CITE_IMC_508, ...CITE_ASHRAE_34],
      });
    } else if (netNegativePct > RECOMMENDED_MAX_NEGATIVE_PCT) {
      pressureState = "excessive_negative";
      issues.push({
        severity: "warning",
        message: `Excessive kitchen negative pressure (${netNegativePct}% exhaust deficit = ${netNegativeCfm} cfm, > ${RECOMMENDED_MAX_NEGATIVE_PCT}% threshold). High door-opening forces and backdrafting of natural-draft appliances may occur; check replacement air for the building and verify the kitchen pressure offset.`,
        cite: [...CITE_IMC_508, ...CITE_ASHRAE_34],
      });
    } else if (netNegativePct < RECOMMENDED_MIN_NEGATIVE_PCT) {
      pressureState = "slightly_negative_tight";
      issues.push({
        severity: "info",
        message: `Kitchen negative offset is tight (${netNegativePct}% = ${netNegativeCfm} cfm; total MUA ${totalMuaPct}%). Verify balancing tolerance so kitchen remains negative relative to dining space.`,
        cite: CITE_ASHRAE_34,
      });
    } else {
      pressureState = "negative_balanced";
    }

    if (requiredByCode && directMuaCfm > 0 && muaTempDiffF > IMC_508_1_1_MAX_TEMP_DIFF_F) {
      temperingCompliant = false;
      issues.push({
        severity: "warning",
        message: `IMC §508.1.1 tempering check: direct MUA supply temperature (${muaSupplyTempF} °F) differs from kitchen space temperature (${kitchenSpaceTempF} °F) by ${muaTempDiffF} °F (> ${IMC_508_1_1_MAX_TEMP_DIFF_F} °F commercial makeup air limit). Temper makeup air within 10 °F of space temperature or verify the space HVAC system carries the added load.`,
        cite: CITE_IMC_508,
      });
    }

    if (outdoorWinterDbF !== null) {
      const deltaTHeat = Math.max(0, muaSupplyTempF - outdoorWinterDbF);
      const btuh = SENSIBLE_HEAT_FACTOR * directMuaCfm * deltaTHeat;
      heatingLoadMbh = round(btuh / 1000, 3);
    }
    if (outdoorSummerDbF !== null) {
      const deltaTCool = Math.max(0, outdoorSummerDbF - muaSupplyTempF);
      const btuh = SENSIBLE_HEAT_FACTOR * directMuaCfm * deltaTCool;
      coolingSensibleMbh = round(btuh / 1000, 3);
      coolingSensibleTons = round(btuh / BTU_PER_HR_PER_TON, 3);
    }

    steps.push({
      label: "Makeup air balance & IMC §508.1.1 tempering",
      detail: `Direct MUA = ${directMuaCfm} cfm + Transfer = ${transferAirCfm} cfm = ${totalMuaCfm} cfm (${totalMuaPct}% of ${designExhaustCfm} cfm); net negative = ${netNegativeCfm} cfm (${netNegativePct}%, ${pressureState}); |${muaSupplyTempF} − ${kitchenSpaceTempF}| = ${muaTempDiffF} °F (${temperingCompliant ? "within" : "exceeds"} 10 °F limit).${heatingLoadMbh !== null ? ` Winter tempering = ${heatingLoadMbh} MBH.` : ""}${coolingSensibleTons !== null ? ` Summer sensible cooling = ${coolingSensibleTons} tons.` : ""}`,
      cite: [...CITE_IMC_508, ...CITE_SENSIBLE],
    });
  }

  // 4. ASHRAE 90.1-2022 §6.5.7.1 Demand-Controlled Kitchen Ventilation (DCKV) / energy advisory
  const dckvAdvisory = designExhaustCfm !== null && designExhaustCfm > ASHRAE_90_1_DCKV_THRESHOLD_CFM;
  if (dckvAdvisory) {
    issues.push({
      severity: "warning",
      message: `ASHRAE 90.1-2022 §6.5.7.1 energy code trigger: total kitchen exhaust (${designExhaustCfm} cfm) exceeds ${ASHRAE_90_1_DCKV_THRESHOLD_CFM} cfm. Provide at least 50% replacement air via conditioned transfer air, a Demand-Controlled Kitchen Ventilation (DCKV) system reducing exhaust/MUA >= 50% during idle periods, or listed exhaust heat recovery (>= 40% sensible effectiveness).`,
      cite: CITE_ASHRAE_90_1,
    });
    steps.push({
      label: "ASHRAE 90.1-2022 §6.5.7.1 DCKV / energy trigger",
      detail: `Design exhaust ${designExhaustCfm} cfm > ${ASHRAE_90_1_DCKV_THRESHOLD_CFM} cfm -> DCKV / transfer-air / heat-recovery compliance required.`,
      cite: CITE_ASHRAE_90_1,
    });
  }

  const hasError = issues.some((i) => i.severity === "error");
  const status: KitchenHoodStatus = hasError ? "fail" : "pass";

  const assumptions: string[] = [
    "Prescriptive exhaust rates follow IMC 2021 §507 (cfm/linear ft); UL 710 listed hoods may operate at lower tested airflow when installed per listing overhang and side-panel terms.",
    "Grease duct air velocity uses standard-air continuity V = Q / A; Type I grease ducts must meet IMC §506.3.4 (>= 500 fpm) and NFPA 96 welded liquid-tight construction.",
    `Makeup air heating and summer sensible cooling loads use standard air (Q = ${SENSIBLE_HEAT_FACTOR} × cfm × ΔT); summer latent/dehumidification load depends on outdoor wet-bulb and requires psychrometric coil analysis (mech.psychrometric_coil).`,
    "ASHRAE 90.1-2022 §6.5.7.1 DCKV trigger is evaluated for this hood's design exhaust; verify cumulative kitchen exhaust across all hoods in the same building.",
  ];

  const values: CalcValue[] = [
    { key: "status", label: "Overall kitchen hood compliance status", value: status, unit: null, cite: [...CITE_IMC_507, ...CITE_IMC_506] },
    { key: "hood_duty_permitted", label: "Hood type permitted for cooking duty (IMC §507)", value: permitted, unit: null, cite: CITE_IMC_507 },
    { key: "prescriptive_rate_cfm_per_ft", label: "IMC §507 prescriptive rate (cfm/ft)", value: prescriptiveRateCfmPerFt, unit: null, cite: CITE_IMC_507 },
    { key: "required_exhaust_cfm", label: "Required hood exhaust airflow", value: requiredExhaustCfm, unit: "cfm", cite: CITE_IMC_507 },
    { key: "design_exhaust_cfm", label: "Governing design exhaust airflow", value: designExhaustCfm, unit: "cfm", cite: CITE_IMC_507 },
    { key: "exhaust_check_status", label: "Exhaust airflow adequacy check", value: exhaustCheckStatus, unit: null, cite: CITE_IMC_507 },
    { key: "provided_duct_area_ft2", label: "Provided exhaust duct area", value: providedAreaFt2, unit: "ft2", cite: CITE_IMC_506 },
    { key: "provided_duct_velocity_fpm", label: "Provided exhaust duct velocity", value: providedVelocityFpm, unit: "fpm", cite: [...CITE_IMC_506, ...CITE_ASHRAE_34] },
    { key: "duct_velocity_status", label: "Grease duct velocity compliance", value: velocityStatus, unit: null, cite: [...CITE_IMC_506, ...CITE_ASHRAE_34] },
    { key: "recommended_rect_duct", label: "Recommended rectangular grease duct", value: recommendedRect?.label ?? null, unit: null, cite: [...CITE_IMC_506, ...CITE_ASHRAE_34] },
    { key: "recommended_round_duct_in", label: "Recommended round grease duct diameter", value: recommendedRound?.diameterIn ?? null, unit: "in", cite: [...CITE_IMC_506, ...CITE_ASHRAE_34] },
    { key: "direct_mua_cfm", label: "Direct outdoor makeup air airflow", value: directMuaCfm, unit: "cfm", cite: CITE_IMC_508 },
    { key: "transfer_air_cfm", label: "Conditioned transfer air airflow", value: transferAirCfm, unit: "cfm", cite: [...CITE_IMC_508, ...CITE_ASHRAE_90_1] },
    { key: "total_mua_cfm", label: "Total replacement makeup air", value: totalMuaCfm, unit: "cfm", cite: CITE_IMC_508 },
    { key: "total_mua_pct", label: "Total makeup air percentage of exhaust", value: totalMuaPct, unit: "%", cite: CITE_ASHRAE_34 },
    { key: "net_negative_cfm", label: "Net kitchen negative offset airflow", value: netNegativeCfm, unit: "cfm", cite: CITE_ASHRAE_34 },
    { key: "net_negative_pct", label: "Net kitchen negative offset percentage", value: netNegativePct, unit: "%", cite: CITE_ASHRAE_34 },
    { key: "kitchen_pressure_state", label: "Kitchen air balance state", value: pressureState, unit: null, cite: [...CITE_IMC_508, ...CITE_ASHRAE_34] },
    { key: "mua_tempering_compliant", label: "IMC §508.1.1 makeup air tempering (<= 10 °F diff)", value: temperingCompliant, unit: null, cite: CITE_IMC_508 },
    { key: "mua_heating_load_mbh", label: "Direct MUA winter heating tempering load", value: heatingLoadMbh, unit: "mbh", cite: CITE_SENSIBLE },
    { key: "mua_cooling_sensible_tons", label: "Direct MUA summer sensible cooling load (tons)", value: coolingSensibleTons, unit: null, cite: CITE_SENSIBLE },
    { key: "dckv_advisory", label: "ASHRAE 90.1 §6.5.7.1 > 5,000 cfm DCKV trigger", value: dckvAdvisory, unit: null, cite: CITE_ASHRAE_90_1 },
  ];

  const detail: KitchenHoodExhaustResult = {
    hoodName: input.hood_name ?? null,
    basis: input.basis ?? null,
    status,
    hood: {
      hoodType: input.hood_type,
      hoodTypeLabel: HOOD_TYPE_LABELS[input.hood_type],
      isTypeI,
      dutyCategory: input.duty_category,
      dutyCategoryLabel: DUTY_CATEGORY_LABELS[input.duty_category],
      lengthFt: input.hood_length_ft,
      depthFt: input.hood_depth_ft,
      areaFt2: hoodAreaFt2,
      effectiveSides,
      sidePanels,
      sidePanelReductionApplied,
      listedRateCfmPerFt: input.listed_exhaust_cfm_per_ft ?? null,
      permitted,
    },
    exhaust: {
      prescriptiveRateCfmPerFt,
      prescriptiveExhaustCfm,
      governingBasis,
      requiredExhaustCfm,
      providedExhaustCfm,
      designExhaustCfm,
      exhaustCheckStatus,
      exhaustMarginCfm,
    },
    greaseDuct: {
      constructionNote,
      minVelocityFpm: isTypeI ? MIN_GREASE_DUCT_VELOCITY_FPM : null,
      maxVelocityFpm: MAX_DUCT_VELOCITY_FPM,
      providedShape,
      providedLabel,
      providedAreaFt2,
      providedVelocityFpm,
      velocityStatus,
      recommendedRect,
      recommendedRound,
    },
    makeupAir: {
      requiredByCode,
      targetMakeupAirPct,
      directMuaCfm,
      transferAirCfm,
      totalMuaCfm,
      totalMuaPct,
      netNegativeCfm,
      netNegativePct,
      pressureState,
      kitchenSpaceTempF,
      muaSupplyTempF,
      muaTempDiffF,
      temperingCompliant,
      outdoorWinterDbF,
      outdoorSummerDbF,
      heatingLoadMbh,
      coolingSensibleMbh,
      coolingSensibleTons,
    },
    energy: {
      dckvThresholdCfm: ASHRAE_90_1_DCKV_THRESHOLD_CFM,
      dckvAdvisory,
    },
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const kitchenHoodExhaustCalc = defineCalc({
  id: KITCHEN_HOOD_EXHAUST_CALC_ID,
  version: KITCHEN_HOOD_EXHAUST_VERSION,
  domain: "mechanical",
  title: "Commercial kitchen exhaust hood, grease duct & makeup air (IMC 2021 / NFPA 96)",
  summary:
    "IMC 2021 §506–§508, NFPA 96, ASHRAE Applications Ch. 34, and ASHRAE 90.1-2022 §6.5.7.1 commercial kitchen hood exhaust airflow, grease duct velocity and welded black-steel duct sizing, makeup air balance, 10 °F tempering compliance, winter heating and summer sensible cooling loads, and > 5,000 cfm DCKV trigger check.",
  codeFamily: null,
  needsModel: false,
  input: kitchenHoodExhaustInputSchema,
  example: {
    hood_name: "KH-1 Main Cookline",
    basis: "12-ft Type I wall canopy over medium-duty griddles, fryers, and ranges",
    hood_type: "type_i_wall_canopy",
    duty_category: "medium_duty",
    hood_length_ft: 12,
    hood_depth_ft: 4.5,
    provided_duct_width_in: 18,
    provided_duct_height_in: 16,
    makeup_air_pct: 85,
    kitchen_space_temp_f: 75,
    mua_supply_temp_f: 65,
    outdoor_winter_db_f: 15,
    outdoor_summer_db_f: 95,
  },
  references: KITCHEN_HOOD_EXHAUST_REFERENCES,
  run(input) {
    return solveKitchenHoodExhaust(input);
  },
});

export const KITCHEN_HOOD_EXHAUST_CALCS = [kitchenHoodExhaustCalc] as const;
