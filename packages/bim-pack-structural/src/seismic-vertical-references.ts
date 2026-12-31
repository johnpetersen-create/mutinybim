// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID } from "./seismic-vertical-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });

/**
 * `struct.asce7_seismic_vertical_distribution`, worked by hand from ASCE 7-22
 * §12.8.3 (Eq. 12.8-11, 12.8-12), §12.8.4 (Eq. 12.8-13), §12.8.5 (overturning)
 * and §12.10.1.1 (Eq. 12.10-1 to 12.10-3). Covers all three exponent-k regimes
 * (T <= 0.5 s, 0.5 < T < 2.5 s interpolated, T >= 2.5 s) plus diaphragm F_px
 * lower-bound, interior, upper-bound and unchecked ("Not checked") behavior.
 */
export const SEISMIC_VERTICAL_DISTRIBUTION_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID,
    // Pin independently so any calc version bump requires re-verifying the reference cases.
    version: "1.0.0",
    label: "3-story short-period building (T = 0.40 s, k = 1.0) with diaphragm F_px lower bound",
    inputs: {
      base_shear_kip: s(120),
      period_s: s(0.4),
      sds_g: s(1.0),
      ie: s(1.0),
      levels: [
        { name: "Level 2", height_ft: 12, weight_kip: s(400) },
        { name: "Level 3", height_ft: 24, weight_kip: s(400) },
        { name: "Roof", height_ft: 36, weight_kip: s(200) },
      ],
    },
    expect: {
      k: { value: 1.0, unit: "ratio", tol: 1e-6 },
      total_weight: { value: 1000, unit: "kip", tol: 0.01 },
      level_1_cvx: { value: 0.222222, unit: "ratio", tol: 0.000002 },
      level_2_cvx: { value: 0.444444, unit: "ratio", tol: 0.000002 },
      level_3_cvx: { value: 0.333333, unit: "ratio", tol: 0.000002 },
      level_1_fx: { value: 26.67, unit: "kip", tol: 0.01 },
      level_2_fx: { value: 53.33, unit: "kip", tol: 0.01 },
      level_3_fx: { value: 40, unit: "kip", tol: 0.01 },
      level_1_vx: { value: 120, unit: "kip", tol: 0.01 },
      level_2_vx: { value: 93.33, unit: "kip", tol: 0.01 },
      level_3_vx: { value: 40, unit: "kip", tol: 0.01 },
      level_1_mx: { value: 1600, unit: "kip.ft", tol: 0.01 },
      level_2_mx: { value: 480, unit: "kip.ft", tol: 0.01 },
      level_3_mx: { value: 0, unit: "kip.ft", tol: 0.01 },
      base_overturning_moment: { value: 3040, unit: "kip.ft", tol: 0.01 },
      level_1_f_px_kip: { value: 80, unit: "kip", tol: 0.01 },
      level_2_f_px_kip: { value: 80, unit: "kip", tol: 0.01 },
      level_3_f_px_kip: { value: 40, unit: "kip", tol: 0.01 },
      f_px_kip: { value: 80, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "§12.8.3: T = 0.40 s <= 0.5 s => k = 1.0",
        "Eq. 12.8-12: w1·h1 = 400×12 = 4,800; w2·h2 = 400×24 = 9,600; w3·h3 = 200×36 = 7,200; sum = 21,600 => C_v1 = 2/9 (0.222222), C_v2 = 4/9 (0.444444), C_v3 = 1/3 (0.333333)",
        "Eq. 12.8-11: F1 = 26.67 kip, F2 = 53.33 kip, F3 = 40.00 kip (sum = 120.00 kip = V)",
        "§12.8.4 (Eq. 12.8-13): V3 = 40.00 kip, V2 = 93.33 kip, V1 = 120.00 kip",
        "§12.8.5: M3 = 0; M2 = 40×(36-24) = 480 kip.ft; M1 = 40×24 + (160/3)×12 = 1,600 kip.ft; M_base = 40×36 + (160/3)×24 + (80/3)×12 = 3,040 kip.ft",
        "§12.10.1.1 (S_DS = 1.0, I_e = 1.0, w_px = w_x): Roof raw = 40 kip in [40, 80] => 40 kip; Level 3 raw = (280/3)/600×400 = 62.22 kip < min 80 kip => 80 kip; Level 2 raw = 120/1000×400 = 48 kip < min 80 kip => 80 kip",
      ],
    },
  },
  {
    calc: SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID,
    version: "1.0.0",
    label: "3-story intermediate-period building (T = 1.50 s, k = 1.5) with diaphragm F_px interior and upper bound",
    inputs: {
      base_shear_kip: s(396),
      period_s: s(1.5),
      sds_g: s(0.8),
      ie: s(1.0),
      levels: [
        { name: "Level 2", height_ft: 16, weight_kip: s(500) },
        { name: "Level 3", height_ft: 36, weight_kip: s(500) },
        { name: "Roof", height_ft: 64, weight_kip: s(500) },
      ],
    },
    expect: {
      k: { value: 1.5, unit: "ratio", tol: 1e-6 },
      total_weight: { value: 1500, unit: "kip", tol: 0.01 },
      level_1_fx: { value: 32, unit: "kip", tol: 0.01 },
      level_2_fx: { value: 108, unit: "kip", tol: 0.01 },
      level_3_fx: { value: 256, unit: "kip", tol: 0.01 },
      level_1_vx: { value: 396, unit: "kip", tol: 0.01 },
      level_2_vx: { value: 364, unit: "kip", tol: 0.01 },
      level_3_vx: { value: 256, unit: "kip", tol: 0.01 },
      level_1_mx: { value: 14448, unit: "kip.ft", tol: 0.01 },
      level_2_mx: { value: 7168, unit: "kip.ft", tol: 0.01 },
      level_3_mx: { value: 0, unit: "kip.ft", tol: 0.01 },
      base_overturning_moment: { value: 20784, unit: "kip.ft", tol: 0.01 },
      level_1_f_px_kip: { value: 132, unit: "kip", tol: 0.01 },
      level_2_f_px_kip: { value: 160, unit: "kip", tol: 0.01 },
      level_3_f_px_kip: { value: 160, unit: "kip", tol: 0.01 },
      f_px_kip: { value: 160, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "§12.8.3: 0.5 s < T = 1.50 s < 2.5 s => k = 1 + 0.5×(1.5 - 0.5) = 1.5",
        "Eq. 12.8-12: 16^1.5 = 64, 36^1.5 = 216, 64^1.5 = 512; w·h^1.5 = 32,000, 108,000, 256,000; sum = 396,000",
        "Eq. 12.8-11 (V = 396 kip): F1 = 32 kip, F2 = 108 kip, F3 = 256 kip",
        "§12.8.4: V3 = 256 kip, V2 = 364 kip, V1 = 396 kip",
        "§12.8.5: M2 = 256×28 = 7,168 kip.ft; M1 = 256×48 + 108×20 = 14,448 kip.ft; M_base = 256×64 + 108×36 + 32×16 = 20,784 kip.ft",
        "§12.10.1.1 (S_DS = 0.8, I_e = 1.0, w_px = 500 kip => bounds [80, 160] kip): Roof raw = 256 > 160 => 160 kip (Eq. 12.10-3); Level 3 raw = 364/1000×500 = 182 > 160 => 160 kip (Eq. 12.10-3); Level 2 raw = 396/1500×500 = 132 kip in [80, 160] => 132 kip (Eq. 12.10-1)",
      ],
    },
  },
  {
    calc: SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID,
    version: "1.0.0",
    label: "4-story long-period building (T = 3.00 s, k = 2.0) with diaphragm F_px omitted",
    inputs: {
      base_shear_kip: s(300),
      period_s: s(3.0),
      levels: [
        { name: "Level 2", height_ft: 10, weight_kip: s(1000) },
        { name: "Level 3", height_ft: 20, weight_kip: s(1000) },
        { name: "Level 4", height_ft: 30, weight_kip: s(1000) },
        { name: "Roof", height_ft: 40, weight_kip: s(1000) },
      ],
    },
    expect: {
      k: { value: 2.0, unit: "ratio", tol: 1e-6 },
      total_weight: { value: 4000, unit: "kip", tol: 0.01 },
      level_1_fx: { value: 10, unit: "kip", tol: 0.01 },
      level_2_fx: { value: 40, unit: "kip", tol: 0.01 },
      level_3_fx: { value: 90, unit: "kip", tol: 0.01 },
      level_4_fx: { value: 160, unit: "kip", tol: 0.01 },
      level_1_vx: { value: 300, unit: "kip", tol: 0.01 },
      level_2_vx: { value: 290, unit: "kip", tol: 0.01 },
      level_3_vx: { value: 250, unit: "kip", tol: 0.01 },
      level_4_vx: { value: 160, unit: "kip", tol: 0.01 },
      level_1_mx: { value: 7000, unit: "kip.ft", tol: 0.01 },
      level_2_mx: { value: 4100, unit: "kip.ft", tol: 0.01 },
      level_3_mx: { value: 1600, unit: "kip.ft", tol: 0.01 },
      level_4_mx: { value: 0, unit: "kip.ft", tol: 0.01 },
      base_overturning_moment: { value: 10000, unit: "kip.ft", tol: 0.01 },
      effective_height: { value: 33.33, unit: "ft", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "§12.8.3: T = 3.00 s >= 2.5 s => k = 2.0",
        "Eq. 12.8-12: w·h^2 = 100,000, 400,000, 900,000, 1,600,000; sum = 3,000,000 => C_vx = 1/30, 4/30, 9/30, 16/30",
        "Eq. 12.8-11 (V = 300 kip): F1 = 10 kip, F2 = 40 kip, F3 = 90 kip, F4 = 160 kip",
        "§12.8.4: V4 = 160, V3 = 250, V2 = 290, V1 = 300 kip",
        "§12.8.5: M4 = 0, M3 = 1,600, M2 = 4,100, M1 = 7,000, M_base = 10,000 kip.ft",
        "§12.10.1.1: sds_g and ie omitted => f_px_kip = null with 'Not checked' warning",
      ],
    },
  },
];
