// SPDX-License-Identifier: Apache-2.0

/**
 * ASHRAE Handbook—Fundamentals Ch. 31 (Physical Properties of Secondary
 * Coolants / Brines) and DOWTHERM SR-1 / DOWFROST aqueous glycol engineering
 * property tables (0% to 60% by volume, 0°F to 200°F).
 *
 * Specific gravity, specific heat, and thermal conductivity are bilinearly
 * interpolated in (% volume, °F). Dynamic viscosity varies exponentially with
 * temperature, so log-linear interpolation on ln(mu) is used across the
 * temperature axis and linear interpolation on ln(mu) across concentration.
 */

export type GlycolType = "ethylene" | "propylene";
export type ConcentrationBasis = "volume" | "weight";

export const CONCENTRATION_GRID_VOL_PCT = [0, 10, 20, 25, 30, 35, 40, 45, 50, 55, 60] as const;
export const TEMPERATURE_GRID_F = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200] as const;

/** Pure glycol specific gravity at 60°F (vs 60°F water) for weight/volume conversion. */
export const PURE_GLYCOL_SG_60F: Readonly<Record<GlycolType, number>> = {
  ethylene: 1.1155,
  propylene: 1.038,
};

/** 1 cP = 2.419088 lb/(ft·hr), used for dimensionless Prandtl number Pr = cp * mu / k. */
export const LB_FT_HR_PER_CP = 2.419088;

interface GlycolPropertyTable {
  readonly freezePointF: readonly number[];
  readonly burstPointF: readonly number[];
  readonly sg: readonly (readonly number[])[];
  readonly cp: readonly (readonly number[])[];
  readonly muCp: readonly (readonly number[])[];
  readonly k: readonly (readonly number[])[];
}

const WATER_SG = [1.001, 1.001, 1.0008, 1.0, 0.9977, 0.994, 0.9895, 0.9841, 0.978, 0.9712, 0.9639] as const;
const WATER_CP = [1.008, 1.006, 1.004, 0.999, 0.998, 0.998, 0.999, 1.0, 1.001, 1.003, 1.005] as const;
const WATER_MU_CP = [2.95, 2.15, 1.546, 1.122, 0.858, 0.682, 0.559, 0.469, 0.4, 0.347, 0.305] as const;
const WATER_K = [0.312, 0.32, 0.328, 0.34, 0.352, 0.363, 0.372, 0.38, 0.386, 0.391, 0.394] as const;

