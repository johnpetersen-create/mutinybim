import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";

/**
 * Reference cases for the civil calcs (see `CalcReferenceCase` in bim-calc):
 * each checks a calc against a value worked out some other way, and names
 * where that value came from.
 */

/** civil.manning_full_capacity: standard 12 in pipe plus an edge-of-range flat-slope 48 in surcharged pipe. */
export const MANNING_CAPACITY_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "civil.manning_full_capacity",
    version: "1.0.0",
    label: "12 in pipe at 0.5 %, n 0.013",
    inputs: { diameter_in: 12, slope_pct: 0.5, manning_n: 0.013 },
    expect: {
      full_capacity: { value: 2.519, unit: "cfs", tol: 0.002 },
      full_velocity: { value: 3.208, unit: "ft/s", tol: 0.002 },
    },
    source: {
      kind: "hand",
      steps: [
        "Manning, US customary, pipe flowing full: Q = (1.486 / n) × A × R^(2/3) × S^(1/2), V = Q / A",
        "D = 12 in = 1 ft, so A = π × 1² / 4 = 0.78540 ft² and R = D / 4 = 0.25 ft",
        "R^(2/3) = 0.25^(2/3) = 0.39685; S = 0.5 % = 0.005, so S^(1/2) = 0.070711",
        "1.486 / 0.013 = 114.308",
        "Q = 114.308 × 0.78540 × 0.39685 × 0.070711 = 2.519 cfs",
        "V = 2.519 / 0.78540 = 3.208 ft/s",
      ],
    },
  },
  {
    calc: "civil.manning_full_capacity",
    version: "1.0.0",
    label: "48 in pipe at 0.1 % flat slope (below 0.5 % minimum), n 0.013, surcharged flow",
    edge: true,
    inputs: { diameter_in: 48, slope_pct: 0.1, manning_n: 0.013, flow_cfs: 50 },
    expect: {
      full_capacity: { value: 45.422, unit: "cfs", tol: 0.02 },
      full_velocity: { value: 3.615, unit: "ft/s", tol: 0.005 },
      manning_n: { value: 0.013, unit: null, tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "Manning, US customary, exact Ku = (1 / 0.3048)^(1/3) = 1.485919",
        "D = 48 in = 4.0 ft, so A = π × 4² / 4 = 4π = 12.56637 ft² and R = D / 4 = 1.0 ft (R^(2/3) = 1.0)",
        "S = 0.1 % = 0.001, so S^(1/2) = 0.0316228",
        "V = (1.485919 / 0.013) × 1.0 × 0.0316228 = 114.3014 × 0.0316228 = 3.6145 ft/s",
        "Q = V × A = 3.6145 × 12.56637 = 45.422 cfs (50 cfs design flow exceeds full capacity)",
      ],
    },
  },
];

/** civil.rational_runoff: standard 2.5 acre catchment and zero-runoff C = 0 boundary in ft². */
export const RATIONAL_RUNOFF_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "civil.rational_runoff",
    version: "1.0.0",
    label: "2.5 acre catchment, C = 0.85, i = 4.0 in/h",
    inputs: { area_acres: 2.5, runoff_coefficient: 0.85, intensity_in_per_h: 4.0 },
    expect: {
      peak_runoff: { value: 8.571, unit: "cfs", tol: 0.002 },
      runoff_coefficient: { value: 0.85, unit: "1", tol: 0 },
      area: { value: 2.5, unit: "acre", tol: 0.0001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Rational method with exact unit conversion: 1 acre = 43,560 ft² and 1 in/h = 1 / (12 × 3,600) ft/s = 1 / 43,200 ft/s",
        "Therefore 1 ac·in/h = 43,560 / 43,200 = 121 / 120 = 1.008333 cfs",
        "C × i × A = 0.85 × 4.0 × 2.5 = 8.500 ac·in/h",
        "Q = 8.500 × (121 / 120) = 8.5708 cfs",
      ],
    },
  },
  {
    calc: "civil.rational_runoff",
    version: "1.0.0",
    label: "43,560 ft² (1.0 acre) with C = 0.0 (zero-runoff boundary)",
    edge: true,
    inputs: { area_ft2: 43560, runoff_coefficient: 0, intensity_in_per_h: 5.0 },
    expect: {
      peak_runoff: { value: 0, unit: "cfs", tol: 0 },
      runoff_coefficient: { value: 0, unit: "1", tol: 0 },
      area: { value: 1, unit: "acre", tol: 0.0001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Area conversion: 43,560 ft² / 43,560 ft²/acre = 1.0000 acre",
        "Zero runoff coefficient boundary: Q = 0 × 5.0 × 1.0 × (121 / 120) = 0 cfs",
      ],
    },
  },
];

