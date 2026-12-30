// SPDX-License-Identifier: Apache-2.0
import { openingHoleSpan, PLAIN_OPENING_TYPES } from "../hosting/rows";
import { SAME_FLOOR_MM, siteLevelOf, withoutOldCopies } from "../levels";
import { elementsOfKind } from "../store";
import type { BimElement, Vec2, Wall } from "../types";
import { boxOf, spaceOutlines, type Box } from "./space-geometry";

/** One storey in project coordinates (mm). Presence is never part of the model. */
export interface WalkMapFloor {
  readonly name: string;
  readonly elevationMm: number;
  readonly bounds: Box;
  readonly floors: readonly (readonly Vec2[])[];
  readonly rooms: readonly (readonly Vec2[])[];
  /** Wall runs with gaps at doors. */
  readonly walls: readonly (readonly [Vec2, Vec2])[];
}

type Elements = Readonly<Record<string, BimElement>>;
type Gap = ReturnType<typeof openingHoleSpan>;
type Paths = { floors: (readonly Vec2[])[]; rooms: (readonly Vec2[])[]; walls: [Vec2, Vec2][] };

function wallRuns(wall: Wall, doors: Gap[], runs: Paths["walls"]) {
  const { start, end } = wall;
  const dx = end.x - start.x, dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (!length) return;
  const at = (s: number) => ({ x: start.x + dx * s / length, y: start.y + dy * s / length });
  let from = 0;
  for (const door of doors.sort((a, b) => a.a - b.a)) {
    const to = Math.min(length, door.a);
    if (to > from) runs.push([at(from), at(to)]);
    from = Math.max(from, door.b);
  }
  if (from < length) runs.push([from ? at(from) : start, end]);
}

type Storey = { elevationMm: number; plan: WalkMapFloor | null };

/** Group once per drawn revision, using the same room and slab outlines as walkStart. */
function plans(elements: Elements): Storey[] {
  const levels = withoutOldCopies(elementsOfKind(elements, "level")).sort((a, b) => a.elevationMm - b.elevationMm);
  const ground = siteLevelOf(levels) ?? { name: "Floor plan", elevationMm: 0 };
  const byName = new Map<string, Paths>();
  const storeys: (Paths & { name: string; elevationMm: number })[] = [];
  for (const level of levels.length ? levels : [ground]) {
    let floor = storeys.at(-1);
    if (!floor || level.elevationMm - floor.elevationMm >= SAME_FLOOR_MM) {
      floor = { name: level.name, elevationMm: level.elevationMm, floors: [], rooms: [], walls: [] };
      storeys.push(floor);
    }
    byName.set(level.name, floor);
    if ("id" in level) byName.set(level.id, floor);
  }
  const doors = new Map<string, Gap[]>();
  for (const opening of elementsOfKind(elements, "opening")) {
    if (opening.openingType !== "door" && !PLAIN_OPENING_TYPES.includes(opening.openingType)) continue;
    const hole = openingHoleSpan(opening, elements);
    if (hole.lo > 100) continue;
    const cuts = doors.get(opening.hostId) ?? [];
    cuts.push(hole);
    doors.set(opening.hostId, cuts);
  }
  for (const el of elementsOfKind(elements, "slab", "room", "space", "wall")) {
    const ref = (el.kind === "space" && el.levelId) || el.partition?.level;
    const floor = (ref && byName.get(ref)) || byName.get(ground.name);
    if (!floor) continue;
    if (el.kind === "wall") wallRuns(el, doors.get(el.id) ?? [], floor.walls);
    else if (el.kind === "space") {
      // A space made of rooms already has their outlines.
      if (el.bounds.kind !== "rooms") floor.rooms.push(...spaceOutlines(elements, el));
    } else if (el.outline.length >= 3) (el.kind === "room" ? floor.rooms : floor.floors).push(el.outline);
  }
  // Keep empty landings in the elevation search. A missing plan must not
  // show another floor's walls or put the walker in a room above or below.
  return storeys.map((floor) => {
    const bounds = boxOf([...floor.floors, ...floor.rooms, ...floor.walls].flat());
    return { elevationMm: floor.elevationMm, plan: Number.isFinite(bounds.minX) ? { ...floor, bounds } : null };
  });
}

const cached = new WeakMap<Elements, Storey[]>();

/** Stay downstairs on a stair until the feet reach the landing. Allow 100 mm for finishes and small steps. */
export function walkMapAt(elements: Elements, feetMm: number): WalkMapFloor | null {
  let floors = cached.get(elements);
  if (!floors) {
    floors = plans(elements);
    cached.set(elements, floors);
  }
  let lo = 0, hi = floors.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const floor = floors[mid];
    if (floor && floor.elevationMm <= feetMm + 100) lo = mid + 1;
    else hi = mid;
  }
  return floors[lo - 1]?.plan ?? null;
}
