// SPDX-License-Identifier: Apache-2.0

import { EXPORT_TARGET_POINT } from "@permitzip/bim-kernel/formats";
import { PACK_CONTRACT_VERSION, contribute, declaredPoint, definePack, type KnownPoint, type Pack, type PackManifest } from "@permitzip/bim-pack/runtime";
import { THERMAL_EPJSON_EXPORT_TARGET } from "./epjson/compiler";
import { OCCUPANT_DIVERSITY_POINT, SEQUENCE_VENTILATION_POINT } from "./ventilation-control";

/**
 * Optional `@permitzip/bim-pack-thermal` add-on pack (permitzip/mutinybim#306).
 *
 * Contributes the deterministic `thermal.epjson` writer to `EXPORT_TARGET_POINT`
 * with zero cross-pack coupling (depends only on `@permitzip/bim-kernel`,
 * `@permitzip/bim-pack`, and `@permitzip/bim-units`).
 */

export const THERMAL_PACK_ID = "thermal";

export const THERMAL_MANIFEST: PackManifest = {
  id: THERMAL_PACK_ID,
  name: "Thermal & Energy",
  version: "0.2.0",
  kernel: `^${PACK_CONTRACT_VERSION}`,
  description:
    'Deterministic epJSON 26.1 export for "EnergyPlus version 26.x" software, structural epJSON validation, pluggable WASM/HTTP EnergyPlus solvers, a built-in quick estimate of design-day loads, and calculated HVAC load_point writeback.',
};

export const THERMAL_PACK: Pack = definePack(THERMAL_MANIFEST, [
  contribute(EXPORT_TARGET_POINT, [THERMAL_EPJSON_EXPORT_TARGET]),
]);

/** The points other packs answer a unit's control settings and occupant diversity at; pass to `runPackConformance` as `points`. */
export const THERMAL_POINTS: readonly KnownPoint[] = [
  declaredPoint(SEQUENCE_VENTILATION_POINT, (items) => items.flatMap((r) => [
    ...(typeof r.read === "function" ? [] : [`sequence settings reader ${r.id} has no read`]),
    ...(r.controls === undefined || typeof r.controls === "function" ? [] : [`sequence settings reader ${r.id} has a controls that isn't a function`]),
  ])),
  declaredPoint(OCCUPANT_DIVERSITY_POINT, (items) => items.flatMap((r) => (typeof r.read === "function" ? [] : [`occupant diversity reader ${r.id} has no read`]))),
];