const ETHYLENE_TABLE: GlycolPropertyTable = {
  freezePointF: [32.0, 25.5, 16.5, 11.0, 3.9, -4.0, -12.8, -23.0, -34.0, -47.0, -60.0],
  burstPointF: [32.0, 19.0, 4.0, -5.0, -15.0, -30.0, -50.0, -60.0, -60.0, -60.0, -60.0],
  sg: [
    WATER_SG,
    [1.019, 1.018, 1.017, 1.015, 1.012, 1.008, 1.003, 0.997, 0.991, 0.984, 0.976],
    [1.036, 1.035, 1.033, 1.031, 1.027, 1.023, 1.017, 1.011, 1.004, 0.997, 0.989],
    [1.045, 1.043, 1.041, 1.038, 1.034, 1.029, 1.024, 1.017, 1.01, 1.003, 0.995],
    [1.053, 1.051, 1.049, 1.046, 1.041, 1.036, 1.03, 1.023, 1.016, 1.008, 1.0],
    [1.062, 1.059, 1.057, 1.053, 1.048, 1.042, 1.036, 1.029, 1.021, 1.013, 1.005],
    [1.07, 1.067, 1.064, 1.06, 1.054, 1.048, 1.041, 1.034, 1.026, 1.018, 1.009],
    [1.078, 1.075, 1.071, 1.067, 1.061, 1.054, 1.047, 1.039, 1.031, 1.023, 1.014],
    [1.086, 1.083, 1.078, 1.073, 1.067, 1.06, 1.053, 1.045, 1.036, 1.027, 1.018],
    [1.094, 1.09, 1.085, 1.08, 1.073, 1.066, 1.058, 1.05, 1.041, 1.032, 1.022],
    [1.101, 1.097, 1.092, 1.086, 1.079, 1.072, 1.064, 1.055, 1.046, 1.036, 1.026],
  ],
  cp: [
    WATER_CP,
    [0.958, 0.96, 0.962, 0.965, 0.968, 0.971, 0.974, 0.978, 0.981, 0.985, 0.988],
    [0.908, 0.912, 0.916, 0.921, 0.926, 0.931, 0.937, 0.942, 0.947, 0.953, 0.958],
    [0.882, 0.887, 0.892, 0.898, 0.904, 0.91, 0.916, 0.922, 0.928, 0.935, 0.941],
    [0.855, 0.86, 0.865, 0.872, 0.878, 0.885, 0.892, 0.898, 0.905, 0.912, 0.919],
    [0.828, 0.834, 0.84, 0.848, 0.856, 0.864, 0.872, 0.879, 0.887, 0.895, 0.903],
    [0.8, 0.808, 0.816, 0.825, 0.833, 0.842, 0.851, 0.859, 0.868, 0.877, 0.886],
    [0.772, 0.781, 0.791, 0.801, 0.811, 0.821, 0.831, 0.841, 0.85, 0.86, 0.87],
    [0.742, 0.752, 0.768, 0.779, 0.79, 0.8, 0.811, 0.822, 0.832, 0.843, 0.854],
    [0.712, 0.724, 0.74, 0.752, 0.764, 0.776, 0.788, 0.8, 0.812, 0.824, 0.836],
    [0.682, 0.696, 0.712, 0.725, 0.738, 0.752, 0.765, 0.778, 0.791, 0.805, 0.818],
  ],
  muCp: [
    WATER_MU_CP,
    [3.85, 2.75, 1.98, 1.41, 1.06, 0.83, 0.67, 0.56, 0.47, 0.4, 0.35],
    [5.45, 3.82, 2.62, 1.84, 1.35, 1.04, 0.83, 0.68, 0.57, 0.48, 0.42],
    [6.65, 4.55, 3.02, 2.1, 1.53, 1.17, 0.93, 0.76, 0.64, 0.54, 0.46],
    [8.15, 5.45, 3.45, 2.4, 1.74, 1.35, 1.06, 0.86, 0.72, 0.6, 0.51],
    [10.1, 6.65, 4.02, 2.75, 1.98, 1.52, 1.19, 0.96, 0.8, 0.67, 0.57],
    [12.6, 8.15, 4.65, 3.15, 2.25, 1.72, 1.34, 1.08, 0.88, 0.74, 0.63],
    [15.8, 9.85, 5.5, 3.68, 2.6, 1.96, 1.52, 1.22, 0.99, 0.83, 0.7],
    [20.0, 12.1, 6.5, 4.3, 3.0, 2.25, 1.74, 1.38, 1.1, 0.92, 0.78],
    [25.5, 15.0, 7.8, 5.05, 3.5, 2.6, 1.98, 1.56, 1.24, 1.03, 0.87],
    [33.0, 18.8, 9.5, 6.0, 4.1, 3.0, 2.28, 1.78, 1.4, 1.16, 0.97],
  ],
  k: [
    WATER_K,
    [0.292, 0.298, 0.305, 0.314, 0.323, 0.331, 0.338, 0.344, 0.348, 0.351, 0.353],
    [0.272, 0.276, 0.281, 0.288, 0.295, 0.302, 0.307, 0.311, 0.314, 0.316, 0.317],
    [0.262, 0.266, 0.27, 0.276, 0.282, 0.288, 0.292, 0.296, 0.298, 0.299, 0.3],
    [0.251, 0.254, 0.258, 0.264, 0.269, 0.274, 0.278, 0.28, 0.282, 0.283, 0.283],
    [0.241, 0.244, 0.247, 0.252, 0.256, 0.261, 0.264, 0.266, 0.268, 0.268, 0.268],
    [0.231, 0.233, 0.236, 0.24, 0.245, 0.249, 0.252, 0.254, 0.255, 0.255, 0.255],
    [0.222, 0.224, 0.226, 0.23, 0.234, 0.237, 0.24, 0.241, 0.242, 0.242, 0.242],
    [0.213, 0.214, 0.217, 0.22, 0.223, 0.226, 0.228, 0.23, 0.231, 0.231, 0.23],
    [0.204, 0.205, 0.207, 0.21, 0.213, 0.216, 0.218, 0.219, 0.22, 0.22, 0.219],
    [0.195, 0.196, 0.198, 0.201, 0.203, 0.206, 0.208, 0.209, 0.209, 0.209, 0.208],
  ],
};

