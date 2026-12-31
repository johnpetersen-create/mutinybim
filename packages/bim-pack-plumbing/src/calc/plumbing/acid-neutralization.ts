// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, round } from "@permitzip/bim-calc";
import type { CalcIssue, CalcOutput, CalcStep, CalcValue, Citation } from "@permitzip/bim-calc";
import {
  ACID_NEUTRALIZATION_CALC_ID,
  ACID_NEUTRALIZATION_CALC_VERSION,
  ACID_NEUTRALIZATION_SHEET_ID,
} from "./acid-neutralization-id";
import { ACID_NEUTRALIZATION_REFERENCES } from "./acid-neutralization-references";

export { ACID_NEUTRALIZATION_CALC_ID, ACID_NEUTRALIZATION_CALC_VERSION, ACID_NEUTRALIZATION_SHEET_ID };

/**
 * IPC §803.2 / ASPE Plumbing Engineering Design Handbook Vol. 2 / NFPA 45
 * Laboratory Acid Waste Neutralization Basin, Limestone Chip Bed Volume,
 * Hydraulic Retention Time (HRT), Effluent pH Compliance & Maintenance Recharge
 * Calculator (`plumbing.acid_neutralization`, v1.0.0).
 *
 * Scope:
 * - Lab fixture load & peak acid waste flow (explicit `design_flow_gpm` or
 *   fixture-based with ASPE simultaneous-use diversity factor).
 * - Point-of-use under-sink neutralization traps vs. central HDPE/PP/FRP
 *   limestone chip neutralization basins.
 * - Influent acid strength, required contact time (HRT), limestone chip
 *   displacement void ratio, and ASPE sink-count cross-check table.
 * - Stoichiometric CaCO3 limestone consumption (50 g CaCO3 per eq H+), initial
 *   charge weight, annual usage, and 30%-depletion recharge interval.
 * - Estimated effluent pH after contact, acid-resistant vent diameter check,
 *   pH monitoring port requirement, and IPC §702.6 corrosion-resistant piping.
 */

// ---------------------------------------------------------------------------
// Constants & Citations
// ---------------------------------------------------------------------------

export const GAL_PER_FT3 = 1728 / 231; // 7.4805194805 US gal/ft³
export const LITERS_PER_GAL = 3.785411784;
export const GRAMS_PER_LB = 453.59237;
export const CACO3_GRAMS_PER_EQ = 50.0;
export const DEPLETION_RECHARGE_FRACTION = 0.3;
export const LIMESTONE_EQUILIBRIUM_PH = 7.0;
export const LIMESTONE_KINETIC_RATE = 2.0;

export const MIN_LIMESTONE_PURITY_PCT = 90;
export const MIN_CENTRAL_VENT_IN = 2.0;
export const MIN_POU_VENT_IN = 1.5;

export const STANDARD_NEUTRALIZATION_TANK_SIZES_GAL = [
  5, 15, 30, 55, 100, 150, 250, 350, 500, 750, 1000, 1500, 2000, 3000, 5000,
] as const;

export const DEFAULT_LAB_SINK_FLOW_GPM = 1.5;
export const CUP_SINK_FLOW_GPM = 0.5;
export const FUME_HOOD_SINK_FLOW_GPM = 1.5;
export const GLASSWARE_WASHER_FLOW_GPM = 4.0;

export const LAB_SINK_DFU = 2;
export const CUP_SINK_DFU = 1;
export const FUME_HOOD_SINK_DFU = 2;
export const GLASSWARE_WASHER_DFU = 3;

export const ACID_PIPING_MATERIAL_NOTE =
  "IPC §702.6 / §803.2: Acid waste and vent piping must be approved corrosion-resistant material (borosilicate glass, flame-retardant polypropylene [FRPP], PVDF, or high-silicon cast iron); standard PVC, ABS, copper, or cast iron are prohibited for concentrated acids and lab solvents.";

const CITE_IPC_803_2: Citation = {
  source: "code",
  code: "IPC",
  edition: "2021",
  clause: "§803.2",
  detail: "Neutralizing device required for corrosive liquids prior to discharge to sanitary drainage",
  text: "IPC 2021 §803.2: Neutralizing device required for corrosive liquids",
};

const CITE_IPC_702_6: Citation = {
  source: "code",
  code: "IPC",
  edition: "2021",
  clause: "§702.6",
  detail: "Chemical waste system piping materials (corrosion-resistant borosilicate glass, FRPP, PVDF, high-silicon cast iron)",
  text: "IPC 2021 §702.6: Chemical waste piping and vent materials",
};

const CITE_ASPE_VOL2: Citation = methodCite(
  "ASPE Plumbing Engineering Design Handbook Vol. 2",
  "Special Waste Systems — Acid Neutralization Basins (HRT, sink count table, 1–3 in. >=90% CaCO3 limestone chips)",
);

const CITE_EPA_403: Citation = {
  source: "code",
  code: "EPA 40 CFR",
  edition: null,
  clause: "403.5(b)(2)",
  detail: "Corrosive structural damage prohibited. Discharge below pH 5.0 prohibited unless the works is specifically designed for it. Verify local limits.",
  text: "EPA 40 CFR 403.5(b)(2): POTW corrosive discharge pH limit",
};

const CITE_STOICHIOMETRY: Citation = methodCite(
  "CaCO3 Neutralization Stoichiometry",
  "CaCO3 + 2H+ -> Ca2+ + H2O + CO2 (50 g CaCO3 per equivalent of H+; [H+] = 10^-pH mol/L)",
);

