import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { SIMPLE_BEAM_CALC_ID } from "./simple-beam";

/** struct.simple_beam: combined loading, pure uniform EI deflection, and point-load-at-support boundary. */
export const SIMPLE_BEAM_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: SIMPLE_BEAM_CALC_ID,
    // Pin this independently so a new calc version requires a new check.
    version: "2.3.0",
    label: "30 ft span, 526 plf, 2,000 lbf at 10 ft",
    inputs: { span_ft: 30, uniform_plf: 526, point_loads: [{ p_lbf: 2000, a_ft: 10, label: "RTU-1" }], allowable_moment_kip_ft: 100 },
    expect: {
      start_reaction: { value: 9223.33, unit: "lbf", tol: 0.1 },
      end_reaction: { value: 8556.67, unit: "lbf", tol: 0.1 },
      max_moment: { value: 69597.5, unit: "lbf.ft", tol: 1 },
      max_moment_at: { value: 13.733, unit: "ft", tol: 0.01 },
      utilisation: { value: 0.696, unit: "ratio", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Uniform load: w × L = 526 × 30 = 15,780 lbf, half to each support: 7,890 lbf",
        "Point load P = 2,000 lbf at a = 10 ft: R1 share = P × (L − a) / L = 2,000 × 20 / 30 = 1,333.33 lbf; R2 share = 2,000 × 10 / 30 = 666.67 lbf",
        "R1 = 7,890 + 1,333.33 = 9,223.33 lbf; R2 = 7,890 + 666.67 = 8,556.67 lbf; R1 + R2 = 17,780 lbf = 15,780 + 2,000",
        "Shear past the point load: V(x) = 9,223.33 − 2,000 − 526 x, zero at x = 7,223.33 / 526 = 13.7326 ft",
        "M = 9,223.33 × 13.7326 − 526 × 13.7326² / 2 − 2,000 × (13.7326 − 10) = 126,660.1 − 49,597.5 − 7,465.1 = 69,597.5 lbf·ft",
        "Utilisation = 69.5975 kip·ft / 100 kip·ft = 0.696",
      ],
    },
  },
  {
    calc: SIMPLE_BEAM_CALC_ID,
    version: "2.3.0",
    label: "24 ft span, pure 1,000 plf uniform load with EI elastic deflection (5wL⁴ / 384EI)",
    edge: true,
    inputs: {
      span_ft: 24,
      uniform_plf: 1000,
      point_loads: [],
      elastic_modulus_ksi: 29000,
      moment_inertia_in4: 510,
    },
    expect: {
      start_reaction: { value: 12000, unit: "lbf", tol: 0.1 },
      end_reaction: { value: 12000, unit: "lbf", tol: 0.1 },
      max_moment: { value: 72000, unit: "lbf.ft", tol: 0.5 },
      max_moment_at: { value: 12, unit: "ft", tol: 0.01 },
      max_deflection: { value: 0.505, unit: "in", tol: 0.002 },
      max_deflection_at: { value: 12, unit: "ft", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "AISC Manual Table 3-23 Case 1 (uniformly distributed load): L = 24 ft = 288 in, w = 1,000 plf = 1/12 kip/in",
        "Symmetric reactions: R1 = R2 = w·L / 2 = 1,000 × 24 / 2 = 12,000 lbf",
        "Midspan moment: M = w·L² / 8 = 1,000 × 24² / 8 = 72,000 lbf·ft at x = 12 ft",
        "Midspan elastic deflection: δ = 5·w·L⁴ / (384·E·I) = 5 × (1/12) × 288⁴ / (384 × 29,000 × 510) = 2,866,544,640 / 5,679,360,000 = 0.5047 in",
      ],
    },
  },
  {
    calc: SIMPLE_BEAM_CALC_ID,
    version: "2.3.0",
    label: "20 ft span, 10,000 lbf point load directly over start support (a = 0 boundary)",
    edge: true,
    inputs: {
      span_ft: 20,
      uniform_plf: 0,
      point_loads: [{ p_lbf: 10000, a_ft: 0, label: "Over start support" }],
    },
    expect: {
      start_reaction: { value: 10000, unit: "lbf", tol: 0.1 },
      end_reaction: { value: 0, unit: "lbf", tol: 0.1 },
      max_moment: { value: 0, unit: "lbf.ft", tol: 0.1 },
    },
    source: {
      kind: "hand",
      steps: [
        "Point load P = 10,000 lbf applied at x = a = 0 ft directly over the start support, with uniform load w = 0",
        "R1 = P × (L − 0) / L = 10,000 lbf; R2 = P × 0 / L = 0 lbf",
        "Internal bending moment is identically 0 lbf·ft across the entire span",
      ],
    },
  },
];
