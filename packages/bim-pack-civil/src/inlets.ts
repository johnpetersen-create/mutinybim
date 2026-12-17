import {
  defineCalc,
  lookupTable1D,
  type CalcOutput,
  type ChartData,
  type ChartKind,
  type ChartMarker,
  type ChartSeries,
  type LookupPoint,
  type ModelState,
} from "@permitzip/bim-pack/runtime";
import { unitSystemOf } from "@permitzip/bim-kernel";
import { convert, formatter, PROFILE_METRIC_MM, to, toSI } from "@permitzip/bim-units";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { GRAVITY_FPS2 } from "./hec22";
import { CIVIL_CLASS } from "./ids";
import { solveStormNetwork } from "./network";

/**
 * FHWA HEC-22 (4th Edition) Chapter 4 Storm Inlet Capacity & Gutter Spread:
 * - Modified Manning triangular gutter spread (`gutterSpreadFt`).
 * - Sag grate & curb/combination inlet weir/orifice capacity with clogging factor.
 * - On-grade grate, curb-opening, and combination inlet efficiency & bypass flow.
 * - Standard head-vs-capacity lookup curves (`STANDARD_INLET_CURVES`) using
 *   kernel `lookupTable1D`.
 * - Standalone calc (`INLET_CAPACITY_CALC`, `civil.inlet_capacity`) and live
 *   sheet chart kind (`INLET_CAPACITY_CHART_KIND`, `civil.inlet_capacity_curve`).
 */

/** Standard sag grate weir coefficient (US customary, ft^(1/2)/s). */
export const SAG_GRATE_WEIR_CW = 3.0;
/** Standard sag grate orifice discharge coefficient. */
export const SAG_GRATE_ORIFICE_CO = 0.67;
/** Default asphalt/concrete gutter Manning's n. */
export const DEFAULT_GUTTER_MANNING_N = 0.016;
/** Default allowable gutter spread criterion (ft). */
export const DEFAULT_MAX_SPREAD_FT = 8.0;

export const HEC22_INLET_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Chapter 4, Pavement Drainage & Inlet Capacity (Eq. 4-2, §4.4)",
  detail: "Modified Manning triangular gutter spread Q = (0.56/n)·Sx^1.67·SL^0.5·T^2.67, on-grade frontal/side interception and curb length LT, and sag weir (Cw=3.0) vs orifice (Co=0.67) governing capacity",
  text: "FHWA HEC-22 4th Ed. Chapter 4 gutter spread and on-grade / sag inlet capacity equations",
};

export const HEC22_SPREAD_CRITERION: CivilCitation = {
  source: "design_criteria",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Allowable pavement spread",
  detail: "Maximum allowable gutter water spread (default 8.0 ft) so travel lanes remain clear during the design storm",
  text: "Maximum allowable gutter spread (default 8.0 ft), FHWA HEC-22 4th Ed.",
};

function requirePositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`[civil/inlets] ${label} must be positive and finite, not ${value}`);
  }
}

function requireNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`[civil/inlets] ${label} must be non-negative and finite, not ${value}`);
  }
}

/**
 * FHWA HEC-22 Equation 4-2 modified Manning triangular gutter spread `T` (ft):
 * `Q = (0.56 / n) * Sx^1.67 * SL^0.5 * T^2.67`
 * Solved for `T`: `T = (Q * n / (0.56 * Sx^1.67 * SL^0.5))^(1 / 2.67)`.
 */
export function gutterSpreadFt(
  flowCfs: number,
  longitudinalSlope: number,
  crossSlope: number,
  gutterManningN = DEFAULT_GUTTER_MANNING_N,
): number {
  requireNonNegative(flowCfs, "gutter flow (cfs)");
  requirePositive(longitudinalSlope, "longitudinal slope SL (ft/ft)");
  requirePositive(crossSlope, "cross slope Sx (ft/ft)");
  requirePositive(gutterManningN, "gutter Manning's n");
  if (flowCfs === 0) return 0;
  const denom = 0.56 * Math.pow(crossSlope, 1.67) * Math.sqrt(longitudinalSlope);
  return Math.pow((flowCfs * gutterManningN) / denom, 1 / 2.67);
}

/** Depth of water at the curb face `d = T * Sx` (ft) for a uniform cross-slope triangular gutter. */
export function gutterDepthAtCurbFt(spreadFt: number, crossSlope: number): number {
  requireNonNegative(spreadFt, "spread (ft)");
  requirePositive(crossSlope, "cross slope Sx (ft/ft)");
  return spreadFt * crossSlope;
}

export interface SagGrateCapacityResult {
  readonly headFt: number;
  readonly weirCapacityCfs: number;
  readonly orificeCapacityCfs: number;
  readonly capacityCfs: number;
  readonly regime: "weir" | "orifice" | "none";
  readonly cloggingFactor: number;
}