const CITE_NFPA_45: Citation = methodCite(
  "NFPA 45",
  "Standard on Fire Protection for Laboratories Using Chemicals — laboratory chemical drainage & venting",
);

// ---------------------------------------------------------------------------
// Input Schema & Types
// ---------------------------------------------------------------------------

export const ACID_SYSTEM_MODES = ["central_basin", "point_of_use"] as const;
export type AcidNeutralizationMode = (typeof ACID_SYSTEM_MODES)[number];

export const acidNeutralizationInputSchema = z
  .object({
    system_mode: z
      .enum(ACID_SYSTEM_MODES)
      .optional()
      .default("central_basin")
      .describe('Neutralization configuration: "central_basin" (multi-lab HDPE/PP/FRP basin) or "point_of_use" (under-sink dilution/neutralization trap for 1–2 sinks).'),
    design_flow_gpm: z
      .number()
      .positive()
      .max(2000)
      .optional()
      .describe("Explicit peak design acid waste flow rate (gpm). If omitted, calculated from lab fixture counts × diversity_factor."),
    lab_sink_count: z
      .number()
      .int()
      .min(0)
      .max(1000)
      .optional()
      .default(0)
      .describe("Number of laboratory bench sinks (default 1.5 gpm / 2 DFU each)."),
    lab_sink_flow_gpm: z
      .number()
      .positive()
      .max(10)
      .optional()
      .default(DEFAULT_LAB_SINK_FLOW_GPM)
      .describe("Design flow per lab sink (gpm); default 1.5 gpm per ASPE."),
    cup_sink_count: z
      .number()
      .int()
      .min(0)
      .max(1000)
      .optional()
      .default(0)
      .describe("Number of lab cup sinks (0.5 gpm / 1 DFU each)."),
    fume_hood_sink_count: z
      .number()
      .int()
      .min(0)
      .max(500)
      .optional()
      .default(0)
      .describe("Number of fume hood cup/worktop sinks (1.5 gpm / 2 DFU each)."),
    glassware_washer_count: z
      .number()
      .int()
      .min(0)
      .max(200)
      .optional()
      .default(0)
      .describe("Number of laboratory glassware washers (4.0 gpm / 3 DFU each)."),
    diversity_factor: z
      .number()
      .min(0.05)
      .max(1.0)
      .optional()
      .describe("ASPE simultaneous-use diversity factor applied to fixture connected flow (default 0.35)."),
    simultaneous_use_factor: z
      .number()
      .min(0.05)
      .max(1.0)
      .optional()
      .describe("Alias for diversity_factor (0.05..1.0)."),
    influent_ph: z
      .number()
      .min(0.5)
      .max(6.5)
      .optional()
      .default(2.5)
      .describe("Design influent acid waste pH (0.5..6.5; default 2.5)."),
    titratable_acidity_mg_l_as_caco3: z.number().positive().max(1_000_000).optional()
      .describe("Titratable acidity to the project endpoint (mg/L as CaCO3). Used for bed consumption when provided."),
    measured_effluent_ph: z.number().min(0).max(14).optional()
      .describe("Effluent sample pH for an independent check against the project minimum."),
    target_min_effluent_ph: z
      .number()
      .min(5.0)
      .max(6.9)
      .optional()
      .default(5.5)
      .describe("Project minimum discharge pH (default 5.5). Check local limits and acceptance conditions."),
    min_contact_time_min: z
      .number()
      .min(5)
      .max(240)
      .optional()
      .describe("Override minimum hydraulic retention/contact time (minutes). Defaults by ASPE pH band: 60 min (<2.0), 30 min (2.0–3.0), 15 min (>=3.0)."),
    daily_acid_waste_gal: z
      .number()
      .positive()
      .max(1_000_000)
      .optional()
      .describe("Explicit daily acid waste volume (gal/day). Defaults to design_flow_gpm × operating_hours_per_day × 60 × duty_cycle."),
    operating_hours_per_day: z
      .number()
      .positive()
      .max(24)
      .optional()
      .default(8)
      .describe("Daily lab operating hours used when daily_acid_waste_gal is omitted (default 8 hr/day)."),
    duty_cycle: z
      .number()
      .positive()
      .max(1.0)
      .optional()
      .default(0.25)
      .describe("Average-to-peak flow duty cycle during operating hours when daily_acid_waste_gal is omitted (default 0.25)."),
    operating_days_per_year: z
      .number()
      .int()
      .min(1)
      .max(366)
      .optional()
      .default(260)
      .describe("Annual operating days for yearly limestone consumption and recharge interval (default 260 days/yr)."),
    limestone_purity_pct: z
      .number()
      .min(30)
      .max(100)
      .optional()
      .default(90)
      .describe("Calcium carbonate (CaCO3) purity of crushed marble/limestone chips (%). ASPE requires >= 90%."),
    chip_size_in: z
      .number()
      .min(0.5)
      .max(6.0)
      .optional()
      .default(2.0)
      .describe("Nominal crushed limestone/marble chip size (in.); ASPE standard is 1.0–3.0 in."),
    limestone_bed_void_fraction: z
      .number()
      .min(0.25)
      .max(0.65)
      .optional()
      .default(0.45)
      .describe("Interstitial void fraction within the limestone chip bed (default 0.45)."),
    limestone_fill_fraction: z
      .number()
      .min(0.35)
      .max(0.85)
      .optional()
      .default(0.65)
      .describe("Fraction of gross liquid tank volume filled with limestone chips (default 0.65; typical 0.65–0.75)."),
    limestone_bulk_density_lb_per_ft3: z
      .number()
      .min(60)
      .max(130)
      .optional()
      .default(95)
      .describe("Bulk density of crushed limestone chips (lb/ft³; default 95 lb/ft³)."),
    provided_tank_gal: z
      .number()
      .positive()
      .max(20_000)
      .optional()
      .describe("Provided neutralization tank liquid capacity (gal) to verify. Omit to auto-select standard commercial tank size."),
    vent_diameter_in: z
      .number()
      .positive()
      .max(12)
      .optional()
      .describe("Provided acid-resistant vent pipe diameter (in.). Uses a preliminary allowance (2.0 in. central basin, 1.5 in. point-of-use)."),
  })
  .strict();

