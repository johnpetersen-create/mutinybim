import type { CalcReferenceCase } from "@permitzip/bim-calc";

/** plumbing.water_friction: 10 gpm small-bore copper and high-flow 100 gpm low-C steel edge case. */
export const WATER_FRICTION_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "plumbing.water_friction",
    version: "1.0.0",
    label: "10 gpm in a 0.785 in bore, C 140",
    inputs: { gpm: 10, inside_diameter_in: 0.785, hazen_c: 140 },
    expect: {
      friction_psi_per_100ft: { value: 11.08, unit: "psi_per_100ft", tol: 0.01 },
      velocity_fps: { value: 6.629, unit: "fps", tol: 0.002 },
    },
    source: {
      kind: "hand",
      steps: [
        "Hazen–Williams in psi per foot: p = 4.52 × Q^1.852 / (C^1.852 × d^4.8704), with Q in gpm and d the inside diameter in inches",
        "Q^1.852 = 10^1.852 = 71.121; C^1.852 = 140^1.852 = 9,432.6; d^4.8704 = 0.785^4.8704 = 0.30759",
        "p = 4.52 × 71.121 / (9,432.6 × 0.30759) = 321.47 / 2,901.4 = 0.11080 psi/ft, so 11.08 psi per 100 ft",
        "Area = π × (0.785 / 12)² / 4 = π × 0.065417² / 4 = 0.0033610 ft²; flow = 10 / 448.831 = 0.022280 ft³/s",
        "V = 0.022280 / 0.0033610 = 6.629 ft/s",
      ],
    },
  },
  {
    calc: "plumbing.water_friction",
    version: "1.0.0",
    label: "100 gpm in 2.067 in bore (2 in Sch 40), C 100 (high velocity / rough steel)",
    edge: true,
    inputs: { gpm: 100, inside_diameter_in: 2.067, hazen_c: 100 },
    expect: {
      friction_psi_per_100ft: { value: 13.162, unit: "psi_per_100ft", tol: 0.01 },
      velocity_fps: { value: 9.561, unit: "fps", tol: 0.005 },
    },
    source: {
      kind: "hand",
      steps: [
        "Hazen–Williams: p = 4.52 × (Q / C)^1.852 / d^4.8704 psi/ft; with Q = C = 100, (Q / C)^1.852 = 1.0",
        "d^4.8704 = 2.067^4.8704 = 34.3426",
        "p = 4.52 / 34.3426 = 0.131615 psi/ft -> 13.162 psi per 100 ft",
        "Area = π × (2.067 / 12)² / 4 = 0.023302 ft²; flow = 100 / 448.831 = 0.222801 cfs",
        "V = 0.222801 / 0.023302 = 9.561 ft/s",
      ],
    },
  },
];
