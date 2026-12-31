import {
  defineCalc,
  lookupTable2D,
  type CalcOutput,
  type Table2DColumn,
  type TableLookupOptions,
} from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { runoffCoefficientProblem, runoffCoefficientRow, RUNOFF_COEFFICIENTS } from "./runoff";
import { TIME_OF_CONCENTRATION_REFERENCES } from "./reference-cases";

/**
 * Stormwater hydrology utilities:
 * - Time of concentration (Tc): Kirpich (1940) and USDA NRCS TR-55 (sheet,
 *   shallow concentrated, and open-channel flow segments) with configurable
 *   minimum inlet time (default 5 min).
 * - Synthetic Mid-Atlantic/temperate NOAA Atlas 14-style Intensity-Duration-
 *   Frequency (IDF) curves evaluated by bilinear interpolation via the
 *   kernel's `lookupTable2D`.
 * - Area-weighted composite rational runoff coefficient C.
 */

/** Exact US customary Manning factor (1 / 0.3048)^(1/3) ≈ 1.48591857, matching SI Manning in `manning.ts`. */
export const MANNING_KU_US = Math.pow(1 / 0.3048, 1 / 3);

/** Standard minimum inlet time of concentration in urban drainage design (minutes). */
export const DEFAULT_MIN_INLET_TIME_MIN = 5;

/** Square feet per acre. */
export const FT2_PER_ACRE = 43560;

export const KIRPICH_TC_CITATION: CivilCitation = {
  source: "method",
  code: "Kirpich (1940) / FHWA HEC-22",
  edition: "4th ed.",
  clause: "Time of concentration",
  detail: "Empirical overland/channel time of concentration Tc = 0.0078·L^0.77·S^(-0.385) with L in ft, S in ft/ft, and Tc in minutes",
  text: "Kirpich (1940) time of concentration Tc = 0.0078·L^0.77·S^(-0.385), FHWA HEC-22 4th Ed.",
};

export const TR55_TC_CITATION: CivilCitation = {
  source: "method",
  code: "USDA NRCS TR-55, Urban Hydrology for Small Watersheds",
  edition: "2nd ed. (1986)",
  clause: "Chapter 3, Equations 3-1 & 3-3",
  detail: "Segmental travel time summing sheet flow (kinematic wave), shallow concentrated flow (paved/unpaved velocity vs slope), and Manning open-channel flow",
  text: "NRCS TR-55 (1986) Chapter 3 segmental time of concentration (sheet, shallow concentrated, and channel flow)",
};

export const IDF_CURVES_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "FHWA HEC-22 / NOAA Atlas 14-style synthetic IDF",
  edition: "4th ed.",
  clause: "Intensity-Duration-Frequency curves",
  detail: "Synthetic Mid-Atlantic/temperate rainfall intensity table (in/h) across 2- through 100-year return periods and 5- to 1440-minute durations; replace with local agency Atlas 14 tables for permit design",
  text: "Synthetic Mid-Atlantic/temperate IDF curves (in/h) interpolated via 2D piecewise-linear lookup, FHWA HEC-22 4th Ed.",
};

export const COMPOSITE_C_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Rational method composite runoff coefficient",
  detail: "Area-weighted rational runoff coefficient C = Σ(Ci·Ai) / ΣAi across heterogeneous land-cover subareas",
  text: "Area-weighted composite rational runoff coefficient C = Σ(Ci·Ai)/ΣAi, FHWA HEC-22 4th Ed.",
};

function requirePositiveFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`[civil/hydrology] ${label} must be a positive finite number, not ${value}`);
  }
}

function requireNonNegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`[civil/hydrology] ${label} must be a non-negative finite number, not ${value}`);
  }
}

/**
 * Kirpich (1940) time of concentration in minutes:
 * `Tc = 0.0078 * L^0.77 * S^(-0.385)`
 * where `lengthFt` is flow path length (ft) and `slopeFtPerFt` is average slope (ft/ft).
 */
export function kirpichTcMin(lengthFt: number, slopeFtPerFt: number): number {
  requirePositiveFinite(lengthFt, "flow length (ft)");
  requirePositiveFinite(slopeFtPerFt, "flow slope (ft/ft)");
  return 0.0078 * Math.pow(lengthFt, 0.77) * Math.pow(slopeFtPerFt, -0.385);
}

