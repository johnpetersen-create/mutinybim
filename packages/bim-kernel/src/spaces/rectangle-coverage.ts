import { measure, type Measure } from "@permitzip/bim-units";
import type { Vec2 } from "../types";
import { boxOf, type Box } from "./space-geometry";

const MAX_REGIONS_PER_KIND = 64;
export const rectangleArea = (mm2: number): Measure => measure("area", mm2, "mm2");
const point = (x: number, y: number) => ({ x: measure("length", x, "mm"), y: measure("length", y, "mm") });

export interface FloorRoomCoverageRegion {
  readonly min: { readonly x: Measure; readonly y: Measure };
  readonly max: { readonly x: Measure; readonly y: Measure };
  /** Horizontal plan area, even on a sloped slab. */
  readonly area: Measure;
  /** This region's area on the slab's own sloped face. Present only for a sloped slab. */
  readonly surfaceArea?: Measure;
  readonly roomIds: readonly string[];
  /** The region's true plan outline when it is not the box from min to max. */
  readonly outline?: readonly { readonly x: Measure; readonly y: Measure }[];
}
export interface FloorRoomCoverageAreas {
  readonly area: Measure;
  /** Exact number of sweep regions, even if only some fit in the report. */
  readonly regionCount: number;
  readonly regions: readonly FloorRoomCoverageRegion[];
}

export function axisRectangle(outline: readonly Vec2[]): Box | undefined {
  if (outline.length !== 4 || !outline.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) return;
  const box = boxOf(outline);
  const size = (box.maxX - box.minX) * (box.maxY - box.minY);
  if (!(size > 0) || !Number.isFinite(size)) return;
  const corners = outline.map(({ x, y }, i) => {
    const next = outline[(i + 1) % outline.length];
    if (!next) throw new Error("An outline is missing a corner.");
    if ((x === next.x) === (y === next.y)) return -1;
    if ((x !== box.minX && x !== box.maxX) || (y !== box.minY && y !== box.maxY)) return -1;
    return (x === box.maxX ? 2 : 0) + (y === box.maxY ? 1 : 0);
  });
  return !corners.includes(-1) && new Set(corners).size === 4 ? box : undefined;
}

export function rectangleIntersection(a: Box, b: Box): Box | undefined {
  const minX = Math.max(a.minX, b.minX), minY = Math.max(a.minY, b.minY);
  const maxX = Math.min(a.maxX, b.maxX), maxY = Math.min(a.maxY, b.maxY);
  return minX < maxX && minY < maxY ? { minX, minY, maxX, maxY } : undefined;
}

export interface RoomRectangle extends Box { readonly id: string }
export interface SlabRectangle { readonly id: string; readonly outline: Box; readonly openings: readonly Box[] }
type RectRole = "slab" | "opening" | "room";
interface Rect extends Box { readonly id: string; readonly role: RectRole }
interface StripEvent { readonly y: number; readonly start: boolean; readonly rect: Rect }

/** Shared strip sweep for one or more slab rectangles, with holes owned by the slab that declares them. */
export function measureFloorRectangles(floors: readonly SlabRectangle[], rooms: readonly RoomRectangle[]) {
  const rectangles: Rect[] = [...floors.flatMap(({ id, outline, openings }): Rect[] =>
    [{ ...outline, id, role: "slab" }, ...openings.map((box): Rect => ({ ...box, id, role: "opening" }))]),
  ...rooms.map((box): Rect => ({ ...box, role: "room" }))];
  const xs = [...new Set(rectangles.flatMap((r) => [r.minX, r.maxX]))].sort((a, b) => a - b);
  const unclaimed: FloorRoomCoverageRegion[] = [], overlap: FloorRoomCoverageRegion[] = [];
  let grossMm2 = 0, netMm2 = 0, slabOverlapMm2 = 0, unclaimedMm2 = 0, overlapMm2 = 0, coveredMm2 = 0, unclaimedCount = 0, overlapCount = 0;
  for (const [i, x1] of xs.entries()) {
    const x0 = xs[i - 1];
    if (x0 === undefined) continue;
    const events: StripEvent[] = rectangles.filter((r) => r.minX <= x0 && x1 <= r.maxX)
      .flatMap((rect) => [{ y: rect.minY, start: true, rect }, { y: rect.maxY, start: false, rect }]);
    events.sort((a, b) => a.y - b.y);
    const active = new Set<string>();
    const nets = new Map<string, number>();
    let outerCount = 0, solidCount = 0, at = 0;
    for (let lowest = events[at]; lowest; lowest = events[at]) {
      const y0 = lowest.y;
      for (let event = events[at]; event?.y === y0; event = events[++at]) {
        const { rect, start } = event;
        if (rect.role === "room") {
          if (start) active.add(rect.id);
          else active.delete(rect.id);
          continue;
        }
        const sign = start ? 1 : -1;
        if (rect.role === "slab") outerCount += sign;
        const before = nets.get(rect.id) ?? 0;
        const after = before + (rect.role === "opening" ? -sign : sign);
        nets.set(rect.id, after);
        solidCount += Number(after > 0) - Number(before > 0);
      }
      const y1 = events[at]?.y;
      if (y1 === undefined || !outerCount) continue;
      const mm2 = (x1 - x0) * (y1 - y0);
      grossMm2 += mm2;
      if (!solidCount) continue;
      netMm2 += mm2;
      if (solidCount > 1) slabOverlapMm2 += mm2;
      if (active.size === 0) {
        unclaimedCount++;
        unclaimedMm2 += mm2;
        if (unclaimed.length < MAX_REGIONS_PER_KIND) {
          unclaimed.push({ min: point(x0, y0), max: point(x1, y1), area: rectangleArea(mm2), roomIds: [] });
        }
      } else {
        coveredMm2 += mm2;
        if (active.size > 1) {
          overlapCount++;
          overlapMm2 += mm2;
          if (overlap.length < MAX_REGIONS_PER_KIND) {
            overlap.push({ min: point(x0, y0), max: point(x1, y1), area: rectangleArea(mm2), roomIds: [...active].sort() });
          }
        }
      }
    }
  }
  return {
    grossArea: rectangleArea(grossMm2), netArea: rectangleArea(netMm2), slabOverlapArea: rectangleArea(slabOverlapMm2),
    coveredArea: rectangleArea(coveredMm2),
    unclaimed: { area: rectangleArea(unclaimedMm2), regionCount: unclaimedCount, regions: unclaimed },
    overlap: { area: rectangleArea(overlapMm2), regionCount: overlapCount, regions: overlap },
  };
}
