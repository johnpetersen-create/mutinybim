// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { RAINWATER_HARVESTING_REFERENCES } from "./rainwater-harvesting-references";

/**
 * `plumbing.rainwater_harvesting`: ARCSA/ASPE/ANSI 63-2020, CSA B805, and
 * IPC 2021 Chapter 13 commercial rainwater harvesting cistern sizing,
 * first-flush diversion, steady-state 12-month water balance, potable water
 * offset, capture efficiency, and potable makeup air-gap sizing check.
 *
 * Self-contained and deterministic (no model required). Solves for a repeating
 * storage level so that initial tank fill cannot inflate the annual supply.
 */

export const RAINWATER_HARVESTING_CALC_ID = "plumbing.rainwater_harvesting" as const;
export const RAINWATER_HARVESTING_CALC_VERSION = "1.0.0" as const;

/** Exact US gallons per inch of rainfall on 1 sq ft: 7.48052 gal/ft³ ÷ 12 in/ft = 0.6233766667 gal/(in·ft²). */
export const GAL_PER_IN_SF = 7.48052 / 12;

export const RAINWATER_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export type RainwaterMonthName = (typeof RAINWATER_MONTHS)[number];

export const ROOF_SURFACES = [
  "metal_standing_seam",
  "membrane_tpo_epdm",
  "asphalt_shingle",
  "gravel_ballasted",
  "green_roof",
] as const;
export type RainwaterRoofSurface = (typeof ROOF_SURFACES)[number];

/** ARCSA/ASPE 63-2020 Table 4.1 / typical catchment runoff coefficients by roof surface. */
export const ROOF_RUNOFF_COEFFS: Readonly<Record<RainwaterRoofSurface, number>> = {
  metal_standing_seam: 0.95,
  membrane_tpo_epdm: 0.9,
  asphalt_shingle: 0.85,
  gravel_ballasted: 0.75,
  green_roof: 0.4,
};

export const ROOF_SURFACE_LABELS: Readonly<Record<RainwaterRoofSurface, string>> = {
  metal_standing_seam: "Standing-seam metal",
  membrane_tpo_epdm: "Single-ply membrane (TPO/EPDM)",
  asphalt_shingle: "Asphalt shingle",
  gravel_ballasted: "Gravel / ballasted built-up",
  green_roof: "Vegetated green roof",
};

const ARCSA_YIELD: Citation = methodCite(
  "ARCSA/ASPE/ANSI 63-2020 §4.2 & §5.1",
  "Catchment yield = A × 0.623377 gal/(in·ft²) × R × C × η_filter (7.48052 / 12)",
);
const ARCSA_FIRST_FLUSH: Citation = methodCite(
  "ARCSA/ASPE/ANSI 63-2020 §5.2",
  "First-flush diversion volume = (A / 1,000 ft²) × V_ff (typical 10–20 gal/1,000 ft² per storm event)",
);
const ARCSA_CISTERN: Citation = methodCite(
  "ARCSA/ASPE/ANSI 63-2020 §6 & CSA B805",
  "Cistern sizing via periodic 12-month mass-balance & drought-day reserve, divided by usable storage fraction",
);
const IPC_MAKEUP: Citation = methodCite(
  "IPC 2021 §1301.4 & §608.15.1",
  "Potable water makeup supply protected by an approved air gap (min 2× opening diameter, >= 1 in.) and sized to replenish peak daily non-potable demand over an 8 hr refill window",
);
const IPC_NONPOTABLE: Citation = methodCite(
  "IPC 2021 §1301.2, §1302.6 & §1302.7",
  "Non-potable piping identification (purple), filtration and UV/chlorine disinfection for indoor flushing, and screened cistern overflow",
);
const GIVEN: Citation = methodCite("Given", "input value");

const nonNeg12 = z.array(z.number().finite().min(0)).length(12, "Must provide exactly 12 monthly values [Jan..Dec].");
const rain12 = z.array(z.number().finite().min(0).max(100)).length(12, "monthly_rainfall_in must contain exactly 12 monthly depths [Jan..Dec] in inches.");
const storms12 = z.array(z.number().finite().min(0).max(31)).length(12, "storm_events_per_month array must contain exactly 12 monthly event counts [Jan..Dec].");