/**
 * USDA NRCS TR-55 Equation 3-3 sheet flow travel time, returned in minutes.
 * TR-55 Eq. 3-3 gives travel time in hours as `0.007 * (n * L)^0.8 / (P2^0.5 * S^0.4)`;
 * multiplying by 60 converts directly to minutes (`0.42 * (n * L)^0.8 / (P2^0.5 * S^0.4)`).
 */
export function tr55SheetFlowMin(n: number, lengthFt: number, p2In: number, slopeFtPerFt: number): number {
  requirePositiveFinite(n, "sheet-flow Manning's n");
  requirePositiveFinite(lengthFt, "sheet-flow length (ft)");
  requirePositiveFinite(p2In, "2-year 24-hour rainfall P2 (in)");
  requirePositiveFinite(slopeFtPerFt, "sheet-flow slope (ft/ft)");
  const hours = (0.007 * Math.pow(n * lengthFt, 0.8)) / (Math.pow(p2In, 0.5) * Math.pow(slopeFtPerFt, 0.4));
  return hours * 60;
}

/**
 * USDA NRCS TR-55 Equation 3-1 / Figure 3-1 shallow concentrated flow travel time (minutes).
 * Uses `V = 20.3282 * sqrt(S)` for paved surfaces and `V = 16.1345 * sqrt(S)` for unpaved surfaces (ft/s),
 * then `Tt = L / (60 * V)`.
 */
export function tr55ShallowConcentratedMin(lengthFt: number, slopeFtPerFt: number, surface: "paved" | "unpaved"): number {
  requirePositiveFinite(lengthFt, "shallow concentrated length (ft)");
  requirePositiveFinite(slopeFtPerFt, "shallow concentrated slope (ft/ft)");
  const coeff = surface === "paved" ? 20.3282 : 16.1345;
  const velocityFps = coeff * Math.sqrt(slopeFtPerFt);
  return lengthFt / (60 * velocityFps);
}

/**
 * Open-channel travel time (minutes) from Manning's equation:
 * `V = (Ku / n) * R^(2/3) * S^(1/2)` (ft/s) and `Tt = L / (60 * V)`.
 */
export function tr55ChannelFlowMin(
  lengthFt: number,
  hydraulicRadiusFt: number,
  slopeFtPerFt: number,
  manningN: number,
): number {
  requirePositiveFinite(lengthFt, "channel length (ft)");
  requirePositiveFinite(hydraulicRadiusFt, "channel hydraulic radius (ft)");
  requirePositiveFinite(slopeFtPerFt, "channel slope (ft/ft)");
  requirePositiveFinite(manningN, "channel Manning's n");
  const velocityFps = (MANNING_KU_US / manningN) * Math.pow(hydraulicRadiusFt, 2 / 3) * Math.sqrt(slopeFtPerFt);
  return lengthFt / (60 * velocityFps);
}

export type Tr55FlowSegment =
  | {
      readonly kind: "sheet";
      readonly label?: string;
      readonly manningN: number;
      readonly lengthFt: number;
      readonly p2In: number;
      readonly slopeFtPerFt: number;
    }
  | {
      readonly kind: "shallow_concentrated";
      readonly label?: string;
      readonly lengthFt: number;
      readonly slopeFtPerFt: number;
      readonly surface: "paved" | "unpaved";
    }
  | {
      readonly kind: "channel";
      readonly label?: string;
      readonly lengthFt: number;
      readonly hydraulicRadiusFt: number;
      readonly slopeFtPerFt: number;
      readonly manningN: number;
    };

export type TimeOfConcentrationSpec =
  | {
      readonly method: "kirpich";
      readonly lengthFt: number;
      readonly slopeFtPerFt: number;
      readonly minInletTimeMin?: number;
    }
  | {
      readonly method: "tr55";
      readonly segments: readonly Tr55FlowSegment[];
      readonly minInletTimeMin?: number;
    }
  | {
      readonly method: "explicit";
      readonly tcMin: number;
      readonly minInletTimeMin?: number;
    };

export interface TcSegmentResult {
  readonly kind: "kirpich" | "sheet" | "shallow_concentrated" | "channel" | "explicit";
  readonly label: string;
  readonly lengthFt: number | null;
  readonly velocityFps: number | null;
  readonly travelTimeMin: number;
}

export interface TimeOfConcentrationResult {
  readonly method: TimeOfConcentrationSpec["method"];
  readonly computedMin: number;
  readonly minInletTimeMin: number;
  readonly tcMin: number;
  readonly floorApplied: boolean;
  readonly segments: readonly TcSegmentResult[];
  readonly warnings: readonly string[];
}

