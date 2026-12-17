import { measureZoneSpaceAreas, type BimElement, type PartInstance, type ZoneSpaceArea } from "@permitzip/bim-kernel";

export const NODE_DEMAND_ZONE_KEY = "electrical.demand_area_zone";

export interface LinkedDemandArea {
  readonly zoneId: string;
  readonly areaM2?: number;
  readonly reason?: string;
  readonly spaces: readonly ZoneSpaceArea[];
}

/** Resolve only the zone named by the equipment. Never infer a dwelling from nearby rooms. */
export function resolveLinkedArea(
  elements: Readonly<Record<string, BimElement>>,
  part: Pick<PartInstance, "values">,
  deps: Array<readonly [string, BimElement | undefined]>,
): LinkedDemandArea | null {
  const value = part.values[NODE_DEMAND_ZONE_KEY];
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !value.trim()) return { zoneId: "", reason: "Select a zone containing the spaces served by this equipment.", spaces: [] };
  return measureZoneSpaceAreas(elements, value.trim(), (id, el) => deps.push([id, el]));
}
