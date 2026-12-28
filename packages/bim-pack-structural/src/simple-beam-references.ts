import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { SIMPLE_BEAM_CALC_ID } from "./simple-beam";

/** struct.simple_beam: a 30 ft beam with a uniform load and one point load, worked by hand by statics (see `CalcReferenceCase` in bim-calc). */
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
];
