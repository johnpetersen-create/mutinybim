// SPDX-License-Identifier: Apache-2.0
// S-601 models only rectangular envelopes. None of these eight members has a
// catalogue weight. A new warning elsewhere must still fail the Showcase checks.
export const S601_WEIGHT_WARNINGS = ["IT-1", "IT-2", "DT-1", "DT-2", "PC-1", "PC-2", "PC-3", "PC-4"].map(
  (mark) => `${mark}'s section "${mark.startsWith("PC-") ? "" : mark}" isn't in the catalogue, so its own weight isn't counted`,
).sort();

// S-506's own-section steel (#923): the angle and the two columns name no catalogue section, so the load path, which
// weighs a member by its catalogue section, can't weigh them. (Their takeoff measures them by their outline.)
export const S506_WEIGHT_WARNINGS = [
  `SO-C1's section "" isn't in the catalogue, so its own weight isn't counted`,
  `SO-C2's section "" isn't in the catalogue, so its own weight isn't counted`,
  `SO-L1's section "L4X3X3/8" isn't in the catalogue, so its own weight isn't counted`,
];