export const rainwaterHarvestingInputSchema = z
  .object({
    /** Roof catchment plan projection area, sq ft (> 0). */
    catchment_area_sf: z.number().finite().positive().max(10_000_000),
    /** Roof surface type selecting default ARCSA/ASPE 63 runoff coefficient C. Required if runoff_coeff is omitted. */
    roof_surface: z.enum(ROOF_SURFACES).optional(),
    /** Optional explicit runoff coefficient C (0.05–1.0); overrides roof_surface table value when supplied. */
    runoff_coeff: z.number().finite().min(0.05).max(1.0).optional(),
    /** Vortex or screen pre-filter collection efficiency (default 0.90). */
    filter_efficiency: z.number().finite().gt(0).max(1.0).default(0.9),
    /** First-flush diverter volume per 1,000 sq ft of catchment area (gal/1,000 sf, default 10, typical 10–20). */
    first_flush_gal_per_1000sf: z.number().finite().min(0).max(100).default(10),
    /** Average rain events triggering first-flush diversion per month: scalar (default 4) or 12-month array [Jan..Dec]. */
    storm_events_per_month: z.union([z.number().finite().min(0).max(31), storms12]).default(4),
    /** 12-month design rainfall depths [Jan..Dec] in inches. */
    monthly_rainfall_in: rain12,
    /** Explicit 12-month non-potable water demand [Jan..Dec] in gallons. Mutually exclusive with structured end-uses. */
    monthly_demand_gal: nonNeg12.optional(),
    /** Structured indoor water closet & urinal flushing demand (gal per operating day). */
    toilet_urinal_gpd: z.number().finite().min(0).max(5_000_000).optional(),
    /** Structured HVAC cooling tower makeup demand (gal per operating day). */
    cooling_tower_makeup_gpd: z.number().finite().min(0).max(5_000_000).optional(),
    /** Structured 12-month landscape irrigation demand [Jan..Dec] in gallons. */
    irrigation_monthly_gal: nonNeg12.optional(),
    /** Operating days per month applied to toilet_urinal_gpd and cooling_tower_makeup_gpd (default 22 commercial; use 30 for continuous). */
    operating_days_per_month: z.number().finite().min(1).max(31).default(22),
    /** Optional provided gross cistern storage volume (gal). Omit to auto-size recommended cistern via mass-curve / drought-reserve method. */
    cistern_capacity_gal: z.number().finite().positive().max(10_000_000).optional(),
    /** Drought reserve days used in recommended cistern sizing (default 14 days). */
    drought_reserve_days: z.number().finite().min(1).max(180).default(14),
    /** Usable storage fraction of gross cistern volume (dead bottom + top freeboard/overflow, default 0.85). */
    usable_fraction: z.number().finite().min(0.5).max(0.98).default(0.85),
    /** Initial fraction for the first two years of operation (default 0.50). */
    initial_storage_fraction: z.number().finite().min(0).max(1.0).default(0.5),
    /** Optional LEED or project target annual potable water offset (%) for pass/fail verification. */
    target_potable_offset_pct: z.number().finite().min(0).max(100).optional(),
    /** Optional potable makeup air-gap fill supply flow rate (gpm) checked per IPC §1301.4 / ARCSA/ASPE 63 §8.3. */
    makeup_supply_gpm: z.number().finite().positive().max(10_000).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.roof_surface === undefined && i.runoff_coeff === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["roof_surface"],
        message: "Provide roof_surface (e.g. \"membrane_tpo_epdm\", \"metal_standing_seam\", \"green_roof\") or an explicit runoff_coeff.",
      });
    }
    const hasStructured =
      i.toilet_urinal_gpd !== undefined ||
      i.cooling_tower_makeup_gpd !== undefined ||
      i.irrigation_monthly_gal !== undefined;
    if (i.monthly_demand_gal !== undefined && hasStructured) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["monthly_demand_gal"],
        message: "Provide either monthly_demand_gal OR structured end-uses (toilet_urinal_gpd, cooling_tower_makeup_gpd, irrigation_monthly_gal), not both.",
      });
    }
    if (i.monthly_demand_gal === undefined && !hasStructured) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["monthly_demand_gal"],
        message: "Provide non-potable water demand via monthly_demand_gal [12] or structured end-uses (toilet_urinal_gpd, cooling_tower_makeup_gpd, irrigation_monthly_gal).",
      });
    }
    const monthlyDemand = resolveMonthlyDemand(i);
    const totalDemand = monthlyDemand.reduce((a, b) => a + b, 0);
    if (totalDemand <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["monthly_demand_gal"],
        message: "Annual non-potable water demand must be greater than zero.",
      });
    }
  });

export type RainwaterHarvestingInput = z.infer<typeof rainwaterHarvestingInputSchema>;

export interface RainwaterMonthlyBalanceRow {
  readonly month: RainwaterMonthName;
  readonly rainfallIn: number;
  readonly stormEvents: number;
  readonly grossHarvestGal: number;
  readonly firstFlushDivertedGal: number;
  readonly inflowGal: number;
  readonly demandGal: number;
  readonly startStorageGal: number;
  readonly rainwaterUsedGal: number;
  readonly potableMakeupGal: number;
  readonly overflowGal: number;
  readonly endStorageGal: number;
}

export interface RainwaterComplianceNote {
  readonly code: string;
  readonly topic: string;
  readonly requirement: string;
}