/**
 * FHWA HEC-22 sag grate inlet capacity (cfs), governed by the lesser of:
 * - Weir flow: `Qw = Cw * P_eff * d^1.5` (`Cw = 3.0`)
 * - Orifice flow: `Qo = Co * A_eff * sqrt(2 * g * d)` (`Co = 0.67`)
 * where `P_eff = P * (1 - cloggingFactor)` and `A_eff = A_g * (1 - cloggingFactor)`.
 */
export function evaluateGrateInletSag(
  headFt: number,
  openAreaFt2: number,
  perimeterFt: number,
  cloggingFactor = 0,
): SagGrateCapacityResult {
  requireNonNegative(headFt, "head above grate (ft)");
  requirePositive(openAreaFt2, "grate open area (ft²)");
  requirePositive(perimeterFt, "grate perimeter (ft)");
  if (!Number.isFinite(cloggingFactor) || cloggingFactor < 0 || cloggingFactor >= 1) {
    throw new RangeError(`[civil/inlets] cloggingFactor must be in [0, 1), not ${cloggingFactor}`);
  }
  if (headFt === 0) {
    return { headFt: 0, weirCapacityCfs: 0, orificeCapacityCfs: 0, capacityCfs: 0, regime: "none", cloggingFactor };
  }
  const eff = 1 - cloggingFactor;
  const weirCapacityCfs = SAG_GRATE_WEIR_CW * (perimeterFt * eff) * Math.pow(headFt, 1.5);
  const orificeCapacityCfs = SAG_GRATE_ORIFICE_CO * (openAreaFt2 * eff) * Math.sqrt(2 * GRAVITY_FPS2 * headFt);
  const regime = weirCapacityCfs <= orificeCapacityCfs ? "weir" : "orifice";
  return {
    headFt,
    weirCapacityCfs,
    orificeCapacityCfs,
    capacityCfs: Math.min(weirCapacityCfs, orificeCapacityCfs),
    regime,
    cloggingFactor,
  };
}

/**
 * Sag curb-opening capacity (cfs) under weir (`d <= h`) and orifice (`d > 1.4h`)
 * regimes, transitioning smoothly via `min(Qw, Qo)` with clogging factor applied.
 */
function evaluateCurbInletSag(
  headFt: number,
  curbLengthFt: number,
  curbHeightFt: number,
  cloggingFactor = 0,
): { readonly capacityCfs: number; readonly regime: "weir" | "orifice" | "none" } {
  if (headFt <= 0) return { capacityCfs: 0, regime: "none" };
  const effLen = curbLengthFt * (1 - cloggingFactor);
  const qw = 3.0 * effLen * Math.pow(headFt, 1.5);
  const effHead = Math.max(headFt - curbHeightFt / 2, headFt * 0.5);
  const qo = 0.67 * curbHeightFt * effLen * Math.sqrt(2 * GRAVITY_FPS2 * effHead);
  if (headFt <= curbHeightFt) return { capacityCfs: qw, regime: "weir" };
  return qw <= qo ? { capacityCfs: qw, regime: "weir" } : { capacityCfs: qo, regime: "orifice" };
}

export type InletPlacement = "sag" | "on_grade";
export type InletType = "grate" | "curb" | "combo";

export interface InletCapacityInput {
  readonly placement: InletPlacement;
  readonly inletType: InletType;
  readonly flowCfs: number;
  /** Gutter longitudinal slope SL (ft/ft). Used for `"on_grade"` placement. Default 0.01. */
  readonly longitudinalSlope?: number;
  /** Pavement cross slope Sx (ft/ft). Default 0.02. */
  readonly crossSlope?: number;
  /** Gutter Manning's n. Default 0.016. */
  readonly gutterManningN?: number;
  /** Allowable maximum gutter spread (ft). Default 8.0. */
  readonly maxSpreadFt?: number;
  /** Clogging reduction fraction in [0, 1). Default 0. */
  readonly cloggingFactor?: number;
  /** Grate width perpendicular to curb (ft). Default 2.0. */
  readonly grateWidthFt?: number;
  /** Grate length parallel to curb (ft). Default 2.0. */
  readonly grateLengthFt?: number;
  /** Explicit grate clear opening area (ft²); defaults to `0.5 * grateWidthFt * grateLengthFt`. */
  readonly openAreaFt2?: number;
  /** Explicit grate wetted perimeter (ft); defaults to 3-sided perimeter `2 * grateWidthFt + grateLengthFt`. */
  readonly perimeterFt?: number;
  /** Curb opening throat length (ft). Default 4.0. */
  readonly curbLengthFt?: number;
  /** Curb opening throat height (ft). Default 0.5 (6 in.). */
  readonly curbHeightFt?: number;
  /** Optional ponded head above grate/invert (ft) for sag inlets. When omitted, solved to carry `flowCfs`. */
  readonly headFt?: number;
}

export interface InletCapacityResult {
  readonly placement: InletPlacement;
  readonly inletType: InletType;
  readonly approachFlowCfs: number;
  readonly interceptedCfs: number;
  readonly bypassCfs: number;
  readonly efficiencyPct: number;
  readonly spreadFt: number;
  readonly depthAtCurbFt: number;
  readonly maxSpreadFt: number;
  readonly spreadOk: boolean;
  readonly regime: "weir" | "orifice" | "on_grade" | "none";
  readonly cloggingFactor: number;
  readonly requiredHeadFt: number;
}

