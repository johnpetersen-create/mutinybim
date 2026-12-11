import type { BimElement, Level, Wall } from "../types";
import type { ImportProduct } from "./types";

/**
 * The wall a door or window sits inside, when the file doesn't link it to one (no fill → opening → void chain).
 * A wall holds it when, on the same level, the middle of its body is inside the wall's body (along the wall, within
 * its thickness plus a little, and between its bottom and top), it leaves some of the wall beside it, and its own x axis, when the file gives one, runs along the wall. Exactly one
 * wall has to hold it; with none or several it stays linked with the reason. A wall that stays on the linked model
 * is only read from its box, to say so. Walls are found through a grid of plan cells, not by trying every wall.
 */

/** How far the middle of a door or window may be outside a wall's faces and still be in it (frames stand proud). */
const ACROSS_TOLERANCE_MM = 25;
/**
 * A door or window leaves at least this much of its wall beside it, both sides together. One that would take more of
 * the wall's length isn't in that wall: the wall is its frame, or another part of the same window drawn as a wall.
 */
const WALL_LEFT_MM = 50;
/** How far off the wall's line its x axis may turn and still be lined up with it. */
const ALIGN_SIN = Math.sin((5 * Math.PI) / 180);
/** Plan cells of the grid walls are filed in. */
const CELL_MM = 2000;
/** A wall's box spanning more cells than this is kept aside and tried for every door (a huge or broken shape). */
const MAX_CELLS = 400;

export const NO_HOST_IN_FILE = "the file doesn't say which wall it is in";
export const LINKED_HOST = "the wall it is in stays on the linked model";

/** The wall a door or window is in, or why none: `linked` names the one wall it is in when that wall stays linked. */
export type HostFromShape = { readonly sourceId: string; readonly wall: Wall } | { readonly reason: string; readonly linked?: string };

interface WallEntry {
  readonly product: ImportProduct;
  readonly level: Level | null;
}

export function hostFinder(
  walls: readonly ImportProduct[],
  level: (p: ImportProduct) => Level | null,
  converted: (sourceId: string) => BimElement | null,
): (opening: ImportProduct) => HostFromShape {
  let grid: Map<string, WallEntry[]> | null = null;
  const wide: WallEntry[] = [];
  const build = (): Map<string, WallEntry[]> => {
    const cells = new Map<string, WallEntry[]>();
    for (const product of walls) {
      const b = product.geometry.bounds;
      if (!b) continue;
      const entry = { product, level: level(product) };
      // A frame can stand proud of the wall, even in the next cell.
      const pad = ACROSS_TOLERANCE_MM;
      const x0 = Math.floor((b.min.x - pad) / CELL_MM);
      const x1 = Math.floor((b.max.x + pad) / CELL_MM);
      const y0 = Math.floor((b.min.y - pad) / CELL_MM);
      const y1 = Math.floor((b.max.y + pad) / CELL_MM);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) {
        wide.push(entry);
        continue;
      }
      for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
        const key = `${i},${j}`;
        const list = cells.get(key);
        if (list) list.push(entry);
        else cells.set(key, [entry]);
      }
    }
    return cells;
  };
  return (opening) => {
    const b = opening.geometry.bounds;
    const own = level(opening);
    const none = { reason: `${NO_HOST_IN_FILE}, and it isn't inside a wall on its level, lined up with it` };
    if (!b || !own) return none;
    const mid = { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2, z: (b.min.z + b.max.z) / 2 };
    const turn = opening.placement && Math.abs(opening.placement.zAxis.z) > 0.99 ? opening.placement.xAxis : null;
    grid ??= build();
    const near = [...(grid.get(`${Math.floor(mid.x / CELL_MM)},${Math.floor(mid.y / CELL_MM)}`) ?? []), ...wide];
    const holds: { sourceId: string; wall: Wall | null }[] = [];
    for (const { product, level: on } of near) {
      const w = product.geometry.bounds;
      if (!w || on?.id !== own.id) continue;
      if (mid.z < w.min.z || mid.z > w.max.z) continue;
      const record = converted(product.sourceId);
      if (record?.kind === "wall") {
        if (inWall(record, b, turn)) holds.push({ sourceId: product.sourceId, wall: record });
        continue;
      }
      // A wall that stays linked: only its box is known.
      const t = ACROSS_TOLERANCE_MM;
      if (mid.x < w.min.x - t || mid.x > w.max.x + t || mid.y < w.min.y - t || mid.y > w.max.y + t) continue;
      const alongX = w.max.x - w.min.x >= w.max.y - w.min.y;
      const length = alongX ? w.max.x - w.min.x : w.max.y - w.min.y;
      const extent = alongX ? b.max.x - b.min.x : b.max.y - b.min.y;
      if (extent < length - WALL_LEFT_MM) holds.push({ sourceId: product.sourceId, wall: null });
    }
    if (holds.length === 0) return none;
    if (holds.length > 1) return { reason: `${NO_HOST_IN_FILE}, and it is inside ${holds.length} walls, so which one isn't clear` };
    const [one] = holds;
    if (!one) return none;
    return one.wall ? { sourceId: one.sourceId, wall: one.wall } : { reason: LINKED_HOST, linked: one.sourceId };
  };
}

/** Whether a box's middle (with its turn, when known) is inside a converted wall's body, short of its whole length, and lined up with it. */
function inWall(wall: Wall, box: NonNullable<ImportProduct["geometry"]["bounds"]>, turn: { readonly x: number; readonly y: number } | null): boolean {
  const at = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 };
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return false;
  const ux = dx / length;
  const uy = dy / length;
  const along = (at.x - wall.start.x) * ux + (at.y - wall.start.y) * uy;
  const across = Math.abs(-(at.x - wall.start.x) * uy + (at.y - wall.start.y) * ux);
  if (along < 0 || along > length || across > wall.thickness / 2 + ACROSS_TOLERANCE_MM) return false;
  const extent = Math.abs((box.max.x - box.min.x) * ux) + Math.abs((box.max.y - box.min.y) * uy);
  if (extent >= length - WALL_LEFT_MM) return false;
  if (!turn) return true;
  const size = Math.hypot(turn.x, turn.y);
  return size > 0 && Math.abs(turn.x * uy - turn.y * ux) / size <= ALIGN_SIN;
}
