// SPDX-License-Identifier: Apache-2.0

/**
 * Published hydronic fluid properties, pipe inside diameters, absolute
 * roughnesses, Crane TP-410 fitting resistance data, ASHRAE Ch. 22 design
 * velocity defaults, and NEMA MG 1 standard motor horsepower ratings.
 *
 * Every table entry cites its engineering reference:
 * - Fluid properties: ASHRAE Handbook—Fundamentals Ch. 31 (Physical Properties
 *   of Secondary Coolants) & NIST WebBook / ASME Steam Tables for pure water.
 * - Pipe inside diameters & roughness: ASME B36.10M (Steel Sch 40), ASTM B88
 *   (Copper Type L & K), ASTM D1785 (PVC Sch 80), ASTM F714 / AWWA C906
 *   (HDPE IPS SDR 11), Crane Technical Paper No. 410 Table A-23.
 * - Fitting K-factors: Crane Technical Paper No. 410 pp. A-26–A-29 and ASHRAE
 *   Handbook—Fundamentals Ch. 22.
 */

export const HYDRONIC_FLUID_TYPES = ["water", "propylene_glycol", "ethylene_glycol"] as const;
export type HydronicFluidType = (typeof HYDRONIC_FLUID_TYPES)[number];

export const HYDRONIC_PIPE_MATERIALS = ["steel_sch40", "copper_type_l", "copper_type_k", "pvc_sch80", "hdpe_sdr11"] as const;
export type HydronicPipeMaterial = (typeof HYDRONIC_PIPE_MATERIALS)[number];

export const HYDRONIC_STANDARD_FITTINGS = [
  "elbow_90_std",
  "elbow_90_lr",
  "elbow_45",
  "tee_through",
  "tee_branch",
  "gate_valve",
  "globe_valve",
  "ball_valve",
  "butterfly_valve",
  "swing_check_valve",
  "y_strainer",
  "balancing_valve",
  "sudden_enlargement",
  "sudden_contraction",
] as const;
export type HydronicStandardFittingType = (typeof HYDRONIC_STANDARD_FITTINGS)[number];

/** Reference density of pure water at 39.2 °F (4 °C) in lb/ft³ (ASHRAE Fundamentals / Crane TP-410). */
export const WATER_REF_DENSITY_LB_FT3 = 62.428;

/** Conversion from centipoise (cP) to lbm/(ft·s): 1 cP = 0.001 Pa·s = 6.71968975e-4 lbm/(ft·s). */
export const LBM_FT_S_PER_CP = 0.000671968975;

/** Standard gravitational acceleration, ft/s². */
export const GRAVITY_FT_S2 = 32.174;

/** Volumetric conversion: 1 ft³/s = 448.8311688 US gpm. */
export const GPM_PER_CFS = 448.8311688;

/** Molecular weights (g/mol) for Raoult vapor-pressure depression of aqueous glycols. */
const MOLAR_MASS_WATER = 18.015;
const MOLAR_MASS_PG = 76.09;
const MOLAR_MASS_EG = 62.07;

export interface FluidProperties {
  readonly fluidType: HydronicFluidType;
  readonly glycolPct: number;
  readonly tempF: number;
  /** Density in lb/ft³. */
  readonly densityLbFt3: number;
  /** Specific gravity relative to water at 39.2 °F (62.428 lb/ft³). */
  readonly specificGravity: number;
  /** Dynamic viscosity in centipoise (cP). */
  readonly dynamicViscosityCp: number;
  /** Kinematic viscosity in ft²/s. */
  readonly kinematicViscosityFt2S: number;
  /** Specific heat in Btu/(lb·°F). */
  readonly specificHeatBtuLbF: number;
  /** Saturation vapor pressure in psia. */
  readonly vaporPressurePsia: number;
  /** Vapor pressure head in feet of pumped fluid. */
  readonly vaporHeadFt: number;
  /** Freezing point of the fluid in °F. */
  readonly freezePointF: number;
}

