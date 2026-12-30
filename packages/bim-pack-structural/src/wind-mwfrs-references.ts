import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { WIND_MWFRS_CALC_ID } from "./wind-mwfrs-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });

/**
 * struct.asce7_wind_mwfrs_directional, worked by hand from ASCE 7-22 §26.10.2
 * (Eq. 26.10-1) and §27.3.1 (Eq. 27.3-1). The inputs are synthetic, not a
 * project's.
 */
export const WIND_MWFRS_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: WIND_MWFRS_CALC_ID,
    version: "1.0.0",
    label: "30 ft enclosed building, Exposure B, V = 115 mph, four surfaces",
    inputs: {
      v_mph: s(115),
      kd: s(0.85),
      kzt: s(1.0),
      ke: s(1.0),
      kh: s(0.7),
      g: s(0.85),
      gcpi: s(0.18),
      surfaces: [
        { name: "Windward wall", kind: "windward_wall", z_ft: 30, kz: s(0.7), cp: s(0.8) },
        { name: "Leeward wall", kind: "leeward_wall", cp: s(-0.5) },
        { name: "Side wall", kind: "side_wall", cp: s(-0.7) },
        { name: "Roof", kind: "roof", cp: s(-0.9) },
      ],
    },
    expect: {
      qh: { value: 23.7, unit: "psf", tol: 0.01 },
      internal_pressure: { value: 3.63, unit: "psf", tol: 0.01 },
      surface_1_p_pos_gcpi: { value: 10.07, unit: "psf", tol: 0.01 },
      surface_1_p_neg_gcpi: { value: 17.32, unit: "psf", tol: 0.01 },
      surface_2_p_pos_gcpi: { value: -12.19, unit: "psf", tol: 0.01 },
      surface_3_p_pos_gcpi: { value: -15.61, unit: "psf", tol: 0.01 },
      surface_4_p_pos_gcpi: { value: -19.04, unit: "psf", tol: 0.01 },
      max_positive_pressure: { value: 17.32, unit: "psf", tol: 0.01 },
      max_suction_pressure: { value: -19.04, unit: "psf", tol: 0.01 },
      governing_pressure: { value: -19.04, unit: "psf", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Eq. 26.10-1: qh = 0.00256 × Kh × Kzt × Ke × V² = 0.00256 × 0.70 × 1.0 × 1.0 × 115² = 23.6992 psf (23.70 psf)",
        "Internal pressure magnitude: Kd × qh × |GCpi| = 0.85 × 23.6992 × 0.18 = 3.62598 psf (3.63 psf)",
        "Windward wall (z = 30 ft, Kz = 0.70, Cp = 0.8): Kd·qz·G·Cp = 0.85 × 23.6992 × 0.85 × 0.8 = 13.69814 psf; p(+GCpi) = 10.07 psf, p(-GCpi) = 17.32 psf",
        "Leeward wall (Cp = -0.5): Kd·qh·G·Cp = -8.56134 psf; p(+GCpi) = -12.19 psf, p(-GCpi) = -4.94 psf",
        "Side wall (Cp = -0.7): Kd·qh·G·Cp = -11.98587 psf; p(+GCpi) = -15.61 psf, p(-GCpi) = -8.36 psf",
        "Roof (Cp = -0.9): Kd·qh·G·Cp = -15.41040 psf; p(+GCpi) = -19.04 psf (governs overall), p(-GCpi) = -11.78 psf",
      ],
    },
  },
  {
    calc: WIND_MWFRS_CALC_ID,
    version: "1.0.0",
    label: "60 ft building on hill with stepped windward wall Kz and Ke = 0.90",
    inputs: {
      v_mph: s(130),
      kd: s(0.85),
      kzt: s(1.25),
      ke: s(0.9),
      kh: s(1.13),
      g: s(0.85),
      gcpi: s(0.18),
      surfaces: [
        { name: "Windward wall 0-15 ft", kind: "windward_wall", z_ft: 15, kz: s(0.85), cp: s(0.8) },
        { name: "Windward wall 60 ft", kind: "windward_wall", z_ft: 60, kz: s(1.13), cp: s(0.8) },
        { name: "Leeward wall", kind: "leeward_wall", cp: s(-0.5) },
      ],
    },
    expect: {
      qh: { value: 55.00, unit: "psf", tol: 0.01 },
      surface_1_q: { value: 41.37, unit: "psf", tol: 0.01 },
      surface_1_p_neg_gcpi: { value: 32.33, unit: "psf", tol: 0.01 },
      surface_2_q: { value: 55.00, unit: "psf", tol: 0.01 },
      surface_2_p_neg_gcpi: { value: 40.2, unit: "psf", tol: 0.01 },
      surface_3_p_pos_gcpi: { value: -28.28, unit: "psf", tol: 0.01 },
      max_positive_pressure: { value: 40.2, unit: "psf", tol: 0.01 },
      max_suction_pressure: { value: -28.28, unit: "psf", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Common factor: 0.00256 × Kzt × Ke × V² = 0.00256 × 1.25 × 0.90 × 130² = 48.672 psf",
        "Eq. 26.10-1: qh = 1.13 × 48.672 = 54.99936 psf (55.00 psf); Kd·qh·|GCpi| = 0.85 × 54.99936 × 0.18 = 8.41490 psf",
        "Windward 0-15 ft (Kz = 0.85): qz = 0.85 × 48.672 = 41.3712 psf (41.37 psf); p(-GCpi) = 0.85 × 41.3712 × 0.85 × 0.8 + 8.41490 = 32.32746 psf (32.33 psf)",
        "Windward 60 ft (Kz = 1.13): qz = 54.99936 psf (55.00 psf); p(-GCpi) = 0.85 × 54.99936 × 0.85 × 0.8 + 8.41490 = 40.20453 psf (40.20 psf)",
        "Leeward wall (Cp = -0.5): p(+GCpi) = 0.85 × 54.99936 × 0.85 × (-0.5) - 8.41490 = -28.28342 psf (-28.28 psf)",
      ],
    },
  },
  {
    calc: WIND_MWFRS_CALC_ID,
    version: "1.0.0",
    label: "Partially enclosed building (|GCpi| = 0.55), large internal pressure swing",
    inputs: {
      v_mph: s(140),
      kd: s(0.85),
      kzt: s(1.0),
      ke: s(1.0),
      kh: s(0.98),
      g: s(0.85),
      gcpi: s(0.55),
      surfaces: [
        { name: "Windward wall", kind: "windward_wall", z_ft: 30, kz: s(0.98), cp: s(0.8) },
        { name: "Roof zone 1", kind: "roof", cp: s(-1.3) },
      ],
    },
    expect: {
      qh: { value: 49.17, unit: "psf", tol: 0.01 },
      internal_pressure: { value: 22.99, unit: "psf", tol: 0.01 },
      surface_1_p_pos_gcpi: { value: 5.43, unit: "psf", tol: 0.01 },
      surface_1_p_neg_gcpi: { value: 51.41, unit: "psf", tol: 0.01 },
      surface_2_p_pos_gcpi: { value: -69.17, unit: "psf", tol: 0.01 },
      surface_2_p_neg_gcpi: { value: -23.2, unit: "psf", tol: 0.01 },
      governing_pressure: { value: -69.17, unit: "psf", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Eq. 26.10-1: qh = 0.00256 × 0.98 × 1.0 × 1.0 × 140² = 49.17248 psf (49.17 psf)",
        "Internal pressure magnitude: Kd × qh × |GCpi| = 0.85 × 49.17248 × 0.55 = 22.988134 psf (22.99 psf)",
        "Windward wall (Cp = 0.8): Kd·qz·G·Cp = 28.421693 psf; p(+GCpi) = 28.421693 - 22.988134 = 5.433559 psf (5.43 psf); p(-GCpi) = 51.409828 psf (51.41 psf)",
        "Roof zone 1 (Cp = -1.3): Kd·qh·G·Cp = -46.185252 psf; p(+GCpi) = -69.173386 psf (-69.17 psf); p(-GCpi) = -23.197117 psf (-23.20 psf)",
      ],
    },
  },
];