const PROPYLENE_TABLE: GlycolPropertyTable = {
  freezePointF: [32.0, 26.5, 19.0, 14.0, 8.0, 1.0, -7.0, -16.5, -28.0, -42.0, -57.0],
  burstPointF: [32.0, 22.0, 9.0, -2.0, -15.0, -32.0, -55.0, -60.0, -60.0, -60.0, -60.0],
  sg: [
    WATER_SG,
    [1.012, 1.012, 1.011, 1.009, 1.006, 1.002, 0.997, 0.991, 0.985, 0.978, 0.97],
    [1.025, 1.024, 1.022, 1.019, 1.015, 1.01, 1.005, 0.998, 0.991, 0.983, 0.974],
    [1.032, 1.03, 1.027, 1.024, 1.019, 1.014, 1.008, 1.001, 0.994, 0.985, 0.976],
    [1.038, 1.035, 1.032, 1.028, 1.023, 1.017, 1.011, 1.004, 0.996, 0.987, 0.977],
    [1.045, 1.041, 1.038, 1.033, 1.027, 1.021, 1.014, 1.006, 0.998, 0.988, 0.978],
    [1.051, 1.047, 1.043, 1.038, 1.031, 1.025, 1.017, 1.009, 1.0, 0.989, 0.978],
    [1.058, 1.053, 1.048, 1.042, 1.035, 1.028, 1.02, 1.011, 1.001, 0.99, 0.979],
    [1.064, 1.059, 1.053, 1.046, 1.039, 1.031, 1.022, 1.012, 1.002, 0.991, 0.979],
    [1.07, 1.064, 1.057, 1.05, 1.042, 1.033, 1.024, 1.014, 1.003, 0.991, 0.979],
    [1.076, 1.069, 1.061, 1.053, 1.045, 1.036, 1.026, 1.015, 1.004, 0.992, 0.979],
  ],
  cp: [
    WATER_CP,
    [0.972, 0.974, 0.976, 0.978, 0.98, 0.982, 0.985, 0.988, 0.99, 0.993, 0.996],
    [0.938, 0.942, 0.946, 0.949, 0.952, 0.955, 0.958, 0.961, 0.964, 0.968, 0.972],
    [0.92, 0.924, 0.928, 0.933, 0.937, 0.942, 0.946, 0.951, 0.955, 0.96, 0.965],
    [0.9, 0.904, 0.909, 0.916, 0.922, 0.928, 0.933, 0.939, 0.944, 0.95, 0.956],
    [0.875, 0.882, 0.889, 0.897, 0.905, 0.914, 0.921, 0.929, 0.936, 0.943, 0.95],
    [0.85, 0.86, 0.868, 0.878, 0.888, 0.899, 0.909, 0.919, 0.929, 0.938, 0.947],
    [0.822, 0.834, 0.846, 0.858, 0.871, 0.885, 0.897, 0.91, 0.922, 0.934, 0.946],
    [0.79, 0.806, 0.822, 0.838, 0.854, 0.87, 0.885, 0.9, 0.915, 0.93, 0.945],
    [0.758, 0.776, 0.795, 0.814, 0.834, 0.853, 0.871, 0.889, 0.907, 0.924, 0.942],
    [0.725, 0.746, 0.768, 0.79, 0.812, 0.835, 0.856, 0.877, 0.898, 0.918, 0.938],
  ],
  muCp: [
    WATER_MU_CP,
    [4.4, 3.1, 2.15, 1.5, 1.12, 0.87, 0.7, 0.58, 0.48, 0.41, 0.35],
    [7.3, 4.9, 3.1, 2.1, 1.52, 1.18, 0.93, 0.75, 0.62, 0.52, 0.44],
    [9.8, 6.2, 3.8, 2.52, 1.8, 1.36, 1.06, 0.85, 0.7, 0.58, 0.49],
    [13.5, 8.1, 4.65, 3.05, 2.12, 1.56, 1.2, 0.96, 0.78, 0.64, 0.54],
    [18.8, 10.6, 5.8, 3.7, 2.52, 1.82, 1.38, 1.08, 0.86, 0.71, 0.59],
    [26.5, 14.0, 7.3, 4.5, 2.98, 2.1, 1.56, 1.2, 0.94, 0.76, 0.63],
    [37.0, 18.0, 9.15, 5.4, 3.45, 2.35, 1.7, 1.28, 0.99, 0.79, 0.65],
    [51.0, 22.5, 11.4, 6.45, 3.95, 2.6, 1.82, 1.34, 1.03, 0.81, 0.66],
    [72.0, 29.0, 14.2, 7.75, 4.6, 2.95, 2.02, 1.46, 1.1, 0.86, 0.7],
    [105.0, 39.0, 18.2, 9.5, 5.45, 3.4, 2.28, 1.62, 1.2, 0.93, 0.75],
  ],
  k: [
    WATER_K,
    [0.286, 0.293, 0.3, 0.31, 0.32, 0.329, 0.336, 0.342, 0.347, 0.35, 0.352],
    [0.262, 0.267, 0.273, 0.281, 0.289, 0.296, 0.302, 0.307, 0.311, 0.313, 0.314],
    [0.25, 0.255, 0.261, 0.268, 0.275, 0.282, 0.287, 0.291, 0.294, 0.296, 0.297],
    [0.239, 0.244, 0.249, 0.256, 0.262, 0.268, 0.273, 0.276, 0.279, 0.28, 0.28],
    [0.228, 0.232, 0.237, 0.243, 0.249, 0.254, 0.258, 0.261, 0.263, 0.264, 0.264],
    [0.217, 0.221, 0.226, 0.231, 0.236, 0.241, 0.244, 0.247, 0.248, 0.249, 0.248],
    [0.207, 0.211, 0.215, 0.22, 0.224, 0.228, 0.231, 0.233, 0.234, 0.234, 0.233],
    [0.197, 0.201, 0.205, 0.209, 0.213, 0.216, 0.218, 0.22, 0.221, 0.221, 0.22],
    [0.188, 0.191, 0.195, 0.199, 0.202, 0.205, 0.207, 0.208, 0.209, 0.209, 0.208],
    [0.179, 0.182, 0.185, 0.189, 0.192, 0.194, 0.196, 0.197, 0.197, 0.197, 0.196],
  ],
};

