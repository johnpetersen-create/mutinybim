// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import {
  GEO_BEARING_CAPACITY_CALC_ID,
  GEO_BEARING_CAPACITY_CALC_VERSION,
  GEO_CONSOLIDATION_SETTLEMENT_CALC_ID,
  GEO_CONSOLIDATION_SETTLEMENT_CALC_VERSION,
  GEO_IMMEDIATE_SETTLEMENT_CALC_ID,
  GEO_IMMEDIATE_SETTLEMENT_CALC_VERSION,
} from "./geo-calcs-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });

/**
 * Hand-worked reference cases for `struct.geo_bearing_capacity_general` (#2318).
 * Covers undrained clay (phi = 0), drained sand with water table within B below
 * footing base (Vesic 1973), and a c-phi soil with water table above footing
 * base (Meyerhof 1963).
 */
export const GEO_BEARING_CAPACITY_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: GEO_BEARING_CAPACITY_CALC_ID,
    version: GEO_BEARING_CAPACITY_CALC_VERSION,
    label: "6 ft x 6 ft square footing on undrained clay (phi = 0, Vesic)",
    inputs: {
      b_ft: 6,
      l_ft: 6,
      df_ft: 3,
      c_psf: s(1000),
      phi_deg: s(0),
      gamma_above_pcf: s(115),
      gamma_below_pcf: s(115),
      fs: s(3),
      q_applied_psf: 2000,
      method: "vesic",
    },
    expect: {
      nc: { value: 5.1416, unit: "ratio", tol: 0.0002 },
      nq: { value: 1, unit: "ratio", tol: 0.0001 },
      ngamma: { value: 0, unit: "ratio", tol: 0.0001 },
      q_ult: { value: 7714.91, unit: "psf", tol: 0.05 },
      q_allow: { value: 2571.64, unit: "psf", tol: 0.05 },
      q_net_allow: { value: 2456.64, unit: "psf", tol: 0.05 },
      utilization: { value: 0.7777, unit: "ratio", tol: 0.0002 },
    },
    source: {
      kind: "hand",
      steps: [
        "phi = 0 deg: Nc = 2 + pi = 5.141593, Nq = 1.0, Ngamma = 0.0",
        "Vesic/De Beer shape factors (B/L = 1): sc = 1 + 1 x (1/5.141593) = 1.194492, sq = 1.0, sgamma = 0.6",
        "Hansen/Vesic depth factors (Df/B = 0.5 <= 1): dc = 1 + 0.4 x 0.5 = 1.20, dq = 1.0, dgamma = 1.0",
        "Overburden q = 115 x 3 = 345 psf",
        "q_ult = 1000 x 5.141593 x 1.194492 x 1.20 + 345 = 7369.91 + 345 = 7714.91 psf",
        "q_allow = 7714.91 / 3 = 2571.64 psf; q_net_allow = (7714.91 - 345) / 3 = 2456.64 psf; utilization = 2000 / 2571.64 = 0.7777",
      ],
    },
  },
  {
    calc: GEO_BEARING_CAPACITY_CALC_ID,
    version: GEO_BEARING_CAPACITY_CALC_VERSION,
    label: "6 ft x 10 ft footing on sand (phi = 30 deg) with water table at zw = 6 ft (Vesic)",
    inputs: {
      b_ft: 6,
      l_ft: 10,
      df_ft: 3,
      c_psf: s(0),
      phi_deg: s(30),
      gamma_above_pcf: s(120),
      gamma_below_pcf: s(120),
      zw_ft: s(6),
      fs: s(3),
      q_applied_psf: 3500,
      method: "vesic",
    },
    expect: {
      nq: { value: 18.4011, unit: "ratio", tol: 0.001 },
      ngamma: { value: 22.4025, unit: "ratio", tol: 0.001 },
      gamma_eff: { value: 88.8, unit: "lb/ft3", tol: 0.05 },
      q_ult: { value: 14742.23, unit: "psf", tol: 0.05 },
      q_allow: { value: 4914.08, unit: "psf", tol: 0.05 },
      q_net_allow: { value: 4794.08, unit: "psf", tol: 0.05 },
      utilization: { value: 0.7122, unit: "ratio", tol: 0.0002 },
    },
    source: {
      kind: "hand",
      steps: [
        "phi = 30 deg: Nq = exp(pi·tan 30°)·tan²(60°) = 18.401122, Nc = 30.139625, Vesic Ngamma = 2(18.401122 + 1)tan 30° = 22.402482",
        "Shape (B/L = 0.6): sq = 1 + 0.6 tan 30° = 1.346410, sgamma = 1 - 0.4(0.6) = 0.76",
        "Depth (Df/B = 0.5): dq = 1 + 2 tan 30° (1 - 0.5)² (0.5) = 1.144338, dgamma = 1.0",
        "Water table zw = 6 ft is 3 ft below base (d/B = 0.5): q = 120 x 3 = 360 psf, gamma_eff = 120 - 62.4 x (1 - 0.5) = 88.8 pcf",
        "q_ult = 0 + 360(18.401122)(1.346410)(1.144338) + 0.5(88.8)(6)(22.402482)(0.76) = 10206.5354 + 4535.6970 = 14742.23 psf",
        "q_allow = 14742.23 / 3 = 4914.08 psf; q_net_allow = (14742.23 - 360) / 3 = 4794.08 psf; utilization = 3500 / 4914.08 = 0.7122",
      ],
    },
  },
  {
    calc: GEO_BEARING_CAPACITY_CALC_ID,
    version: GEO_BEARING_CAPACITY_CALC_VERSION,
    label: "5 ft x 5 ft footing on c-phi soil (phi = 25 deg) with shallow water table zw = 1 ft (Meyerhof)",
    inputs: {
      b_ft: 5,
      l_ft: 5,
      df_ft: 4,
      c_psf: s(300),
      phi_deg: s(25),
      gamma_above_pcf: s(120),
      gamma_below_pcf: s(125),
      zw_ft: s(1),
      fs: s(3),
      method: "meyerhof",
    },
    expect: {
      nc: { value: 20.7205, unit: "ratio", tol: 0.001 },
      nq: { value: 10.6621, unit: "ratio", tol: 0.001 },
      ngamma: { value: 6.7655, unit: "ratio", tol: 0.001 },
      q_overburden: { value: 292.8, unit: "psf", tol: 0.05 },
      gamma_eff: { value: 62.6, unit: "lb/ft3", tol: 0.05 },
      q_ult: { value: 17474.99, unit: "psf", tol: 0.05 },
      q_allow: { value: 5825.0, unit: "psf", tol: 0.05 },
      q_net_allow: { value: 5727.4, unit: "psf", tol: 0.05 },
    },
    source: {
      kind: "hand",
      steps: [
        "phi = 25 deg: Kp = tan²(57.5°) = 2.463913, Nq = exp(pi tan 25°) Kp = 10.662142, Nc = (Nq - 1)/tan 25° = 20.720531, Meyerhof Ngamma = (Nq - 1) tan(35°) = 6.765505",
        "Meyerhof shape (B/L = 1, phi > 10°): sc = 1 + 0.2 Kp = 1.492783, sq = sgamma = 1 + 0.1 Kp = 1.246391",
        "Meyerhof depth (Df/B = 0.8, sqrt(Kp) = 1.569686): dc = 1 + 0.2(1.569686)(0.8) = 1.251150, dq = dgamma = 1 + 0.1(1.569686)(0.8) = 1.125575",
        "Water table zw = 1 ft <= Df = 4 ft: q = 120 x 4 - 62.4 x (4 - 1) = 292.8 psf; gamma_eff = 125 - 62.4 = 62.6 pcf",
        "q_ult = 300(20.720531)(1.492783)(1.251150) + 292.8(10.662142)(1.246391)(1.125575) + 0.5(62.6)(5)(6.765505)(1.246391)(1.125575) = 11609.89 + 4379.70 + 1485.40 = 17474.99 psf",
        "q_allow = 17474.99 / 3 = 5825.00 psf; q_net_allow = (17474.99 - 292.8) / 3 = 5727.40 psf",
      ],
    },
  },
];

