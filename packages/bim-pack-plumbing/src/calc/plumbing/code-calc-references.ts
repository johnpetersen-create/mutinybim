import type { CalcReferenceCase } from "@permitzip/bim-calc";

/**
 * Hand-worked reference cases for `plumbing.water_meter`,
 * `plumbing.grease_interceptor`, and `plumbing.pressure_report`.
 */

export const WATER_METER_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "plumbing.water_meter",
    version: "1.0.0",
    label: "50 gpm through 100 gpm / 20 psi rated meter (half flow -> quarter loss)",
    inputs: {
      demand_gpm: 50,
      meter: { size_in: 1.5, max_flow_gpm: 100, loss_at_max_psi: 20 },
    },
    expect: {
      meter_loss_psi: { value: 5, unit: "psi", tol: 0.01 },
      utilization_pct: { value: 50, unit: "pct", tol: 0.1 },
    },
    source: {
      kind: "hand",
      steps: [
        "Square-law meter pressure drop: ΔP = ΔP_max × (Q / Q_max)²",
        "ΔP = 20 × (50 / 100)² = 20 × 0.25 = 5.00 psi",
        "Meter utilization = (50 / 100) × 100 = 50.0 %",
      ],
    },
  },
  {
    calc: "plumbing.water_meter",
    version: "1.0.0",
    label: "0 gpm zero-flow boundary through rated meter",
    edge: true,
    inputs: {
      demand_gpm: 0,
      meter: { size_in: 1.5, max_flow_gpm: 100, loss_at_max_psi: 20 },
    },
    expect: {
      meter_loss_psi: { value: 0, unit: "psi", tol: 0 },
      utilization_pct: { value: 0, unit: "pct", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "Zero-flow boundary: ΔP = 20 × (0 / 100)² = 0 psi",
        "Meter utilization = 0 %",
      ],
    },
  },
];

export const GREASE_INTERCEPTOR_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "plumbing.grease_interceptor",
    version: "1.1.1",
    label: "3-compartment 18×18×12 in sink, 75% fill, 1 min drain-down",
    editions: { ipc: "2021" },
    inputs: {
      fixtures: [{ label: "Three-compartment sink", length_in: 18, width_in: 18, depth_in: 12, compartments: 3 }],
      fill_factor: 0.75,
      drain_down_min: 1,
      rated_gpm: 50,
      rated_lb: 100,
    },
    expect: {
      required_gpm: { value: 37.9, unit: "gpm", tol: 0.1 },
      required_lb: { value: 100, unit: "lb", tol: 0 },
      pass: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "PDI G101 fixture-volume method: each compartment = 18 × 18 × 12 = 3,888 in³ = 3,888 / 231 = 16.8312 gal",
        "3 compartments = 50.4935 gal; required flow = 50.4935 × 0.75 / 1 min = 37.87 gpm -> 37.9 gpm",
        "IPC 2021 Table 1003.3.5.1 next standard row >= 37.87 gpm is 50 gpm -> 100 lb grease retention",
        "Rated 50 gpm / 100 lb meets both requirements -> pass: true",
      ],
    },
  },
  {
    calc: "plumbing.grease_interceptor",
    version: "1.1.1",
    label: "160 gal load (>100 gpm note a: 2× retention, undersized 100 gpm unit fails)",
    edge: true,
    editions: { ipc: "2021" },
    inputs: {
      fixtures: [{ label: "Pot sink + kettle", volume_gal: 160, compartments: 1 }],
      fill_factor: 0.75,
      drain_down_min: 1,
      rated_gpm: 100,
    },
    expect: {
      required_gpm: { value: 120, unit: "gpm", tol: 0.1 },
      required_lb: { value: 240, unit: "lb", tol: 0 },
      pass: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "Required flow = 160 gal × 0.75 / 1 min = 120.0 gpm (exceeds 100 gpm table maximum)",
        "IPC 2021 Table 1003.3.5.1 note a (>100 gpm): retention = 2 × 120 = 240 lb",
        "Rated 100 gpm is below required 120 gpm -> pass: false",
      ],
    },
  },
];

export const PRESSURE_REPORT_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "plumbing.pressure_report",
    version: "1.0.1",
    label: "50 psi supply with meter, RPZ, tap, 10 ft rise, 25 psi fixture over 100 ft",
    editions: { ipc: "2021" },
    inputs: {
      supply: { kind: "design_minimum", psi: 50 },
      meter_loss_psi: 4.5,
      backflow_loss_psi: 9.8,
      backflow_device: "RPZ",
      tap_loss_psi: 0.28,
      highest_fixture_height_ft: 10,
      static_head_psi_per_ft: 0.433,
      critical_fixture_psi: 25,
      developed_length_ft: 100,
    },
    expect: {
      static_head_psi: { value: 4.33, unit: "psi", tol: 0.01 },
      available_psi: { value: 6.09, unit: "psi", tol: 0.01 },
      allowable_psi_per_100ft: { value: 6.09, unit: "psi_per_100ft", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Static head loss = 10 ft × 0.433 psi/ft = 4.33 psi",
        "Total deductions = 4.50 + 0.28 + 9.80 + 4.33 + 25.00 = 43.91 psi",
        "Available pressure for pipe friction = 50.00 − 43.91 = 6.09 psi",
        "Allowable friction over 100 ft developed length = (6.09 / 100) × 100 = 6.09 psi/100 ft",
      ],
    },
  },
  {
    calc: "plumbing.pressure_report",
    version: "1.0.1",
    label: "40 psi supply with 80 ft vertical rise (negative available pressure boundary)",
    edge: true,
    editions: { ipc: "2021" },
    inputs: {
      supply: { kind: "design_minimum", psi: 40 },
      meter_loss_psi: 5,
      highest_fixture_height_ft: 80,
      static_head_psi_per_ft: 0.433,
      critical_fixture_psi: 15,
    },
    expect: {
      static_head_psi: { value: 34.64, unit: "psi", tol: 0.01 },
      available_psi: { value: -14.64, unit: "psi", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Static head loss = 80 ft × 0.433 psi/ft = 34.64 psi",
        "Total deductions = 5.00 + 34.64 + 15.00 = 54.64 psi",
        "Available pressure = 40.00 − 54.64 = −14.64 psi (insufficient supply without booster)",
      ],
    },
  },
];