export type AcidNeutralizationInput = z.input<typeof acidNeutralizationInputSchema>;
export type AcidNeutralizationParsedInput = z.output<typeof acidNeutralizationInputSchema>;

export class AcidNeutralizationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AcidNeutralizationInputError";
  }
}

export interface AcidNeutralizationFlowSummary {
  readonly flowSource: "explicit" | "fixtures";
  readonly labSinkCount: number;
  readonly labSinkFlowGpm: number;
  readonly cupSinkCount: number;
  readonly fumeHoodSinkCount: number;
  readonly glasswareWasherCount: number;
  readonly totalFixtureCount: number;
  readonly totalDfu: number;
  readonly connectedFlowGpm: number;
  readonly diversityFactor: number;
  readonly designFlowGpm: number;
  readonly dailyAcidWasteGal: number;
  readonly dailyWasteSource: "explicit" | "derived";
  readonly operatingHoursPerDay: number;
  readonly dutyCycle: number;
  readonly operatingDaysPerYear: number;
}

export interface AcidNeutralizationSizingSummary {
  readonly systemMode: AcidNeutralizationMode;
  readonly influentPh: number;
  readonly targetMinEffluentPh: number;
  readonly acidStrengthBand: "strong" | "moderate" | "weak";
  readonly minContactTimeMin: number;
  readonly contactTimeSource: "override" | "aspe_ph_band";
  readonly limestoneFillFraction: number;
  readonly limestoneBedVoidFraction: number;
  readonly effectiveVoidRatio: number;
  readonly requiredVoidVolumeGal: number;
  readonly requiredHrtTankGal: number;
  readonly aspeSinkTableGal: number;
  readonly governingCriterion: "hrt" | "aspe_sink_table";
  readonly requiredGrossTankGal: number;
  readonly recommendedTankGal: number | null;
  readonly providedTankGal: number | null;
  readonly evaluatedTankGal: number;
  readonly actualVoidVolumeGal: number;
  readonly actualContactTimeMin: number;
  readonly estimatedEffluentPh: number;
}

export interface AcidNeutralizationLimestoneSummary {
  readonly purityPct: number;
  readonly chipSizeIn: number;
  readonly bulkDensityLbPerFt3: number;
  readonly bedVolumeGal: number;
  readonly bedVolumeFt3: number;
  readonly initialChargeLb: number;
  readonly effectiveCaco3Lb: number;
  readonly influentHPlusMolPerL: number;
  readonly titratableAcidityMgLAsCaCO3: number | null;
  readonly dailyHEquivalents: number;
  readonly dailyLimestoneLb: number;
  readonly annualLimestoneLb: number;
  readonly depletableChargeLb: number;
  readonly rechargeIntervalMonths: number;
}

export interface AcidNeutralizationCompliance {
  readonly minVentDiameterIn: number;
  readonly ventDiameterIn: number;
  readonly ventAssumedDefault: boolean;
  readonly phMonitoringPortRequired: boolean;
  readonly pipingMaterialNote: string;
  readonly volumeOk: boolean;
  readonly contactTimeOk: boolean;
  readonly limestonePurityOk: boolean;
  readonly ventOk: boolean;
  readonly measuredEffluentPh: number | null;
  readonly sampleMeetsMinimum: boolean | null;
  readonly effluentPhOk: boolean;
  readonly overallPass: boolean;
  readonly status: "PASS" | "FAIL";
}

