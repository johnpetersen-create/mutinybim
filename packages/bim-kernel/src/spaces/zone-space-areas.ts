import { isLiveElement } from "../store";
import type { BimElement, Vec2 } from "../types";
import { polygonOverlapAreaMm2 } from "./analytical-boundaries";
import { boxOf, MM2_PER_M2, outlineAreaMm2, outlineFault, spaceOutlines, type Box } from "./space-geometry";
import { ancestorsOf } from "./nesting";
import type { Space } from "./types";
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
type Floors = Map<number | string, Footprint[]>;
type GroupBy = "elevation" | "level";

function floorLevel(space: Space) {
  return space.levelId ?? (space.bounds.kind === "bounded" ? space.bounds.levelId : undefined);
}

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
  if (!isLiveElement(zone) || zone.kind !== "zone") return fail(`Zone ${zoneId} is missing.`);
  const bounds = zoneBoundsOf(zone);
  if (bounds.kind !== "spaces" || !bounds.spaceIds.length) return fail(`Zone ${zoneId} needs an explicit set of spaces.`);
  const seen = new Set<string>();
  const spaces: ZoneSpaceArea[] = [];
  const levels: Floors = new Map();
  let total = 0;
  for (const id of bounds.spaceIds) {
    if (seen.has(id)) return fail(`Zone ${zoneId} repeats space ${id}.`);
    seen.add(id);
    const space = read(id);
    if (!isLiveElement(space) || space.kind !== "space") return fail(`Zone ${zoneId} is missing space ${id}.`);
    const areaM2 = measureFloor(elements, space, levels, read, "elevation", { seen, zoneId });
    if (typeof areaM2 === "string") return fail(areaM2);
    spaces.push({ id, areaM2, category: space.use?.useId ?? "" });
    total += areaM2;
  }
  for (const { a, b } of overlaps(levels)) return fail(`Zone ${zoneId} counts overlapping floor area in ${a} and ${b}.`);
  return { zoneId, areaM2: total, spaces };
}

type Elements = Readonly<Record<string, BimElement>>;

function measureFloor(
  elements: Elements,
  space: Space,
  levels: Floors,
  read: (id: string) => BimElement | undefined,
  groupBy: GroupBy,
  scope?: { seen: Set<string>; zoneId: string },
): number | string {
  const { id } = space;
  if (space.bounds.kind === "bounded" && space.bounds.open) return `Space ${id} has an open boundary.`;
  if (space.origin.kind === "detected" && !space.origin.accepted) return `Space ${id} has not been accepted.`;
  const level = floorLevel(space);
  const storey = level ? read(level) : undefined;
  if (!level || !isLiveElement(storey) || storey.kind !== "level") return `Space ${id} needs a level.`;
  if (space.bounds.kind === "bounded" && space.bounds.levelId !== level) return `Space ${id} has conflicting levels.`;
  if (space.bounds.kind === "rooms") {
    for (const roomId of space.bounds.roomIds) {
      if (scope?.seen.has(roomId)) return `Zone ${scope.zoneId} counts room ${roomId} twice.`;
      scope?.seen.add(roomId);
      const room = read(roomId);
      if (!isLiveElement(room) || room.kind !== "room") return `Space ${id} is missing room ${roomId}.`;
      const wrongLevel = room.placement?.kind === "area" ? room.placement.levelId !== level : room.partition?.level && room.partition.level !== storey.name;
      if (wrongLevel) return `Room ${roomId} and space ${id} are on different levels.`;
    }
  }
  // Measure exactly the geometry used for overlap checks. A room's
  // recorded area may be rounded, imported or from an earlier boundary.
  let areaM2 = 0;
  // Different levels can describe the same floor plane. Volume compares
  // different levels separately, using the full height of each space.
  const key = groupBy === "elevation" && Number.isFinite(storey.elevationMm) ? storey.elevationMm : level;
  const floor = levels.get(key) ?? [];
  levels.set(key, floor);
  for (const outline of spaceOutlines(elements, space)) {
    if (outlineFault(outline)) return `Space ${id} has an invalid outline.`;
    areaM2 += outlineAreaMm2(outline) / MM2_PER_M2;
    floor.push({ id, box: boxOf(outline), outline });
  }
  if (!Number.isFinite(areaM2) || areaM2 <= 0) return `Space ${id} has no measurable floor area.`;
  return areaM2;
}

// A converted height (9 * 304.8) can differ from the entered value (2743.2)
// by one floating-point step. Use the same tolerance for areas and volumes.
function elevationNoise(a: number, b: number) {
  return Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
}

function* floorGroups(levels: Floors) {
  // Keep level IDs independent for volume and for floors without an elevation.
  const planes: [number, Footprint[]][] = [];
  for (const [key, floor] of levels) {
    if (typeof key === "string") yield floor;
    else planes.push([key, floor]);
  }
  planes.sort(([a], [b]) => a - b);
  let group: [number, Footprint[]] | undefined;
  for (const plane of planes) {
    if (group && plane[0] - group[0] <= elevationNoise(plane[0], group[0])) {
      for (const item of plane[1]) group[1].push(item);
    } else {
      if (group) yield group[1];
      group = plane;
    }
  }
  if (group) yield group[1];
}

