import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { SHEAR_WALL_UNIT_SHEAR_CALC_ID, SHEAR_WALL_UNIT_SHEAR_CALC_VERSION } from "./shear-wall-unit-shear-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });

/**
 * struct.shear_wall_unit_shear, worked by hand for segmented shear wall lines.
 * The inputs are synthetic, not a project's.
 */
export const SHEAR_WALL_UNIT_SHEAR_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: SHEAR_WALL_UNIT_SHEAR_CALC_ID,
    version: SHEAR_WALL_UNIT_SHEAR_CALC_VERSION,
    label: "Two-segment wall line (8 ft and 16 ft, h = 10 ft), V = 12 kip, 0.6D counter-moment",
    inputs: {
      story_shear_kip: 12,
      dead_load_factor: s(0.6),
      unit_shear_cap_plf: s(600),
      hold_down_cap_kip: s(5.0),
      load_basis: "ASD",
      segments: [
        { id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500 },
        { id: "SW-2", length_ft: 16, height_ft: 10, dead_load_plf: 500 },
      ],
    },
    expect: {
      total_length: { value: 24, unit: "ft", tol: 0.01 },
      unit_shear: { value: 500, unit: "plf", tol: 0.01 },
      seg_1_shear: { value: 4, unit: "kip", tol: 0.01 },
      seg_1_overturning_moment: { value: 40, unit: "kip.ft", tol: 0.01 },
      seg_1_resisting_moment: { value: 9.6, unit: "kip.ft", tol: 0.01 },
      seg_1_hold_down_tension: { value: 3.8, unit: "kip", tol: 0.01 },
      seg_2_shear: { value: 8, unit: "kip", tol: 0.01 },
      seg_2_overturning_moment: { value: 80, unit: "kip.ft", tol: 0.01 },
      seg_2_resisting_moment: { value: 38.4, unit: "kip.ft", tol: 0.01 },
      seg_2_hold_down_tension: { value: 2.6, unit: "kip", tol: 0.01 },
      max_hold_down_tension: { value: 3.8, unit: "kip", tol: 0.01 },
      governing_segment: { value: "SW-1" },
      max_shear_utilization: { value: 0.833, unit: "ratio", tol: 0.002 },
      max_hold_down_utilization: { value: 0.76, unit: "ratio", tol: 0.002 },
    },
    source: {
      kind: "hand",
      steps: [
        "Total length ΣLi = 8 + 16 = 24 ft; unit shear v = 12,000 lbf / 24 ft = 500.0 plf",
        "SW-1 (L = 8 ft, h = 10 ft): V1 = 4.0 kip, M_ot = 40.0 kip·ft, M_r = 0.6 × 500 × 8² / 2,000 = 9.6 kip·ft, T_hd = (40.0 - 9.6) / 8 = 3.80 kip",
        "SW-2 (L = 16 ft, h = 10 ft): V2 = 8.0 kip, M_ot = 80.0 kip·ft, M_r = 0.6 × 500 × 16² / 2,000 = 38.4 kip·ft, T_hd = (80.0 - 38.4) / 16 = 2.60 kip",
        "Governing hold-down tension = 3.80 kip on SW-1; shear utilization = 500 / 600 = 0.833; hold-down utilization = 3.80 / 5.0 = 0.760",
      ],
    },
  },
  {
    calc: SHEAR_WALL_UNIT_SHEAR_CALC_ID,
    version: SHEAR_WALL_UNIT_SHEAR_CALC_VERSION,
    label: "Dead load counter-moment exceeds overturning: net hold-down clamps cleanly to 0",
    inputs: {
      story_shear_kip: 8,
      dead_load_factor: s(0.6),
      segments: [{ id: "SW-A", length_ft: 20, height_ft: 10, dead_load_plf: 1500 }],
    },
    expect: {
      total_length: { value: 20, unit: "ft", tol: 0.01 },
      unit_shear: { value: 400, unit: "plf", tol: 0.01 },
      seg_1_overturning_moment: { value: 80, unit: "kip.ft", tol: 0.01 },
      seg_1_resisting_moment: { value: 180, unit: "kip.ft", tol: 0.01 },
      seg_1_hold_down_tension: { value: 0, unit: "kip", tol: 0.01 },
      max_hold_down_tension: { value: 0, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Unit shear v = 8,000 / 20 = 400.0 plf; M_ot = 8.0 × 10 = 80.0 kip·ft",
        "Resisting moment M_r = 0.6 × 1,500 × 20² / 2,000 = 180.0 kip·ft ≥ 80.0 kip·ft",
        "Net hold-down tension T_hd = max(0, (80.0 - 180.0) / 20) = 0.0 kip",
      ],
    },
  },
  {
    calc: SHEAR_WALL_UNIT_SHEAR_CALC_ID,
    version: SHEAR_WALL_UNIT_SHEAR_CALC_VERSION,
    label: "Single segment with dead load and capacities omitted: unreduced overturning tension",
    inputs: {
      story_shear_kip: 6,
      segments: [{ id: "SW-1", length_ft: 10, height_ft: 12 }],
    },
    expect: {
      total_length: { value: 10, unit: "ft", tol: 0.01 },
      unit_shear: { value: 600, unit: "plf", tol: 0.01 },
      seg_1_overturning_moment: { value: 72, unit: "kip.ft", tol: 0.01 },
      seg_1_hold_down_tension: { value: 7.2, unit: "kip", tol: 0.01 },
      max_hold_down_tension: { value: 7.2, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Unit shear v = 6,000 / 10 = 600.0 plf",
        "Overturning moment M_ot = 6.0 × 12 = 72.0 kip·ft",
        "Dead load omitted → resisting moment is null (not checked) and hold-down tension is unreduced T_hd = 72.0 / 10 = 7.20 kip",
      ],
    },
  },
  {
    calc: SHEAR_WALL_UNIT_SHEAR_CALC_ID,
    version: SHEAR_WALL_UNIT_SHEAR_CALC_VERSION,
    label: "Uniform roof uplift and a 1 ft anchor inset on an 8 ft wall",
    inputs: {
      story_shear_kip: 4,
      load_basis: "ASD",
      dead_load_factor: s(0.6),
      hold_down_cap_kip: s(5),
      segments: [{ id: "SW-A", length_ft: 8, height_ft: 10, dead_load_plf: 500, uplift_plf: s(100), hold_down_arm_ft: s(7) }],
    },
    expect: {
      seg_1_aspect_ratio: { value: 1.25, unit: "ratio", tol: 0.0001 },
      seg_1_uplift_moment: { value: 3.2, unit: "kip.ft", tol: 0.001 },
      seg_1_hold_down_arm: { value: 7, unit: "ft", tol: 0.001 },
      seg_1_hold_down_tension: { value: 4.8, unit: "kip", tol: 0.001 },
      max_hold_down_utilization: { value: 0.96, unit: "ratio", tol: 0.001 },
    },
    source: { kind: "hand", steps: [
      "h/L = 10/8 = 1.25. Lateral moment = 4 kip x 10 ft = 40 kip-ft.",
      "Roof uplift = 0.1 kip/ft x 8 ft = 0.8 kip. Stabilizing dead load = 0.6 x 0.5 kip/ft x 8 ft = 2.4 kip.",
      "Both vertical resultants act 4 ft from the toe. M_u = 3.2 and M_r = 9.6 kip-ft.",
      "Tension = (40 + 3.2 - 9.6)/(8 - 1) = 4.8 kip. Utilization = 4.8/5 = 0.96.",
    ] },
  },
];