export interface RainwaterHarvestingDetail {
  readonly catchmentAreaSf: number;
  readonly roofSurface: RainwaterRoofSurface | null;
  readonly roofSurfaceLabel: string;
  readonly runoffCoeff: number;
  readonly runoffCoeffSource: "explicit" | "roof_surface";
  readonly filterEfficiency: number;
  readonly firstFlushGalPer1000Sf: number;
  readonly firstFlushGal: number;
  readonly operatingDaysPerMonth: number;
  readonly demandMode: "monthly_array" | "structured_end_uses";
  readonly hasIndoorFlushing: boolean;
  readonly hasCoolingTower: boolean;
  readonly hasIrrigation: boolean;
  readonly cisternSizingMode: "provided" | "auto_sized";
  readonly providedCisternGal: number | null;
  readonly droughtReserveDays: number;
  readonly usableFraction: number;
  readonly droughtReserveNetGal: number;
  readonly massCurveNetGal: number;
  readonly recommendedNetGal: number;
  readonly recommendedCisternGal: number;
  readonly activeCisternGal: number;
  readonly usableStorageGal: number;
  readonly initialStorageFraction: number;
  readonly year1EndStorageGal: number;
  readonly year2StartStorageGal: number;
  readonly year2EndStorageGal: number;
  readonly periodicStartStorageGal: number;
  readonly periodicEndStorageGal: number;
  readonly annualRainfallIn: number;
  readonly annualGrossHarvestGal: number;
  readonly annualFirstFlushDivertedGal: number;
  readonly annualYieldGal: number;
  readonly annualDemandGal: number;
  readonly annualRainwaterUsedGal: number;
  readonly annualPotableMakeupGal: number;
  readonly annualOverflowGal: number;
  readonly potableOffsetPct: number;
  readonly captureEfficiencyPct: number;
  readonly peakDeficitMonth: RainwaterMonthName | "None";
  readonly peakDeficitGal: number;
  readonly peakOverflowMonth: RainwaterMonthName | "None";
  readonly peakOverflowGal: number;
  readonly targetPotableOffsetPct: number | null;
  readonly offsetTargetPass: boolean | null;
  readonly peakMonthDemandGal: number;
  readonly requiredMakeupGpm: number;
  readonly makeupSupplyGpm: number | null;
  readonly makeupSupplyPass: boolean | null;
  readonly pass: boolean;
  readonly months: readonly RainwaterMonthlyBalanceRow[];
  readonly complianceNotes: readonly RainwaterComplianceNote[];
}

function resolveMonthlyDemand(i: {
  readonly monthly_demand_gal?: readonly number[];
  readonly toilet_urinal_gpd?: number;
  readonly cooling_tower_makeup_gpd?: number;
  readonly irrigation_monthly_gal?: readonly number[];
  readonly operating_days_per_month: number;
}): number[] {
  if (i.monthly_demand_gal !== undefined) {
    return i.monthly_demand_gal.map((v) => v);
  }
  const fixedMonthly = ((i.toilet_urinal_gpd ?? 0) + (i.cooling_tower_makeup_gpd ?? 0)) * i.operating_days_per_month;
  return RAINWATER_MONTHS.map((_, idx) => fixedMonthly + (i.irrigation_monthly_gal?.[idx] ?? 0));
}

/** Round recommended gross cistern volume up to standard commercial storage tank increments. */
export function roundCommercialCisternGal(rawGrossGal: number): number {
  if (rawGrossGal <= 0) return 500;
  let step: number;
  if (rawGrossGal <= 5_000) step = 500;
  else if (rawGrossGal <= 20_000) step = 1_000;
  else if (rawGrossGal <= 100_000) step = 2_500;
  else step = 5_000;
  return Math.max(500, Math.ceil((rawGrossGal - 1e-9) / step) * step);
}

/**
 * Periodic 12-month mass-curve (Rippl) net storage requirement:
 * - Supply-rich (annual yield >= annual demand): maximum cumulative dry-season
 *   drawdown across a wrapped 24-month cycle needed to satisfy 100% of demand.
 * - Demand-rich (annual yield < annual demand): maximum cumulative wet-season
 *   surplus across a wrapped 24-month cycle that can actually be captured and
 *   carried into dry months without building unfillable tank capacity.
 */
function computeMassCurveNetGal(yields: readonly number[], demands: readonly number[]): number {
  const annualYield = yields.reduce((a, b) => a + b, 0);
  const annualDemand = demands.reduce((a, b) => a + b, 0);
  if (annualYield >= annualDemand) {
    let deficit = 0;
    let maxDeficit = 0;
    for (let k = 0; k < 24; k++) {
      const m = k % 12;
      deficit = Math.max(0, deficit + (demands[m] ?? 0) - (yields[m] ?? 0));
      if (deficit > maxDeficit) maxDeficit = deficit;
    }
    return maxDeficit;
  }
  let surplus = 0;
  let maxSurplus = 0;
  for (let k = 0; k < 24; k++) {
    const m = k % 12;
    surplus = Math.max(0, surplus + (yields[m] ?? 0) - (demands[m] ?? 0));
    if (surplus > maxSurplus) maxSurplus = surplus;
  }
  return maxSurplus;
}