/**
 * Hand-worked reference cases for `struct.geo_consolidation_settlement` (#2318).
 * Covers two-layer OC-crossing-pc' + NC clay (2:1 spread), single-layer OC
 * staying below pc', and Boussinesq center stress distribution with a layer
 * below the influence depth.
 */
export const GEO_CONSOLIDATION_SETTLEMENT_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: GEO_CONSOLIDATION_SETTLEMENT_CALC_ID,
    version: GEO_CONSOLIDATION_SETTLEMENT_CALC_VERSION,
    label: "Two-layer clay (OC crossing pc' + NC) with 2:1 stress spread",
    inputs: {
      b_ft: 8,
      l_ft: 12,
      df_ft: 4,
      delta_q_psf: 2500,
      stress_method: "two_to_one",
      s_allow_in: 4.0,
      layers: [
        { name: "Upper OC clay", top_depth_ft: 6, thickness_ft: 8, e0: s(0.9), cc: s(0.3), cr: s(0.06), sigma_v0_psf: s(1000), pc_psf: s(1500) },
        { name: "Lower NC clay", top_depth_ft: 14, thickness_ft: 10, e0: s(0.8), cc: s(0.25), sigma_v0_psf: s(1600), ocr: s(1.0) },
      ],
    },
    expect: {
      layer_1_delta_sigma_v: { value: 952.38, unit: "psf", tol: 0.05 },
      layer_1_settlement: { value: 2.269, unit: "in", tol: 0.001 },
      layer_2_delta_sigma_v: { value: 386.47, unit: "psf", tol: 0.05 },
      layer_2_settlement: { value: 1.566, unit: "in", tol: 0.001 },
      total_settlement: { value: 3.8351, unit: "in", tol: 0.001 },
      utilization: { value: 0.9588, unit: "ratio", tol: 0.0005 },
    },
    source: {
      kind: "hand",
      steps: [
        "Layer 1 (z_mid = 10 ft, z = 6 ft below base): delta_sigma_v = 2500 x 8 x 12 / ((8+6)(12+6)) = 240000 / 252 = 952.381 psf",
        "Layer 1 sigma_f' = 1952.381 > pc' = 1500 (OC crossing pc'): s1 = (96/1.90) x [0.06 log10(1500/1000) + 0.30 log10(1952.381/1500)] = 2.2690 in",
        "Layer 2 (z_mid = 19 ft, z = 15 ft below base): delta_sigma_v = 240000 / (23 x 27) = 386.473 psf",
        "Layer 2 NC (OCR = 1.0): s2 = (120/1.80) x 0.25 x log10(1986.473/1600) = 1.5660 in",
        "Total S_c = 2.2690 + 1.5660 = 3.8351 in; utilization = 3.8351 / 4.0 = 0.9588",
      ],
    },
  },
  {
    calc: GEO_CONSOLIDATION_SETTLEMENT_CALC_ID,
    version: GEO_CONSOLIDATION_SETTLEMENT_CALC_VERSION,
    label: "Single OC clay layer staying below pc' (Cr only)",
    inputs: {
      b_ft: 10,
      l_ft: 10,
      df_ft: 3,
      delta_q_psf: 1500,
      stress_method: "two_to_one",
      layers: [
        { name: "Stiff OC clay", top_depth_ft: 5, thickness_ft: 10, e0: s(0.75), cc: s(0.28), cr: s(0.05), sigma_v0_psf: s(1200), pc_psf: s(2500) },
      ],
    },
    expect: {
      layer_1_delta_sigma_v: { value: 519.03, unit: "psf", tol: 0.05 },
      layer_1_regime: { value: "OC below pc' (Cr only)" },
      total_settlement: { value: 0.5352, unit: "in", tol: 0.0005 },
    },
    source: {
      kind: "hand",
      steps: [
        "z_mid = 10 ft, z = 7 ft below base: delta_sigma_v = 1500 x 10 x 10 / (17 x 17) = 150000 / 289 = 519.031 psf",
        "sigma_f' = 1200 + 519.031 = 1719.031 <= pc' = 2500 psf: OC below pc' (Cr only)",
        "s1 = (0.05 x 120 / 1.75) x log10(1719.031 / 1200) = 3.428571 x 0.156103 = 0.5352 in",
      ],
    },
  },
  {
    calc: GEO_CONSOLIDATION_SETTLEMENT_CALC_ID,
    version: GEO_CONSOLIDATION_SETTLEMENT_CALC_VERSION,
    label: "Boussinesq center stress distribution with deep layer below influence depth",
    inputs: {
      b_ft: 6,
      l_ft: 6,
      df_ft: 2,
      delta_q_psf: 2000,
      stress_method: "boussinesq_center",
      influence_depth_ft: 12,
      layers: [
        { name: "Shallow NC clay", top_depth_ft: 5, thickness_ft: 6, e0: s(1.0), cc: s(0.3), sigma_v0_psf: s(800), ocr: s(1.0) },
        { name: "Deep clay", top_depth_ft: 16, thickness_ft: 8, e0: s(0.8), cc: s(0.25), sigma_v0_psf: s(2000), ocr: s(1.0) },
      ],
    },
    expect: {
      layer_1_delta_sigma_v: { value: 672.2, unit: "psf", tol: 0.2 },
      layer_2_delta_sigma_v: { value: 0, unit: "psf", tol: 0.01 },
      layer_2_regime: { value: "Below influence depth (0)" },
      total_settlement: { value: 2.8607, unit: "in", tol: 0.0005 },
    },
    source: {
      kind: "hand",
      steps: [
        "Layer 1: z_mid = 8 ft, z = 6 ft below base -> m = n = B/(2z) = 0.5, Newmark 4·I3 = 0.336101 -> delta_sigma_v = 672.20 psf",
        "Layer 1 NC: s1 = (0.3 x 72 / 2.0) x log10((800 + 672.20)/800) = 10.8 x 0.264878 = 2.8607 in",
        "Layer 2: z_mid = 20 ft, z = 18 ft > influence_depth_ft = 12 ft -> 0 in",
      ],
    },
  },
];

