import { measure, type Measure } from "@permitzip/bim-units";
import type { BimElement, Level } from "../types";
import { coverageLevels, coverageRoom } from "./floor-coverage";
import type { Box } from "./space-geometry";
import { axisRectangle, measureFloorRectangles, type RoomRectangle, type SlabRectangle } from "./rectangle-coverage";

type LevelRole = "ordinary" | "setback" | "mezzanine" | "basement";
export interface NativeLevelCoverageSelection {
  readonly levelId: string;
  /** Caller-declared plan role, not inferred occupancy or building classification. */
  readonly role: LevelRole;
  readonly slabIds: readonly string[];
  readonly roomIds: readonly string[];
}
export interface NativeLevelCoverageRequest {
  readonly datumLevelId?: string;
  readonly levels: readonly NativeLevelCoverageSelection[];
}
interface LevelAreas {
  readonly grossFloorFootprint: Measure;
  readonly netSlabArea: Measure;
  readonly sharedSlabArea: Measure;
  readonly coveredRoomArea: Measure;
  readonly overlappingRoomArea: Measure;
  readonly unclaimedSlabArea: Measure;
}
export interface NativeLevelCoverageRow extends NativeLevelCoverageSelection, LevelAreas {
  readonly elevation: Measure;
}
export type NativeLevelCoverage =
  | { readonly state: "not_checked"; readonly reason: string; readonly ids: readonly string[] }
  | { readonly state: "checked"; readonly scope: "selected_native_level_plans"; readonly levels: readonly NativeLevelCoverageRow[];
    readonly totalsAcrossLevels: LevelAreas;
    /** Union of selected net floor footprints in plan, irrespective of how many levels cover a point. */
    readonly netPlanProjection: Measure };

const roles = new Set<LevelRole>(["ordinary", "setback", "mezzanine", "basement"]);
const unique = (ids: readonly string[]) => ids.every((id) => typeof id === "string" && !!id.trim()) && new Set(ids).size === ids.length;
const sameBox = (a: Box, b: Box) =>
  a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY;
const contained = (outer: Box, inside: Box) =>
  outer.minX <= inside.minX && outer.minY <= inside.minY && outer.maxX >= inside.maxX && outer.maxY >= inside.maxY;
const length = (value: number) => measure("length", value, "mm");

export function nativeLevelCoverage(find: (id: string) => BimElement | undefined, levels: readonly Level[],
  input: NativeLevelCoverageRequest): NativeLevelCoverage {
  const stop = (reason: string, ids: readonly string[] = []): NativeLevelCoverage => ({ state: "not_checked", reason, ids });
  if (!input.levels.length || input.levels.length > 8 || !unique(input.levels.map((row) => row.levelId)) ||
    input.levels.some((row) => !roles.has(row.role) || !row.slabIds.length || row.slabIds.length > 8 || row.roomIds.length > 64 ||
      !unique(row.slabIds) || !unique(row.roomIds)) ||
    !unique(input.levels.flatMap((row) => row.slabIds)) || !unique(input.levels.flatMap((row) => row.roomIds))) {
    return stop("Choose up to eight distinct native levels, each with a role, up to eight slabs and up to sixty-four named spaces. Do not list a slab or space twice.");
  }
  const lookup = coverageLevels(levels);
  const known = new Map<string, Level>(levels.map((level) => [level.id, level]));
  const datum = input.datumLevelId === undefined ? undefined : known.get(input.datumLevelId);
  if ((input.datumLevelId !== undefined || input.levels.some((row) => row.role === "basement")) &&
    (!datum || !Number.isFinite(datum.elevationMm))) {
    return stop("Name a readable native datum level before checking a declared basement.");
  }

  const rows: NativeLevelCoverageRow[] = [];
  const projection: SlabRectangle[] = [];
  const heights = new Set<number>();
  for (const row of input.levels) {
    const level = known.get(row.levelId);
    if (!level || !Number.isFinite(level.elevationMm) || heights.has(level.elevationMm)) {
      return stop("Selected levels must have distinct readable native elevations. Overlapping level datums cannot produce a total.", [row.levelId]);
    }
    heights.add(level.elevationMm);
    if (row.role === "basement" && datum && level.elevationMm >= datum.elevationMm) {
      return stop("The declared basement must lie below the supplied native datum.", [row.levelId, datum.id]);
    }
    const floors: SlabRectangle[] = [];
    for (const id of row.slabIds) {
      const slab = find(id);
      const placement = slab?.kind === "slab" && slab.placement?.kind === "area" ? slab.placement : undefined;
      const outline = placement && axisRectangle(placement.outline);
      const physical = slab?.kind === "slab" ? axisRectangle(slab.outline) : undefined;
      if (!placement || !outline || !physical || !sameBox(outline, physical) || placement.levelId !== level.id ||
        placement.slope || placement.offsetMm !== 0 || (placement.holes?.length ?? 0) > 8) {
        return stop("Each slab must be a readable flat native rectangle at its exact level datum, with up to eight rectangular openings.", [id]);
      }
      const openings = (placement.holes ?? []).map(axisRectangle);
      if (!openings.every((hole): hole is Box => hole !== undefined && contained(outline, hole))) {
        return stop("A slab opening is unsupported or lies outside its own slab.", [id]);
      }
      floors.push({ id, outline, openings });
    }
    const rooms: RoomRectangle[] = [];
    for (const id of row.roomIds) {
      const room = coverageRoom(find, id, row.levelId, lookup);
      if ("code" in room) return stop(room.reason, [row.levelId, id]);
      rooms.push(room);
    }
    const result = measureFloorRectangles(floors, rooms);
    rows.push({ ...row, elevation: length(level.elevationMm), grossFloorFootprint: result.grossArea, netSlabArea: result.netArea,
      sharedSlabArea: result.slabOverlapArea, coveredRoomArea: result.coveredArea, overlappingRoomArea: result.overlap.area,
      unclaimedSlabArea: result.unclaimed.area });
    projection.push(...floors);
  }
  const total = (key: keyof LevelAreas) => measure("area", rows.reduce((acc, row) => acc + row[key].value, 0), "m2");
  return { state: "checked", scope: "selected_native_level_plans", levels: rows, totalsAcrossLevels: {
    grossFloorFootprint: total("grossFloorFootprint"), netSlabArea: total("netSlabArea"), sharedSlabArea: total("sharedSlabArea"),
    coveredRoomArea: total("coveredRoomArea"), overlappingRoomArea: total("overlappingRoomArea"), unclaimedSlabArea: total("unclaimedSlabArea"),
  }, netPlanProjection: measureFloorRectangles(projection, []).netArea };
}
