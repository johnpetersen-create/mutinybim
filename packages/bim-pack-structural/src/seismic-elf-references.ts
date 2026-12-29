import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { SEISMIC_BASE_SHEAR_CALC_ID } from "./seismic-elf-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });
/** A 60 ft building, W = 2,000 kip, on a synthetic site: SDS 1.0g, SD1 0.6g, S1 0.5g, TL 8 s, R 8, Ie 1.0, Ct 0.02, x 0.75. */
const BASE = { sds_g: s(1.0), sd1_g: s(0.6), s1_g: s(0.5), tl_s: s(8), r: s(8), ie: s(1.0), hn_ft: 60, ct: s(0.02), x: s(0.75), w_kip: 2000 };

/**
 * struct.asce7_seismic_base_shear, worked by hand from ASCE 7-22 §12.8.1 and
 * §12.8.2 by Method 2 (SDS and SD1) (see `CalcReferenceCase` in bim-calc): one case for each way Cs is
 * set that a short and a tall building reach. The inputs are synthetic, not a
 * project's.
 */
export const SEISMIC_BASE_SHEAR_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: SEISMIC_BASE_SHEAR_CALC_ID,
    // Pin this independently so a new calc version needs the case looked at again.
    version: "2.0.0",
    label: "60 ft building, Cs = SDS/(R/Ie) governs",
    inputs: BASE,
    expect: {
      ta: { value: 0.4312, unit: "s", tol: 0.00005 },
      cs: { value: 0.125, unit: "ratio", tol: 0.000001 },
      cs_governs: { value: "Eq. 12.8-3" },
      base_shear: { value: 250, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Eq. 12.8-8: Ta = Ct × hn^x = 0.02 × 60^0.75 = 0.02 × 21.558247 = 0.431165 s, or 0.4312 s; no computed period, so T = Ta",
        "Eq. 12.8-3: Cs = SDS / (R/Ie) = 1.0 / (8 / 1.0) = 0.125",
        "Eq. 12.8-4 (T ≤ TL = 8 s): upper limit SD1 / (T × R/Ie) = 0.6 / (0.431165 × 8) = 0.17395 > 0.125, so it does not govern",
        "Eq. 12.8-6: lower limit max(0.044 × SDS × Ie, 0.01) = 0.044 < 0.125; S1 = 0.5g < 0.6g, so Eq. 12.8-7 does not apply",
        "V = Cs × W = 0.125 × 2,000 kip = 250 kip",
      ],
    },
  },
  {
    calc: SEISMIC_BASE_SHEAR_CALC_ID,
    version: "2.0.0",
    label: "200 ft building, the period limit governs",
    inputs: { ...BASE, hn_ft: 200 },
    expect: {
      ta: { value: 1.0637, unit: "s", tol: 0.0002 },
      cs: { value: 0.070511, unit: "ratio", tol: 0.000002 },
      cs_governs: { value: "Eq. 12.8-4" },
      base_shear: { value: 141.02, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Eq. 12.8-8: Ta = 0.02 × 200^0.75 = 0.02 × 53.183 = 1.0637 s",
        "Eq. 12.8-3: SDS / (R/Ie) = 1.0 / 8 = 0.125",
        "Eq. 12.8-4 (T ≤ TL = 8 s): SD1 / (T × R/Ie) = 0.6 / (1.0637 × 8) = 0.6 / 8.5093 = 0.070511 < 0.125, so the upper limit governs",
        "Eq. 12.8-6: 0.044 × 1.0 × 1.0 = 0.044 < 0.070511, so the minimum does not govern",
        "V = 0.070511 × 2,000 kip = 141.02 kip",
      ],
    },
  },
  {
    calc: SEISMIC_BASE_SHEAR_CALC_ID,
    version: "2.0.0",
    label: "200 ft building where S1 ≥ 0.6g, the S1 floor governs",
    inputs: { ...BASE, hn_ft: 200, sd1_g: s(0.2), s1_g: s(0.75) },
    expect: {
      cs: { value: 0.046875, unit: "ratio", tol: 0.000001 },
      cs_governs: { value: "Eq. 12.8-7" },
      base_shear: { value: 93.75, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Ta = 1.0637 s as in the 200 ft case",
        "Eq. 12.8-4: SD1 / (T × R/Ie) = 0.2 / (1.0637 × 8) = 0.023504, below both lower limits",
        "Eq. 12.8-6: max(0.044 × 1.0 × 1.0, 0.01) = 0.044",
        "Eq. 12.8-7 (S1 = 0.75g ≥ 0.6g): 0.5 × S1 / (R/Ie) = 0.5 × 0.75 / 8 = 0.046875 > 0.044, so Cs = 0.046875",
        "V = 0.046875 × 2,000 kip = 93.75 kip",
      ],
    },
  },
];
