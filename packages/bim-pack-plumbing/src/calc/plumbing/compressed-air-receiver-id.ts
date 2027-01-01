// SPDX-License-Identifier: Apache-2.0
/**
 * Shared identity constants for `plumbing.compressed_air_receiver` so the calc
 * plugin, its pinned hand-worked reference cases, and the live calculation sheet
 * block never drift or introduce circular imports.
 */
export const COMPRESSED_AIR_RECEIVER_CALC_ID = "plumbing.compressed_air_receiver" as const;
export const COMPRESSED_AIR_RECEIVER_CALC_VERSION = "1.0.0" as const;
export const COMPRESSED_AIR_RECEIVER_SHEET_ID = COMPRESSED_AIR_RECEIVER_CALC_ID;