/**
 * Computes catchment time of concentration (minutes) using Kirpich, multi-segment
 * NRCS TR-55 (sheet + shallow concentrated + channel), or an explicit Tc value,
 * enforcing a minimum inlet time floor (default 5 min).
 */
export function computeTimeOfConcentration(spec: TimeOfConcentrationSpec): TimeOfConcentrationResult {
  const minInletTimeMin = spec.minInletTimeMin ?? DEFAULT_MIN_INLET_TIME_MIN;
  requireNonNegativeFinite(minInletTimeMin, "minimum inlet time (min)");
  const warnings: string[] = [];

  if (spec.method === "explicit") {
    requirePositiveFinite(spec.tcMin, "explicit Tc (min)");
    const tcMin = Math.max(spec.tcMin, minInletTimeMin);
    return {
      method: "explicit",
      computedMin: spec.tcMin,
      minInletTimeMin,
      tcMin,
      floorApplied: spec.tcMin < minInletTimeMin,
      segments: [{ kind: "explicit", label: "Explicit inlet time", lengthFt: null, velocityFps: null, travelTimeMin: spec.tcMin }],
      warnings,
    };
  }

  if (spec.method === "kirpich") {
    const computedMin = kirpichTcMin(spec.lengthFt, spec.slopeFtPerFt);
    const velocityFps = spec.lengthFt / (60 * computedMin);
    const tcMin = Math.max(computedMin, minInletTimeMin);
    return {
      method: "kirpich",
      computedMin,
      minInletTimeMin,
      tcMin,
      floorApplied: computedMin < minInletTimeMin,
      segments: [{ kind: "kirpich", label: "Kirpich overland/channel path", lengthFt: spec.lengthFt, velocityFps, travelTimeMin: computedMin }],
      warnings,
    };
  }

  if (spec.segments.length === 0) {
    throw new RangeError("[civil/hydrology] TR-55 time of concentration requires at least one flow segment");
  }

  const segments: TcSegmentResult[] = [];
  let computedMin = 0;

  for (let idx = 0; idx < spec.segments.length; idx++) {
    const seg = spec.segments[idx];
    if (!seg) continue;
    if (seg.kind === "sheet") {
      if (seg.lengthFt > 300) {
        warnings.push(`Sheet flow segment "${seg.label ?? `#${idx + 1}`}" length (${seg.lengthFt.toFixed(0)} ft) exceeds the 300 ft TR-55 upper limit.`);
      }
      const tt = tr55SheetFlowMin(seg.manningN, seg.lengthFt, seg.p2In, seg.slopeFtPerFt);
      const velocityFps = seg.lengthFt / (60 * tt);
      computedMin += tt;
      segments.push({
        kind: "sheet",
        label: seg.label ?? `Sheet flow #${idx + 1}`,
        lengthFt: seg.lengthFt,
        velocityFps,
        travelTimeMin: tt,
      });
    } else if (seg.kind === "shallow_concentrated") {
      const tt = tr55ShallowConcentratedMin(seg.lengthFt, seg.slopeFtPerFt, seg.surface);
      const velocityFps = seg.lengthFt / (60 * tt);
      computedMin += tt;
      segments.push({
        kind: "shallow_concentrated",
        label: seg.label ?? `Shallow concentrated (${seg.surface}) #${idx + 1}`,
        lengthFt: seg.lengthFt,
        velocityFps,
        travelTimeMin: tt,
      });
    } else {
      const tt = tr55ChannelFlowMin(seg.lengthFt, seg.hydraulicRadiusFt, seg.slopeFtPerFt, seg.manningN);
      const velocityFps = seg.lengthFt / (60 * tt);
      computedMin += tt;
      segments.push({
        kind: "channel",
        label: seg.label ?? `Open channel #${idx + 1}`,
        lengthFt: seg.lengthFt,
        velocityFps,
        travelTimeMin: tt,
      });
    }
  }

  const tcMin = Math.max(computedMin, minInletTimeMin);
  return {
    method: "tr55",
    computedMin,
    minInletTimeMin,
    tcMin,
    floorApplied: computedMin < minInletTimeMin,
    segments,
    warnings,
  };
}

/** Standard IDF curve durations (minutes). */
export const DEFAULT_IDF_DURATIONS_MIN: readonly number[] = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];

