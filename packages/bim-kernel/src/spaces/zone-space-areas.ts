import type { BimElement, Vec2 } from "../types";
import { polygonOverlapAreaMm2 } from "./analytical-boundaries";
import { boxOf, MM2_PER_M2, outlineAreaMm2, outlineFault, spaceOutlines, type Box } from "./space-geometry";
import { zoneBoundsOf } from "./zone-bounds";

export interface ZoneSpaceArea {
  readonly id: string;
  readonly areaM2: number;
  /** The space's declared use. A name or number alone never establishes a use. */
  readonly category: string;
}

export type ZoneSpaceAreas =
  | { readonly zoneId: string; readonly areaM2: number; readonly spaces: readonly ZoneSpaceArea[] }
  | { readonly zoneId: string; readonly reason: string; readonly spaces: readonly [] };

type Footprint = { id: string; box: Box; outline: readonly Vec2[] };

/**
 * Strict area rollup for consumers that cannot use a partial zone. Walk only
 * its explicit members. Report every dependency, including missing elements,
 * so an incremental reader can invalidate the result on repair.
 *
 * A sum of measured floors is a geometric quantity. Which spaces belong in
 * the requested scope remains a choice of the caller.
 */
export function measureZoneSpaceAreas(
  elements: Readonly<Record<string, BimElement>>,
  zoneId: string,
  depend?: (id: string, element: BimElement | undefined) => void,
): ZoneSpaceAreas {
  const read = (id: string) => {
    const el = elements[id];
    depend?.(id, el);
    return el;
  };
  const fail = (reason: string): ZoneSpaceAreas => ({ zoneId, reason, spaces: [] });
  const zone = read(zoneId);
  if (zone?.kind !== "zone") return fail(`Zone ${zoneId} is missing.`);
  const bounds = zoneBoundsOf(zone);
  if (bounds.kind !== "spaces" || !bounds.spaceIds.length) return fail(`Zone ${zoneId} needs an explicit set of spaces.`);
  const seen = new Set<string>();
  const spaces: ZoneSpaceArea[] = [];
  const levels = new Map<string, Footprint[]>();
  let total = 0;
  for (const id of bounds.spaceIds) {
    if (seen.has(id)) return fail(`Zone ${zoneId} repeats space ${id}.`);
    seen.add(id);
    const space = read(id);
    if (space?.kind !== "space") return fail(`Zone ${zoneId} is missing space ${id}.`);
    if (space.bounds.kind === "bounded" && space.bounds.open) return fail(`Space ${id} has an open boundary.`);
    if (space.origin.kind === "detected" && !space.origin.accepted) return fail(`Space ${id} has not been accepted.`);
    const level = space.levelId ?? (space.bounds.kind === "bounded" ? space.bounds.levelId : undefined);
    const storey = level ? read(level) : undefined;
    if (!level || storey?.kind !== "level") return fail(`Space ${id} needs a level.`);
    if (space.bounds.kind === "bounded" && space.bounds.levelId !== level) return fail(`Space ${id} has conflicting levels.`);
    if (space.bounds.kind === "rooms") {
      for (const roomId of space.bounds.roomIds) {
        if (seen.has(roomId)) return fail(`Zone ${zoneId} counts room ${roomId} twice.`);
        seen.add(roomId);
        const room = read(roomId);
        if (room?.kind !== "room") return fail(`Space ${id} is missing room ${roomId}.`);
        const wrongLevel = room.placement?.kind === "area" ? room.placement.levelId !== level : room.partition?.level && room.partition.level !== storey.name;
        if (wrongLevel) return fail(`Room ${roomId} and space ${id} are on different levels.`);
      }
    }
    // Measure exactly the geometry used for overlap checks. A room's
    // recorded area may be rounded, imported or from an earlier boundary.
    let areaM2 = 0;
    const floor = levels.get(level) ?? [];
    levels.set(level, floor);
    for (const outline of spaceOutlines(elements, space)) {
      if (outlineFault(outline)) return fail(`Space ${id} has an invalid outline.`);
      areaM2 += outlineAreaMm2(outline) / MM2_PER_M2;
      floor.push({ id, box: boxOf(outline), outline });
    }
    if (!Number.isFinite(areaM2) || areaM2 <= 0) return fail(`Space ${id} has no measurable floor area.`);
    spaces.push({ id, areaM2, category: space.use?.useId ?? "" });
    total += areaM2;
  }
  // Sweep each level separately. Touching walls do not count as overlaps.
  for (const floor of levels.values()) {
    floor.sort((a, b) => a.box.minX - b.box.minX);
    for (const [i, a] of floor.entries()) {
      for (let j = i + 1; j < floor.length; j++) {
        const b = floor[j];
        if (!b || b.box.minX >= a.box.maxX) break;
        if (b.box.minY >= a.box.maxY || b.box.maxY <= a.box.minY) continue;
        if (polygonOverlapAreaMm2(a.outline, b.outline) > 1e-6) return fail(`Zone ${zoneId} counts overlapping floor area in ${a.id} and ${b.id}.`);
      }
    }
  }
  return { zoneId, areaM2: total, spaces };
}
