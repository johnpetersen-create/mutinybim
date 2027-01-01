// SPDX-License-Identifier: Apache-2.0
import type { CalcReferenceCase } from "@permitzip/bim-pack/runtime";

export const DETENTION_ROUTING_CALC_ID = "civil.detention_routing";
export const DETENTION_ROUTING_VERSION = "1.2.0";

/** Accumulated rainfall (in) every 0.3 h, from Table 16-3. */
const NEH_16_1_RAINFALL_IN = [0.37, 0.87, 1.4, 1.89, 2.24, 2.48, 2.63, 2.7, 2.7, 2.7, 2.71, 2.77, 2.91, 3.2, 3.62, 4.08, 4.43, 4.7, 4.9, 5];

/**
 * The example publishes the inflow only. The basin is made up, big enough to
 * hold it, and no outflow, stage or storage is compared.
 */
export const DETENTION_ROUTING_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: DETENTION_ROUTING_CALC_ID,
    version: DETENTION_ROUTING_VERSION,
    label: "Flood hydrograph of a 6-hour gaged storm on 4.6 square miles (inflow only)",
    inputs: {
      area_acres: 4.6 * 640,
      curve_number: 85,
      tc_min: 2.3 * 60,
      storm: {
        blocks: NEH_16_1_RAINFALL_IN.map((soFar, i) => ({ start_min: i * 18, end_min: (i + 1) * 18, depth_in: soFar - (NEH_16_1_RAINFALL_IN[i - 1] ?? 0) })),
      },
      basin: { kind: "pond", stages: [{ stage_ft: 0, area_ft2: 5_000_000 }, { stage_ft: 20, area_ft2: 5_000_000 }] },
      outlets: [{ kind: "weir_rectangular", crest_ft: 1, length_ft: 20 }],
    },
    expect: {
      runoff_depth_in: { value: 3.37, unit: "in", tol: 0.005 },
      // Within 1 %: the example rounds each runoff step to 0.01 in and reads its unit hydrograph off a plot.
      peak_inflow_cfs: { value: 2356, unit: "cfs", tol: 23.56 },
    },
    source: {
      kind: "published",
      document: "USDA NRCS National Engineering Handbook, Part 630 Hydrology, Chapter 16 Hydrographs",
      edition: "March 2007",
      locator: "Example 16-1, Tables 16-3 and 16-4, pages 16-7 to 16-13",
    },
  },
];
