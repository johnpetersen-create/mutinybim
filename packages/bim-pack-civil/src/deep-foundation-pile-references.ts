// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import {
  DEEP_FOUNDATION_PILE_CALC_ID,
  DEEP_FOUNDATION_PILE_VERSION,
} from "./deep-foundation-pile-id";

/**
 * Four hand-worked synthetic reference cases for `civil.deep_foundation_pile`
 * (FHWA GEC-10 / GEC-12 & AASHTO LRFD §10.7–10.8), pinned to `v1.0.0`:
 *
 * 1. 36-in x 45-ft Drilled Shaft through stiff clay into dense sand bearing
 *    stratum (LRFD compression + uplift PASS).
 * 2. 14-in Square Precast Driven Pile (50 ft) in layered clay/sand with a
 *    3x3 pile group at 3D spacing (Converse-Labarre vs block failure PASS).
 * 3. Undersized 24-in x 25-ft Drilled Shaft in soft clay with downdrag layer
 *    (Pu + factored downdrag exceeds factored capacity -> FAIL; edge case).
 * 4. 48-in Drilled Shaft socketed 8 ft into weathered limestone rock
 *    (qu = 1200 psi, ASD method, rock-socket side & tip bearing PASS; edge case).
 */

export const DEEP_FOUNDATION_PILE_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: DEEP_FOUNDATION_PILE_CALC_ID,
    version: DEEP_FOUNDATION_PILE_VERSION,
    label: "36-in x 45-ft drilled shaft through stiff clay into dense sand (LRFD compression + uplift PASS)",
    inputs: {
      foundation_name: "DS-1 Stiff Clay Over Dense Sand",
      basis: "Hand-worked FHWA GEC-10 §13.3 / AASHTO LRFD Table 10.5.5.2.4-1 reference",
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 36,
      embedment_ft: 45,
      groundwater_depth_ft: 15,
      design_method: "LRFD",
      factored_compression_kips: 360,
      factored_uplift_kips: 120,
      layers: [
        { name: "Stiff Clay", thickness_ft: 25, soil_type: "clay", gamma_pcf: 120, su_psf: 2000 },
        { name: "Dense Sand", thickness_ft: 30, soil_type: "sand", gamma_pcf: 125, phi_deg: 36, n60: 35 },
      ],
    },
    expect: {
      status: { value: "pass" },
      governing_mode: { value: "compression" },
      sigma_v_eff_tip_ksf: { value: 3.628, unit: "ksf", tol: 0.002 },
      nominal_side_resistance_kips: { value: 604.202, unit: "kip", tol: 0.1 },
      nominal_tip_resistance_kips: { value: 296.881, unit: "kip", tol: 0.05 },
      nominal_compression_kips: { value: 901.083, unit: "kip", tol: 0.15 },
      unit_tip_resistance_ksf: { value: 42.0, unit: "ksf", tol: 0.01 },
      buoyant_self_weight_kips: { value: 34.48, unit: "kip", tol: 0.02 },
      design_compression_kips: { value: 460.017, unit: "kip", tol: 0.1 },
      design_uplift_kips: { value: 282.189, unit: "kip", tol: 0.1 },
      compression_utilization: { value: 0.7826, unit: "1", tol: 0.001 },
      uplift_utilization: { value: 0.4252, unit: "1", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Section: B = 36 in = 3.0 ft, P = pi*3 = 9.4248 ft, Ap = pi*3^2/4 = 7.0686 ft^2; GWT at 15 ft",
        "Effective stress: 0-15 ft dry clay (+1.800 ksf), 15-25 ft sub clay (gamma'=57.6 pcf, +0.576 ksf -> 2.376 ksf), 25-45 ft sub sand (gamma'=62.6 pcf, +1.252 ksf -> sigma'_v(45) = 3.628 ksf; sand mid = 3.002 ksf)",
        "Clay side (5-25 ft active after 5 ft top exclusion, Su=2.0 ksf, Su/pa=0.945 <= 1.5 -> alpha=0.55): fs = 1.10 ksf, Rs_clay = 1.10 * 9.4248 * 20 = 207.345 kips",
        "Sand side (25-45 ft, z_mid=35 ft): beta = 1.5 - 0.135*sqrt(35) = 0.70133, fs = 0.70133 * 3.002 = 2.1054 ksf, Rs_sand = 2.1054 * 9.4248 * 20 = 396.857 kips; total Rs = 604.202 kips",
        "Sand tip (N60=35): qp = min(1.2*35, 60) = 42.0 ksf, Rp = 42.0 * 7.0686 = 296.881 kips; Rn = 901.083 kips",
        "LRFD compression: 0.45*207.345 + 0.55*396.857 + 0.50*296.881 = 460.017 kips (u = 360/460.017 = 0.7826 PASS)",
        "LRFD uplift: W_buoy = 7.0686*(15*0.15 + 30*0.0876) = 34.480 kips; phi*Rn_up = 0.35*207.345 + 0.45*396.857 + 0.90*34.480 = 282.189 kips (u = 120/282.189 = 0.4252 PASS)",
      ],
    },
  },
  {
    calc: DEEP_FOUNDATION_PILE_CALC_ID,
    version: DEEP_FOUNDATION_PILE_VERSION,
    label: "14-in square precast driven pile (50 ft) in clay/sand with 3x3 group at 3D spacing (PASS)",
    inputs: {
      foundation_name: "PG-1 3x3 Precast Concrete Driven Pile Group",
      basis: "Hand-worked FHWA GEC-12 / AASHTO LRFD §10.7.3.9 3x3 group reference",
      foundation_type: "driven_concrete_square",
      diameter_or_width_in: 14,
      embedment_ft: 50,
      groundwater_depth_ft: 10,
      design_method: "LRFD",
      factored_compression_kips: 600,
      group: { rows: 3, cols: 3, spacing_diameters: 3 },
      layers: [
        { name: "Medium Clay", thickness_ft: 20, soil_type: "clay", gamma_pcf: 115, su_psf: 1200 },
        { name: "Medium-Dense Sand", thickness_ft: 40, soil_type: "sand", gamma_pcf: 122, phi_deg: 34, n60: 25 },
      ],
    },
    expect: {
      status: { value: "pass" },
      governing_mode: { value: "compression" },
      sigma_v_eff_tip_ksf: { value: 3.464, unit: "ksf", tol: 0.002 },
      unit_tip_resistance_ksf: { value: 100.0, unit: "ksf", tol: 0.05 },
      nominal_tip_resistance_kips: { value: 136.111, unit: "kip", tol: 0.05 },
      nominal_side_resistance_kips: { value: 171.876, unit: "kip", tol: 0.2 },
      single_design_compression_kips: { value: 133.226, unit: "kip", tol: 0.2 },
      group_efficiency_cl: { value: 0.7269, unit: "1", tol: 0.0005 },
      group_efficiency_design_compression_kips: { value: 871.568, unit: "kip", tol: 1.0 },
      design_compression_kips: { value: 871.568, unit: "kip", tol: 1.0 },
      compression_utilization: { value: 0.6884, unit: "1", tol: 0.002 },
    },
    source: {
      kind: "hand",
      steps: [
        "Section: 14-in square precast pile, B = 1.1667 ft, P = 4.6667 ft, Ap = 1.3611 ft^2; GWT at 10 ft",
        "Effective stress: 0-10 ft dry clay (+1.150 ksf, mid 0.575), 10-20 ft sub clay (gamma'=52.6 pcf, +0.526 -> 1.676 ksf, mid 1.413), 20-50 ft sub sand (gamma'=59.6 pcf, +1.788 -> sigma'_v(50)=3.464 ksf, mid 2.570)",
        "Clay API/Tomlinson alpha: 0-10 ft psi=1.2/0.575=2.087 -> alpha=0.5*2.087^-0.25=0.4161, Rs1=0.4993*4.6667*10=23.30 kips; 10-20 ft psi=1.2/1.413=0.8493 -> alpha=0.5*0.8493^-0.5=0.5426, Rs2=0.6511*4.6667*10=30.38 kips (clay Rs=53.68 kips)",
        "Sand beta (precast concrete, phi=34 deg): K0=1-sin(34)=0.4408, K=1.35*K0=0.5951, delta=0.85*34=28.9 deg, beta=0.5951*tan(28.9)=0.3285; fs=0.3285*2.570=0.8443 ksf, Rs_sand=0.8443*4.6667*30=118.19 kips; total Rs = 53.68 + 118.19 = 171.88 kips",
        "Sand tip (phi=34 deg): Nq = exp(pi*tan(34))*tan^2(62) = 29.44, Nq*3.464 = 101.98 -> capped at qp = 100.0 ksf, Rp = 100.0*1.3611 = 136.111 kips",
        "Single LRFD compression: 0.35*53.683 + 0.45*118.193 + 0.45*136.111 = 133.226 kips; 3x3 at 3D: theta = atan(1/3) = 18.435 deg, eta_CL = 1 - (18.435/90)*(12/9) = 0.7269",
        "Group capacity = min(0.7269 * 9 * 133.226 = 871.57 kips, Terzaghi-Peck block > 3,500 kips) = 871.57 kips; u = 600/871.57 = 0.6884 PASS",
      ],
    },
  },
  {
    calc: DEEP_FOUNDATION_PILE_CALC_ID,
    version: DEEP_FOUNDATION_PILE_VERSION,
    label: "Undersized 24-in x 25-ft drilled shaft in soft clay with downdrag layer (FAIL)",
    edge: true,
    inputs: {
      foundation_name: "DS-2 Soft Clay With Downdrag (Undersized)",
      basis: "Hand-worked FHWA GEC-10 / AASHTO Table 3.4.1-2 negative skin friction check",
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 24,
      embedment_ft: 25,
      groundwater_depth_ft: 5,
      design_method: "LRFD",
      factored_compression_kips: 60,
      layers: [
        { name: "Settling Soft Clay Fill", thickness_ft: 10, soil_type: "clay", gamma_pcf: 105, su_psf: 500, downdrag: true },
        { name: "Soft-to-Medium Clay", thickness_ft: 25, soil_type: "clay", gamma_pcf: 112, su_psf: 800 },
      ],
    },
    expect: {
      status: { value: "fail" },
      governing_mode: { value: "compression" },
      nominal_side_resistance_kips: { value: 35.94, unit: "kip", tol: 0.05 },
      nominal_tip_resistance_kips: { value: 22.619, unit: "kip", tol: 0.05 },
      unfactored_downdrag_kips: { value: 17.279, unit: "kip", tol: 0.05 },
      factored_downdrag_kips: { value: 21.598, unit: "kip", tol: 0.05 },
      effective_compression_demand_kips: { value: 81.598, unit: "kip", tol: 0.05 },
      design_compression_kips: { value: 25.221, unit: "kip", tol: 0.05 },
      compression_utilization: { value: 3.2354, unit: "1", tol: 0.005 },
    },
    source: {
      kind: "hand",
      steps: [
        "Section: B = 24 in = 2.0 ft, P = 2*pi = 6.2832 ft, Ap = pi = 3.1416 ft^2, L/B = 12.5 >= 3",
        "Downdrag layer (0-10 ft, Su = 0.50 ksf, alpha = 0.55): fs = 0.275 ksf, Dn = 0.275 * 6.2832 * 10 = 17.279 kips; AASHTO gamma_DD = 1.25 -> factored downdrag = 21.598 kips",
        "Positive clay layer (10-25 ft, bearing in clay): bottom 1B = 2 ft (23-25 ft) excluded per FHWA GEC-10 §13.3.1 -> active length 13 ft; Su = 0.80 ksf, alpha = 0.55 -> fs = 0.44 ksf, Rs = 0.44 * 6.2832 * 13 = 35.940 kips",
        "Tip bearing in clay (Nc = 9.0): qp = 9.0 * 0.80 = 7.20 ksf, Rp = 7.20 * pi = 22.619 kips",
        "Factored capacity = 0.45*35.940 + 0.40*22.619 = 25.221 kips vs effective demand 60 + 21.598 = 81.598 kips -> u = 3.2354 FAIL",
      ],
    },
  },
  {
    calc: DEEP_FOUNDATION_PILE_CALC_ID,
    version: DEEP_FOUNDATION_PILE_VERSION,
    label: "48-in drilled shaft socketed 8 ft into weathered limestone rock (qu = 1200 psi, ASD PASS)",
    edge: true,
    inputs: {
      foundation_name: "DS-3 Limestone Rock-Socketed Shaft (ASD)",
      basis: "Hand-worked FHWA GEC-10 §13.3.5 Horvath & Kenney rock socket ASD check",
      foundation_type: "drilled_shaft",
      diameter_or_width_in: 48,
      embedment_ft: 28,
      groundwater_depth_ft: 12,
      design_method: "ASD",
      factored_compression_kips: 2000,
      layers: [
        { name: "Medium Clay Overburden", thickness_ft: 20, soil_type: "clay", gamma_pcf: 118, su_psf: 1400 },
        { name: "Weathered Limestone", thickness_ft: 15, soil_type: "rock_socket", gamma_pcf: 145, qu_psi: 1200 },
      ],
    },
    expect: {
      status: { value: "pass" },
      governing_mode: { value: "compression" },
      nominal_side_resistance_kips: { value: 1394.73, unit: "kip", tol: 0.2 },
      unit_tip_resistance_ksf: { value: 432.0, unit: "ksf", tol: 0.05 },
      nominal_tip_resistance_kips: { value: 5428.672, unit: "kip", tol: 0.2 },
      nominal_compression_kips: { value: 6823.402, unit: "kip", tol: 0.3 },
      design_compression_kips: { value: 2729.361, unit: "kip", tol: 0.2 },
      compression_utilization: { value: 0.7328, unit: "1", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Section: B = 48 in = 4.0 ft, P = 4*pi = 12.5664 ft, Ap = 4*pi = 12.5664 ft^2, L = 28 ft (20 ft clay + 8 ft rock socket)",
        "Clay overburden (5-20 ft active after 5 ft top exclusion, Su = 1.40 ksf, alpha = 0.55): fs = 0.77 ksf, Rs_clay = 0.77 * 12.5664 * 15 = 145.142 kips",
        "Rock socket side (20-28 ft, qu = 1200 psi = 172.8 ksf): fs = 0.65 * 2.116224 * sqrt(172.8 / 2.116224) = 12.4299 ksf <= 20 ksf; Rs_rock = 12.4299 * 12.5664 * 8 = 1249.589 kips; total Rs = 1394.730 kips",
        "Rock tip bearing: qp = min(2.5 * 172.8, 450) = 432.0 ksf; Rp = 432.0 * 12.5664 = 5428.672 kips; total Rn = 6823.402 kips",
        "ASD (FS_comp = 2.5): Ra = 6823.402 / 2.5 = 2729.361 kips; u = 2000 / 2729.361 = 0.7328 PASS",
      ],
    },
  },
];
