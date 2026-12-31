import type { CalcReferenceCase } from "@permitzip/bim-calc";

/**
 * Hand-worked reference cases for NEC conductor ampacity, voltage drop, and
 * equipment grounding conductor calculations (see `CalcReferenceCase` in bim-calc).
 */

/** nec.conductor_ampacity: conditions-governed derating and 110.14(C) termination-cap edge case. */
export const CONDUCTOR_AMPACITY_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "nec.conductor_ampacity",
    version: "1.0.0",
    label: "1 AWG Cu THHN (90°C) in 40°C ambient with 6 CCCs, 75°C terminals",
    editions: { nec: "2023" },
    inputs: {
      size: "1",
      material: "copper",
      insulation_temp_c: 90,
      terminal_temp_c: 75,
      ambient_c: 40,
      current_carrying_conductors: 6,
    },
    expect: {
      base_a: { value: 145, unit: "A", tol: 0 },
      ambient_factor: { value: 0.91, unit: "ratio", tol: 0 },
      adjustment_factor: { value: 0.8, unit: "ratio", tol: 0 },
      corrected_a: { value: 105.56, unit: "A", tol: 0.01 },
      terminal_limit_a: { value: 130, unit: "A", tol: 0 },
      allowable_a: { value: 105.56, unit: "A", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "NEC 2023 Table 310.16, 1 AWG copper: 90°C column = 145 A, 75°C column = 130 A",
        "Table 310.15(B)(1)(1) at 40°C ambient, 90°C column: factor = 0.91",
        "Table 310.15(C)(1) for 4–6 current-carrying conductors: adjustment factor = 0.80",
        "Corrected ampacity: 145 × 0.91 × 0.80 = 105.56 A",
        "Allowable = min(105.56 A, 130 A termination limit) = 105.56 A (installation conditions govern)",
      ],
    },
  },
  {
    calc: "nec.conductor_ampacity",
    version: "1.0.0",
    label: "12 AWG Cu THHN (90°C) at 20°C ambient, 3 CCCs, 60°C terminals (termination cap)",
    edge: true,
    editions: { nec: "2023" },
    inputs: {
      size: "12",
      material: "copper",
      insulation_temp_c: 90,
      terminal_temp_c: 60,
      ambient_c: 20,
      current_carrying_conductors: 3,
    },
    expect: {
      base_a: { value: 30, unit: "A", tol: 0 },
      ambient_factor: { value: 1.08, unit: "ratio", tol: 0 },
      adjustment_factor: { value: 1, unit: "ratio", tol: 0 },
      corrected_a: { value: 32.4, unit: "A", tol: 0.01 },
      terminal_limit_a: { value: 20, unit: "A", tol: 0 },
      allowable_a: { value: 20, unit: "A", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "NEC 2023 Table 310.16, 12 AWG copper: 90°C column = 30 A, 60°C column = 20 A",
        "Cool 20°C ambient factor (90°C column) = 1.08; 3 current-carrying conductors = 1.00",
        "Corrected ampacity = 30 × 1.08 × 1.00 = 32.4 A",
        "NEC 110.14(C) caps allowable ampacity at the 60°C termination column: min(32.4 A, 20 A) = 20 A",
      ],
    },
  },
];