interface WaterRow {
  readonly tempF: number;
  readonly densityLbFt3: number;
  readonly viscosityCp: number;
  readonly cpBtuLbF: number;
  readonly vaporPsia: number;
}

/** Pure liquid water properties along saturation / low-pressure liquid curve (ASHRAE Fundamentals & NIST / ASME Steam Tables). */
const WATER_TABLE: readonly WaterRow[] = [
  { tempF: 32, densityLbFt3: 62.418, viscosityCp: 1.792, cpBtuLbF: 1.007, vaporPsia: 0.0886 },
  { tempF: 40, densityLbFt3: 62.426, viscosityCp: 1.546, cpBtuLbF: 1.004, vaporPsia: 0.1217 },
  { tempF: 50, densityLbFt3: 62.409, viscosityCp: 1.307, cpBtuLbF: 1.001, vaporPsia: 0.1781 },
  { tempF: 60, densityLbFt3: 62.366, viscosityCp: 1.122, cpBtuLbF: 0.999, vaporPsia: 0.2564 },
  { tempF: 70, densityLbFt3: 62.301, viscosityCp: 0.978, cpBtuLbF: 0.998, vaporPsia: 0.3633 },
  { tempF: 80, densityLbFt3: 62.216, viscosityCp: 0.86, cpBtuLbF: 0.998, vaporPsia: 0.5074 },
  { tempF: 100, densityLbFt3: 61.996, viscosityCp: 0.682, cpBtuLbF: 0.998, vaporPsia: 0.9503 },
  { tempF: 120, densityLbFt3: 61.713, viscosityCp: 0.559, cpBtuLbF: 0.998, vaporPsia: 1.6945 },
  { tempF: 140, densityLbFt3: 61.381, viscosityCp: 0.467, cpBtuLbF: 0.999, vaporPsia: 2.893 },
  { tempF: 160, densityLbFt3: 61.003, viscosityCp: 0.398, cpBtuLbF: 1.001, vaporPsia: 4.747 },
  { tempF: 180, densityLbFt3: 60.583, viscosityCp: 0.345, cpBtuLbF: 1.003, vaporPsia: 7.519 },
  { tempF: 200, densityLbFt3: 60.123, viscosityCp: 0.304, cpBtuLbF: 1.005, vaporPsia: 11.538 },
  { tempF: 220, densityLbFt3: 59.627, viscosityCp: 0.27, cpBtuLbF: 1.008, vaporPsia: 17.186 },
  { tempF: 250, densityLbFt3: 58.818, viscosityCp: 0.231, cpBtuLbF: 1.015, vaporPsia: 29.825 },
];

const GLYCOL_TEMPS_F = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200, 220] as const;
const GLYCOL_PCTS = [0, 10, 20, 30, 40, 50] as const;

interface GlycolGrid {
  readonly freezePointF: readonly number[];
  /** density[pctIndex][tempIndex] in lb/ft³ (ASHRAE Fundamentals Ch. 31). */
  readonly densityLbFt3: readonly (readonly number[])[];
  /** dynamic viscosity[pctIndex][tempIndex] in cP (ASHRAE Fundamentals Ch. 31). */
  readonly viscosityCp: readonly (readonly number[])[];
  /** specific heat[pctIndex][tempIndex] in Btu/(lb·°F) (ASHRAE Fundamentals Ch. 31). */
  readonly cpBtuLbF: readonly (readonly number[])[];
}

/**
 * Aqueous propylene glycol properties (% by mass, 0–50%) from ASHRAE Handbook—
 * Fundamentals Ch. 31 (Secondary Coolants) and industrial inhibited PG data.
 * Entries below a concentration's freezing point hold extrapolated liquid trend
 * values only to support bilinear interpolation near the valid freeze boundary;
 * callers are refused whenever `tempF < freezePointF`.
 */
