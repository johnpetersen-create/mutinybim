import type { RiserLevel } from "@permitzip/bim-kernel";

/** A pipe or fixture up to 4 ft under a floor belongs to that floor (a branch in the ceiling below the fixtures it serves). */
export const RISER_PIPE_TOLERANCE_MM = 1219;

/** Pressurized gas mains use the slab tolerance when an assigned level is unavailable. */
export const RISER_GAS_TOLERANCE_MM = 150;

/** Equipment belongs to the floor it is on: only rounding below that floor is forgiven. */
export const RISER_EQUIPMENT_TOLERANCE_MM = 1;

/**
 * The riser row a node draws on: an index into `levels` (highest first, as
 * `riserLevels` gives them). The highest level at or below `z + toleranceMm`;
 * anything below the lowest level (a service entry, meter, backflow
 * preventer or pump below grade) draws on the lowest level, which is the
 * basement when the model has one, and never on an upper floor. Without a
 * height, the node's own level, else `levels.length` (the "No level" row).
 */
export function riserBandOf(levels: readonly RiserLevel[], z: number | undefined, levelId: string | null, toleranceMm: number = RISER_PIPE_TOLERANCE_MM): number {
  if (z === undefined) {
    const i = levels.findIndex((l) => l.id === levelId);
    return i >= 0 ? i : levels.length;
  }
  const lowest = Math.max(0, levels.length - 1);
  const floor = levels[lowest];
  if (!floor || z < floor.elevationMm) return lowest;
  for (let i = 0; i < levels.length; i++) if ((levels[i] as RiserLevel).elevationMm <= z + toleranceMm) return i;
  return lowest;
}