function buildComplianceNotes(hasIndoor: boolean, hasCooling: boolean, makeupGpm: number | null, requiredMakeupGpm: number): RainwaterComplianceNote[] {
  const notes: RainwaterComplianceNote[] = [
    {
      code: "IPC §1301.4 / §608.15.1",
      topic: "Potable makeup backflow protection",
      requirement: `Potable makeup to the rainwater cistern requires an approved air gap (minimum 2× effective opening diameter, not less than 1 in.) or AHJ-approved RPZ; minimum refill rate ${round(requiredMakeupGpm, 2)} gpm${makeupGpm !== null ? ` (provided ${round(makeupGpm, 2)} gpm)` : ""}.`,
    },
    {
      code: "IPC §1301.2 & §1301.3",
      topic: "Non-potable piping identification & signage",
      requirement: 'All rainwater distribution piping shall be colored purple or identified with purple marking tape reading "CAUTION: NONPOTABLE WATER — DO NOT DRINK" at intervals <= 25 ft, with signage at the cistern, pump skid, and all outlets.',
    },
    {
      code: "IPC §1302.6 & ARCSA/ASPE 63 §7",
      topic: "Filtration & disinfection treatment",
      requirement:
        hasIndoor || hasCooling
          ? "Indoor water closet/urinal flushing and cooling tower makeup require pre-storage first-flush diversion and screening, post-storage sediment filtration (<= 5 micron ahead of UV), and continuous disinfection (UV >= 40 mJ/cm² or residual chlorination) per IPC §1302.6."
          : "Pre-storage first-flush diversion and vortex/screen filtration (<= 100 micron) are required; add post-storage 5-micron filtration and UV/chlorination if indoor flushing end-uses are connected.",
    },
    {
      code: "IPC §1302.7 & ARCSA/ASPE 63 §6",
      topic: "Cistern overflow, venting & access",
      requirement: "Cistern overflow pipe shall be at least as large as the largest influent pipe, protected with a <= 1/16 in. vermin screen, and discharged indirectly via air gap to storm drainage or an approved site outfall.",
    },
  ];
  return notes;
}