function sagTotalCapacity(
  inletType: InletType,
  headFt: number,
  openAreaFt2: number,
  perimeterFt: number,
  curbLengthFt: number,
  curbHeightFt: number,
  cloggingFactor: number,
): { readonly capacityCfs: number; readonly regime: "weir" | "orifice" | "none" } {
  if (inletType === "grate") {
    const g = evaluateGrateInletSag(headFt, openAreaFt2, perimeterFt, cloggingFactor);
    return { capacityCfs: g.capacityCfs, regime: g.regime };
  }
  if (inletType === "curb") {
    return evaluateCurbInletSag(headFt, curbLengthFt, curbHeightFt, cloggingFactor);
  }
  // Combination inlet in sag (HEC-22 §4.4.5): curb opening + grate act together when curb extends beyond grate;
  // conservative standard design assumes grate clogged by `cloggingFactor` and curb opening adds excess length.
  const grate = evaluateGrateInletSag(headFt, openAreaFt2, perimeterFt, cloggingFactor);
  const curb = evaluateCurbInletSag(headFt, curbLengthFt, curbHeightFt, cloggingFactor * 0.2);
  // In sag, a combination inlet with sweeper curb uses grate weir/orifice plus additional curb opening capacity.
  const cap = grate.capacityCfs + 0.5 * curb.capacityCfs;
  return { capacityCfs: cap, regime: grate.regime };
}

function solveSagHeadFt(
  targetCfs: number,
  capacityAt: (headFt: number) => { readonly capacityCfs: number; readonly regime: "weir" | "orifice" | "none" },
): { readonly headFt: number; readonly regime: "weir" | "orifice" | "none" } {
  if (targetCfs <= 0) return { headFt: 0, regime: "none" };
  let lo = 0;
  let hi = 0.5;
  while (capacityAt(hi).capacityCfs < targetCfs && hi < 50) {
    hi *= 2;
  }
  for (let i = 0; i < 64; i++) {
    const mid = 0.5 * (lo + hi);
    if (capacityAt(mid).capacityCfs < targetCfs) lo = mid;
    else hi = mid;
  }
  const headFt = 0.5 * (lo + hi);
  return { headFt, regime: capacityAt(headFt).regime };
}

/**
 * Evaluates FHWA HEC-22 on-grade or sag grate, curb-opening, or combination
 * storm inlet capacity, intercepted & bypass flow, efficiency %, gutter spread,
 * curb depth, and allowable spread compliance.
 */