/** Standard IDF curve return periods (years). */
export const DEFAULT_IDF_RETURN_PERIODS_YR: readonly number[] = [2, 10, 25, 50, 100];

function idfColumn(returnPeriodYr: number, intensities: readonly number[]): Table2DColumn {
  return {
    key: returnPeriodYr,
    points: DEFAULT_IDF_DURATIONS_MIN.map((durationMin, idx) => ({
      x: durationMin,
      y: intensities[idx] ?? 0,
    })),
  };
}

/**
 * Synthetic Mid-Atlantic/temperate NOAA Atlas 14-style Intensity-Duration-Frequency
 * (IDF) table stored as kernel `Table2DColumn[]` (`key` = return period in years,
 * `x` = duration in minutes, `y` = rainfall intensity in in/h).
 */
export const DEFAULT_IDF_CURVES: readonly Table2DColumn[] = [
  idfColumn(2, [4.60, 3.68, 3.08, 2.12, 1.34, 0.80, 0.58, 0.35, 0.21, 0.125]),
  idfColumn(10, [6.10, 4.92, 4.14, 2.92, 1.90, 1.15, 0.84, 0.51, 0.31, 0.185]),
  idfColumn(25, [6.95, 5.62, 4.74, 3.38, 2.24, 1.37, 1.01, 0.62, 0.38, 0.228]),
  idfColumn(50, [7.60, 6.16, 5.21, 3.75, 2.52, 1.55, 1.15, 0.71, 0.44, 0.265]),
  idfColumn(100, [8.25, 6.70, 5.68, 4.12, 2.81, 1.74, 1.30, 0.81, 0.50, 0.305]),
];

export interface IdfLookupResult {
  readonly intensityInPerHr: number;
  readonly returnPeriodYr: number;
  readonly durationMin: number;
  readonly clamped: boolean;
  readonly extrapolated: boolean;
}

/**
 * Evaluates rainfall intensity (in/h) from a 2D IDF curve family via the kernel's
 * `lookupTable2D` bilinear interpolation across return period (years) and duration (minutes).
 */
export function lookupIdfIntensity(
  curves: readonly Table2DColumn[],
  returnPeriodYr: number,
  durationMin: number,
  options: TableLookupOptions = {},
): IdfLookupResult {
  requirePositiveFinite(returnPeriodYr, "return period (yr)");
  requirePositiveFinite(durationMin, "storm duration (min)");
  const hit = lookupTable2D(curves, returnPeriodYr, durationMin, options);
  if (!hit) {
    throw new RangeError(`[civil/hydrology] IDF lookup failed for return period ${returnPeriodYr} yr, duration ${durationMin} min`);
  }
  return {
    intensityInPerHr: hit.value,
    returnPeriodYr,
    durationMin,
    clamped: hit.clamped,
    extrapolated: hit.extrapolated,
  };
}

/** Why a return period can't be read from these curves, in words; null when they cover it. The nearest curve is another storm. */
export function returnPeriodIssue(curves: readonly Table2DColumn[], returnPeriodYr: number): string | null {
  const keys = curves.map((c) => c.key);
  const least = Math.min(...keys);
  const most = Math.max(...keys);
  return returnPeriodYr >= least && returnPeriodYr <= most ? null : `the rainfall table covers ${least} to ${most} years, not ${returnPeriodYr}`;
}

export interface CompositeSubareaInput {
  readonly label?: string;
  readonly areaFt2: number;
  readonly surface?: string;
  readonly c?: number;
}

export interface CompositeSubareaBreakdown {
  readonly label: string;
  readonly areaFt2: number;
  readonly areaAcres: number;
  readonly surface: string | null;
  readonly c: number;
  readonly caAcres: number;
  readonly weightPct: number;
}

export interface CompositeRunoffResult {
  readonly compositeC: number;
  readonly totalAreaFt2: number;
  readonly totalAreaAcres: number;
  readonly totalCaAcres: number;
  readonly breakdown: readonly CompositeSubareaBreakdown[];
}

/**
 * Computes area-weighted composite runoff coefficient `C = Σ(Ci * Ai) / ΣAi`,
 * total area (ft² and acres), and per-cover breakdown.
 */
