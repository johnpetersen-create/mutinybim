import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { DIAPHRAGM_SHEAR_CALC_ID } from "./diaphragm-shear-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });

/**
 * struct.diaphragm_shear, worked by hand from simple-span flexible diaphragm
 * statics. The inputs are synthetic, not a project's.
 */
export const DIAPHRAGM_SHEAR_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: DIAPHRAGM_SHEAR_CALC_ID,
    version: "1.1.0",
    label: "60 ft × 30 ft diaphragm under 400 plf with shear and chord capacities",
    inputs: {
      w_plf: 400,
      span_ft: 60,
      depth_ft: 30,
      v_cap_plf: s(500),
      chord_cap_kip: s(10),
      load_basis: "ASD",
    },
    expect: {
      total_force: { value: 24, unit: "kip", tol: 0.01 },
      end_reaction: { value: 12, unit: "kip", tol: 0.01 },
      unit_shear: { value: 400, unit: "plf", tol: 0.01 },
      max_moment: { value: 180, unit: "kip.ft", tol: 0.01 },
      chord_force: { value: 6, unit: "kip", tol: 0.01 },
      aspect_ratio: { value: 2, unit: "ratio", tol: 0.001 },
      shear_utilization: { value: 0.8, unit: "ratio", tol: 0.001 },
      chord_utilization: { value: 0.6, unit: "ratio", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Total diaphragm lateral force F = w × L / 1,000 = 400 × 60 / 1,000 = 24.0 kip",
        "Symmetric end reaction R = w × L / 2,000 = 400 × 60 / 2,000 = 12.0 kip (12,000 lbf)",
        "End unit shear v = R / B = 12,000 lbf / 30 ft = 400.0 plf",
        "Midspan moment M = w × L² / 8,000 = 400 × 60² / 8,000 = 180.0 kip·ft",
        "Midspan chord force T = C = M / B = 180.0 / 30 = 6.0 kip",
        "Shear utilization = 400 / 500 = 0.800; chord utilization = 6.0 / 10.0 = 0.600",
      ],
    },
  },
  {
    calc: DIAPHRAGM_SHEAR_CALC_ID,
    version: "1.1.0",
    label: "80 ft × 40 ft diaphragm from total force F = 48 kip, no capacities given",
    inputs: {
      f_kip: 48,
      span_ft: 80,
      depth_ft: 40,
    },
    expect: {
      uniform_load: { value: 600, unit: "plf", tol: 0.01 },
      end_reaction: { value: 24, unit: "kip", tol: 0.01 },
      unit_shear: { value: 600, unit: "plf", tol: 0.01 },
      max_moment: { value: 480, unit: "kip.ft", tol: 0.01 },
      chord_force: { value: 12, unit: "kip", tol: 0.01 },
      aspect_ratio: { value: 2, unit: "ratio", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Equivalent uniform load w = 1,000 × F / L = 1,000 × 48 / 80 = 600.0 plf",
        "End reaction R = F / 2 = 24.0 kip (24,000 lbf)",
        "End unit shear v = 24,000 / 40 = 600.0 plf",
        "Midspan moment M = F × L / 8 = 48 × 80 / 8 = 480.0 kip·ft",
        "Chord force T = C = 480.0 / 40 = 12.0 kip; capacities omitted so utilizations are null (not checked)",
      ],
    },
  },
  {
    calc: DIAPHRAGM_SHEAR_CALC_ID,
    version: "1.1.0",
    label: "100 ft × 25 ft high-aspect diaphragm (L/B = 4) under 250 plf",
    inputs: {
      w_plf: 250,
      span_ft: 100,
      depth_ft: 25,
      v_cap_plf: s(400),
    },
    expect: {
      total_force: { value: 25, unit: "kip", tol: 0.01 },
      end_reaction: { value: 12.5, unit: "kip", tol: 0.01 },
      unit_shear: { value: 500, unit: "plf", tol: 0.01 },
      max_moment: { value: 312.5, unit: "kip.ft", tol: 0.01 },
      chord_force: { value: 12.5, unit: "kip", tol: 0.01 },
      aspect_ratio: { value: 4, unit: "ratio", tol: 0.001 },
      shear_utilization: { value: 1.25, unit: "ratio", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Total force F = 250 × 100 / 1,000 = 25.0 kip; end reaction R = 12.5 kip",
        "End unit shear v = 12,500 / 25 = 500.0 plf; shear utilization = 500 / 400 = 1.250",
        "Midspan moment M = 250 × 100² / 8,000 = 312.5 kip·ft; chord force T = C = 312.5 / 25 = 12.5 kip",
        "Aspect ratio L/B = 100 / 25 = 4.0",
      ],
    },
  },
  {
    calc: DIAPHRAGM_SHEAR_CALC_ID,
    version: "1.1.0",
    label: "Uniform 400 plf over 60 ft, supports 10 ft in from each end",
    inputs: { span_ft: 40, left_overhang_ft: 10, right_overhang_ft: 10, depth_ft: 20, w_plf: 400 },
    expect: {
      reaction_left: { value: 12, unit: "kip", tol: 0.001 },
      reaction_right: { value: 12, unit: "kip", tol: 0.001 },
      unit_shear: { value: 400, unit: "plf", tol: 0.01 },
      left_moment: { value: -20, unit: "kip.ft", tol: 0.001 },
      right_moment: { value: -20, unit: "kip.ft", tol: 0.001 },
      max_moment: { value: 60, unit: "kip.ft", tol: 0.001 },
      chord_force: { value: 3, unit: "kip", tol: 0.001 },
    },
    source: {
      kind: "hand",
      steps: [
        "By symmetry each line takes half of 0.4 × 60 = 24 kip.",
        "Just inside each support the section carries 12 - 0.4 × 10 = 8 kip, or 400 plf across 20 ft.",
        "Each overhang produces -0.4 × 10² / 2 = -20 kip·ft at its support.",
        "Midspan moment is 12 × 20 - 0.4 × 30² / 2 = 60 kip·ft. The chord force is 60 / 20 = 3 kip.",
      ],
    },
  },
];