const PROPYLENE_GLYCOL_GRID: GlycolGrid = {
  freezePointF: [32, 26, 18, 8, -7, -28],
  densityLbFt3: [
    // 0% (pure water reference; temp < 32 refused by freeze check)
    [62.42, 62.42, 62.43, 62.37, 62.22, 62.00, 61.71, 61.38, 61.00, 60.58, 60.12, 59.63],
    // 10% wt
    [63.05, 63.04, 62.98, 62.86, 62.66, 62.40, 62.07, 61.70, 61.29, 60.84, 60.35, 59.82],
    // 20% wt
    [63.82, 63.76, 63.65, 63.47, 63.21, 62.90, 62.53, 62.12, 61.66, 61.17, 60.63, 60.06],
    // 30% wt
    [64.72, 64.60, 64.41, 64.15, 63.82, 63.45, 63.02, 62.56, 62.06, 61.51, 60.93, 60.31],
    // 40% wt
    [65.62, 65.41, 65.14, 64.80, 64.40, 63.96, 63.48, 62.96, 62.41, 61.82, 61.19, 60.53],
    // 50% wt
    [66.44, 66.15, 65.80, 65.38, 64.91, 64.41, 63.87, 63.30, 62.70, 62.07, 61.40, 60.70],
  ],
  viscosityCp: [
    // 0% wt
    [3.50, 2.40, 1.546, 1.122, 0.86, 0.682, 0.559, 0.467, 0.398, 0.345, 0.304, 0.27],
    // 10% wt
    [5.40, 3.55, 2.25, 1.56, 1.14, 0.87, 0.69, 0.57, 0.47, 0.40, 0.35, 0.30],
    // 20% wt
    [9.30, 5.75, 3.40, 2.22, 1.55, 1.14, 0.88, 0.70, 0.57, 0.48, 0.41, 0.35],
    // 30% wt
    [16.8, 9.50, 5.20, 3.20, 2.12, 1.50, 1.11, 0.86, 0.69, 0.56, 0.47, 0.40],
    // 40% wt
    [31.5, 16.5, 8.30, 4.75, 2.98, 2.02, 1.44, 1.08, 0.84, 0.67, 0.55, 0.46],
    // 50% wt
    [60.0, 29.0, 13.4, 7.10, 4.25, 2.75, 1.88, 1.36, 1.02, 0.80, 0.64, 0.53],
  ],
  cpBtuLbF: [
    // 0% wt
    [1.010, 1.008, 1.004, 0.999, 0.998, 0.998, 0.998, 0.999, 1.001, 1.003, 1.005, 1.008],
    // 10% wt
    [0.985, 0.984, 0.983, 0.983, 0.984, 0.986, 0.989, 0.992, 0.995, 0.999, 1.003, 1.007],
    // 20% wt
    [0.955, 0.956, 0.957, 0.960, 0.963, 0.967, 0.971, 0.976, 0.981, 0.986, 0.992, 0.998],
    // 30% wt
    [0.916, 0.919, 0.922, 0.927, 0.933, 0.940, 0.946, 0.953, 0.960, 0.967, 0.975, 0.982],
    // 40% wt
    [0.869, 0.875, 0.882, 0.890, 0.898, 0.907, 0.916, 0.925, 0.934, 0.944, 0.953, 0.962],
    // 50% wt
    [0.818, 0.827, 0.838, 0.849, 0.860, 0.871, 0.883, 0.894, 0.905, 0.917, 0.928, 0.940],
  ],
};

/**
 * Aqueous ethylene glycol properties (% by mass, 0–50%) from ASHRAE Handbook—
 * Fundamentals Ch. 31 (Secondary Coolants) and industrial inhibited EG data.
 */