export function runRainwaterHarvesting(input: RainwaterHarvestingInput): {
  readonly values: CalcValue[];
  readonly steps: CalcStep[];
  readonly issues: CalcIssue[];
  readonly detail: RainwaterHarvestingDetail;
} {
  const runoffCoeff = input.runoff_coeff ?? (input.roof_surface ? ROOF_RUNOFF_COEFFS[input.roof_surface] : 0.9);
  const runoffCoeffSource = input.runoff_coeff !== undefined ? "explicit" : "roof_surface";
  const roofSurfaceLabel = input.roof_surface ? ROOF_SURFACE_LABELS[input.roof_surface] : `Custom surface (C = ${round(runoffCoeff, 2)})`;

  const firstFlushGal = (input.catchment_area_sf / 1000) * input.first_flush_gal_per_1000sf;
  const stormsPerMonth: readonly number[] = Array.isArray(input.storm_events_per_month)
    ? input.storm_events_per_month
    : RAINWATER_MONTHS.map(() => input.storm_events_per_month as number);

  const monthlyDemands = resolveMonthlyDemand(input);
  const grossHarvests: number[] = [];
  const firstFlushDiverted: number[] = [];
  const monthlyYields: number[] = [];

  for (let m = 0; m < 12; m++) {
    const rainIn = input.monthly_rainfall_in[m] ?? 0;
    const storms = stormsPerMonth[m] ?? 0;
    const gross = input.catchment_area_sf * GAL_PER_IN_SF * rainIn * runoffCoeff * input.filter_efficiency;
    const ffPotential = rainIn > 0 ? firstFlushGal * storms : 0;
    const diverted = Math.min(gross, ffPotential);
    const netYield = Math.max(0, gross - diverted);
    grossHarvests.push(gross);
    firstFlushDiverted.push(diverted);
    monthlyYields.push(netYield);
  }

  const annualRainfallIn = input.monthly_rainfall_in.reduce((a, b) => a + b, 0);
  const annualGrossHarvestGal = grossHarvests.reduce((a, b) => a + b, 0);
  const annualFirstFlushDivertedGal = firstFlushDiverted.reduce((a, b) => a + b, 0);
  const annualYieldGal = monthlyYields.reduce((a, b) => a + b, 0);
  const annualDemandGal = monthlyDemands.reduce((a, b) => a + b, 0);

  const avgDailyDemandGal = annualDemandGal / 365;
  const droughtReserveNetGal = avgDailyDemandGal * input.drought_reserve_days;
  const massCurveNetGal = computeMassCurveNetGal(monthlyYields, monthlyDemands);
  const recommendedNetGal = Math.max(droughtReserveNetGal, massCurveNetGal);
  const recommendedCisternGal = roundCommercialCisternGal(recommendedNetGal / input.usable_fraction);

  const cisternSizingMode = input.cistern_capacity_gal !== undefined ? "provided" : "auto_sized";
  const activeCisternGal = input.cistern_capacity_gal ?? recommendedCisternGal;
  const usableStorageGal = activeCisternGal * input.usable_fraction;

  // Preserve the first two years as startup diagnostics. Even a second year can
  // draw down water that was already in the tank when the study started.
  function storageAfterYear(start: number): number {
    let stored = start;
    for (let m = 0; m < 12; m++) {
      const afterDraw = stored + (monthlyYields[m] ?? 0) - (monthlyDemands[m] ?? 0);
      stored = Math.min(usableStorageGal, Math.max(0, afterDraw));
    }
    return stored;
  }
  const year1EndStorageGal = storageAfterYear(usableStorageGal * input.initial_storage_fraction);
  const year2StartStorageGal = year1EndStorageGal;
  const year2EndStorageGal = storageAfterYear(year2StartStorageGal);

  // Each month adds net water and clips to the tank bounds. Composing these
  // maps gives the annual net change clipped to [F(empty), F(full)]. For a
  // deficit the lower endpoint repeats, for a surplus the upper one repeats.
  // At zero net change choose the least starting inventory that repeats.
  const periodicStartStorageGal = storageAfterYear(annualYieldGal > annualDemandGal ? usableStorageGal : 0);
  let storage = periodicStartStorageGal;
  const months: RainwaterMonthlyBalanceRow[] = [];
  let annualRainwaterUsedGal = 0;
  let annualPotableMakeupGal = 0;
  let annualOverflowGal = 0;
  let peakDeficitMonth: RainwaterMonthName | "None" = "None";
  let peakDeficitGal = 0;
  let peakOverflowMonth: RainwaterMonthName | "None" = "None";
  let peakOverflowGal = 0;

  for (let m = 0; m < 12; m++) {
    const monthName = RAINWATER_MONTHS[m] ?? "Jan";
    const rainIn = input.monthly_rainfall_in[m] ?? 0;
    const storms = stormsPerMonth[m] ?? 0;
    const gross = grossHarvests[m] ?? 0;
    const diverted = firstFlushDiverted[m] ?? 0;
    const inflow = monthlyYields[m] ?? 0;
    const demand = monthlyDemands[m] ?? 0;
    const startStorage = storage;
    const available = startStorage + inflow;
    const rainwaterUsed = Math.min(available, demand);
    const potableMakeup = Math.max(0, demand - rainwaterUsed);
    const postDraw = available - rainwaterUsed;
    const overflow = Math.max(0, postDraw - usableStorageGal);
    storage = Math.min(usableStorageGal, postDraw);

    annualRainwaterUsedGal += rainwaterUsed;
    annualPotableMakeupGal += potableMakeup;
    annualOverflowGal += overflow;

    if (potableMakeup > peakDeficitGal + 1e-6) {
      peakDeficitGal = potableMakeup;
      peakDeficitMonth = monthName;
    }
    if (overflow > peakOverflowGal + 1e-6) {
      peakOverflowGal = overflow;
      peakOverflowMonth = monthName;
    }

    months.push({
      month: monthName,
      rainfallIn: round(rainIn, 2),
      stormEvents: round(storms, 1),
      grossHarvestGal: round(gross, 1),
      firstFlushDivertedGal: round(diverted, 1),
      inflowGal: round(inflow, 1),
      demandGal: round(demand, 1),
      startStorageGal: round(startStorage, 1),
      rainwaterUsedGal: round(rainwaterUsed, 1),
      potableMakeupGal: round(potableMakeup, 1),
      overflowGal: round(overflow, 1),
      endStorageGal: round(storage, 1),
    });
  }
  const periodicEndStorageGal = storage;

  const potableOffsetPct = (annualRainwaterUsedGal / annualDemandGal) * 100;
  const captureEfficiencyPct = annualYieldGal > 0 ? Math.min(100, (annualRainwaterUsedGal / annualYieldGal) * 100) : 0;

  const peakMonthDemandGal = Math.max(...monthlyDemands);
  const peakDayDemandGal = peakMonthDemandGal / input.operating_days_per_month;
  // ARCSA/ASPE 63 §8.3: replenish peak daily non-potable demand within an 8-hour refill period.
  const requiredMakeupGpm = peakDayDemandGal / (8 * 60);

  const offsetTargetPass =
    input.target_potable_offset_pct !== undefined ? potableOffsetPct + 1e-9 >= input.target_potable_offset_pct : null;
  const makeupSupplyPass =
    input.makeup_supply_gpm !== undefined ? input.makeup_supply_gpm + 1e-9 >= requiredMakeupGpm : null;
  const pass = (offsetTargetPass ?? true) && (makeupSupplyPass ?? true);

  const hasIndoorFlushing = (input.toilet_urinal_gpd ?? 0) > 0 || input.monthly_demand_gal !== undefined;
  const hasCoolingTower = (input.cooling_tower_makeup_gpd ?? 0) > 0;
  const hasIrrigation = (input.irrigation_monthly_gal ?? []).some((v) => v > 0);
  const complianceNotes = buildComplianceNotes(hasIndoorFlushing, hasCoolingTower, input.makeup_supply_gpm ?? null, requiredMakeupGpm);

  const issues: CalcIssue[] = [];
  if (offsetTargetPass === false && input.target_potable_offset_pct !== undefined) {
    issues.push({
      severity: "warning",
      message: `Annual potable water offset (${round(potableOffsetPct, 1)}%) is below target (${round(input.target_potable_offset_pct, 1)}%); annual potable makeup required is ${Math.round(annualPotableMakeupGal).toLocaleString("en-US")} gal (peak deficit in ${peakDeficitMonth}).`,
      cite: [ARCSA_CISTERN],
    });
  }
  if (makeupSupplyPass === false && input.makeup_supply_gpm !== undefined) {
    issues.push({
      severity: "warning",
      message: `Provided potable makeup air-gap supply (${round(input.makeup_supply_gpm, 2)} gpm) is below required 8-hour refill rate (${round(requiredMakeupGpm, 2)} gpm) for peak-month demand.`,
      cite: [IPC_MAKEUP],
    });
  }
  if (input.cistern_capacity_gal !== undefined && input.cistern_capacity_gal < recommendedCisternGal && annualOverflowGal > 0) {
    issues.push({
      severity: "info",
      message: `Provided cistern (${Math.round(input.cistern_capacity_gal).toLocaleString("en-US")} gal) is smaller than the mass-curve / drought-reserve recommendation (${recommendedCisternGal.toLocaleString("en-US")} gal); ${Math.round(annualOverflowGal).toLocaleString("en-US")} gal/yr overflows.`,
      cite: [ARCSA_CISTERN],
    });
  }
  if (input.first_flush_gal_per_1000sf < 10) {
    issues.push({
      severity: "warning",
      message: `First-flush diversion (${round(input.first_flush_gal_per_1000sf, 1)} gal/1,000 sf) is below the typical ARCSA/ASPE 63 §5.2 minimum of 10 gal/1,000 sf.`,
      cite: [ARCSA_FIRST_FLUSH],
    });
  }

  const values: CalcValue[] = [
    { key: "runoff_coeff", label: "Catchment runoff coefficient C", value: round(runoffCoeff, 3), unit: "ratio", cite: [runoffCoeffSource === "explicit" ? GIVEN : ARCSA_YIELD] },
    { key: "first_flush_gal", label: "First-flush diverter volume per storm", value: round(firstFlushGal, 1), unit: "gal", cite: [ARCSA_FIRST_FLUSH] },
    { key: "annual_rainfall_in", label: "Annual design rainfall", value: round(annualRainfallIn, 2), unit: "in", cite: [GIVEN] },
    { key: "annual_gross_harvest_gal", label: "Annual gross filtered harvest", value: round(annualGrossHarvestGal, 1), unit: "gal", cite: [ARCSA_YIELD] },
    { key: "annual_first_flush_diverted_gal", label: "Annual first-flush diverted", value: round(annualFirstFlushDivertedGal, 1), unit: "gal", cite: [ARCSA_FIRST_FLUSH] },
    { key: "annual_yield_gal", label: "Annual net harvestable yield", value: round(annualYieldGal, 1), unit: "gal", cite: [ARCSA_YIELD, ARCSA_FIRST_FLUSH] },
    { key: "annual_demand_gal", label: "Annual non-potable demand", value: round(annualDemandGal, 1), unit: "gal", cite: [GIVEN] },
    { key: "annual_rainwater_used_gal", label: "Annual rainwater utilized", value: round(annualRainwaterUsedGal, 1), unit: "gal", cite: [ARCSA_CISTERN] },
    { key: "annual_potable_makeup_gal", label: "Annual potable water makeup", value: round(annualPotableMakeupGal, 1), unit: "gal", cite: [ARCSA_CISTERN, IPC_MAKEUP] },
    { key: "annual_overflow_gal", label: "Annual cistern overflow", value: round(annualOverflowGal, 1), unit: "gal", cite: [ARCSA_CISTERN] },
    { key: "potable_offset_pct", label: "Annual potable water offset", value: round(potableOffsetPct, 2), unit: "pct", cite: [ARCSA_CISTERN] },
    { key: "capture_efficiency_pct", label: "Rainwater capture efficiency", value: round(captureEfficiencyPct, 2), unit: "pct", cite: [ARCSA_CISTERN] },
    { key: "peak_deficit_month", label: "Peak potable makeup deficit month", value: peakDeficitMonth, unit: null, cite: [ARCSA_CISTERN] },
    { key: "recommended_cistern_gal", label: "Recommended gross cistern volume", value: recommendedCisternGal, unit: "gal", cite: [ARCSA_CISTERN] },
    { key: "active_cistern_gal", label: "Evaluated gross cistern volume", value: round(activeCisternGal, 1), unit: "gal", cite: [cisternSizingMode === "provided" ? GIVEN : ARCSA_CISTERN] },
    { key: "usable_storage_gal", label: "Evaluated usable cistern volume", value: round(usableStorageGal, 1), unit: "gal", cite: [ARCSA_CISTERN] },
    { key: "required_makeup_gpm", label: "Minimum potable makeup refill rate (8 hr)", value: round(requiredMakeupGpm, 2), unit: "gpm", cite: [IPC_MAKEUP] },
    { key: "offset_target_pass", label: "Meets target potable water offset", value: offsetTargetPass, unit: null, cite: [ARCSA_CISTERN] },
    { key: "makeup_supply_pass", label: "Meets potable makeup air-gap rate", value: makeupSupplyPass, unit: null, cite: [IPC_MAKEUP] },
    { key: "pass", label: "Overall rainwater harvesting verification", value: pass, unit: null, cite: [ARCSA_CISTERN, IPC_MAKEUP, IPC_NONPOTABLE] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Catchment & pre-filtration",
      detail: `${input.catchment_area_sf.toLocaleString("en-US")} sq ft ${roofSurfaceLabel} (C = ${round(runoffCoeff, 2)}, filter η = ${round(input.filter_efficiency, 2)}): ${round(annualRainfallIn, 2)} in/yr yields ${Math.round(annualGrossHarvestGal).toLocaleString("en-US")} gal/yr gross before first-flush.`,
      cite: [ARCSA_YIELD],
    },
    {
      label: "First-flush diversion (ARCSA/ASPE 63 §5.2)",
      detail: `${round(input.first_flush_gal_per_1000sf, 1)} gal/1,000 sf × ${round(input.catchment_area_sf / 1000, 2)} = ${round(firstFlushGal, 1)} gal/event; annual diversion ${Math.round(annualFirstFlushDivertedGal).toLocaleString("en-US")} gal → net harvestable yield ${Math.round(annualYieldGal).toLocaleString("en-US")} gal/yr.`,
      cite: [ARCSA_FIRST_FLUSH],
    },
    {
      label: "Cistern sizing & usable volume",
      detail: `Drought reserve (${input.drought_reserve_days} days = ${Math.round(droughtReserveNetGal).toLocaleString("en-US")} gal net) vs. mass-curve storage (${Math.round(massCurveNetGal).toLocaleString("en-US")} gal net) → recommended ${recommendedCisternGal.toLocaleString("en-US")} gal gross at ${round(input.usable_fraction * 100, 0)}% usable. Evaluating ${Math.round(activeCisternGal).toLocaleString("en-US")} gal gross (${Math.round(usableStorageGal).toLocaleString("en-US")} gal usable, ${cisternSizingMode === "provided" ? "provided" : "auto-sized"}).`,
      cite: [ARCSA_CISTERN],
    },
    {
      label: "Steady-state 12-month water balance",
      detail: `The periodic year starts at ${Math.round(periodicStartStorageGal).toLocaleString("en-US")} gal and ends at ${Math.round(periodicEndStorageGal).toLocaleString("en-US")} gal: demand ${Math.round(annualDemandGal).toLocaleString("en-US")} gal, rainwater used ${Math.round(annualRainwaterUsedGal).toLocaleString("en-US")} gal (${round(potableOffsetPct, 1)}% potable offset), potable makeup ${Math.round(annualPotableMakeupGal).toLocaleString("en-US")} gal (peak: ${peakDeficitMonth}), overflow ${Math.round(annualOverflowGal).toLocaleString("en-US")} gal (${round(captureEfficiencyPct, 1)}% capture efficiency).`,
      cite: [ARCSA_CISTERN],
    },
    {
      label: "IPC Ch. 13 potable makeup & non-potable compliance",
      detail: `Required 8-hr air-gap makeup refill rate = ${round(requiredMakeupGpm, 2)} gpm${input.makeup_supply_gpm !== undefined ? ` vs provided ${round(input.makeup_supply_gpm, 2)} gpm (${makeupSupplyPass ? "PASS" : "FAIL"})` : " (not checked)"}. Purple piping identification (IPC §1301.2), air-gap backflow protection (§1301.4/§608.15.1), and filtration/UV disinfection (§1302.6) apply.`,
      cite: [IPC_MAKEUP, IPC_NONPOTABLE],
    },
  ];

  const detail: RainwaterHarvestingDetail = {
    catchmentAreaSf: input.catchment_area_sf,
    roofSurface: input.roof_surface ?? null,
    roofSurfaceLabel,
    runoffCoeff: round(runoffCoeff, 4),
    runoffCoeffSource,
    filterEfficiency: round(input.filter_efficiency, 4),
    firstFlushGalPer1000Sf: round(input.first_flush_gal_per_1000sf, 2),
    firstFlushGal: round(firstFlushGal, 2),
    operatingDaysPerMonth: input.operating_days_per_month,
    demandMode: input.monthly_demand_gal !== undefined ? "monthly_array" : "structured_end_uses",
    hasIndoorFlushing,
    hasCoolingTower,
    hasIrrigation,
    cisternSizingMode,
    providedCisternGal: input.cistern_capacity_gal ?? null,
    droughtReserveDays: input.drought_reserve_days,
    usableFraction: input.usable_fraction,
    droughtReserveNetGal: round(droughtReserveNetGal, 1),
    massCurveNetGal: round(massCurveNetGal, 1),
    recommendedNetGal: round(recommendedNetGal, 1),
    recommendedCisternGal,
    activeCisternGal: round(activeCisternGal, 1),
    usableStorageGal: round(usableStorageGal, 1),
    initialStorageFraction: input.initial_storage_fraction,
    year1EndStorageGal: round(year1EndStorageGal, 1),
    year2StartStorageGal: round(year2StartStorageGal, 1),
    year2EndStorageGal: round(year2EndStorageGal, 1),
    periodicStartStorageGal: round(periodicStartStorageGal, 1),
    periodicEndStorageGal: round(periodicEndStorageGal, 1),
    annualRainfallIn: round(annualRainfallIn, 2),
    annualGrossHarvestGal: round(annualGrossHarvestGal, 1),
    annualFirstFlushDivertedGal: round(annualFirstFlushDivertedGal, 1),
    annualYieldGal: round(annualYieldGal, 1),
    annualDemandGal: round(annualDemandGal, 1),
    annualRainwaterUsedGal: round(annualRainwaterUsedGal, 1),
    annualPotableMakeupGal: round(annualPotableMakeupGal, 1),
    annualOverflowGal: round(annualOverflowGal, 1),
    potableOffsetPct: round(potableOffsetPct, 2),
    captureEfficiencyPct: round(captureEfficiencyPct, 2),
    peakDeficitMonth,
    peakDeficitGal: round(peakDeficitGal, 1),
    peakOverflowMonth,
    peakOverflowGal: round(peakOverflowGal, 1),
    targetPotableOffsetPct: input.target_potable_offset_pct ?? null,
    offsetTargetPass,
    peakMonthDemandGal: round(peakMonthDemandGal, 1),
    requiredMakeupGpm: round(requiredMakeupGpm, 2),
    makeupSupplyGpm: input.makeup_supply_gpm ?? null,
    makeupSupplyPass,
    pass,
    months,
    complianceNotes,
  };

  return { values, steps, issues, detail };
}