export function evaluateInletCapacity(input: InletCapacityInput): InletCapacityResult {
  requireNonNegative(input.flowCfs, "approach flow (cfs)");
  const crossSlope = input.crossSlope ?? 0.02;
  const longitudinalSlope = input.longitudinalSlope ?? 0.01;
  const gutterManningN = input.gutterManningN ?? DEFAULT_GUTTER_MANNING_N;
  const maxSpreadFt = input.maxSpreadFt ?? DEFAULT_MAX_SPREAD_FT;
  const cloggingFactor = input.cloggingFactor ?? 0;
  const grateWidthFt = input.grateWidthFt ?? 2.0;
  const grateLengthFt = input.grateLengthFt ?? 2.0;
  const openAreaFt2 = input.openAreaFt2 ?? 0.5 * grateWidthFt * grateLengthFt;
  const perimeterFt = input.perimeterFt ?? 2 * grateWidthFt + grateLengthFt;
  const curbLengthFt = input.curbLengthFt ?? 4.0;
  const curbHeightFt = input.curbHeightFt ?? 0.5;

  requirePositive(crossSlope, "crossSlope (ft/ft)");
  requirePositive(gutterManningN, "gutterManningN");
  requirePositive(maxSpreadFt, "maxSpreadFt");
  if (!Number.isFinite(cloggingFactor) || cloggingFactor < 0 || cloggingFactor >= 1) {
    throw new RangeError(`[civil/inlets] cloggingFactor must be in [0, 1), not ${cloggingFactor}`);
  }

  if (input.placement === "sag") {
    const capFn = (h: number) =>
      sagTotalCapacity(input.inletType, h, openAreaFt2, perimeterFt, curbLengthFt, curbHeightFt, cloggingFactor);
    const solved = solveSagHeadFt(input.flowCfs, capFn);
    const headFt = input.headFt ?? solved.headFt;
    requireNonNegative(headFt, "headFt");
    const evalAtHead = capFn(headFt);
    const interceptedCfs = input.headFt !== undefined ? Math.min(input.flowCfs, evalAtHead.capacityCfs) : input.flowCfs;
    const bypassCfs = Math.max(0, input.flowCfs - interceptedCfs);
    const efficiencyPct = input.flowCfs > 0 ? (interceptedCfs / input.flowCfs) * 100 : 100;
    const depthAtCurbFt = headFt;
    const spreadFt = depthAtCurbFt / crossSlope;
    return {
      placement: "sag",
      inletType: input.inletType,
      approachFlowCfs: input.flowCfs,
      interceptedCfs,
      bypassCfs,
      efficiencyPct,
      spreadFt,
      depthAtCurbFt,
      maxSpreadFt,
      spreadOk: spreadFt <= maxSpreadFt,
      regime: evalAtHead.regime,
      cloggingFactor,
      requiredHeadFt: solved.headFt,
    };
  }

  // On-grade placement (HEC-22 §4.4.3–4.4.5).
  requirePositive(longitudinalSlope, "longitudinalSlope (ft/ft)");
  const spreadFt = gutterSpreadFt(input.flowCfs, longitudinalSlope, crossSlope, gutterManningN);
  const depthAtCurbFt = gutterDepthAtCurbFt(spreadFt, crossSlope);

  if (input.flowCfs === 0) {
    return {
      placement: "on_grade",
      inletType: input.inletType,
      approachFlowCfs: 0,
      interceptedCfs: 0,
      bypassCfs: 0,
      efficiencyPct: 100,
      spreadFt: 0,
      depthAtCurbFt: 0,
      maxSpreadFt,
      spreadOk: true,
      regime: "none",
      cloggingFactor,
      requiredHeadFt: 0,
    };
  }

  const gutterAreaFt2 = 0.5 * spreadFt * depthAtCurbFt;
  const velocityFps = gutterAreaFt2 > 0 ? input.flowCfs / gutterAreaFt2 : 0;

  const grateEfficiency = (q: number, spread: number, vel: number): number => {
    if (q <= 0 || spread <= 0) return 1;
    const eo = grateWidthFt >= spread ? 1 : 1 - Math.pow(1 - grateWidthFt / spread, 2.67);
    // HEC-22 splash-over velocity polynomial for standard reticuline / P-50 grates.
    const l = Math.min(grateLengthFt, 6);
    const vo = Math.max(2.0, 2.22 + 4.03 * l - 0.65 * l * l + 0.06 * l * l * l);
    const rf = vel > vo ? Math.max(0, Math.min(1, 1 - 0.09 * (vel - vo))) : 1;
    const rs = 1 / (1 + (0.15 * Math.pow(vel, 1.8)) / (crossSlope * Math.pow(grateLengthFt, 2.3)));
    const rawEff = rf * eo + rs * (1 - eo);
    return Math.max(0, Math.min(1, rawEff * (1 - cloggingFactor)));
  };

  const curbEfficiency = (q: number, lengthFt: number): number => {
    if (q <= 0 || lengthFt <= 0) return 0;
    const lt =
      0.6 *
      Math.pow(q, 0.42) *
      Math.pow(longitudinalSlope, 0.3) *
      Math.pow(1 / (gutterManningN * crossSlope), 0.6);
    const rawEff = lengthFt >= lt ? 1 : 1 - Math.pow(1 - lengthFt / lt, 1.8);
    return Math.max(0, Math.min(1, rawEff * (1 - cloggingFactor)));
  };

  let interceptedCfs: number;
  if (input.inletType === "grate") {
    interceptedCfs = input.flowCfs * grateEfficiency(input.flowCfs, spreadFt, velocityFps);
  } else if (input.inletType === "curb") {
    interceptedCfs = input.flowCfs * curbEfficiency(input.flowCfs, curbLengthFt);
  } else {
    // Combination inlet on grade: upstream curb section (if longer than grate) intercepts first, then grate.
    const upstreamCurbLen = Math.max(0, curbLengthFt - grateLengthFt);
    const qCurb = upstreamCurbLen > 0 ? input.flowCfs * curbEfficiency(input.flowCfs, upstreamCurbLen) : 0;
    const qRem = Math.max(0, input.flowCfs - qCurb);
    const spreadRem = gutterSpreadFt(qRem, longitudinalSlope, crossSlope, gutterManningN);
    const depthRem = gutterDepthAtCurbFt(spreadRem, crossSlope);
    const velRem = spreadRem * depthRem > 0 ? (2 * qRem) / (spreadRem * depthRem) : 0;
    const qGrate = qRem * grateEfficiency(qRem, spreadRem, velRem);
    interceptedCfs = Math.min(input.flowCfs, qCurb + qGrate);
  }

  const bypassCfs = Math.max(0, input.flowCfs - interceptedCfs);
  const efficiencyPct = (interceptedCfs / input.flowCfs) * 100;

  return {
    placement: "on_grade",
    inletType: input.inletType,
    approachFlowCfs: input.flowCfs,
    interceptedCfs,
    bypassCfs,
    efficiencyPct,
    spreadFt,
    depthAtCurbFt,
    maxSpreadFt,
    spreadOk: spreadFt <= maxSpreadFt,
    regime: "on_grade",
    cloggingFactor,
    requiredHeadFt: depthAtCurbFt,
  };
}