const TABLES: Readonly<Record<GlycolType, GlycolPropertyTable>> = {
  ethylene: ETHYLENE_TABLE,
  propylene: PROPYLENE_TABLE,
};

function at(arr: readonly number[], index: number): number {
  const value = arr[index];
  if (value === undefined) throw new RangeError(`Property table index out of bounds: ${index}`);
  return value;
}

function rowAt(matrix: readonly (readonly number[])[], index: number): readonly number[] {
  const row = matrix[index];
  if (row === undefined) throw new RangeError(`Property table row out of bounds: ${index}`);
  return row;
}

function bracket(grid: readonly number[], x: number): { readonly lo: number; readonly hi: number; readonly t: number } {
  const minVal = at(grid, 0);
  const maxVal = at(grid, grid.length - 1);
  const clamped = Math.min(maxVal, Math.max(minVal, x));
  for (let i = 0; i < grid.length - 1; i++) {
    const a = at(grid, i);
    const b = at(grid, i + 1);
    if (clamped >= a && clamped <= b) {
      return { lo: i, hi: i + 1, t: b === a ? 0 : (clamped - a) / (b - a) };
    }
  }
  const last = grid.length - 1;
  return { lo: last, hi: last, t: 0 };
}

function lerp1d(grid: readonly number[], values: readonly number[], x: number): number {
  const { lo, hi, t } = bracket(grid, x);
  return at(values, lo) * (1 - t) + at(values, hi) * t;
}

