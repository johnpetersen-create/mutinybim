import type { Measure } from "@permitzip/bim-units";
import type { BimElement, Level } from "../types";
import { axisRectangle, rectangleIntersection, measureFloorRectangles, type FloorRoomCoverageAreas, type RoomRectangle } from "./rectangle-coverage";
export type { FloorRoomCoverageRegion, FloorRoomCoverageAreas } from "./rectangle-coverage";

const MAX_ROOMS = 64;

export interface FloorRoomCoverageExclusion {
  readonly roomId: string;
  readonly code: "missing" | "unsupported" | "open" | "other_level" | "outside";
  readonly reason: string;
}

export type FloorRoomCoverage =
  | { readonly status: "not_checked"; readonly slabId: string; readonly reason: string; readonly excluded: readonly FloorRoomCoverageExclusion[] }
  | {
      readonly status: "checked";
      readonly scope: "supplied_rooms_only";
      readonly slabId: string;
      readonly levelId: string;
      readonly checkedRoomIds: readonly string[];
      readonly excluded: readonly FloorRoomCoverageExclusion[];
      readonly floorArea: Measure;
      readonly coveredArea: Measure;
      readonly unclaimed: FloorRoomCoverageAreas;
      readonly overlap: FloorRoomCoverageAreas;
    };

/**
 * Plan evidence for a flat rectangular slab and explicitly named rooms.
 * The supplied lookup can be a model slice. Never search for other rooms.
 * A missing or unreadable room makes the answer unknown, not zero. Areas are
 * union areas within the slab, not per-pair sums, and do not imply a clash.
 */
export function floorRoomCoverage(find: (id: string) => BimElement | undefined, slabId: string, roomIds: readonly string[], levels: readonly Level[]): FloorRoomCoverage {
  const excluded: FloorRoomCoverageExclusion[] = [];
  const notChecked = (reason: string): FloorRoomCoverage => ({ status: "not_checked", slabId, reason, excluded });
  const slab = find(slabId);
  if (!slab) return notChecked("The slab is not in this read. Add its ID to the script's reads.");
  if (slab.kind !== "slab") return notChecked("Choose one slab to check.");
  if (slab.placement && slab.placement.kind !== "area") return notChecked("The slab's placement is not a plan area.");
  const placement = slab.placement?.kind === "area" ? slab.placement : undefined;
  const { levelIds, levelIdsByName } = coverageLevels(levels);
  const levelId = placement?.levelId ?? levelIdsByName.get(slab.partition?.level ?? "");
  if (!levelId || !levelIds.has(levelId)) return notChecked("This slab does not have a known level.");
  const floor = axisRectangle(placement?.outline ?? slab.outline);
  if (!floor || placement?.holes?.length || placement?.slope) return notChecked("Only flat, axis-aligned rectangular slabs without holes can be checked.");
  if (roomIds.length === 0 || roomIds.length > MAX_ROOMS) return notChecked(`Supply 1 to ${MAX_ROOMS} explicitly named rooms or spaces.`);

  const checkedRoomIds: string[] = [];
  const rooms: RoomRectangle[] = [];
  for (const id of [...new Set(roomIds)].sort()) {
    const read = coverageRoom(find, id, levelId, { levelIds, levelIdsByName });
    if ("code" in read) {
      excluded.push(read);
      continue;
    }
    const clipped = rectangleIntersection(floor, read);
    if (!clipped) {
      excluded.push({ roomId: id, code: "outside", reason: "No positive area of this room lies on the slab." });
      continue;
    }
    checkedRoomIds.push(id);
    rooms.push({ ...clipped, id });
  }
  if (excluded.some(({ code }) => code !== "other_level" && code !== "outside")) {
    return notChecked("Some supplied room outlines could not be checked. Coverage is unknown.");
  }
  const geometry = measureFloorRectangles([{ id: slabId, outline: floor, openings: [] }], rooms);
  return {
    status: "checked", scope: "supplied_rooms_only", slabId, levelId, checkedRoomIds, excluded,
    floorArea: geometry.netArea, coveredArea: geometry.coveredArea, unclaimed: geometry.unclaimed, overlap: geometry.overlap,
  };
}

/** Legacy rooms name a level. Only a unique exact native level name stands for the ID. */
export function coverageLevels(levels: readonly Level[]) {
  const levelIdsByName = new Map<string, string | undefined>();
  const levelIds = new Set<string>();
  for (const level of levels) {
    levelIds.add(level.id);
    levelIdsByName.set(level.name, levelIdsByName.has(level.name) ? undefined : level.id);
  }
  return { levelIds, levelIdsByName };
}

export function coverageRoom(find: (id: string) => BimElement | undefined, id: string, levelId: string,
  { levelIds, levelIdsByName }: ReturnType<typeof coverageLevels>): RoomRectangle | FloorRoomCoverageExclusion {
  const skip = (code: FloorRoomCoverageExclusion["code"], reason: string): FloorRoomCoverageExclusion => ({ roomId: id, code, reason });
  const room = find(id);
  if (!room) return skip("missing", "This room is not in the read. Add its ID to the script's reads.");
  if (room.kind !== "room" && room.kind !== "space") return skip("unsupported", "This record is not a room or space.");
  const bounds = room.kind === "space" ? room.bounds : undefined;
  const placement = room.kind === "room" && room.placement?.kind === "area" ? room.placement : undefined;
  const actual = room.kind === "room" ? placement?.levelId ?? levelIdsByName.get(room.partition?.level ?? "") : room.levelId;
  if (!actual || !levelIds.has(actual) || (bounds?.kind === "bounded" && bounds.levelId !== actual)) {
    return skip("unsupported", "This room's level is missing or ambiguous. Read the model's levels and check the room's level.");
  }
  if (actual !== levelId) return skip("other_level", "This room is on another level.");
  if (bounds?.kind === "bounded" && bounds.open) return skip("open", "The room is no longer closed. Its last outline is not current.");
  if (room.kind === "room" && room.placement && (!placement || placement.holes?.length || placement.slope)) {
    return skip("unsupported", "The room's placement is not a flat area without holes.");
  }
  const outline = room.kind === "room" ? placement?.outline ?? room.outline : bounds?.kind === "outline" || bounds?.kind === "bounded" ? bounds.outline : undefined;
  const shape = outline && axisRectangle(outline);
  return shape ? { ...shape, id } : skip("unsupported", "This read needs the room's own axis-aligned rectangular outline.");
}