// ---------------------------------------------------------------------------
// Standard Head-vs-Capacity Lookup Curves (`lookupTable1D`)
// ---------------------------------------------------------------------------

export type StandardInletCurveId = "grate_24x24" | "grate_24x36" | "combo_4ft" | "combo_6ft";

export interface StandardInletCurve {
  readonly id: StandardInletCurveId;
  readonly label: string;
  readonly inletType: InletType;
  /** Head (x, ft) vs capacity (y, cfs), evaluated via `lookupTable1D`. */
  readonly points: readonly LookupPoint[];
}

const CURVE_HEADS_FT: readonly number[] = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 0.9, 1.0, 1.25, 1.5];

function buildCurvePoints(fn: (headFt: number) => number): readonly LookupPoint[] {
  return CURVE_HEADS_FT.map((h) => ({ x: h, y: fn(h) }));
}

/** Use ungrouped tenths of a millimetre in the compact chart key. */
const legendLength = formatter("length", { ...PROFILE_METRIC_MM, thousands: "" }, {
  precision: { kind: "decimals", digits: 1 }, trimZeros: false,
});

/** The same catalogue dimensions drive both versions of the chart legend. */
function inletCurveLabel(id: StandardInletCurveId, metric: boolean): string {
  if (id === "grate_24x24" || id === "grate_24x36") {
    const depth = id === "grate_24x24" ? 24 : 36;
    const size = metric
      ? `${convert(24, "in", "mm").toFixed(1)} × ${legendLength(toSI(depth, "in"))}`
      : `24" × ${depth}"`;
    return `${size} Grate (sag)`;
  }
  const lengthFt = id === "combo_4ft" ? 4 : 6;
  const size = metric ? legendLength(toSI(lengthFt, "ft")) : `${lengthFt} ft`;
  return `${size} Combo Inlet (sag)`;
}

/**
 * Standard storm inlet head-vs-capacity lookup curves (unclogged reference
 * curves evaluated from HEC-22 sag weir/orifice equations).
 */
export const STANDARD_INLET_CURVES: Readonly<Record<StandardInletCurveId, StandardInletCurve>> = {
  grate_24x24: {
    id: "grate_24x24",
    label: inletCurveLabel("grate_24x24", false),
    inletType: "grate",
    points: buildCurvePoints((h) => evaluateGrateInletSag(h, 2.0, 6.0, 0).capacityCfs),
  },
  grate_24x36: {
    id: "grate_24x36",
    label: inletCurveLabel("grate_24x36", false),
    inletType: "grate",
    points: buildCurvePoints((h) => evaluateGrateInletSag(h, 3.0, 7.0, 0).capacityCfs),
  },
  combo_4ft: {
    id: "combo_4ft",
    label: inletCurveLabel("combo_4ft", false),
    inletType: "combo",
    points: buildCurvePoints((h) => sagTotalCapacity("combo", h, 2.0, 6.0, 4.0, 0.5, 0).capacityCfs),
  },
  combo_6ft: {
    id: "combo_6ft",
    label: inletCurveLabel("combo_6ft", false),
    inletType: "combo",
    points: buildCurvePoints((h) => sagTotalCapacity("combo", h, 3.0, 7.0, 6.0, 0.5, 0).capacityCfs),
  },
};

export const STANDARD_INLET_CURVE_IDS: readonly StandardInletCurveId[] = [
  "grate_24x24",
  "grate_24x36",
  "combo_4ft",
  "combo_6ft",
];

/** Evaluates capacity (cfs) for a standard inlet curve at `headFt` using kernel `lookupTable1D`. */
export function lookupStandardInletCapacity(curveId: StandardInletCurveId, headFt: number): number {
  requireNonNegative(headFt, "headFt");
  const curve = STANDARD_INLET_CURVES[curveId];
  const hit = lookupTable1D(curve.points, headFt, { outOfRange: "clamp" });
  return hit ? hit.value : 0;
}

/** Inverse lookup: required head (ft) on a standard inlet curve to pass `flowCfs` via kernel `lookupTable1D`. */
export function lookupRequiredInletHead(curveId: StandardInletCurveId, flowCfs: number): number {
  requireNonNegative(flowCfs, "flowCfs");
  const curve = STANDARD_INLET_CURVES[curveId];
  const inverted: LookupPoint[] = curve.points.map((p) => ({ x: p.y, y: p.x }));
  const hit = lookupTable1D(inverted, flowCfs, { outOfRange: "clamp" });
  return hit ? hit.value : 0;
}

// ---------------------------------------------------------------------------
// Calc Plugin: civil.inlet_capacity
// ---------------------------------------------------------------------------

