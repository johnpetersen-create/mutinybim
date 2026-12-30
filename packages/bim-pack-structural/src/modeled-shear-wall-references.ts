// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";
import { MODELED_SHEAR_WALL_CALC_ID, MODELED_SHEAR_WALL_CALC_VERSION } from "./modeled-shear-wall-id";

const SRC = "Synthetic value for a hand-worked reference case";
const s = (value: number) => ({ value, source: SRC });

/**
 * Hand-worked reference cases for `struct.shear_wall_from_model` (#2318).
 * Covers:
 * 1. Single solid wall with dead load factor, hold-down offset, and capacity;
 * 2. Wall with hosted door and window openings deriving 3 full-height piers,
 *    with the slender pier excluded by aspect_ratio_limit;
 * 3. Two-wall shear line of differing lengths/heights with dead load and
 *    capacity omitted (conservative unreduced overturning, utilization = null);
 * 4. Heavy dead load exceeding overturning moment (net hold-down tension = 0).
 * 5. Concurrent factored roof uplift and dead load on inset chords.
 */
export const MODELED_SHEAR_WALL_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: MODELED_SHEAR_WALL_CALC_ID,
    version: MODELED_SHEAR_WALL_CALC_VERSION,
    label: "Single solid 16 ft x 10 ft wall with 0.6D counter-moment and 6 in hold-down offset",
    inputs: {
      walls: [{ id: "W1", length_ft: 16, height_ft: 10, thickness_in: 6, openings: [] }],
      line_shear_kip: s(12),
      dead_load_plf: s(300),
      dead_load_factor: s(0.6),
      unit_shear_capacity_plf: s(900),
      aspect_ratio_limit: s(3.5),
      hold_down_offset_in: 6,
    },
    expect: {
      wall_count: { value: 1, unit: "ea", tol: 0 },
      opening_count: { value: 0, unit: "ea", tol: 0 },
      counted_segment_count: { value: 1, unit: "ea", tol: 0 },
      effective_shear_length: { value: 16, unit: "ft", tol: 0.001 },
      unit_shear: { value: 750, unit: "plf", tol: 0.01 },
      max_aspect_ratio: { value: 0.625, unit: "ratio", tol: 0.001 },
      max_overturning_moment: { value: 120, unit: "kip.ft", tol: 0.01 },
      max_hold_down_tension: { value: 6.56, unit: "kip", tol: 0.01 },
      max_chord_compression: { value: 9.44, unit: "kip", tol: 0.01 },
      utilization: { value: 0.8333, unit: "ratio", tol: 0.0002 },
    },
    source: {
      kind: "hand",
      steps: [
        "1 solid segment: L = 16 ft, h = 10 ft, h/L = 10/16 = 0.625 <= 3.5 (counted)",
        "Unit shear v = (12 kip x 1000) / 16 ft = 750 plf; utilization = 750 / 900 = 0.8333",
        "Overturning M_ot = 12 x 10 = 120 kip-ft; lever arm d = 16 - 2(0.5) = 15 ft",
        "Factored dead load W_D = 0.6 x 300 x 16 / 1000 = 2.88 kip; M_r = 2.88 x (15/2) = 21.6 kip-ft",
        "Net hold-down tension T = (120 - 21.6) / 15 = 6.56 kip; chord compression C = 120/15 + 2.88/2 = 9.44 kip",
      ],
    },
  },
  {
    calc: MODELED_SHEAR_WALL_CALC_ID,
    version: MODELED_SHEAR_WALL_CALC_VERSION,
    label: "24 ft x 10 ft wall with door and window openings, slender pier excluded by h/L <= 2.0",
    inputs: {
      walls: [
        {
          id: "W2",
          length_ft: 24,
          height_ft: 10,
          thickness_in: 5.5,
          openings: [
            { id: "D1", type: "door", mark: "D1", offset_ft: 9.5, width_ft: 3, height_ft: 7, sill_ft: 0 },
            { id: "WIN1", type: "window", mark: "W1", offset_ft: 18, width_ft: 4, height_ft: 4, sill_ft: 3 },
          ],
        },
      ],
      line_shear_kip: s(13),
      dead_load_plf: s(200),
      dead_load_factor: s(1),
      dead_load_justification: "The synthetic 200 plf is already factored.",
      unit_shear_capacity_plf: s(1200),
      aspect_ratio_limit: s(2.0),
    },
    expect: {
      opening_count: { value: 2, unit: "ea", tol: 0 },
      segment_count: { value: 3, unit: "ea", tol: 0 },
      counted_segment_count: { value: 2, unit: "ea", tol: 0 },
      gross_wall_length: { value: 24, unit: "ft", tol: 0.001 },
      effective_shear_length: { value: 13, unit: "ft", tol: 0.001 },
      unit_shear: { value: 1000, unit: "plf", tol: 0.01 },
      max_aspect_ratio: { value: 2.0, unit: "ratio", tol: 0.001 },
      max_overturning_moment: { value: 80, unit: "kip.ft", tol: 0.01 },
      max_hold_down_tension: { value: 9.5, unit: "kip", tol: 0.01 },
      max_chord_compression: { value: 10.8, unit: "kip", tol: 0.01 },
      utilization: { value: 0.8333, unit: "ratio", tol: 0.0002 },
    },
    source: {
      kind: "hand",
      steps: [
        "Door cuts [8, 11] ft and window cuts [16, 20] ft -> full-height piers: 8 ft (h/L=1.25), 5 ft (h/L=2.00), 4 ft (h/L=2.50)",
        "Pier 3 (4 ft) exceeds h/L = 2.0 and is excluded -> counted sum(L) = 8 + 5 = 13 ft",
        "Unit shear v = 13,000 / 13 = 1,000 plf; utilization = 1000 / 1200 = 0.8333",
        "Pier 1 (8 ft): V1 = 8 kip, M_ot = 80 kip-ft, M_r = (0.2 x 8) x 4 = 6.4 kip-ft -> T1 = (80 - 6.4)/8 = 9.2 kip, C1 = 10 + 0.8 = 10.8 kip",
        "Pier 2 (5 ft): V2 = 5 kip, M_ot = 50 kip-ft, M_r = (0.2 x 5) x 2.5 = 2.5 kip-ft -> T2 = (50 - 2.5)/5 = 9.5 kip (governs), C2 = 10 + 0.5 = 10.5 kip",
      ],
    },
  },
  {
    calc: MODELED_SHEAR_WALL_CALC_ID,
    version: MODELED_SHEAR_WALL_CALC_VERSION,
    label: "Two-wall shear line (12 ft x 9 ft and 8 ft x 12 ft) with dead load and capacity omitted",
    inputs: {
      walls: [
        { id: "WA", length_ft: 12, height_ft: 9, openings: [] },
        { id: "WB", length_ft: 8, height_ft: 12, openings: [] },
      ],
      line_shear_kip: s(10),
    },
    expect: {
      wall_count: { value: 2, unit: "ea", tol: 0 },
      counted_segment_count: { value: 2, unit: "ea", tol: 0 },
      effective_shear_length: { value: 20, unit: "ft", tol: 0.001 },
      unit_shear: { value: 500, unit: "plf", tol: 0.01 },
      max_aspect_ratio: { value: 1.5, unit: "ratio", tol: 0.001 },
      max_overturning_moment: { value: 54, unit: "kip.ft", tol: 0.01 },
      max_hold_down_tension: { value: 6, unit: "kip", tol: 0.01 },
      max_chord_compression: { value: 6, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "No openings, no aspect_ratio_limit -> both walls counted: sum(L) = 12 + 8 = 20 ft",
        "Unit shear v = 10,000 / 20 = 500 plf; WA carries 6 kip, WB carries 4 kip",
        "WA: h/L = 9/12 = 0.75, M_ot = 6 x 9 = 54 kip-ft (governs), T = 54/12 = 4.5 kip (no dead load)",
        "WB: h/L = 12/8 = 1.50 (governs), M_ot = 4 x 12 = 48 kip-ft, T = 48/8 = 6.0 kip (governs), C = 6.0 kip",
      ],
    },
  },
  {
    calc: MODELED_SHEAR_WALL_CALC_ID,
    version: MODELED_SHEAR_WALL_CALC_VERSION,
    label: "Heavy dead load exceeding overturning (net hold-down tension = 0 kip)",
    inputs: {
      walls: [{ id: "W4", length_ft: 20, height_ft: 10, openings: [] }],
      line_shear_kip: s(4),
      dead_load_plf: s(600),
      dead_load_factor: s(1),
      dead_load_justification: "The synthetic 600 plf is already factored.",
      unit_shear_capacity_plf: s(500),
    },
    expect: {
      effective_shear_length: { value: 20, unit: "ft", tol: 0.001 },
      unit_shear: { value: 200, unit: "plf", tol: 0.01 },
      max_overturning_moment: { value: 40, unit: "kip.ft", tol: 0.01 },
      max_hold_down_tension: { value: 0, unit: "kip", tol: 0.001 },
      max_chord_compression: { value: 8, unit: "kip", tol: 0.01 },
      utilization: { value: 0.4, unit: "ratio", tol: 0.0001 },
    },
    source: {
      kind: "hand",
      steps: [
        "L = 20 ft, h = 10 ft, v = 4000 / 20 = 200 plf; utilization = 200 / 500 = 0.4",
        "M_ot = 4 x 10 = 40 kip-ft; W_D = 600 x 20 / 1000 = 12 kip; M_r = 12 x 10 = 120 kip-ft > M_ot",
        "Net hold-down tension T = max(0, (40 - 120) / 20) = 0 kip; chord compression C = 40/20 + 12/2 = 8 kip",
      ],
    },
  },
  {
    calc: MODELED_SHEAR_WALL_CALC_ID,
    version: MODELED_SHEAR_WALL_CALC_VERSION,
    label: "Uniform roof uplift before 0.6D on an 8 ft pier with two 6 in offsets",
    inputs: {
      walls: [{ id: "W5", length_ft: 8, height_ft: 10, openings: [] }],
      line_shear_kip: s(4),
      dead_load_plf: s(500),
      dead_load_factor: s(0.6),
      load_basis: "ASD",
      uplift_plf: s(100),
      hold_down_offset_in: 6,
    },
    expect: {
      max_hold_down_tension: { value: 4.91, unit: "kip", tol: 0.01 },
      max_chord_compression: { value: 6.51, unit: "kip", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Two equal offsets put the chords 8 - 2(0.5) = 7 ft apart. M_ot = 4 x 10 = 40 kip-ft.",
        "D = 0.6 x 500 x 8 / 1000 = 2.4 kip. U = 100 x 8 / 1000 = 0.8 kip. Each chord receives (2.4 - 0.8)/2 = 0.8 kip down.",
        "T = 40/7 - 0.8 = 4.91 kip. C = 40/7 + 0.8 = 6.51 kip.",
      ],
    },
  },
];