/** civil.fire_flow: ISO / IFC Appendix B standard sprinklered building and 75% max-reduction floor clamp. */
export const FIRE_FLOW_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "civil.fire_flow",
    version: "1.0.0",
    label: "40,000 ft² Type IIB building with 50% sprinkler reduction",
    inputs: { area_ft2: 40000, construction_type: "IIB", sprinkler_reduction_pct: 50 },
    expect: {
      base_fire_flow_gpm: { value: 3000, unit: "gpm", tol: 0 },
      required_fire_flow_gpm: { value: 1500, unit: "gpm", tol: 0 },
      required_duration_h: { value: 2, unit: "h", tol: 0 },
      storage_volume_gal: { value: 180000, unit: "gal", tol: 0 },
      construction_factor: { value: 0.8, unit: "1", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "ISO / IFC Appendix B: F = 18 × C × sqrt(A), with Type IIB construction factor C = 0.8",
        "sqrt(40,000) = 200; raw F = 18 × 0.8 × 200 = 2,880 gpm",
        "Rounded to nearest 250 gpm: 2,880 / 250 = 11.52 -> 12 × 250 = 3,000 gpm base",
        "50% sprinkler reduction: 3,000 × (1 − 0.50) = 1,500 gpm (above 1,000 gpm sprinklered floor)",
        "Duration for ≤ 2,500 gpm is 2 hr; storage = 1,500 gpm × 2 hr × 60 min/hr = 180,000 gal",
      ],
    },
  },
  {
    calc: "civil.fire_flow",
    version: "1.0.0",
    label: "10,000 ft² Type IA building at max 75% sprinkler reduction (1,000 gpm floor)",
    edge: true,
    inputs: { area_ft2: 10000, construction_type: "IA", sprinkler_reduction_pct: 75 },
    expect: {
      base_fire_flow_gpm: { value: 1000, unit: "gpm", tol: 0 },
      required_fire_flow_gpm: { value: 1000, unit: "gpm", tol: 0 },
      required_duration_h: { value: 2, unit: "h", tol: 0 },
      storage_volume_gal: { value: 120000, unit: "gal", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "Type IA construction factor C = 0.6; sqrt(10,000) = 100",
        "Raw F = 18 × 0.6 × 100 = 1,080 gpm; nearest 250 gpm gives 1,000 gpm base",
        "At max 75% sprinkler reduction: 1,000 × 0.25 = 250 gpm, clamped up to the 1,000 gpm sprinklered floor",
        "Duration = 2 hr; storage = 1,000 gpm × 2 hr × 60 min/hr = 120,000 gal",
      ],
    },
  },
];

/** civil.time_of_concentration: Kirpich standard path and steep short path clamped by minimum inlet time floor. */
export const TIME_OF_CONCENTRATION_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "civil.time_of_concentration",
    version: "1.0.0",
    label: "Kirpich 1,000 ft path at 1 % slope",
    inputs: { method: "kirpich", length_ft: 1000, slope_ft_per_ft: 0.01 },
    expect: {
      computed_tc_min: { value: 9.378, unit: "min", tol: 0.005 },
      tc_min: { value: 9.378, unit: "min", tol: 0.005 },
    },
    source: {
      kind: "hand",
      steps: [
        "Kirpich (1940): Tc = 0.0078 × L^0.77 × S^(-0.385) with L in ft, S in ft/ft, Tc in min",
        "L^0.77 = 1,000^0.77 = 10^2.31 = 204.1738",
        "S^(-0.385) = 0.01^(-0.385) = 10^0.77 = 5.88844",
        "Tc = 0.0078 × 204.1738 × 5.88844 = 0.0078 × 1,202.2644 = 9.3777 min (above 5 min floor)",
      ],
    },
  },
  {
    calc: "civil.time_of_concentration",
    version: "1.0.0",
    label: "Kirpich steep 100 ft path at 4 % slope clamped to 5 min inlet floor",
    edge: true,
    inputs: { method: "kirpich", length_ft: 100, slope_ft_per_ft: 0.04, min_inlet_time_min: 5 },
    expect: {
      computed_tc_min: { value: 0.934, unit: "min", tol: 0.005 },
      tc_min: { value: 5, unit: "min", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "Kirpich (1940): Tc = 0.0078 × 100^0.77 × 0.04^(-0.385)",
        "100^0.77 = 10^1.54 = 34.6737; 0.04^(-0.385) = 25^0.385 = 3.45354",
        "Computed Tc = 0.0078 × 34.6737 × 3.45354 = 0.9340 min",
        "Computed 0.934 min is below the 5.0 min minimum inlet time floor, so governing Tc = 5.0 min",
      ],
    },
  },
];