export const inletCapacityInput = z
  .object({
    placement: z.enum(["sag", "on_grade"]),
    inlet_type: z.enum(["grate", "curb", "combo"]),
    flow_cfs: z.number().nonnegative(),
    longitudinal_slope: z.number().positive().optional(),
    cross_slope: z.number().positive().optional(),
    gutter_manning_n: z.number().positive().optional(),
    max_spread_ft: z.number().positive().optional(),
    clogging_factor: z.number().min(0).max(0.95).optional(),
    grate_width_ft: z.number().positive().optional(),
    grate_length_ft: z.number().positive().optional(),
    open_area_ft2: z.number().positive().optional(),
    perimeter_ft: z.number().positive().optional(),
    curb_length_ft: z.number().positive().optional(),
    curb_height_ft: z.number().positive().optional(),
    head_ft: z.number().nonnegative().optional(),
  })
  .strict();

export type InletCapacityCalcInput = z.output<typeof inletCapacityInput>;

export function runInletCapacity(input: InletCapacityCalcInput): CalcOutput<InletCapacityResult> {
  const res = evaluateInletCapacity({
    placement: input.placement,
    inletType: input.inlet_type,
    flowCfs: input.flow_cfs,
    ...(input.longitudinal_slope !== undefined ? { longitudinalSlope: input.longitudinal_slope } : {}),
    ...(input.cross_slope !== undefined ? { crossSlope: input.cross_slope } : {}),
    ...(input.gutter_manning_n !== undefined ? { gutterManningN: input.gutter_manning_n } : {}),
    ...(input.max_spread_ft !== undefined ? { maxSpreadFt: input.max_spread_ft } : {}),
    ...(input.clogging_factor !== undefined ? { cloggingFactor: input.clogging_factor } : {}),
    ...(input.grate_width_ft !== undefined ? { grateWidthFt: input.grate_width_ft } : {}),
    ...(input.grate_length_ft !== undefined ? { grateLengthFt: input.grate_length_ft } : {}),
    ...(input.open_area_ft2 !== undefined ? { openAreaFt2: input.open_area_ft2 } : {}),
    ...(input.perimeter_ft !== undefined ? { perimeterFt: input.perimeter_ft } : {}),
    ...(input.curb_length_ft !== undefined ? { curbLengthFt: input.curb_length_ft } : {}),
    ...(input.curb_height_ft !== undefined ? { curbHeightFt: input.curb_height_ft } : {}),
    ...(input.head_ft !== undefined ? { headFt: input.head_ft } : {}),
  });

  const issues: CalcOutput<InletCapacityResult>["issues"][number][] = [];
  if (!res.spreadOk) {
    issues.push({
      severity: "warning",
      message: `Gutter spread ${res.spreadFt.toFixed(2)} ft exceeds the ${res.maxSpreadFt.toFixed(2)} ft allowable limit.`,
      cite: [HEC22_SPREAD_CRITERION, HEC22_INLET_CITATION],
    });
  }
  if (res.bypassCfs > 0.01) {
    issues.push({
      severity: "info",
      message: `Bypass flow of ${res.bypassCfs.toFixed(2)} cfs (${(100 - res.efficiencyPct).toFixed(1)}%) continues downstream to the next inlet.`,
      cite: [HEC22_INLET_CITATION],
    });
  }

  return {
    values: [
      { key: "intercepted_cfs", label: "Intercepted flow", value: res.interceptedCfs, unit: "cfs", cite: [HEC22_INLET_CITATION] },
      { key: "bypass_cfs", label: "Bypass flow", value: res.bypassCfs, unit: "cfs", cite: [HEC22_INLET_CITATION] },
      { key: "efficiency_pct", label: "Inlet efficiency", value: res.efficiencyPct, unit: "%", cite: [HEC22_INLET_CITATION] },
      { key: "spread_ft", label: "Gutter spread T", value: res.spreadFt, unit: "ft", cite: [HEC22_INLET_CITATION, HEC22_SPREAD_CRITERION] },
      { key: "depth_at_curb_ft", label: "Depth at curb", value: res.depthAtCurbFt, unit: "ft", cite: [HEC22_INLET_CITATION] },
    ],
    steps: [
      {
        label: "Gutter spread and curb depth",
        detail: `Placement ${res.placement} (${res.inletType}), approach Q = ${res.approachFlowCfs.toFixed(2)} cfs -> spread T = ${res.spreadFt.toFixed(2)} ft (max ${res.maxSpreadFt.toFixed(2)} ft), curb depth d = ${res.depthAtCurbFt.toFixed(3)} ft.`,
        cite: [HEC22_INLET_CITATION],
      },
      {
        label: "Interception and bypass",
        detail: `Regime: ${res.regime}, clogging ${(res.cloggingFactor * 100).toFixed(0)}%. Intercepted ${res.interceptedCfs.toFixed(2)} cfs (${res.efficiencyPct.toFixed(1)}%), bypass ${res.bypassCfs.toFixed(2)} cfs.`,
        cite: [HEC22_INLET_CITATION],
      },
    ],
    issues,
    detail: res,
  };
}

export const INLET_CAPACITY_EXAMPLE: z.input<typeof inletCapacityInput> = {
  placement: "on_grade",
  inlet_type: "grate",
  flow_cfs: 2.4,
  longitudinal_slope: 0.015,
  cross_slope: 0.02,
  gutter_manning_n: 0.016,
  grate_width_ft: 2.0,
  grate_length_ft: 2.0,
  max_spread_ft: 8.0,
};