/**
 * Hand-worked reference cases for `struct.geo_immediate_settlement` (#2318).
 * Covers flexible center rectangular footing, rigid footing with Fox depth
 * factor I_f and allowable limit, and explicit sourced I_s on a square footing.
 */
export const GEO_IMMEDIATE_SETTLEMENT_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: GEO_IMMEDIATE_SETTLEMENT_CALC_ID,
    version: GEO_IMMEDIATE_SETTLEMENT_CALC_VERSION,
    label: "6 ft x 12 ft flexible footing (center) on sand",
    inputs: {
      b_ft: 6,
      l_ft: 12,
      delta_q_psf: 3000,
      es_ksf: s(300),
      nu: s(0.3),
      footing_rigidity: "flexible_center",
      s_allow_in: 1.25,
    },
    expect: {
      is_factor: { value: 1.5317, unit: "ratio", tol: 0.0005 },
      immediate_settlement: { value: 1.0036, unit: "in", tol: 0.0005 },
      utilization: { value: 0.8029, unit: "ratio", tol: 0.0005 },
    },
    source: {
      kind: "hand",
      steps: [
        "L/B = 12/6 = 2.0; Timoshenko & Goodier flexible center I_s = 1.531744; I_f = 1.0",
        "S_e = (3000 x 72 x (1 - 0.3^2) / 300000) x 1.531744 = 0.6552 x 1.531744 = 1.0036 in",
        "utilization = 1.0036 / 1.25 = 0.8029",
      ],
    },
  },
  {
    calc: GEO_IMMEDIATE_SETTLEMENT_CALC_ID,
    version: GEO_IMMEDIATE_SETTLEMENT_CALC_VERSION,
    label: "6 ft x 12 ft rigid footing with embedment factor I_f = 0.85",
    inputs: {
      b_ft: 6,
      l_ft: 12,
      delta_q_psf: 3000,
      es_ksf: s(300),
      nu: s(0.3),
      footing_rigidity: "rigid",
      if_factor: s(0.85),
      s_allow_in: 1.0,
    },
    expect: {
      is_factor: { value: 1.2094, unit: "ratio", tol: 0.0005 },
      if_factor: { value: 0.85, unit: "ratio", tol: 0.0001 },
      immediate_settlement: { value: 0.6735, unit: "in", tol: 0.0005 },
      utilization: { value: 0.6735, unit: "ratio", tol: 0.0005 },
    },
    source: {
      kind: "hand",
      steps: [
        "L/B = 2.0; Giroud I_s,avg = 1.300403; rigid I_s = 0.93 x 1.300403 = 1.209375",
        "S_e = 0.6552 x 1.209375 x 0.85 = 0.6735 in; utilization = 0.6735 / 1.0 = 0.6735",
      ],
    },
  },
  {
    calc: GEO_IMMEDIATE_SETTLEMENT_CALC_ID,
    version: GEO_IMMEDIATE_SETTLEMENT_CALC_VERSION,
    label: "8 ft x 8 ft square footing with explicit sourced I_s = 0.88",
    inputs: {
      b_ft: 8,
      l_ft: 8,
      delta_q_psf: 2500,
      es_ksf: s(400),
      nu: s(0.35),
      is_factor: s(0.88),
    },
    expect: {
      is_factor: { value: 0.88, unit: "ratio", tol: 0.0001 },
      immediate_settlement: { value: 0.4633, unit: "in", tol: 0.0005 },
    },
    source: {
      kind: "hand",
      steps: [
        "Explicit I_s = 0.88, I_f = 1.0, 1 - nu^2 = 1 - 0.1225 = 0.8775",
        "S_e = (2500 x 96 x 0.8775 / 400000) x 0.88 = 0.5265 x 0.88 = 0.46332 in",
      ],
    },
  },
];
