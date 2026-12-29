import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";

/**
 * Reference cases for the civil calcs (see `CalcReferenceCase` in bim-calc):
 * each checks a calc against a value worked out some other way, and names
 * where that value came from.
 */

/** civil.manning_full_capacity: a 12 in pipe at 0.5 %, n 0.013, worked by hand in feet. */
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
];