export const INLET_CAPACITY_CALC = defineCalc({
  id: "civil.inlet_capacity",
  version: "1.0.0",
  domain: "civil",
  title: "HEC-22 storm inlet capacity and gutter spread",
  summary:
    "Evaluates FHWA HEC-22 on-grade or sag grate, curb-opening, and combination inlet interception, bypass flow, efficiency %, triangular gutter spread, and curb depth.",
  codeFamily: null,
  needsModel: false,
  input: inletCapacityInput,
  example: INLET_CAPACITY_EXAMPLE,
  run: (input) => runInletCapacity(input),
});

// ---------------------------------------------------------------------------
// Live Sheet ChartKind: civil.inlet_capacity_curve
// ---------------------------------------------------------------------------

export const INLET_CAPACITY_CHART_KIND_ID = "civil.inlet_capacity_curve";

function isStandardCurveId(value: unknown): value is StandardInletCurveId {
  return typeof value === "string" && (STANDARD_INLET_CURVE_IDS as readonly string[]).includes(value);
}

function evaluateStandardCurveAt(id: StandardInletCurveId, headFt: number): number {
  switch (id) {
    case "grate_24x24":
      return evaluateGrateInletSag(headFt, 2.0, 6.0, 0).capacityCfs;
    case "grate_24x36":
      return evaluateGrateInletSag(headFt, 3.0, 7.0, 0).capacityCfs;
    case "combo_4ft":
      return sagTotalCapacity("combo", headFt, 2.0, 6.0, 4.0, 0.5, 0).capacityCfs;
    case "combo_6ft":
      return sagTotalCapacity("combo", headFt, 3.0, 7.0, 6.0, 0.5, 0).capacityCfs;
  }
}

function niceAxisMax(rawMax: number): { readonly max: number; readonly step: number } {
  const target = Math.max(0.4, rawMax * 1.06);
  const candidates: readonly { readonly max: number; readonly step: number }[] = [
    { max: 0.5, step: 0.1 },
    { max: 0.8, step: 0.2 },
    { max: 1, step: 0.2 },
    { max: 1.2, step: 0.2 },
    { max: 1.5, step: 0.25 },
    { max: 2, step: 0.5 },
    { max: 2.5, step: 0.5 },
    { max: 3, step: 0.5 },
    { max: 4, step: 1 },
    { max: 5, step: 1 },
    { max: 6, step: 1 },
    { max: 8, step: 2 },
    { max: 10, step: 2 },
    { max: 12, step: 2 },
    { max: 15, step: 3 },
    { max: 20, step: 5 },
    { max: 25, step: 5 },
    { max: 30, step: 5 },
  ];
  for (const c of candidates) {
    if (c.max >= target - 1e-9) return c;
  }
  const max = Math.ceil(target / 10) * 10;
  return { max, step: max <= 50 ? 10 : 20 };
}

function niceHeadAxis(rawHeadMax: number): { readonly max: number; readonly step: number } {
  const candidates: readonly { readonly max: number; readonly step: number }[] = [
    { max: 0.1, step: 0.02 },
    { max: 0.12, step: 0.02 },
    { max: 0.15, step: 0.03 },
    { max: 0.2, step: 0.05 },
    { max: 0.25, step: 0.05 },
    { max: 0.3, step: 0.05 },
    { max: 0.4, step: 0.1 },
    { max: 0.5, step: 0.1 },
    { max: 0.75, step: 0.15 },
    { max: 1.0, step: 0.2 },
    { max: 1.25, step: 0.25 },
    { max: 1.5, step: 0.25 },
  ];
  for (const c of candidates) {
    if (c.max >= rawHeadMax - 1e-9) return c;
  }
  const max = Math.ceil(rawHeadMax * 4) / 4;
  return { max, step: max <= 2.5 ? 0.5 : 1.0 };
}

/**
 * Live sheet figure chart kind (`CHART_KIND_POINT`): plots head above grate
 * vs. inlet capacity in ft and cfs or mm and L/s for the four inlet curves,
 * marking each modeled `civil.storm_inlet`'s design operating point `(requiredHeadFt, designFlowCfs)`.
 *
 * Params:
 * - `curve` / `curveId`: highlight one of `grate_24x24 | grate_24x36 | combo_4ft | combo_6ft`
 * - `autoZoom` (default `true` when modeled inlets exist): auto-frame axes cleanly around operating points
 * - `maxHeadFt`: explicit X-axis maximum head (ft) override
 * - `maxFlowCfs`: explicit Y-axis maximum flow (cfs) override
 */