export const rainwaterHarvestingCalc = defineCalc({
  id: RAINWATER_HARVESTING_CALC_ID,
  version: RAINWATER_HARVESTING_CALC_VERSION,
  domain: "plumbing",
  title: "Rainwater harvesting cistern sizing & water balance (ARCSA/ASPE 63)",
  summary:
    "Commercial rainwater harvesting cistern sizing, ARCSA/ASPE 63-2020 §5.2 first-flush diversion, steady-state 12-month water balance, annual potable water offset, capture efficiency, and IPC Chapter 13 potable makeup air-gap & treatment compliance check.",
  codeFamily: null,
  needsModel: false,
  input: rainwaterHarvestingInputSchema,
  example: {
    catchment_area_sf: 40_000,
    roof_surface: "membrane_tpo_epdm",
    filter_efficiency: 0.9,
    first_flush_gal_per_1000sf: 10,
    storm_events_per_month: 4,
    monthly_rainfall_in: [5.6, 3.8, 3.9, 2.8, 1.9, 1.5, 0.7, 0.9, 1.6, 3.6, 6.2, 5.4],
    toilet_urinal_gpd: 1200,
    operating_days_per_month: 22,
    cistern_capacity_gal: 15_000,
    target_potable_offset_pct: 70,
    makeup_supply_gpm: 10,
  },
  references: RAINWATER_HARVESTING_REFERENCES,
  run: (input) => runRainwaterHarvesting(input),
});
