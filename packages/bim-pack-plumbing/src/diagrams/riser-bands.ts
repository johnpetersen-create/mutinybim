import { visitDiagramNodes, type DiagramNode, type DiagramPipe, type RiserLevel } from "@permitzip/bim-kernel";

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
 * height, the node's own level, else `levels.length` (the "No level" row) only
 * when no real levels exist; when the model has levels, an unlocated node on a
 * plotted network clamps to the lowest level rather than inventing a spurious
 * "NO LEVEL" row beneath the building.
 */
export function riserBandOf(levels: readonly RiserLevel[], z: number | undefined, levelId: string | null, toleranceMm: number = RISER_PIPE_TOLERANCE_MM): number {
  const lowest = Math.max(0, levels.length - 1);
  if (z === undefined) {
    const i = levels.findIndex((l) => l.id === levelId);
    if (i >= 0) return i;
    return levels.length > 0 ? lowest : 0;
  }
  const floor = levels[lowest];
  if (!floor || z < floor.elevationMm) return lowest;
  for (let i = 0; i < levels.length; i++) if ((levels[i] as RiserLevel).elevationMm <= z + toleranceMm) return i;
  return lowest;
}

const GAS_SERVICES: ReadonlySet<string> = new Set(["natural_gas", "propane"]);
const WATER_SERVICES: ReadonlySet<string> = new Set(["domestic_cold_water", "domestic_hot_water", "domestic_hot_water_return"]);

/**
 * Trim empty levels strictly below the lowest level that any plotted node or
 * pipe actually reaches, so nothing is drawn below the lowest active level.
 */
export function trimRiserLevelsBelow(
  levels: readonly RiserLevel[],
  roots: readonly DiagramNode[],
  pipes: readonly DiagramPipe[] = [],
  toleranceMm: number = RISER_PIPE_TOLERANCE_MM,
): RiserLevel[] {
  if (levels.length <= 1 || roots.length === 0) return [...levels];
  let lowestReached = -1;
  const mark = (b: number) => {
    if (b >= 0 && b < levels.length && b > lowestReached) lowestReached = b;
  };
  visitDiagramNodes({ roots }, (n) => {
    if (n.at !== undefined) {
      const nodeTol = GAS_SERVICES.has(n.service)
        ? RISER_GAS_TOLERANCE_MM
        : WATER_SERVICES.has(n.service) && (n.role === "source" || n.role === "device")
          ? RISER_EQUIPMENT_TOLERANCE_MM
          : toleranceMm;
      mark(riserBandOf(levels, n.at.z, n.levelId, nodeTol));
    }
    if (n.levelId) {
      const i = levels.findIndex((l) => l.id === n.levelId);
      if (i >= 0) mark(i);
    }
  });
  for (const pipe of pipes) {
    const pipeTol = GAS_SERVICES.has(pipe.systemKind) ? RISER_GAS_TOLERANCE_MM : toleranceMm;
    mark(riserBandOf(levels, Math.min(pipe.a.z, pipe.b.z), null, pipeTol));
  }
  if (lowestReached < 0 || lowestReached >= levels.length - 1) return [...levels];
  return levels.slice(0, lowestReached + 1);
}