/** nec.voltage_drop: single-phase branch circuit in EMT and 3-phase parallel feeder at unity PF. */
export const VOLTAGE_DROP_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "nec.voltage_drop",
    version: "1.1.1",
    label: "10 AWG Cu in EMT, 1-ph 277 V, 16 A, 300 ft at PF 0.85",
    editions: { nec: "2023" },
    inputs: {
      size: "10",
      material: "copper",
      conduit: "emt",
      system: "1ph_2w",
      voltage_v: 277,
      load_a: 16,
      length_ft: 300,
      power_factor: 0.85,
    },
    expect: {
      r_ohm_per_kft: { value: 1.2, unit: "ohm_per_kft", tol: 0 },
      xl_ohm_per_kft: { value: 0.063, unit: "ohm_per_kft", tol: 0 },
      ze_ohm_per_kft: { value: 1.05319, unit: "ohm_per_kft", tol: 0.0001 },
      voltage_drop_v: { value: 10.11, unit: "V", tol: 0.02 },
      voltage_drop_pct: { value: 3.65, unit: "pct", tol: 0.02 },
    },
    source: {
      kind: "hand",
      steps: [
        "NEC Chapter 9 Table 9, 10 AWG copper in steel conduit (EMT): R = 1.2 Ω/kft, XL = 0.063 Ω/kft",
        "sin(arccos 0.85) = sqrt(1 − 0.85²) = sqrt(0.2775) = 0.526783",
        "Effective impedance Ze = R·PF + XL·sin(θ) = 1.2 × 0.85 + 0.063 × 0.526783 = 1.05319 Ω/kft",
        "Single-phase voltage drop Vd = 2 × 16 A × 1.05319 Ω/kft × (300 / 1,000) = 10.1106 V",
        "Percent drop = (10.1106 / 277) × 100 = 3.65 %",
      ],
    },
  },
  {
    calc: "nec.voltage_drop",
    version: "1.1.1",
    label: "500 kcmil Cu in PVC, 3-ph 480 V, 600 A, 400 ft, 2 parallel sets at unity PF",
    edge: true,
    editions: { nec: "2023" },
    inputs: {
      size: "500",
      material: "copper",
      conduit: "pvc40",
      system: "3ph_4w",
      voltage_v: 480,
      load_a: 600,
      length_ft: 400,
      power_factor: 1.0,
      parallel_sets: 2,
    },
    expect: {
      r_ohm_per_kft: { value: 0.027, unit: "ohm_per_kft", tol: 0 },
      xl_ohm_per_kft: { value: 0.039, unit: "ohm_per_kft", tol: 0 },
      ze_ohm_per_kft: { value: 0.027, unit: "ohm_per_kft", tol: 0.00001 },
      voltage_drop_v: { value: 5.61, unit: "V", tol: 0.02 },
      voltage_drop_pct: { value: 1.17, unit: "pct", tol: 0.02 },
    },
    source: {
      kind: "hand",
      steps: [
        "NEC Chapter 9 Table 9, 500 kcmil copper in PVC conduit: R = 0.027 Ω/kft, XL = 0.039 Ω/kft",
        "Unity power factor boundary (PF = 1.0): sin(arccos 1) = 0, so Ze = R = 0.027 Ω/kft",
        "Three-phase voltage drop across 2 parallel sets: Vd = √3 × 600 × 0.027 × (400 / 1,000) / 2 = 5.6118 V",
        "Percent drop = (5.6118 / 480) × 100 = 1.17 %",
      ],
    },
  },
];

/** nec.egc: proportional upsizing under 250.122(B) and 250.122(A) cap at phase conductor size. */
export const EGC_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "nec.egc",
    version: "1.0.0",
    label: "20 A OCPD with 12 AWG phase upsized to 8 AWG (NEC 250.122(B))",
    editions: { nec: "2023" },
    inputs: {
      ocpd_a: 20,
      material: "copper",
      minimum_phase_size: "12",
      phase_size: "8",
    },
    expect: {
      table_size: { value: "#12" },
      egc: { value: "#8" },
    },
    source: {
      kind: "hand",
      steps: [
        "NEC 2023 Table 250.122 for 20 A OCPD (copper): minimum EGC = #12 (6,530 cmil per Chapter 9 Table 8)",
        "Phase conductors upsized from #12 (6,530 cmil) to #8 (16,510 cmil): ratio = 16,510 / 6,530 = 2.5283",
        "Per 250.122(B), required EGC area = 6,530 × (16,510 / 6,530) = 16,510 cmil -> #8 copper",
      ],
    },
  },
  {
    calc: "nec.egc",
    version: "1.0.0",
    label: "60 A OCPD with 12 AWG phase conductors capped by NEC 250.122(A)",
    edge: true,
    editions: { nec: "2023" },
    inputs: {
      ocpd_a: 60,
      material: "copper",
      minimum_phase_size: "12",
      phase_size: "12",
    },
    expect: {
      table_size: { value: "#10" },
      egc: { value: "#12" },
    },
    source: {
      kind: "hand",
      steps: [
        "NEC 2023 Table 250.122 for 60 A OCPD (copper): table row gives #10 copper",
        "Installed circuit conductors are #12 copper (smaller than #10)",
        "Per NEC 250.122(A), the EGC is never required to be larger than the circuit conductors supplying the equipment -> #12",
      ],
    },
  },
];
