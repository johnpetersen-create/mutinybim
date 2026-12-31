// SPDX-License-Identifier: Apache-2.0
import { localBounds } from "@permitzip/bim-kernel";
import { ELECTRICAL_MATERIAL } from "../materials";

/** A single marked diffuser locates a site fixture's optical face. The highest
 * solid can be a bracket or finial. Multiple heads have no unique source. */
export function siteLens(solids: Parameters<typeof localBounds>[0]) {
  const lenses = solids.filter(solid => solid.material === ELECTRICAL_MATERIAL.luminaireDiffuser);
  const [lens] = lenses;
  if (!lens || lenses.length !== 1) return;
  const { min, max } = localBounds(lenses);
  return {
    minX: min[0], maxX: max[0], minY: min[1], maxY: max[1], minZ: min[2], maxZ: max[2],
    isCylinderZ: lens.kind === "cylinder" && lens.axis === "z", diffuser: true,
  };
}