const ETHYLENE_GLYCOL_GRID: GlycolGrid = {
  freezePointF: [32, 25, 16, 4, -12, -34],
  densityLbFt3: [
    // 0% wt
    [62.42, 62.42, 62.43, 62.37, 62.22, 62.00, 61.71, 61.38, 61.00, 60.58, 60.12, 59.63],
    // 10% wt
    [63.36, 63.33, 63.26, 63.14, 62.95, 62.69, 62.37, 62.00, 61.59, 61.14, 60.65, 60.13],
    // 20% wt
    [64.32, 64.25, 64.14, 63.96, 63.72, 63.42, 63.06, 62.66, 62.21, 61.73, 61.21, 60.65],
    // 30% wt
    [65.34, 65.24, 65.07, 64.83, 64.53, 64.18, 63.78, 63.34, 62.85, 62.33, 61.77, 61.18],
    // 40% wt
    [66.38, 66.22, 65.99, 65.69, 65.34, 64.94, 64.49, 64.01, 63.49, 62.93, 62.34, 61.71],
    // 50% wt
    [67.42, 67.20, 66.90, 66.54, 66.13, 65.68, 65.19, 64.66, 64.10, 63.50, 62.88, 62.22],
  ],
  viscosityCp: [
    // 0% wt
    [3.50, 2.40, 1.546, 1.122, 0.86, 0.682, 0.559, 0.467, 0.398, 0.345, 0.304, 0.27],
    // 10% wt
    [4.60, 3.10, 2.02, 1.43, 1.07, 0.83, 0.67, 0.55, 0.46, 0.39, 0.34, 0.30],
    // 20% wt
    [6.60, 4.30, 2.68, 1.84, 1.34, 1.02, 0.80, 0.65, 0.54, 0.45, 0.39, 0.34],
    // 30% wt
    [9.90, 6.05, 3.55, 2.38, 1.69, 1.25, 0.96, 0.77, 0.63, 0.53, 0.45, 0.39],
    // 40% wt
    [15.4, 8.90, 4.95, 3.16, 2.18, 1.58, 1.18, 0.92, 0.74, 0.61, 0.51, 0.44],
    // 50% wt
    [25.0, 13.6, 7.10, 4.32, 2.86, 2.02, 1.48, 1.13, 0.89, 0.72, 0.60, 0.51],
  ],
  cpBtuLbF: [
    // 0% wt
    [1.010, 1.008, 1.004, 0.999, 0.998, 0.998, 0.998, 0.999, 1.001, 1.003, 1.005, 1.008],
    // 10% wt
    [0.960, 0.962, 0.965, 0.968, 0.971, 0.975, 0.978, 0.982, 0.986, 0.990, 0.994, 0.998],
    // 20% wt
    [0.914, 0.918, 0.923, 0.928, 0.934, 0.940, 0.946, 0.952, 0.958, 0.964, 0.970, 0.977],
    // 30% wt
    [0.864, 0.870, 0.877, 0.885, 0.893, 0.901, 0.909, 0.917, 0.925, 0.933, 0.941, 0.949],
    // 40% wt
    [0.812, 0.820, 0.829, 0.839, 0.849, 0.859, 0.869, 0.879, 0.889, 0.899, 0.909, 0.919],
    // 50% wt
    [0.758, 0.768, 0.779, 0.791, 0.803, 0.815, 0.827, 0.839, 0.851, 0.863, 0.875, 0.887],
  ],
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function bracketIndex(axis: readonly number[], value: number): readonly [number, number, number] {
  if (value <= (axis[0] as number)) return [0, 0, 0];
  const last = axis.length - 1;
  if (value >= (axis[last] as number)) return [last, last, 0];
  for (let i = 0; i < last; i++) {
    const lo = axis[i] as number;
    const hi = axis[i + 1] as number;
    if (value >= lo && value <= hi) {
      return [i, i + 1, hi === lo ? 0 : (value - lo) / (hi - lo)];
    }
  }
  return [last, last, 0];
}

function interpWater(tempF: number): WaterRow {
  const temps = WATER_TABLE.map((r) => r.tempF);
  const [i0, i1, t] = bracketIndex(temps, tempF);
  const r0 = WATER_TABLE[i0] as WaterRow;
  const r1 = WATER_TABLE[i1] as WaterRow;
  return {
    tempF,
    densityLbFt3: lerp(r0.densityLbFt3, r1.densityLbFt3, t),
    viscosityCp: lerp(r0.viscosityCp, r1.viscosityCp, t),
    cpBtuLbF: lerp(r0.cpBtuLbF, r1.cpBtuLbF, t),
    vaporPsia: lerp(r0.vaporPsia, r1.vaporPsia, t),
  };
}

function waterVaporPressurePsia(tempF: number): number {
  if (tempF >= 32) return interpWater(Math.min(tempF, 250)).vaporPsia;
  // Below 32 °F (sub-zero glycol loop): negligible vapor pressure, Clausius-Clapeyron trend below 0.0886 psia.
  const tK = ((tempF - 32) * 5) / 9 + 273.15;
  return 0.0886 * Math.exp(5100 * (1 / 273.15 - 1 / tK));
}

function bilerp(grid: readonly (readonly number[])[], p0: number, p1: number, tp: number, t0: number, t1: number, tt: number): number {
  const v00 = (grid[p0] as readonly number[])[t0] as number;
  const v01 = (grid[p0] as readonly number[])[t1] as number;
  const v10 = (grid[p1] as readonly number[])[t0] as number;
  const v11 = (grid[p1] as readonly number[])[t1] as number;
  return lerp(lerp(v00, v01, tt), lerp(v10, v11, tt), tp);
}

/**
 * Look up and interpolate fluid thermophysical properties.
 * Returns `{ error }` when the temperature is outside the supported liquid
 * table range or below the solution's freezing point (fail-closed).
 */
export function resolveFluidProperties(
  fluidType: HydronicFluidType,
  glycolPct: number,
  tempF: number,
): { readonly ok: true; readonly props: FluidProperties } | { readonly ok: false; readonly reason: string } {
  if (fluidType === "water") {
    if (tempF < 32 || tempF > 250) {
      return { ok: false, reason: `Water temperature ${tempF} °F is outside the supported liquid range [32, 250] °F.` };
    }
    const w = interpWater(tempF);
    const sg = w.densityLbFt3 / WATER_REF_DENSITY_LB_FT3;
    const nuFt2S = (w.viscosityCp * LBM_FT_S_PER_CP) / w.densityLbFt3;
    const vaporHeadFt = (w.vaporPsia * 144) / w.densityLbFt3;
    return {
      ok: true,
      props: {
        fluidType,
        glycolPct: 0,
        tempF,
        densityLbFt3: w.densityLbFt3,
        specificGravity: sg,
        dynamicViscosityCp: w.viscosityCp,
        kinematicViscosityFt2S: nuFt2S,
        specificHeatBtuLbF: w.cpBtuLbF,
        vaporPressurePsia: w.vaporPsia,
        vaporHeadFt,
        freezePointF: 32,
      },
    };
  }

  if (tempF < 0 || tempF > 220) {
    return { ok: false, reason: `${fluidType} temperature ${tempF} °F is outside the supported range [0, 220] °F.` };
  }

  const grid = fluidType === "propylene_glycol" ? PROPYLENE_GLYCOL_GRID : ETHYLENE_GLYCOL_GRID;
  const [p0, p1, tp] = bracketIndex(GLYCOL_PCTS, glycolPct);
  const freezePointF = lerp(grid.freezePointF[p0] as number, grid.freezePointF[p1] as number, tp);
  if (tempF < freezePointF) {
    return {
      ok: false,
      reason: `Fluid temperature ${tempF} °F is below the freezing point (${freezePointF.toFixed(1)} °F) of ${glycolPct}% ${fluidType.replace("_", " ")}.`,
    };
  }

  const [t0, t1, tt] = bracketIndex(GLYCOL_TEMPS_F, tempF);
  const densityLbFt3 = bilerp(grid.densityLbFt3, p0, p1, tp, t0, t1, tt);
  const dynamicViscosityCp = bilerp(grid.viscosityCp, p0, p1, tp, t0, t1, tt);
  const specificHeatBtuLbF = bilerp(grid.cpBtuLbF, p0, p1, tp, t0, t1, tt);

  // Raoult's law water mole-fraction vapor-pressure depression (glycol volatility negligible vs water).
  const wGlycol = glycolPct / 100;
  const molarMassGlycol = fluidType === "propylene_glycol" ? MOLAR_MASS_PG : MOLAR_MASS_EG;
  const molWater = (1 - wGlycol) / MOLAR_MASS_WATER;
  const molGlycol = wGlycol / molarMassGlycol;
  const xWater = molWater / (molWater + molGlycol);
  const vaporPressurePsia = xWater * waterVaporPressurePsia(tempF);
  const vaporHeadFt = (vaporPressurePsia * 144) / densityLbFt3;
  const sg = densityLbFt3 / WATER_REF_DENSITY_LB_FT3;
  const nuFt2S = (dynamicViscosityCp * LBM_FT_S_PER_CP) / densityLbFt3;

  return {
    ok: true,
    props: {
      fluidType,
      glycolPct,
      tempF,
      densityLbFt3,
      specificGravity: sg,
      dynamicViscosityCp,
      kinematicViscosityFt2S: nuFt2S,
      specificHeatBtuLbF,
      vaporPressurePsia,
      vaporHeadFt,
      freezePointF,
    },
  };
}

export interface PipeMaterialSpec {
  readonly id: HydronicPipeMaterial;
  readonly label: string;
  readonly shortLabel: string;
  readonly standard: string;
  /** Absolute roughness ε in feet (Crane TP-410 Table A-23 / ASHRAE Fundamentals Ch. 22). */
  readonly roughnessFt: number;
  /** Nominal pipe size (in) -> actual inside diameter (in). */
  readonly insideDiameterIn: Readonly<Record<string, number>>;
}

export const PIPE_MATERIALS: Readonly<Record<HydronicPipeMaterial, PipeMaterialSpec>> = {
  steel_sch40: {
    id: "steel_sch40",
    label: "Commercial Steel, Schedule 40",
    shortLabel: "Sch40",
    standard: "ASME B36.10M",
    roughnessFt: 0.00015,
    insideDiameterIn: {
      "0.5": 0.622,
      "0.75": 0.824,
      "1": 1.049,
      "1.25": 1.38,
      "1.5": 1.61,
      "2": 2.067,
      "2.5": 2.469,
      "3": 3.068,
      "4": 4.026,
      "5": 5.047,
      "6": 6.065,
      "8": 7.981,
      "10": 10.02,
      "12": 11.938,
      "14": 13.124,
      "16": 15.0,
      "18": 16.876,
      "20": 18.812,
      "24": 22.624,
    },
  },
  copper_type_l: {
    id: "copper_type_l",
    label: "Copper Tube, Type L",
    shortLabel: "Cu-L",
    standard: "ASTM B88",
    roughnessFt: 0.000005,
    insideDiameterIn: {
      "0.5": 0.545,
      "0.75": 0.785,
      "1": 1.025,
      "1.25": 1.265,
      "1.5": 1.505,
      "2": 1.985,
      "2.5": 2.465,
      "3": 2.945,
      "4": 3.905,
      "5": 4.875,
      "6": 5.845,
      "8": 7.725,
      "10": 9.625,
      "12": 11.565,
    },
  },
  copper_type_k: {
    id: "copper_type_k",
    label: "Copper Tube, Type K",
    shortLabel: "Cu-K",
    standard: "ASTM B88",
    roughnessFt: 0.000005,
    insideDiameterIn: {
      "0.5": 0.527,
      "0.75": 0.745,
      "1": 0.995,
      "1.25": 1.245,
      "1.5": 1.481,
      "2": 1.959,
      "2.5": 2.435,
      "3": 2.907,
      "4": 3.857,
      "5": 4.805,
      "6": 5.741,
      "8": 7.583,
      "10": 9.449,
      "12": 11.315,
    },
  },
  pvc_sch80: {
    id: "pvc_sch80",
    label: "PVC Pipe, Schedule 80",
    shortLabel: "PVC80",
    standard: "ASTM D1785",
    roughnessFt: 0.000005,
    insideDiameterIn: {
      "0.5": 0.546,
      "0.75": 0.742,
      "1": 0.957,
      "1.25": 1.278,
      "1.5": 1.5,
      "2": 1.939,
      "2.5": 2.323,
      "3": 2.9,
      "4": 3.826,
      "6": 5.761,
      "8": 7.625,
      "10": 9.564,
      "12": 11.376,
      "14": 12.5,
      "16": 14.314,
      "18": 16.126,
      "20": 17.938,
      "24": 21.564,
    },
  },
  hdpe_sdr11: {
    id: "hdpe_sdr11",
    label: "HDPE Pipe, IPS SDR 11",
    shortLabel: "HDPE11",
    standard: "ASTM F714 / AWWA C906",
    roughnessFt: 0.000007,
    insideDiameterIn: {
      "0.5": 0.678,
      "0.75": 0.848,
      "1": 1.061,
      "1.25": 1.34,
      "1.5": 1.534,
      "2": 1.917,
      "3": 2.826,
      "4": 3.633,
      "6": 5.349,
      "8": 6.963,
      "10": 8.678,
      "12": 10.293,
      "14": 11.302,
      "16": 12.916,
      "18": 14.531,
      "20": 16.145,
      "24": 19.375,
    },
  },
};

/** Normalize numeric NPS (e.g. `1.50` -> `"1.5"`) for exact table lookup. */
export function npsKey(nominalSizeIn: number): string {
  return String(Number(nominalSizeIn.toFixed(4)));
}

/** Look up inside diameter (in) and roughness (ft) for a pipe material and NPS. */
export function resolvePipeGeometry(
  material: HydronicPipeMaterial,
  nominalSizeIn: number,
): { readonly ok: true; readonly spec: PipeMaterialSpec; readonly insideDiameterIn: number } | { readonly ok: false; readonly reason: string } {
  const spec = PIPE_MATERIALS[material];
  const key = npsKey(nominalSizeIn);
  const id = spec.insideDiameterIn[key];
  if (id === undefined) {
    const valid = Object.keys(spec.insideDiameterIn).join(", ");
    return { ok: false, reason: `NPS ${nominalSizeIn}" is not in the ${spec.label} (${spec.standard}) table. Supported sizes (in): ${valid}.` };
  }
  return { ok: true, spec, insideDiameterIn: id };
}

/**
 * Crane TP-410 (p. A-26) fully turbulent friction factor f_T for clean
 * commercial steel of the given nominal size, used in K = (L/D)_eq * f_T.
 */
export function craneFrictionFactorFt(nominalSizeIn: number): number {
  const steelId = PIPE_MATERIALS.steel_sch40.insideDiameterIn[npsKey(nominalSizeIn)];
  const dFt = (steelId ?? nominalSizeIn) / 12;
  const epsOverD = PIPE_MATERIALS.steel_sch40.roughnessFt / dFt;
  const invSqrtF = -2 * Math.log10(epsOverD / 3.7);
  return 1 / (invSqrtF * invSqrtF);
}

/**
 * Standard fitting K-factor per Crane Technical Paper No. 410 (pp. A-26–A-29)
 * and ASHRAE Handbook—Fundamentals Ch. 22.
 */
export function standardFittingK(
  type: HydronicStandardFittingType,
  nominalSizeIn: number,
  beta?: number,
): { readonly k: number; readonly label: string; readonly basis: string } {
  const fT = craneFrictionFactorFt(nominalSizeIn);
  switch (type) {
    case "elbow_90_std":
      return { k: 30 * fT, label: "90 deg std elbow", basis: `Crane TP-410 p. A-29: 30 f_T (f_T=${fT.toFixed(4)})` };
    case "elbow_90_lr":
      return { k: 20 * fT, label: "90 deg LR elbow", basis: `Crane TP-410 p. A-29: 20 f_T (f_T=${fT.toFixed(4)})` };
    case "elbow_45":
      return { k: 16 * fT, label: "45 deg elbow", basis: `Crane TP-410 p. A-29: 16 f_T (f_T=${fT.toFixed(4)})` };
    case "tee_through":
      return { k: 20 * fT, label: "Tee (line-through)", basis: `Crane TP-410 p. A-29: 20 f_T (f_T=${fT.toFixed(4)})` };
    case "tee_branch":
      return { k: 60 * fT, label: "Tee (branch flow)", basis: `Crane TP-410 p. A-29: 60 f_T (f_T=${fT.toFixed(4)})` };
    case "gate_valve":
      return { k: 8 * fT, label: "Gate valve (open)", basis: `Crane TP-410 p. A-27: 8 f_T (f_T=${fT.toFixed(4)})` };
    case "globe_valve":
      return { k: 340 * fT, label: "Globe valve (open)", basis: `Crane TP-410 p. A-27: 340 f_T (f_T=${fT.toFixed(4)})` };
    case "ball_valve":
      return { k: 3 * fT, label: "Ball valve (full-port)", basis: `Crane TP-410 p. A-28: 3 f_T (f_T=${fT.toFixed(4)})` };
    case "butterfly_valve": {
      const ld = nominalSizeIn <= 8 ? 45 : nominalSizeIn <= 14 ? 35 : 25;
      return { k: ld * fT, label: "Butterfly valve (open)", basis: `Crane TP-410 p. A-28: ${ld} f_T (f_T=${fT.toFixed(4)})` };
    }
    case "swing_check_valve":
      return { k: 100 * fT, label: "Swing check valve", basis: `Crane TP-410 p. A-27: 100 f_T (f_T=${fT.toFixed(4)})` };
    case "y_strainer":
      return { k: 200 * fT, label: "Y-strainer (clean)", basis: `ASHRAE Ch. 22 / Crane: 200 f_T (f_T=${fT.toFixed(4)})` };
    case "balancing_valve":
      return { k: 2.0, label: "Balancing valve (open)", basis: "ASHRAE Ch. 22: K = 2.0 (wide-open circuit setter)" };
    case "sudden_enlargement": {
      const k = beta !== undefined ? (1 - beta * beta) * (1 - beta * beta) : 1.0;
      return {
        k,
        label: "Sudden enlargement",
        basis: beta !== undefined ? `Crane TP-410 p. A-26: (1 - beta^2)^2, beta=${beta}` : "Crane TP-410 p. A-26: K = 1.0 (full exit)",
      };
    }
    case "sudden_contraction": {
      const k = beta !== undefined ? 0.5 * (1 - beta * beta) : 0.5;
      return {
        k,
        label: "Sudden contraction",
        basis: beta !== undefined ? `Crane TP-410 p. A-26: 0.5(1 - beta^2), beta=${beta}` : "Crane TP-410 p. A-26: K = 0.5 (sharp entry)",
      };
    }
  }
}

/**
 * Default ASHRAE Handbook—Fundamentals Ch. 22 hydronic pipe velocity limit
 * (noise & erosion control): 4 fps for <= 2", 6 fps for 2.5–3", 8 fps for >= 4".
 */
export function defaultMaxVelocityFps(nominalSizeIn: number): number {
  if (nominalSizeIn <= 2) return 4.0;
  if (nominalSizeIn <= 3) return 6.0;
  return 8.0;
}

/** Default ASHRAE Handbook—Fundamentals Ch. 22 hydronic friction gradient limit (ft/100 ft). */
export const DEFAULT_MAX_FRICTION_FT_PER_100FT = 4.0;

/** Standard NEMA MG 1 commercial AC induction motor horsepower ratings. */
export const NEMA_STANDARD_MOTOR_HP: readonly number[] = [
  0.25, 0.33, 0.5, 0.75, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500,
];

/** Select the next standard NEMA motor HP rating >= required BHP, or null above 500 HP. */
export function nextNemaMotorHp(bhp: number): number | null {
  for (const hp of NEMA_STANDARD_MOTOR_HP) {
    if (hp + 1e-9 >= bhp) return hp;
  }
  return null;
}

/**
 * US Standard Atmosphere barometric pressure in psia as a function of elevation
 * in feet above sea level (ASHRAE Handbook—Fundamentals Ch. 1).
 */
export function atmosphericPressurePsia(elevationFt: number): number {
  return 14.696 * (1 - 6.87535e-6 * elevationFt) ** 5.2559;
}
