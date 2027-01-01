// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";

/**
 * Hand-worked statics reference cases for `struct.rafter_ties`:
 * symmetric tie at the wall plate (passing) and raised tie at half ridge height
 * (double thrust, higher rafter bending moment, failing heel connection).
 */
export const RAFTER_TIES_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "struct.rafter_ties",
    // Pin this independently so a new calc version requires a new check.
    version: "1.2.0",
    label: "12 ft symmetric runs, 72 in ridge, tie at plate, 32 psf at 16 in o.c.",
    inputs: {
      pair: "R5",
      runs_ft: [12, 12],
      ridge_above_plate_in: 72,
      tie_above_plate_in: 0,
      rafter_spacing_in: 16,
      every: 1,
      down_psf: [32, 32],
      load_source: "Synthetic gravity load for hand-worked statics check",
      tie_capacity_lb: 2000,
      tie_capacity_source: "Synthetic tie capacity",
      heel_connection_capacity_lb: 600,
      heel_connection_source: "Synthetic heel capacity",
    },
    expect: {
      status: { value: "passes" },
      passes: { value: true },
      tie_force_lb: { value: 512, unit: "lbf", tol: 0.2 },
      rafter_moment_lbft: { value: 768, unit: "lbf.ft", tol: 0.2 },
      tie_utilisation: { value: 0.256, unit: null, tol: 0.002 },
      heel_utilisation: { value: 0.853, unit: null, tol: 0.002 },
    },
    source: {
      kind: "hand",
      steps: [
        "Tributary width = 16 / 12 = 4/3 ft; plan line load w = 32 × 4/3 = 42.6667 plf",
        "Symmetric runs a = b = 12 ft, ridge height r = 72 / 12 = 6 ft; wall reactions Va = Vb = w·a = 512 lb",
        "Tie thrust T = (Va·a − w·a²/2) / r = (512 × 12 − 42.6667 × 144 / 2) / 6 = 3,072 / 6 = 512.0 lb",
        "Max rafter moment M = w·a² / 8 = 42.6667 × 144 / 8 = 768.0 lb·ft",
        "Utilisations: tie = 512 / 2,000 = 0.256; heel = 512 / 600 = 0.853 -> passes",
      ],
    },
  },
  {
    calc: "struct.rafter_ties",
    // Pin this independently so a new calc version requires a new check.
    version: "1.2.0",
    label: "Raised tie at 36 in (half ridge height -> 2× thrust, heel fails)",
    edge: true,
    inputs: {
      pair: "R5-raised",
      runs_ft: [12, 12],
      ridge_above_plate_in: 72,
      tie_above_plate_in: 36,
      rafter_spacing_in: 16,
      every: 1,
      down_psf: [32, 32],
      load_source: "Synthetic gravity load for raised-tie boundary check",
      tie_capacity_lb: 2000,
      tie_capacity_source: "Synthetic tie capacity",
      heel_connection_capacity_lb: 600,
      heel_connection_source: "Synthetic heel capacity",
    },
    expect: {
      status: { value: "fails" },
      passes: { value: false },
      tie_force_lb: { value: 1024, unit: "lbf", tol: 0.2 },
      rafter_moment_lbft: { value: 2304, unit: "lbf.ft", tol: 0.2 },
      heel_utilisation: { value: 1.707, unit: null, tol: 0.002 },
    },
    source: {
      kind: "hand",
      steps: [
        "Raising the tie to 36 in halves the lever arm to r = (72 − 36) / 12 = 3.0 ft (above lower third)",
        "Tie thrust doubles: T = 3,072 / 3.0 = 1,024.0 lb",
        "Bending moment at the raised tie (x = 6 ft from seat): M(6) = 512 × 6 − 42.6667 × 36 / 2 = 3,072 − 768 = 2,304.0 lb·ft",
        "Heel utilisation = 1,024 / 600 = 1.707 > 1.0 -> status fails",
      ],
    },
  },
];