function* overlaps(levels: Floors, compare?: (a: string, b: string) => boolean) {
  // Sweep each group separately. Touching walls do not count as overlaps.
  for (const floor of floorGroups(levels)) {
    floor.sort((a, b) => a.box.minX - b.box.minX);
    for (const [i, a] of floor.entries()) {
      for (let j = i + 1; j < floor.length; j++) {
        const b = floor[j];
        if (!b || b.box.minX >= a.box.maxX) break;
        if (b.box.minY >= a.box.maxY || b.box.maxY <= a.box.minY) continue;
        if (compare && !compare(a.id, b.id)) continue;
        const mm2 = polygonOverlapAreaMm2(a.outline, b.outline);
        if (mm2 > 1e-6) yield { a: a.id, b: b.id, mm2 };
      }
    }
  }
}

/** Measure each selected floor once. A parent link is organizational, never
 * evidence of containment. Only a selected ancestor covering the whole
 * measured footprint on its level can stand in for a descendant. */
export function measureSelectedSpaceAreas(elements: Elements, spaces: readonly Space[]) {
  return selectedFloors(elements, spaces, new Map(), "elevation");
}

function selectedFloors(elements: Elements, spaces: readonly Space[], levels: Floors, groupBy: GroupBy) {
  const problems: string[] = [];
  const read = (id: string) => elements[id];
  const areas = new Map<string, number>();
  for (const space of spaces) {
    const { id } = space;
    if (!isLiveElement(space)) {
      problems.push(`Space ${id} is missing.`);
      continue;
    }
    if (areas.has(space.id)) {
      problems.push(`Space ${space.id} is listed twice.`);
      continue;
    }
    const area = space.bounds.kind === "none" ? `Space ${space.id} isn't drawn yet.` : measureFloor(elements, space, levels, read, groupBy);
    if (typeof area === "string") problems.push(area);
    else areas.set(space.id, area);
  }

  // Accumulate intersections across all room outlines. A self-overlap
  // invalidates the measurement even when a parent covers both rooms.
  const shared = new Map<string, Map<string, number>>();
  function add(a: string, b: string, mm2: number) {
    const neighbors = shared.get(a) ?? new Map<string, number>();
    neighbors.set(b, (neighbors.get(b) ?? 0) + mm2);
    shared.set(a, neighbors);
  }
  for (const { a, b, mm2 } of overlaps(levels)) {
    if (a === b) problems.push(`Space ${a} contains overlapping rooms.`);
    else {
      add(a, b, mm2);
      add(b, a, mm2);
    }
  }
  const counted = new Set<string>();
  const rows = spaces.map((space) => {
    const areaM2 = areas.get(space.id) ?? null;
    const neighbors = shared.get(space.id);
    const parent = areaM2 !== null && neighbors ? ancestorsOf(elements, space).find((ancestor) => {
      if (ancestor.kind !== "space" || floorLevel(ancestor) !== floorLevel(space)) return false;
      const overlap = neighbors.get(ancestor.id);
      return overlap !== undefined && Math.abs(areaM2 * MM2_PER_M2 - overlap) <= 1e-6;
    }) : undefined;
    if (!parent) counted.add(space.id);
    return { space, areaM2, insideId: parent?.id ?? null };
  });
  for (const a of counted) {
    for (const b of shared.get(a)?.keys() ?? []) {
      if (a < b && counted.has(b)) problems.push(`Spaces ${a} and ${b} cover the same floor. Check the boundaries or list only one.`);
    }
  }
  return { rows, problems };
}

/** Sum floor prisms only when their interiors are disjoint. Different level
 * IDs can share an elevation. A shared face alone has no volume. Reuse the
 * exact floor outlines and skip polygon clipping for disjoint height ranges. */
export function measureSelectedSpaceVolume(elements: Elements, spaces: readonly Space[]) {
  const levels: Floors = new Map();
  const { rows, problems } = selectedFloors(elements, spaces, levels, "level");
  const ranges = new Map<string, { level: string; bottom: number; top: number }>();
  const missingHeight: Space[] = [];
  let total = 0;
  for (const { space, areaM2, insideId } of rows) {
    if (insideId !== null) problems.push(`Space ${space.id} is inside ${insideId}. List only one for room volume.`);
    const height = space.ceilingHeightMm;
    if (height === undefined || !Number.isFinite(height) || height <= 0) {
      missingHeight.push(space);
      continue;
    }
    if (areaM2 === null) continue;
    const level = floorLevel(space);
    const storey = level && elements[level];
    if (!level || !storey || storey.kind !== "level" || !Number.isFinite(storey.elevationMm + height)) {
      problems.push(`Space ${space.id} needs a level elevation.`);
      continue;
    }
    ranges.set(space.id, { level, bottom: storey.elevationMm, top: storey.elevationMm + height });
    total += areaM2 * (height / 1000);
  }
  if (levels.size > 1 && !problems.length && !missingHeight.length) {
    const all = new Map([["all", [...levels.values()].flat()]]);
    for (const { a, b } of overlaps(all, (i, j) => {
      const x = ranges.get(i), y = ranges.get(j);
      if (!x || !y || x.level === y.level) return false;
      const lower = Math.max(x.bottom, y.bottom);
      const upper = Math.min(x.top, y.top);
      return upper - lower > elevationNoise(lower, upper);
    })) {
      problems.push(`Spaces ${a} and ${b} overlap in height and plan. Check the level elevations and ceilings.`);
      break;
    }
  }
  if (!Number.isFinite(total)) problems.push("Space volume is outside the supported range.");
  return { volumeM3: problems.length || missingHeight.length ? null : total, problems, missingHeight };
}