export const INLET_CAPACITY_CHART_KIND: ChartKind = {
  id: INLET_CAPACITY_CHART_KIND_ID,
  label: "Storm inlet capacity curve (head vs. flow)",
  evaluate(model: ModelState, params: Readonly<Record<string, string | number | boolean>>): ChartData | { readonly reason: string } {
    // Keep the solver and chart overrides in their declared units. Transform
    // every plotted coordinate, including the axis limits and grid spacing.
    const metric = unitSystemOf(model) === "metric";
    const head = (ft: number) => metric ? convert(ft, "ft", "mm") : ft;
    const flow = (cfs: number) => metric ? convert(cfs, "cfs", "L/s") : cfs;
    const headUnit = metric ? "mm" : "ft";
    const flowUnit = metric ? "L/s" : "cfs";
    const headText = (mmOrFt: number) => `${mmOrFt.toFixed(metric ? 1 : 2)} ${headUnit}`;
    const rawCurve = params.curve ?? params.curveId;
    const selectedCurve: StandardInletCurveId = isStandardCurveId(rawCurve) ? rawCurve : "grate_24x24";
    const autoZoom = params.autoZoom !== false;
    const explicitHeadMax = typeof params.maxHeadFt === "number" && Number.isFinite(params.maxHeadFt) && params.maxHeadFt > 0 ? params.maxHeadFt : null;
    const explicitFlowMax = typeof params.maxFlowCfs === "number" && Number.isFinite(params.maxFlowCfs) && params.maxFlowCfs > 0 ? params.maxFlowCfs : null;

    const net = solveStormNetwork(model.elements);
    const markers: ChartMarker[] = [];
    let maxMarkerHeadFt = 0;
    let maxMarkerFlowCfs = 0;

    for (const st of net.site.structures) {
      if (st.classId !== CIVIL_CLASS.stormInlet) continue;
      const runoff = net.surfaceRunoff.get(st.id);
      const designFlowCfs =
        runoff !== undefined && runoff > 0
          ? to(runoff, "cfs")
          : st.capacity !== null
            ? to(st.capacity, "cfs")
            : 0;
      if (designFlowCfs <= 0) continue;
      // Solve exact head directly on the selected curve's continuous HEC-22 equation so low-flow markers are smooth & accurate.
      const solved = solveSagHeadFt(designFlowCfs, (h) => ({ capacityCfs: evaluateStandardCurveAt(selectedCurve, h), regime: "weir" }));
      const requiredHeadFt = solved.headFt;
      if (requiredHeadFt > maxMarkerHeadFt) maxMarkerHeadFt = requiredHeadFt;
      if (designFlowCfs > maxMarkerFlowCfs) maxMarkerFlowCfs = designFlowCfs;
      const at = { x: head(requiredHeadFt), y: flow(designFlowCfs) };
      markers.push({
        at,
        label: `${st.name} (${at.y.toFixed(metric ? 1 : 2)} ${flowUnit} @ ${headText(at.x)})`,
      });
    }

    // Choose X-axis range: explicit override -> auto-framed tightly around modeled operating points -> full 1.5 ft reference curve.
    const xAxis =
      explicitHeadMax !== null
        ? niceHeadAxis(explicitHeadMax)
        : autoZoom && markers.length > 0
          ? niceHeadAxis(Math.max(0.1, maxMarkerHeadFt * 1.45))
          : { max: 1.5, step: 0.25 };

    // Smooth 60-point sampling across [0, xAxis.max] so the weir-to-orifice curve has zero coarse kinks.
    const SAMPLES = 60;
    let maxCurveY = 0;
    const series: ChartSeries[] = STANDARD_INLET_CURVE_IDS.map((id) => {
      const curve = STANDARD_INLET_CURVES[id];
      const points: Array<{ readonly x: number; readonly y: number }> = [];
      for (let i = 0; i <= SAMPLES; i++) {
        const x = (i / SAMPLES) * xAxis.max;
        const y = evaluateStandardCurveAt(id, x);
        if (y > maxCurveY) maxCurveY = y;
        points.push({ x: head(x), y: flow(y) });
      }
      return {
        id: curve.id,
        label: metric ? inletCurveLabel(id, true) : curve.label,
        points,
        ...(id === selectedCurve ? { emphasis: true } : {}),
      };
    });

    const yAxis =
      explicitFlowMax !== null
        ? niceAxisMax(explicitFlowMax / 1.12)
        : niceAxisMax(Math.max(maxCurveY, maxMarkerFlowCfs * 1.5));

    const rangeLabel = autoZoom && explicitHeadMax === null && markers.length > 0
      ? `auto-framed to 0–${headText(head(xAxis.max))} (set autoZoom: false or maxHeadFt to customize)`
      : `0–${headText(head(xAxis.max))} reference range`;

    return {
      title: "Storm Inlet Capacity Curve (Head vs. Flow)",
      x: { label: `Head above grate (${headUnit})`, min: 0, max: head(xAxis.max), step: head(xAxis.step) },
      y: { label: `Inlet capacity (${flowUnit})`, min: 0, max: flow(yAxis.max), step: flow(yAxis.step) },
      series,
      markers,
      note: `FHWA HEC-22 4th Ed. §4.4 sag weir/orifice curves (unclogged); ${rangeLabel}.`,
    };
  },
};
