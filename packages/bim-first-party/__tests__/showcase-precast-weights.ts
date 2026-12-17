// SPDX-License-Identifier: Apache-2.0
// S-601 models only rectangular envelopes. None of these eight members has a
// catalogue weight. A new warning elsewhere must still fail the Showcase checks.
export const S601_WEIGHT_WARNINGS = ["IT-1", "IT-2", "DT-1", "DT-2", "PC-1", "PC-2", "PC-3", "PC-4"].map(
  (mark) => `${mark}'s section "${mark.startsWith("PC-") ? "" : mark}" isn't in the catalogue, so its own weight isn't counted`,
).sort();