export function compositeRunoffCoefficient(subareas: readonly CompositeSubareaInput[]): CompositeRunoffResult {
  if (subareas.length === 0) {
    throw new RangeError("[civil/hydrology] compositeRunoffCoefficient requires at least one subarea");
  }

  const resolved: Array<{ label: string; areaFt2: number; surface: string | null; c: number }> = [];
  let totalAreaFt2 = 0;
  let totalCaFt2 = 0;

  for (let i = 0; i < subareas.length; i++) {
    const item = subareas[i];
    if (!item) continue;
    requireNonNegativeFinite(item.areaFt2, `subarea[${i}].areaFt2`);
    let c: number;
    let surface: string | null = item.surface ?? null;
    if (item.c !== undefined) {
      const problem = runoffCoefficientProblem(item.c);
      if (problem) throw new RangeError(`[civil/hydrology] subarea[${i}]: ${problem}`);
      c = item.c;
    } else if (item.surface !== undefined) {
      const row = runoffCoefficientRow(item.surface);
      if (!row) {
        throw new RangeError(`[civil/hydrology] unknown surface "${item.surface}" on subarea[${i}]`);
      }
      c = row.design;
      surface = row.id;
    } else {
      throw new RangeError(`[civil/hydrology] subarea[${i}] must specify either c or surface`);
    }
    const label = item.label ?? surface ?? `Subarea ${i + 1}`;
    resolved.push({ label, areaFt2: item.areaFt2, surface, c });
    totalAreaFt2 += item.areaFt2;
    totalCaFt2 += c * item.areaFt2;
  }

  if (totalAreaFt2 <= 0) {
    throw new RangeError("[civil/hydrology] total subarea must be greater than zero");
  }

  const compositeC = totalCaFt2 / totalAreaFt2;
  const totalAreaAcres = totalAreaFt2 / FT2_PER_ACRE;
  const totalCaAcres = totalCaFt2 / FT2_PER_ACRE;
  const breakdown: CompositeSubareaBreakdown[] = resolved.map((r) => {
    const areaAcres = r.areaFt2 / FT2_PER_ACRE;
    return {
      label: r.label,
      areaFt2: r.areaFt2,
      areaAcres,
      surface: r.surface,
      c: r.c,
      caAcres: r.c * areaAcres,
      weightPct: (r.areaFt2 / totalAreaFt2) * 100,
    };
  });

  return {
    compositeC,
    totalAreaFt2,
    totalAreaAcres,
    totalCaAcres,
    breakdown,
  };
}

// ---------------------------------------------------------------------------
// Calc plugin: civil.time_of_concentration
// ---------------------------------------------------------------------------

const tr55SheetSegmentSchema = z
  .object({
    kind: z.literal("sheet"),
    label: z.string().trim().min(1).max(80).optional(),
    manning_n: z.number().positive(),
    length_ft: z.number().positive(),
    p2_in: z.number().positive(),
    slope_ft_per_ft: z.number().positive(),
  })
  .strict();

const tr55ShallowSegmentSchema = z
  .object({
    kind: z.literal("shallow_concentrated"),
    label: z.string().trim().min(1).max(80).optional(),
    length_ft: z.number().positive(),
    slope_ft_per_ft: z.number().positive(),
    surface: z.enum(["paved", "unpaved"]),
  })
  .strict();

const tr55ChannelSegmentSchema = z
  .object({
    kind: z.literal("channel"),
    label: z.string().trim().min(1).max(80).optional(),
    length_ft: z.number().positive(),
    hydraulic_radius_ft: z.number().positive(),
    slope_ft_per_ft: z.number().positive(),
    manning_n: z.number().positive(),
  })
  .strict();

const surfaceIds = RUNOFF_COEFFICIENTS.map((r) => r.id) as [string, ...string[]];

const compositeSubareaSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    area_ft2: z.number().nonnegative(),
    surface: z.enum(surfaceIds).optional(),
    c: z.number().min(0).max(1).optional(),
  })
  .strict()
  .refine((v) => v.c !== undefined || v.surface !== undefined, { message: "give c or surface for each subarea" });

