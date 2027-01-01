// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, loadAnchorOf, loadPointQuantities, type ModelState } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { resolveSpaceDesignOutdoorAir, resolveSpaceInternalLoads, type SpaceDesignOutdoorAir } from "../internal-loads";

/** Use the same ventilation result and project rates as the thermal export.
 * A generic occupancy estimate does not establish a mechanical intake. */
export function roomIntake(model: ModelState, spaceId: string, floorAreaM2: number): SpaceDesignOutdoorAir | undefined {
  const space = model.elements[spaceId];
  if (space?.kind !== "space" || !Number.isFinite(floorAreaM2) || floorAreaM2 <= 0) return;
  const loads = resolveSpaceInternalLoads(model, space, floorAreaM2);
  const rate = resolveSpaceDesignOutdoorAir(model, space.id, loads);
  if (rate.source !== "ashrae_default") return rate;

  // Sizing takes the larger of a fallback and the anchored rate. For a
  // terminal case retain even an authored intake below that fallback.
  let cfm = 0;
  for (const point of elementsOfKind(model.elements, "load_point")) {
    if (point.service !== "outside_air" || (point.basis === "calc" && point.source?.ref.startsWith("thermal:"))) continue;
    const anchor = loadAnchorOf(point);
    if (anchor.kind !== "space" || anchor.id !== spaceId) continue;
    const value = loadPointQuantities(model.elements, point).cfm;
    if (typeof value === "number" && value > 0) cfm += value;
  }
  if (cfm > 0) return { source: "load_point", m3PerS: convert(cfm, "cfm", "m3/s") };
  return undefined;
}