/** civil.aashto_pavement_design: AASHTO 1993 flexible (HMA) and rigid (JPCP) hand-worked reference cases. */
export const AASHTO_PAVEMENT_DESIGN_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "civil.aashto_pavement_design",
    version: "1.0.0",
    label: "Flexible arterial highway: W18 = 5,000,000, R = 95%, S0 = 0.45, MR = 5,000 psi, 3-layer section",
    inputs: {
      mark: "PV-FLEX-1",
      pavement_type: "flexible",
      design_esal_w18: 5_000_000,
      reliability_pct: 95,
      overall_std_dev_s0: 0.45,
      initial_serviceability_p0: 4.2,
      terminal_serviceability_pt: 2.5,
      subgrade_mr_psi: 5_000,
      base_mr_psi: 30_000,
      layers: [
        { name: "HMA Surface", role: "surface", thickness_in: 6.5, layer_coeff_a: 0.44 },
        { name: "Crushed Base", role: "base", thickness_in: 10.0, layer_coeff_a: 0.14, drainage_coeff_m: 1.0 },
        { name: "Granular Subbase", role: "subbase", thickness_in: 14.0, layer_coeff_a: 0.11, drainage_coeff_m: 1.0 },
      ],
    },
    expect: {
      w18_design: { value: 5_000_000, unit: "1", tol: 0 },
      zr: { value: -1.6449, unit: "1", tol: 0.001 },
      delta_psi: { value: 1.7, unit: "1", tol: 0.001 },
      sn_req: { value: 5.413, unit: "1", tol: 0.005 },
      sn_prov: { value: 5.8, unit: "1", tol: 0.001 },
      sn_margin: { value: 0.387, unit: "1", tol: 0.005 },
    },
    source: {
      kind: "hand",
      steps: [
        "AASHTO 1993 Part II §3.1: log10(W18) = ZR*S0 + 9.36*log10(SN+1) - 0.20 + log10(1.7/2.7)/(0.40 + 1094/(SN+1)^5.19) + 2.32*log10(5000) - 8.07",
        "log10(5,000,000) = 6.698970; R = 95% -> ZR = -1.644854; ZR*S0 = -0.740184; 2.32*log10(5000) = 8.581610",
        "At SN = 5.413: 9.36*log10(6.413) = 7.5541, psi term = -0.200915 / 0.47093 = -0.42663 -> RHS = 6.6990 = log10(W18)",
        "Layered SN_prov = 0.44*6.5*1.0 + 0.14*10.0*1.0 + 0.11*14.0*1.0 = 2.86 + 1.40 + 1.54 = 5.800 >= 5.413",
      ],
    },
  },
  {
    calc: "civil.aashto_pavement_design",
    version: "1.0.0",
    label: "Flexible collector via compound traffic growth (3%/yr over 20 yr, R = 90%, MR = 6,000 psi)",
    inputs: {
      pavement_type: "flexible",
      initial_aadt: 4_000,
      truck_pct: 8,
      truck_factor: 1.1,
      directional_distribution: 0.5,
      lane_distribution: 1.0,
      annual_growth_rate_pct: 3.0,
      design_life_years: 20,
      reliability_pct: 90,
      subgrade_mr_psi: 6_000,
      layers: [
        { name: "HMA Surface", role: "surface", thickness_in: 5.0, layer_coeff_a: 0.44 },
        { name: "Aggregate Base", role: "base", thickness_in: 14.0, layer_coeff_a: 0.14, drainage_coeff_m: 1.0 },
      ],
    },
    expect: {
      w18_design: { value: 1_726_153, unit: "1", tol: 2 },
      zr: { value: -1.2816, unit: "1", tol: 0.001 },
      sn_prov: { value: 4.16, unit: "1", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Compound growth factor Gf = ((1 + 0.03)^20 - 1) / 0.03 = 26.8703745",
        "First-year ESAL = 365 * 4,000 * 0.08 * 1.1 * 0.5 * 1.0 = 64,240",
        "Cumulative W18 = 64,240 * 26.8703745 = 1,726,152.9 ESALs",
        "SN_prov = 0.44*5.0 + 0.14*14.0 = 2.20 + 1.96 = 4.16",
      ],
    },
  },
  {
    calc: "civil.aashto_pavement_design",
    version: "1.0.0",
    label: "Rigid JPCP highway: W18 = 5,100,000, R = 95%, S0 = 0.35, S'c = 650 psi, Ec = 4.2e6 psi, k = 72 pci, J = 3.2",
    inputs: {
      mark: "PV-RIGID-1",
      pavement_type: "rigid",
      design_esal_w18: 5_100_000,
      reliability_pct: 95,
      overall_std_dev_s0: 0.35,
      initial_serviceability_p0: 4.5,
      terminal_serviceability_pt: 2.5,
      pcc_modulus_rupture_sc_psi: 650,
      pcc_elastic_modulus_ec_psi: 4_200_000,
      subgrade_k_pci: 72,
      load_transfer_j: 3.2,
      drainage_coeff_cd: 1.0,
      slab_thickness_in: 10.0,
    },
    expect: {
      w18_design: { value: 5_100_000, unit: "1", tol: 0 },
      zr: { value: -1.6449, unit: "1", tol: 0.001 },
      delta_psi: { value: 2.0, unit: "1", tol: 0.001 },
      d_req_in: { value: 9.763, unit: "in", tol: 0.005 },
      d_prov_in: { value: 10.0, unit: "in", tol: 0 },
      joint_max_ft: { value: 15.0, unit: "ft", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "AASHTO 1993 Part II §3.2 rigid equation with log10(5,100,000) = 6.707570, ZR*S0 = -0.57570",
        "(Ec/k)^0.25 = (4.2e6/72)^0.25 = 15.5410 -> 18.42/15.5410 = 1.18525",
        "At D = 10.0 in: 7.35*log10(11) = 7.65424, psi term = -0.17177, slab/subgrade term = 3.42*log10(0.95331) = -0.07102 -> RHS = 6.77575 > 6.70757",
        "Exact root D_req = 9.7633 in <= 10.0 in proposed; JPCP max joint spacing = min(24*10/12, 15) = 15.0 ft",
      ],
    },
  },
  {
    calc: "civil.aashto_pavement_design",
    version: "1.0.0",
    label: "Edge case: zero-growth (g = 0%) light-duty rigid JPCP with 24*D joint spacing < 15 ft cap",
    edge: true,
    inputs: {
      pavement_type: "rigid",
      initial_aadt: 800,
      truck_pct: 5,
      truck_factor: 0.8,
      directional_distribution: 0.5,
      lane_distribution: 1.0,
      annual_growth_rate_pct: 0,
      design_life_years: 25,
      reliability_pct: 85,
      pcc_modulus_rupture_sc_psi: 650,
      pcc_elastic_modulus_ec_psi: 4_000_000,
      subgrade_k_pci: 150,
      load_transfer_j: 3.8,
      drainage_coeff_cd: 1.0,
      slab_thickness_in: 6.5,
    },
    expect: {
      w18_design: { value: 146_000, unit: "1", tol: 1 },
      zr: { value: -1.0364, unit: "1", tol: 0.001 },
      d_prov_in: { value: 6.5, unit: "in", tol: 0 },
      joint_max_ft: { value: 13.0, unit: "ft", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Zero-growth boundary g = 0%: Gf = n = 25",
        "First-year ESAL = 365 * 800 * 0.05 * 0.8 * 0.5 * 1.0 = 5,840; W18 = 5,840 * 25 = 146,000",
        "JPCP max joint spacing = min(24 * 6.5 / 12, 15.0) = 13.0 ft; D < 8 in and W18 < 1e6 -> dowels optional",
      ],
    },
  },
];