export const timeOfConcentrationInput = z
  .object({
    method: z.enum(["kirpich", "tr55", "explicit"]),
    /** Kirpich flow path length (ft). Required when method is "kirpich". */
    length_ft: z.number().positive().optional(),
    /** Kirpich average slope (ft/ft). Required when method is "kirpich". */
    slope_ft_per_ft: z.number().positive().optional(),
    /** TR-55 flow path segments. Required when method is "tr55". */
    segments: z.array(z.discriminatedUnion("kind", [tr55SheetSegmentSchema, tr55ShallowSegmentSchema, tr55ChannelSegmentSchema])).min(1).optional(),
    /** Explicit Tc (min). Required when method is "explicit". */
    tc_min: z.number().positive().optional(),
    /** Minimum inlet time floor (min). Default 5 min. */
    min_inlet_time_min: z.number().nonnegative().optional(),
    /** Optional return period (yr) to evaluate design intensity from the default IDF curves. */
    return_period_yr: z.number().positive().superRefine((years, ctx) => {
      const uncovered = returnPeriodIssue(DEFAULT_IDF_CURVES, years);
      if (uncovered) ctx.addIssue({ code: "custom", message: `${uncovered}. Give a return period it covers, or leave it out` });
    }).optional(),
    /** Optional subareas to compute composite C alongside Tc. */
    subareas: z.array(compositeSubareaSchema).min(1).optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.method === "kirpich" && v.length_ft !== undefined && v.slope_ft_per_ft !== undefined) ||
      (v.method === "tr55" && v.segments !== undefined && v.segments.length > 0) ||
      (v.method === "explicit" && v.tc_min !== undefined),
    { message: "provide length_ft & slope_ft_per_ft for kirpich, segments for tr55, or tc_min for explicit" },
  );

export type TimeOfConcentrationInput = z.output<typeof timeOfConcentrationInput>;

export interface TimeOfConcentrationCalcDetail {
  readonly tc: TimeOfConcentrationResult;
  readonly idf: IdfLookupResult | null;
  readonly composite: CompositeRunoffResult | null;
}