export interface AcidNeutralizationDetail {
  readonly flow: AcidNeutralizationFlowSummary;
  readonly sizing: AcidNeutralizationSizingSummary;
  readonly limestone: AcidNeutralizationLimestoneSummary;
  readonly compliance: AcidNeutralizationCompliance;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

// ---------------------------------------------------------------------------
// Core Engineering Helpers
// ---------------------------------------------------------------------------

/** ASPE Vol. 2 recommended minimum contact time (minutes) by influent acid strength band. */
export function aspeMinContactTimeMin(influentPh: number): {
  readonly minutes: number;
  readonly band: "strong" | "moderate" | "weak";
} {
  if (influentPh < 2.0) return { minutes: 60, band: "strong" };
  if (influentPh < 3.0) return { minutes: 30, band: "moderate" };
  return { minutes: 15, band: "weak" };
}

/** ASPE Vol. 2 lab-sink count cross-check table (gross tank liquid gallons). */
export function aspeSinkTableTankGal(totalSinks: number): number {
  if (totalSinks <= 0) return 0;
  if (totalSinks <= 1) return 5;
  if (totalSinks <= 3) return 15;
  if (totalSinks <= 6) return 30;
  if (totalSinks <= 12) return 55;
  if (totalSinks <= 20) return 100;
  if (totalSinks <= 30) return 150;
  if (totalSinks <= 50) return 250;
  if (totalSinks <= 75) return 350;
  if (totalSinks <= 100) return 500;
  if (totalSinks <= 150) return 750;
  if (totalSinks <= 200) return 1000;
  if (totalSinks <= 300) return 1500;
  if (totalSinks <= 400) return 2000;
  if (totalSinks <= 600) return 3000;
  return 5000;
}

/** Selects the smallest standard commercial HDPE neutralization tank >= required gallons (or null above 5,000 gal). */
export function selectStandardNeutralizationTankGal(requiredGrossGal: number): number | null {
  for (const size of STANDARD_NEUTRALIZATION_TANK_SIZES_GAL) {
    if (size >= requiredGrossGal - 1e-6) return size;
  }
  return null;
}

/**
 * Effective liquid void fraction of the basin accounting for limestone solid displacement:
 *   effective_void_ratio = 1 - limestone_fill_fraction * (1 - limestone_bed_void_fraction)
 */
export function effectiveBasinVoidRatio(fillFraction: number, bedVoidFraction: number): number {
  return 1 - fillFraction * (1 - bedVoidFraction);
}

/**
 * First-order limestone bed effluent pH model:
 *   pH_eff = pH_in + (7.0 - pH_in) * (1 - exp(-2.0 * (HRT_actual / HRT_req) * min(1, purity / 90)))
 */
export function estimateEffluentPh(
  influentPh: number,
  actualContactTimeMin: number,
  minContactTimeMin: number,
  limestonePurityPct: number,
): number {
  const hrtRatio = Math.max(0, actualContactTimeMin / minContactTimeMin);
  const purityFactor = Math.min(1.0, Math.max(0, limestonePurityPct) / MIN_LIMESTONE_PURITY_PCT);
  const effectiveRatio = hrtRatio * purityFactor;
  return influentPh + (LIMESTONE_EQUILIBRIUM_PH - influentPh) * (1 - Math.exp(-LIMESTONE_KINETIC_RATE * effectiveRatio));
}

// ---------------------------------------------------------------------------
// Main Calculation Engine
// ---------------------------------------------------------------------------

export function runAcidNeutralization(rawInput: AcidNeutralizationInput): CalcOutput<AcidNeutralizationDetail> {
  const parsed = acidNeutralizationInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new AcidNeutralizationInputError(
      `Invalid acid neutralization inputs: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    );
  }
  const input = parsed.data;

  // Resolve diversity_factor / simultaneous_use_factor
  if (
    input.diversity_factor !== undefined &&
    input.simultaneous_use_factor !== undefined &&
    Math.abs(input.diversity_factor - input.simultaneous_use_factor) > 1e-9
  ) {
    throw new AcidNeutralizationInputError(
      `Both diversity_factor (${input.diversity_factor}) and simultaneous_use_factor (${input.simultaneous_use_factor}) were provided with different values. Supply only one.`,
    );
  }
  const diversityFactor = input.diversity_factor ?? input.simultaneous_use_factor ?? 0.35;

  // Fixture counts & connected load
  const totalFixtureCount =
    input.lab_sink_count +
    input.cup_sink_count +
    input.fume_hood_sink_count +
    input.glassware_washer_count;
  const totalDfu =
    input.lab_sink_count * LAB_SINK_DFU +
    input.cup_sink_count * CUP_SINK_DFU +
    input.fume_hood_sink_count * FUME_HOOD_SINK_DFU +
    input.glassware_washer_count * GLASSWARE_WASHER_DFU;
  const connectedFlowGpm =
    input.lab_sink_count * input.lab_sink_flow_gpm +
    input.cup_sink_count * CUP_SINK_FLOW_GPM +
    input.fume_hood_sink_count * FUME_HOOD_SINK_FLOW_GPM +
    input.glassware_washer_count * GLASSWARE_WASHER_FLOW_GPM;

  if (input.design_flow_gpm === undefined && totalFixtureCount === 0) {
    throw new AcidNeutralizationInputError(
      "Provide either an explicit design_flow_gpm or at least one laboratory fixture count (lab_sink_count, cup_sink_count, fume_hood_sink_count, or glassware_washer_count).",
    );
  }

  const flowSource: "explicit" | "fixtures" = input.design_flow_gpm !== undefined ? "explicit" : "fixtures";
  const designFlowGpm =
    input.design_flow_gpm !== undefined ? input.design_flow_gpm : connectedFlowGpm * diversityFactor;

  const dailyWasteSource: "explicit" | "derived" =
    input.daily_acid_waste_gal !== undefined ? "explicit" : "derived";
  const dailyAcidWasteGal =
    input.daily_acid_waste_gal !== undefined
      ? input.daily_acid_waste_gal
      : designFlowGpm * input.operating_hours_per_day * 60 * input.duty_cycle;

  // HRT & volume sizing
  const bandInfo = aspeMinContactTimeMin(input.influent_ph);
  const contactTimeSource: "override" | "aspe_ph_band" =
    input.min_contact_time_min !== undefined ? "override" : "aspe_ph_band";
  const minContactTimeMin = input.min_contact_time_min ?? bandInfo.minutes;

  const effectiveVoidRatio = effectiveBasinVoidRatio(
    input.limestone_fill_fraction,
    input.limestone_bed_void_fraction,
  );
  const requiredVoidVolumeGal = designFlowGpm * minContactTimeMin;
  const requiredHrtTankGal = requiredVoidVolumeGal / effectiveVoidRatio;
  const aspeSinkTableGal = aspeSinkTableTankGal(totalFixtureCount);
  const governingCriterion: "hrt" | "aspe_sink_table" =
    aspeSinkTableGal > requiredHrtTankGal ? "aspe_sink_table" : "hrt";
  const requiredGrossTankGal = Math.max(requiredHrtTankGal, aspeSinkTableGal);

  const recommendedTankGal = selectStandardNeutralizationTankGal(requiredGrossTankGal);
  const providedTankGal = input.provided_tank_gal ?? null;
  const evaluatedTankGal = providedTankGal ?? recommendedTankGal ?? requiredGrossTankGal;

  const actualVoidVolumeGal = evaluatedTankGal * effectiveVoidRatio;
  const actualContactTimeMin = actualVoidVolumeGal / designFlowGpm;
  const estimatedEffluentPh = estimateEffluentPh(
    input.influent_ph,
    actualContactTimeMin,
    minContactTimeMin,
    input.limestone_purity_pct,
  );

  // Limestone bed mass, stoichiometry & recharge interval
  const bedVolumeGal = evaluatedTankGal * input.limestone_fill_fraction;
  const bedVolumeFt3 = bedVolumeGal / GAL_PER_FT3;
  const initialChargeLb = bedVolumeFt3 * input.limestone_bulk_density_lb_per_ft3;
  const effectiveCaco3Lb = initialChargeLb * (input.limestone_purity_pct / 100);

  const influentHPlusMolPerL = 10 ** -input.influent_ph;
  // A pH reading alone misses buffered acidity. The measured titration already includes free acid.
  const titratableAcidityMgLAsCaCO3 = input.titratable_acidity_mg_l_as_caco3 ?? null;
  const eqPerLiter = titratableAcidityMgLAsCaCO3 === null
    ? influentHPlusMolPerL
    : titratableAcidityMgLAsCaCO3 / (1000 * CACO3_GRAMS_PER_EQ);
  const dailyHEquivalents = dailyAcidWasteGal * LITERS_PER_GAL * eqPerLiter;
  const dailyPureCaco3Grams = dailyHEquivalents * CACO3_GRAMS_PER_EQ;
  const dailyLimestoneLb = dailyPureCaco3Grams / GRAMS_PER_LB / (input.limestone_purity_pct / 100);
  const annualLimestoneLb = dailyLimestoneLb * input.operating_days_per_year;

  const depletableChargeLb = initialChargeLb * DEPLETION_RECHARGE_FRACTION;
  const rechargeIntervalMonths =
    annualLimestoneLb > 0 ? (depletableChargeLb / annualLimestoneLb) * 12 : 999;

  // Venting, sampling & compliance flags
  const minVentDiameterIn = input.system_mode === "point_of_use" ? MIN_POU_VENT_IN : MIN_CENTRAL_VENT_IN;
  const ventAssumedDefault = input.vent_diameter_in === undefined;
  const ventDiameterIn = input.vent_diameter_in ?? minVentDiameterIn;
  const phMonitoringPortRequired =
    input.system_mode === "central_basin" && (evaluatedTankGal >= 55 || input.influent_ph < 2.0);

  const volumeOk = evaluatedTankGal >= requiredGrossTankGal - 1e-6;
  const contactTimeOk = actualContactTimeMin >= minContactTimeMin - 1e-6;
  const limestonePurityOk = input.limestone_purity_pct >= MIN_LIMESTONE_PURITY_PCT;
  const ventOk = ventDiameterIn >= minVentDiameterIn - 1e-6;
  const effluentPhOk = estimatedEffluentPh >= input.target_min_effluent_ph - 1e-6;
  const measuredEffluentPh = input.measured_effluent_ph ?? null;
  const sampleMeetsMinimum = measuredEffluentPh === null ? null : measuredEffluentPh >= input.target_min_effluent_ph;
  const overallPass = volumeOk && contactTimeOk && limestonePurityOk && ventOk && effluentPhOk && sampleMeetsMinimum !== false;
  const status: "PASS" | "FAIL" = overallPass ? "PASS" : "FAIL";

  // Warnings & Issues
  const warnings: string[] = [];
  const issues: CalcIssue[] = [];

  if (titratableAcidityMgLAsCaCO3 === null) {
    warnings.push("The free-acid estimate can understate bed consumption in buffered waste. Enter titratable acidity before planning recharge.");
  }
  if (sampleMeetsMinimum === null) {
    warnings.push("No effluent sample. The modeled pH is a sizing estimate only. Measure the outlet and verify all local discharge limits.");
  } else if (!sampleMeetsMinimum) {
    const message = "Measured effluent pH is below the project minimum. Review treatment before discharge.";
    warnings.push(message);
    issues.push({ severity: "warning", message, cite: [CITE_EPA_403] });
  }

  if (!volumeOk) {
    const recText =
      recommendedTankGal !== null
        ? `upgrade to a standard ${recommendedTankGal} gal basin`
        : "provide parallel or custom-engineered basins (>5,000 gal required)";
    const msg = `Provided tank capacity (${round(evaluatedTankGal, 1)} gal) is below required gross basin volume (${round(requiredGrossTankGal, 1)} gal); ${recText}.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_IPC_803_2, CITE_ASPE_VOL2] });
  }

  if (!contactTimeOk) {
    const msg = `Actual hydraulic retention time (${round(actualContactTimeMin, 1)} min) is below the ${round(minContactTimeMin, 1)} min minimum for influent pH ${round(input.influent_ph, 2)}.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_ASPE_VOL2] });
  }

  if (!effluentPhOk) {
    const msg = `Estimated effluent pH (${round(estimatedEffluentPh, 2)}) is below the ${round(input.target_min_effluent_ph, 2)} project minimum discharge limit.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_EPA_403, CITE_IPC_803_2] });
  }

  if (!limestonePurityOk) {
    const msg = `Limestone purity (${round(input.limestone_purity_pct, 1)}% CaCO3) is below the ASPE 90% minimum; low-purity dolomitic rock forms insoluble crust and degrades neutralization.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_ASPE_VOL2] });
  }

  if (!ventOk) {
    const msg = `Provided acid-resistant vent (${round(ventDiameterIn, 2)} in.) is below the ${round(minVentDiameterIn, 2)} in. minimum for ${input.system_mode === "point_of_use" ? "point-of-use traps" : "central neutralization basins"} (CO2 gas relief).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_IPC_803_2, CITE_IPC_702_6] });
  }

  if (recommendedTankGal === null) {
    const msg = `Required gross basin volume (${round(requiredGrossTankGal, 1)} gal) exceeds the largest single standard commercial HDPE basin (5,000 gal); engineer parallel basins or an active pH dosing system.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_ASPE_VOL2] });
  }

  if (input.chip_size_in < 1.0 || input.chip_size_in > 3.0) {
    const msg = `Limestone chip size (${round(input.chip_size_in, 2)} in.) is outside the ASPE 1.0–3.0 in. recommended range (smaller chips clog/channel; larger chips reduce reactive surface area).`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_ASPE_VOL2] });
  }

  if (input.system_mode === "point_of_use" && (totalFixtureCount > 2 || evaluatedTankGal > 15)) {
    const msg = `Point-of-use mode has ${totalFixtureCount} fixture(s) and ${round(evaluatedTankGal, 1)} gal evaluated volume; consider a central neutralization basin when serving >2 sinks or >15 gal.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_ASPE_VOL2] });
  }

  if (input.influent_ph < 2.0) {
    const msg = `Strong acid influent (pH ${round(input.influent_ph, 2)} < 2.0): verify sulfates/hydrofluoric acid content (H2SO4 > 0.5% forms CaSO4 gypsum coating on limestone; consider two-stage active chemical dosing).`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_ASPE_VOL2, CITE_NFPA_45] });
  }

  if (rechargeIntervalMonths < 3.0) {
    const msg = `Rapid limestone depletion: estimated 30% recharge interval is ${round(rechargeIntervalMonths, 2)} months (${round(annualLimestoneLb, 0)} lb/yr); schedule frequent bed inspection or active caustic dosing.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_STOICHIOMETRY] });
  } else if (rechargeIntervalMonths > 24.0) {
    const msg = `Low stoichiometric depletion (${round(rechargeIntervalMonths, 1)} months to 30% consumption): still inspect and backwash/agitate limestone bed at least annually to prevent silt and biofilm fouling.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_ASPE_VOL2] });
  }

  const assumptions: string[] = [
    `Effective liquid void ratio = 1 - ${round(input.limestone_fill_fraction, 2)} * (1 - ${round(input.limestone_bed_void_fraction, 2)}) = ${round(effectiveVoidRatio, 4)}.`,
    titratableAcidityMgLAsCaCO3 !== null
      ? `Bed demand uses titratable acidity of ${titratableAcidityMgLAsCaCO3} mg/L as CaCO3 to the project endpoint.`
      : `Stoichiometric CaCO3 consumption assumes monoprotic H+ neutralization at 50 g CaCO3/eq (pH ${round(input.influent_ph, 2)} -> [H+] = ${influentHPlusMolPerL.toExponential(3)} mol/L) with 30% bed depletion recharge threshold.`,
    `Passive limestone chip beds neutralize strong mineral acids (HCl, HNO3, dilute H2SO4) only; organic solvents, heavy metals, and alkaline/caustic streams require separate collection or active pH control.`,
    ACID_PIPING_MATERIAL_NOTE,
  ];
  if (ventAssumedDefault) {
    assumptions.push(
      `Vent diameter defaulted to the ${round(minVentDiameterIn, 2)} in. screening allowance for ${input.system_mode === "point_of_use" ? "point-of-use" : "central basin"} installations.`,
    );
  }

  // Values — strictly alphabetical snake_case keys with ZERO digits!
  const values: CalcValue[] = [
    { key: "design_flow_gpm", label: "Design peak acid waste flow", value: round(designFlowGpm, 3), unit: "gpm", cite: [CITE_ASPE_VOL2] },
    { key: "connected_flow_gpm", label: "Connected lab fixture flow", value: round(connectedFlowGpm, 3), unit: "gpm", cite: [CITE_ASPE_VOL2] },
    { key: "total_dfu", label: "Total lab drainage fixture units", value: totalDfu, unit: "dfu", cite: [CITE_ASPE_VOL2] },
    { key: "min_contact_time_min", label: "Required minimum contact time (HRT)", value: round(minContactTimeMin, 2), unit: "min", cite: [CITE_ASPE_VOL2] },
    { key: "actual_contact_time_min", label: "Actual hydraulic retention time (HRT)", value: round(actualContactTimeMin, 3), unit: "min", cite: [CITE_ASPE_VOL2] },
    { key: "effective_void_ratio", label: "Effective basin liquid void ratio", value: round(effectiveVoidRatio, 4), unit: "ratio", cite: [CITE_ASPE_VOL2] },
    { key: "required_void_volume_gal", label: "Required net liquid void volume", value: round(requiredVoidVolumeGal, 3), unit: "gal", cite: [CITE_ASPE_VOL2] },
    { key: "required_gross_tank_gal", label: "Required gross basin liquid volume", value: round(requiredGrossTankGal, 3), unit: "gal", cite: [CITE_ASPE_VOL2, CITE_IPC_803_2] },
    { key: "aspe_sink_table_gal", label: "ASPE sink-count table minimum", value: aspeSinkTableGal, unit: "gal", cite: [CITE_ASPE_VOL2] },
    { key: "recommended_tank_gal", label: "Recommended standard commercial tank", value: recommendedTankGal, unit: "gal", cite: [CITE_ASPE_VOL2] },
    { key: "evaluated_tank_gal", label: "Evaluated neutralization tank volume", value: round(evaluatedTankGal, 2), unit: "gal", cite: [CITE_IPC_803_2] },
    { key: "initial_limestone_charge_lb", label: "Initial limestone chip charge weight", value: round(initialChargeLb, 2), unit: "lb", cite: [CITE_ASPE_VOL2] },
    { key: "daily_acid_waste_gal", label: "Daily acid waste volume", value: round(dailyAcidWasteGal, 2), unit: "gpd", cite: [CITE_ASPE_VOL2] },
    { key: "annual_limestone_lb", label: "Annual limestone consumption", value: round(annualLimestoneLb, 2), unit: "lb", cite: [CITE_STOICHIOMETRY] },
    { key: "recharge_interval_months", label: "Estimated recharge interval (months at 30% depletion)", value: round(rechargeIntervalMonths, 2), unit: null, cite: [CITE_STOICHIOMETRY] },
    { key: "estimated_effluent_ph", label: "Estimated effluent pH after contact", value: round(estimatedEffluentPh, 2), unit: null, cite: [CITE_EPA_403, CITE_ASPE_VOL2] },
    { key: "min_vent_diameter_in", label: "Minimum acid-resistant vent diameter", value: round(minVentDiameterIn, 2), unit: "in", cite: [CITE_IPC_803_2, CITE_IPC_702_6] },
    { key: "vent_diameter_in", label: "Evaluated acid-resistant vent diameter", value: round(ventDiameterIn, 2), unit: "in", cite: [CITE_IPC_702_6] },
    { key: "ph_monitoring_port_required", label: "Effluent pH monitoring / sampling port required", value: phMonitoringPortRequired, unit: null, cite: [CITE_IPC_803_2, CITE_EPA_403] },
    { key: "volume_ok", label: "Basin volume meets required gross capacity", value: volumeOk, unit: null, cite: [CITE_IPC_803_2, CITE_ASPE_VOL2] },
    { key: "contact_time_ok", label: "Actual HRT meets minimum contact time", value: contactTimeOk, unit: null, cite: [CITE_ASPE_VOL2] },
    { key: "limestone_purity_ok", label: "Limestone chip purity >= 90% CaCO3", value: limestonePurityOk, unit: null, cite: [CITE_ASPE_VOL2] },
    { key: "vent_ok", label: "Acid-resistant vent meets minimum diameter", value: ventOk, unit: null, cite: [CITE_IPC_803_2, CITE_IPC_702_6] },
    { key: "effluent_ph_ok", label: "Estimated pH meets the project minimum", value: effluentPhOk, unit: null, cite: [CITE_EPA_403] },
    { key: "overall_pass", label: "Basin sizing and supplied sample checks", value: overallPass, unit: null, cite: [CITE_IPC_803_2, CITE_EPA_403] },
    { key: "status", label: "Sizing status, verify local discharge acceptance", value: status, unit: null, cite: [CITE_IPC_803_2, CITE_EPA_403] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Peak acid waste flow & daily volume",
      detail:
        flowSource === "explicit"
          ? `Explicit design flow = ${round(designFlowGpm, 3)} gpm; daily waste = ${round(dailyAcidWasteGal, 1)} gpd (${dailyWasteSource}).`
          : `${totalFixtureCount} lab fixture(s) (${totalDfu} DFU, ${round(connectedFlowGpm, 2)} gpm connected) x ${round(diversityFactor, 3)} diversity = ${round(designFlowGpm, 3)} gpm peak; daily waste = ${round(dailyAcidWasteGal, 1)} gpd.`,
      cite: [CITE_ASPE_VOL2],
    },
    {
      label: "Hydraulic retention time (HRT) & basin sizing",
      detail: `Influent pH ${round(input.influent_ph, 2)} (${bandInfo.band} acid) requires ${round(minContactTimeMin, 1)} min HRT -> V_void = ${round(requiredVoidVolumeGal, 2)} gal; effective void ratio = ${round(effectiveVoidRatio, 4)} -> V_gross_req = ${round(requiredHrtTankGal, 2)} gal (ASPE sink table = ${aspeSinkTableGal} gal) -> recommended ${recommendedTankGal !== null ? `${recommendedTankGal} gal` : ">5,000 gal custom"}; evaluated ${round(evaluatedTankGal, 1)} gal gives ${round(actualContactTimeMin, 2)} min HRT.`,
      cite: [CITE_ASPE_VOL2, CITE_IPC_803_2],
    },
    {
      label: "Limestone chip bed stoichiometry & recharge interval",
      detail: `Bed fill ${round(input.limestone_fill_fraction * 100, 0)}% (${round(bedVolumeFt3, 2)} ft³ @ ${round(input.limestone_bulk_density_lb_per_ft3, 1)} lb/ft³) = ${round(initialChargeLb, 1)} lb charge at ${round(input.limestone_purity_pct, 1)}% CaCO3; stoichiometric usage = ${round(dailyLimestoneLb, 3)} lb/day (${round(annualLimestoneLb, 1)} lb/yr over ${input.operating_days_per_year} days) -> ${round(rechargeIntervalMonths, 2)} months to 30% depletion.`,
      cite: [CITE_STOICHIOMETRY, CITE_ASPE_VOL2],
    },
    {
      label: "Effluent pH, venting & piping compliance",
      detail: `Estimated effluent pH = ${round(estimatedEffluentPh, 2)} vs min ${round(input.target_min_effluent_ph, 2)} (${effluentPhOk ? "OK" : "FAIL"}); vent ${round(ventDiameterIn, 2)} in. vs min ${round(minVentDiameterIn, 2)} in. (${ventOk ? "OK" : "FAIL"}); purity ${round(input.limestone_purity_pct, 1)}% >= 90% (${limestonePurityOk ? "OK" : "FAIL"}); sampling port ${phMonitoringPortRequired ? "REQUIRED" : "recommended"} -> ${status}.`,
      cite: [CITE_EPA_403, CITE_IPC_803_2, CITE_IPC_702_6],
    },
  ];

  const detail: AcidNeutralizationDetail = {
    flow: {
      flowSource,
      labSinkCount: input.lab_sink_count,
      labSinkFlowGpm: input.lab_sink_flow_gpm,
      cupSinkCount: input.cup_sink_count,
      fumeHoodSinkCount: input.fume_hood_sink_count,
      glasswareWasherCount: input.glassware_washer_count,
      totalFixtureCount,
      totalDfu,
      connectedFlowGpm,
      diversityFactor,
      designFlowGpm,
      dailyAcidWasteGal,
      dailyWasteSource,
      operatingHoursPerDay: input.operating_hours_per_day,
      dutyCycle: input.duty_cycle,
      operatingDaysPerYear: input.operating_days_per_year,
    },
    sizing: {
      systemMode: input.system_mode,
      influentPh: input.influent_ph,
      targetMinEffluentPh: input.target_min_effluent_ph,
      acidStrengthBand: bandInfo.band,
      minContactTimeMin,
      contactTimeSource,
      limestoneFillFraction: input.limestone_fill_fraction,
      limestoneBedVoidFraction: input.limestone_bed_void_fraction,
      effectiveVoidRatio,
      requiredVoidVolumeGal,
      requiredHrtTankGal,
      aspeSinkTableGal,
      governingCriterion,
      requiredGrossTankGal,
      recommendedTankGal,
      providedTankGal,
      evaluatedTankGal,
      actualVoidVolumeGal,
      actualContactTimeMin,
      estimatedEffluentPh,
    },
    limestone: {
      purityPct: input.limestone_purity_pct,
      chipSizeIn: input.chip_size_in,
      bulkDensityLbPerFt3: input.limestone_bulk_density_lb_per_ft3,
      bedVolumeGal,
      bedVolumeFt3,
      initialChargeLb,
      effectiveCaco3Lb,
      titratableAcidityMgLAsCaCO3,
      influentHPlusMolPerL,
      dailyHEquivalents,
      dailyLimestoneLb,
      annualLimestoneLb,
      depletableChargeLb,
      rechargeIntervalMonths,
    },
    compliance: {
      minVentDiameterIn,
      ventDiameterIn,
      ventAssumedDefault,
      phMonitoringPortRequired,
      pipingMaterialNote: ACID_PIPING_MATERIAL_NOTE,
      volumeOk,
      contactTimeOk,
      limestonePurityOk,
      ventOk,
      measuredEffluentPh,
      sampleMeetsMinimum,
      effluentPhOk,
      overallPass,
      status,
    },
    warnings,
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const ACID_NEUTRALIZATION_EXAMPLE: AcidNeutralizationInput = {
  system_mode: "central_basin",
  lab_sink_count: 16,
  fume_hood_sink_count: 4,
  diversity_factor: 0.35,
  influent_ph: 2.5,
  target_min_effluent_ph: 5.5,
  limestone_purity_pct: 95,
  chip_size_in: 2.0,
  provided_tank_gal: 500,
  vent_diameter_in: 2.0,
};

export const acidNeutralizationCalc = defineCalc({
  id: ACID_NEUTRALIZATION_CALC_ID,
  version: ACID_NEUTRALIZATION_CALC_VERSION,
  domain: "plumbing",
  title: "Laboratory acid waste neutralization basin & limestone bed sizing (IPC §803.2 / ASPE Vol. 2)",
  summary:
    "Sizes laboratory acid waste neutralization basins and point-of-use traps per IPC §803.2, ASPE Vol. 2, NFPA 45, and EPA 40 CFR 403.5(b)(2): computes peak lab waste flow, required hydraulic retention time (HRT) and limestone-displaced gross tank volume, CaCO3 stoichiometry and recharge interval, estimated effluent pH, vent diameter, and corrosion-resistant piping compliance.",
  codeFamily: null,
  needsModel: false,
  input: acidNeutralizationInputSchema,
  example: ACID_NEUTRALIZATION_EXAMPLE,
  references: ACID_NEUTRALIZATION_REFERENCES,
  run: (input) => runAcidNeutralization(input),
});
