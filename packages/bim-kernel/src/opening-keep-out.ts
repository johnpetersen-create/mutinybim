import { classClearancesOf, type ClassClearanceZone } from "./kinds/class-clearances-point";
import { activeClassRegistry } from "./registry";
import { derivedZonesOfHost } from "./spaces/derived-zones";
import type { ModelState, Opening, Vec2 } from "./types";

/** A pack derives fixed rectangular zones using the same rule as authored spatial reservations. */
export const OPENING_KEEP_OUT_RULE = "opening.keep_out";

export function openingKeepOutZones(model: ModelState, opening: Opening): readonly ClassClearanceZone[] {
  const fromClass = classClearancesOf(model, opening, activeClassRegistry());
  const seen = new Set(fromClass.map((z) => z.id));
  const out: ClassClearanceZone[] = [...fromClass];
  for (const region of derivedZonesOfHost(model, opening, OPENING_KEEP_OUT_RULE)) {
    if (seen.has(region.clearanceId)) continue;
    const [a, b, c, d] = region.outline;
    if (!a || !b || !c || !d || region.outline.length !== 4) throw new Error("Expected a rectangular opening keep-out.");
    const corners: readonly [Vec2, Vec2, Vec2, Vec2] = [a, b, c, d];
    out.push({
      id: region.clearanceId,
      name: region.name,
      ...(region.cite ? { cite: region.cite } : {}),
      corners,
      bottomMm: region.bottomMm,
      topMm: region.topMm,
    });
  }
  return out;
}