export function runTimeOfConcentration(input: TimeOfConcentrationInput): CalcOutput<TimeOfConcentrationCalcDetail> {
  let spec: TimeOfConcentrationSpec;
  if (input.method === "kirpich") {
    spec = {
      method: "kirpich",
      lengthFt: input.length_ft ?? 1,
      slopeFtPerFt: input.slope_ft_per_ft ?? 0.01,
      ...(input.min_inlet_time_min !== undefined ? { minInletTimeMin: input.min_inlet_time_min } : {}),
    };
  } else if (input.method === "tr55") {
    const segments: Tr55FlowSegment[] = (input.segments ?? []).map((s): Tr55FlowSegment => {
      if (s.kind === "sheet") {
        return {
          kind: "sheet",
          ...(s.label !== undefined ? { label: s.label } : {}),
          manningN: s.manning_n,
          lengthFt: s.length_ft,
          p2In: s.p2_in,
          slopeFtPerFt: s.slope_ft_per_ft,
        };
      }
      if (s.kind === "shallow_concentrated") {
        return {
          kind: "shallow_concentrated",
          ...(s.label !== undefined ? { label: s.label } : {}),
          lengthFt: s.length_ft,
          slopeFtPerFt: s.slope_ft_per_ft,
          surface: s.surface,
        };
      }
      return {
        kind: "channel",
        ...(s.label !== undefined ? { label: s.label } : {}),
        lengthFt: s.length_ft,
        hydraulicRadiusFt: s.hydraulic_radius_ft,
        slopeFtPerFt: s.slope_ft_per_ft,
        manningN: s.manning_n,
      };
    });
    spec = {
      method: "tr55",
      segments,
      ...(input.min_inlet_time_min !== undefined ? { minInletTimeMin: input.min_inlet_time_min } : {}),
    };
  } else {
    spec = {
      method: "explicit",
      tcMin: input.tc_min ?? DEFAULT_MIN_INLET_TIME_MIN,
      ...(input.min_inlet_time_min !== undefined ? { minInletTimeMin: input.min_inlet_time_min } : {}),
    };
  }

  const tc = computeTimeOfConcentration(spec);
  const methodCite = input.method === "kirpich" ? [KIRPICH_TC_CITATION] : [TR55_TC_CITATION];
  const idf = input.return_period_yr !== undefined ? lookupIdfIntensity(DEFAULT_IDF_CURVES, input.return_period_yr, tc.tcMin) : null;
  const composite =
    input.subareas !== undefined
      ? compositeRunoffCoefficient(
          input.subareas.map((s) => ({
            ...(s.label !== undefined ? { label: s.label } : {}),
            areaFt2: s.area_ft2,
            ...(s.surface !== undefined ? { surface: s.surface } : {}),
            ...(s.c !== undefined ? { c: s.c } : {}),
          })),
        )
      : null;

  const values: CalcOutput<TimeOfConcentrationCalcDetail>["values"][number][] = [
    { key: "tc_min", label: "Time of concentration (Tc)", value: tc.tcMin, unit: "min", cite: methodCite },
    { key: "computed_tc_min", label: "Computed travel time", value: tc.computedMin, unit: "min", cite: methodCite },
  ];
  if (idf) {
    values.push({
      key: "idf_intensity_in_per_h",
      label: `${idf.returnPeriodYr}-yr rainfall intensity`,
      value: idf.intensityInPerHr,
      unit: "in/h",
      cite: [IDF_CURVES_CITATION],
    });
  }
  if (composite) {
    values.push({
      key: "composite_c",
      label: "Composite runoff coefficient C",
      value: composite.compositeC,
      unit: "1",
      cite: [COMPOSITE_C_CITATION],
    });
  }

  const steps: CalcOutput<TimeOfConcentrationCalcDetail>["steps"][number][] = tc.segments.map((seg) => ({
    label: seg.label,
    detail:
      seg.lengthFt !== null && seg.velocityFps !== null
        ? `L = ${seg.lengthFt.toFixed(1)} ft at V = ${seg.velocityFps.toFixed(2)} ft/s -> Tt = ${seg.travelTimeMin.toFixed(2)} min`
        : `Tt = ${seg.travelTimeMin.toFixed(2)} min`,
    cite: methodCite,
  }));

  steps.push({
    label: "Governing Tc",
    detail: tc.floorApplied
      ? `Computed ${tc.computedMin.toFixed(2)} min is below the ${tc.minInletTimeMin.toFixed(1)} min minimum inlet time; governing Tc = ${tc.tcMin.toFixed(2)} min.`
      : `Governing Tc = ${tc.tcMin.toFixed(2)} min (minimum floor ${tc.minInletTimeMin.toFixed(1)} min).`,
    cite: methodCite,
  });

  if (idf) {
    steps.push({
      label: "IDF intensity",
      detail: `${idf.returnPeriodYr}-yr return period at ${idf.durationMin.toFixed(2)} min duration yields i = ${idf.intensityInPerHr.toFixed(3)} in/h${idf.clamped ? " (clamped to table bounds)" : ""}.`,
      cite: [IDF_CURVES_CITATION],
    });
  }
  if (composite) {
    steps.push({
      label: "Composite C",
      detail: `Weighted across ${composite.breakdown.length} subareas (${composite.totalAreaAcres.toFixed(3)} ac total): C = ${composite.compositeC.toFixed(3)}.`,
      cite: [COMPOSITE_C_CITATION],
    });
  }

  const issues: CalcOutput<TimeOfConcentrationCalcDetail>["issues"][number][] = tc.warnings.map((message) => ({
    severity: "warning",
    message,
    cite: methodCite,
  }));

  return {
    values,
    steps,
    issues,
    detail: { tc, idf, composite },
  };
}

export const TIME_OF_CONCENTRATION_EXAMPLE: z.input<typeof timeOfConcentrationInput> = {
  method: "tr55",
  segments: [
    { kind: "sheet", label: "Turf sheet flow", manning_n: 0.15, length_ft: 100, p2_in: 3.0, slope_ft_per_ft: 0.02 },
    { kind: "shallow_concentrated", label: "Paved swale", length_ft: 250, slope_ft_per_ft: 0.015, surface: "paved" },
    { kind: "channel", label: "Concrete gutter", length_ft: 400, hydraulic_radius_ft: 0.35, slope_ft_per_ft: 0.01, manning_n: 0.015 },
  ],
  min_inlet_time_min: 5,
  return_period_yr: 10,
};

export const TIME_OF_CONCENTRATION_CALC = defineCalc({
  id: "civil.time_of_concentration",
  version: "1.0.0",
  domain: "civil",
  title: "Time of concentration (Kirpich / TR-55)",
  summary:
    "Computes catchment time of concentration (minutes) using Kirpich (1940) or multi-segment USDA NRCS TR-55 (sheet, shallow concentrated, and open-channel flow) with a minimum inlet time floor, optional IDF intensity lookup, and optional composite C.",
  codeFamily: null,
  needsModel: false,
  input: timeOfConcentrationInput,
  example: TIME_OF_CONCENTRATION_EXAMPLE,
  references: TIME_OF_CONCENTRATION_REFERENCES,
  run: (input) => runTimeOfConcentration(input),
});