function bilerp(matrix: readonly (readonly number[])[], volPct: number, tempF: number, logSpace = false): number {
  const c = bracket(CONCENTRATION_GRID_VOL_PCT, volPct);
  const tm = bracket(TEMPERATURE_GRID_F, tempF);
  const rowLo = rowAt(matrix, c.lo);
  const rowHi = rowAt(matrix, c.hi);
  const v00 = at(rowLo, tm.lo);
  const v01 = at(rowLo, tm.hi);
  const v10 = at(rowHi, tm.lo);
  const v11 = at(rowHi, tm.hi);
  if (logSpace) {
    const l0 = Math.log(v00) * (1 - tm.t) + Math.log(v01) * tm.t;
    const l1 = Math.log(v10) * (1 - tm.t) + Math.log(v11) * tm.t;
    return Math.exp(l0 * (1 - c.t) + l1 * c.t);
  }
  const r0 = v00 * (1 - tm.t) + v01 * tm.t;
  const r1 = v10 * (1 - tm.t) + v11 * tm.t;
  return r0 * (1 - c.t) + r1 * c.t;
}

/** Convert between volume % and weight % using 60°F pure glycol specific gravity. */
export function resolveConcentrationPct(
  glycolType: GlycolType,
  concentrationPct: number,
  basis: ConcentrationBasis,
): { readonly volPct: number; readonly wtPct: number } {
  const sgPure = PURE_GLYCOL_SG_60F[glycolType];
  if (basis === "volume") {
    const v = concentrationPct / 100;
    const wtPct = v === 0 ? 0 : ((v * sgPure) / (v * sgPure + (1 - v))) * 100;
    return { volPct: concentrationPct, wtPct };
  }
  const w = concentrationPct / 100;
  const volPct = w === 0 ? 0 : ((w / sgPure) / (w / sgPure + (1 - w))) * 100;
  return { volPct, wtPct: concentrationPct };
}

export interface GlycolFluidProperties {
  readonly freezePointF: number;
  readonly burstPointF: number;
  readonly sg: number;
  readonly cpBtuLbF: number;
  readonly muCp: number;
  readonly nuCst: number;
  readonly kBtuHrFtF: number;
  readonly prandtl: number;
}

export function glycolPropertiesAt(glycolType: GlycolType, volPct: number, tempF: number): GlycolFluidProperties {
  const table = TABLES[glycolType];
  const freezePointF = lerp1d(CONCENTRATION_GRID_VOL_PCT, table.freezePointF, volPct);
  const burstPointF = lerp1d(CONCENTRATION_GRID_VOL_PCT, table.burstPointF, volPct);
  const sg = bilerp(table.sg, volPct, tempF, false);
  const cpBtuLbF = bilerp(table.cp, volPct, tempF, false);
  const muCp = bilerp(table.muCp, volPct, tempF, true);
  const nuCst = muCp / sg;
  const kBtuHrFtF = bilerp(table.k, volPct, tempF, false);
  const prandtl = (cpBtuLbF * (muCp * LB_FT_HR_PER_CP)) / kBtuHrFtF;
  return { freezePointF, burstPointF, sg, cpBtuLbF, muCp, nuCst, kBtuHrFtF, prandtl };
}

/** Pure water reference properties at max(40°F, tempF) so sub-freezing brine comparisons stay liquid. */
export function waterReferencePropertiesAt(tempF: number): {
  readonly refTempF: number;
  readonly sg: number;
  readonly cpBtuLbF: number;
  readonly muCp: number;
  readonly nuCst: number;
  readonly kBtuHrFtF: number;
  readonly prandtl: number;
} {
  const refTempF = Math.max(40, Math.min(200, tempF));
  const props = glycolPropertiesAt("propylene", 0, refTempF);
  return {
    refTempF,
    sg: props.sg,
    cpBtuLbF: props.cpBtuLbF,
    muCp: props.muCp,
    nuCst: props.nuCst,
    kBtuHrFtF: props.kBtuHrFtF,
    prandtl: props.prandtl,
  };
}
