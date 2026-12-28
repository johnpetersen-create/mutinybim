// SPDX-License-Identifier: Apache-2.0
/**
 * Which tiles of a set pattern land whole on a flat or evenly sloped area, which are cut, and how many to order. Every
 * size, joint and allowance is the caller's: nothing here knows a product.
 */
import { areaRingsProblem } from "../placement/area-holes";
import { areaConvexPieces, connectedAreaPieces, convexIntersection, signedPolygonArea } from "../placement/area-pieces";
import { slabMaterialProblem } from "../surfaces/floor-junction-clearance";
import type { BimElement, Vec2 } from "../types";
import { wholePackages } from "./whole-packages";

export interface TilePattern {
  /** The tile's sides along and across the rows. */
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly jointMm: number;
  /** A corner of one tile, in plan. */
  readonly start: Vec2;
  /** Direction of the rows, counter-clockwise from +X. On a slope, seen square to it. */
  readonly angleDeg?: number;
  /** How far each row steps along from the last, as part of a tile and its joint: 0.5 is half. Absent: 0. */
  readonly rowOffset?: number;
  /** Extra tiles for breakage and spares, as a ratio. */
  readonly wasteRatio: number;
  readonly perBox?: number;
  /** Count cuts with a side shorter than this. */
  readonly minCutMm?: number;
}

export interface TileFace {
  /** A room's outline is taken whole: an opening in the slab under it isn't left out. */
  readonly from: "slab" | "floor_finish" | "room";
  readonly outline: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  /** Rise per unit run along `directionDeg`. */
  readonly slope?: { readonly directionDeg: number; readonly rise: number };
}

export interface TileCut {
  /** The piece's extent along and across the rows, to the nearest mm. */
  readonly lengthMm: number;
  readonly widthMm: number;
  /** False for a notched, angled or holed piece. */
  readonly rectangle: boolean;
  readonly count: number;
}

export interface TileLayout {
  readonly planM2: number;
  /** On the slope. The same as `planM2` on a flat face. */
  readonly surfaceM2: number;
  /** Laid tile, less joints. */
  readonly tileM2: number;
  readonly full: number;
  readonly cut: number;
  /** Largest count first. */
  readonly cuts: readonly TileCut[];
  /** The shortest side of any cut piece. Null with no cuts. */
  readonly smallestCutMm: number | null;
  /** Cuts with a side under `minCutMm`. Null when it isn't given. */
  readonly narrowCuts: number | null;
  /** Full and cut tiles, one new tile for each cut, before waste. */
  readonly needed: number;
  readonly order: number;
  /** Null when no box size is given. */
  readonly boxes: number | null;
}

/** Tiles in one layout. A larger area is split. */
export const MAX_TILES = 200_000;
/** Less than this along a side is rounding in the drawing, not a cut. */
const SAME_MM = 0.5;

function checked(pattern: TilePattern): Required<Pick<TilePattern, "angleDeg" | "rowOffset">> {
  const above = (n: number): boolean => Number.isFinite(n) && n > 0;
  const { lengthMm, widthMm, jointMm, start, wasteRatio, perBox, minCutMm, angleDeg = 0, rowOffset = 0 } = pattern;
  if (!above(lengthMm) || !above(widthMm)) throw new RangeError("Give the tile a length and width above 0.");
  if (!(Number.isFinite(jointMm) && jointMm >= 0 && jointMm < Math.min(lengthMm, widthMm))) throw new RangeError("The joint must be 0 or more, and narrower than the tile.");
  if (!Number.isFinite(start.x) || !Number.isFinite(start.y)) throw new RangeError("Give the point where a tile's corner starts.");
  if (!Number.isFinite(angleDeg)) throw new RangeError("The rows' direction must be a number of degrees.");
  if (!(Number.isFinite(rowOffset) && rowOffset >= 0 && rowOffset < 1)) throw new RangeError("The row offset is part of a tile, from 0 up to but not 1.");
  if (!(Number.isFinite(wasteRatio) && wasteRatio >= 0 && wasteRatio <= 10)) throw new RangeError("Waste must be 0 to 1000 %.");
  if (perBox !== undefined && !(Number.isInteger(perBox) && perBox > 0)) throw new RangeError("Tiles in a box must be a whole number above 0.");
  if (minCutMm !== undefined && !above(minCutMm)) throw new RangeError("The smallest cut must be more than 0.");
  return { angleDeg, rowOffset };
}

/** From plan to the rows' own frame, square to the face. */
function rowFrame(face: Pick<TileFace, "slope">, start: Vec2, angleDeg: number): (p: Vec2) => Vec2 {
  const turn = (angleDeg * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn);
  const slope = face.slope && face.slope.rise !== 0 ? face.slope : null;
  const down = ((slope?.directionDeg ?? 0) * Math.PI) / 180, dx = Math.cos(down), dy = Math.sin(down);
  const stretch = slope ? Math.hypot(1, slope.rise) - 1 : 0;
  return (p) => {
    const x = p.x - start.x, y = p.y - start.y;
    const more = (x * dx + y * dy) * stretch;
    const sx = x + dx * more, sy = y + dy * more;
    return { x: sx * cos + sy * sin, y: -sx * sin + sy * cos };
  };
}

const boxOf = (points: readonly Vec2[]) => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) [x0, y0, x1, y1] = [Math.min(x0, p.x), Math.min(y0, p.y), Math.max(x1, p.x), Math.max(y1, p.y)];
  return { x0, y0, x1, y1 };
};

/** Lays the pattern over the face. Throws a `RangeError` saying which input is wrong. */
export function tileLayout(face: Omit<TileFace, "from">, pattern: TilePattern): TileLayout {
  const { angleDeg, rowOffset } = checked(pattern);
  const { lengthMm: length, widthMm: width, jointMm, wasteRatio, perBox, minCutMm } = pattern;
  const problem = areaRingsProblem(face.outline, face.holes);
  if (problem) throw new RangeError(problem);
  const toRows = rowFrame(face, pattern.start, angleDeg);
  const pieces = areaConvexPieces(face.outline.map(toRows), (face.holes ?? []).map((h) => h.map(toRows))).map((ring) => ({ ring, box: boxOf(ring) }));
  const surfaceMm2 = pieces.reduce((sum, p) => sum + Math.abs(signedPolygonArea(p.ring)), 0);
  if (!(surfaceMm2 > 0 && Number.isFinite(surfaceMm2))) throw new RangeError("This area has no size to lay tile on.");

  const stepX = length + jointMm, stepY = width + jointMm;
  const all = boxOf(pieces.flatMap((p) => p.ring));
  // Incrementing an index beyond the safe integer range may never reach the next tile.
  const limit = Number.MAX_SAFE_INTEGER - 2;
  if (!Number.isFinite(length * width) || !Number.isFinite(stepX + stepY)
    || Math.max(Math.abs(all.x0), Math.abs(all.x1)) / stepX > limit
    || Math.max(Math.abs(all.y0), Math.abs(all.y1)) / stepY > limit) {
    throw new RangeError("Check the tile size and move the start closer to the area.");
  }
  if (((all.x1 - all.x0) / stepX + 2) * ((all.y1 - all.y0) / stepY + 2) > MAX_TILES) throw new RangeError(`This area takes more than ${MAX_TILES.toLocaleString("en-US")} tiles. Split it, or check the tile's size.`);

  let full = 0, cut = 0, laidMm2 = 0, smallest = Infinity, narrow = 0;
  const cuts = new Map<string, TileCut>();
  for (let row = Math.floor(all.y0 / stepY); row * stepY < all.y1; row++) {
    const y0 = row * stepY, y1 = y0 + width;
    const inRow = pieces.filter((p) => p.box.y1 > y0 && p.box.y0 < y1);
    if (inRow.length === 0) continue;
    const shift = (((row * rowOffset) % 1) + 1) % 1 * stepX;
    for (let i = Math.floor((all.x0 - shift) / stepX); i * stepX + shift < all.x1; i++) {
      const x0 = i * stepX + shift, x1 = x0 + length;
      const tile = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
      const fragments: { ring: readonly Vec2[]; area: number }[] = [];
      for (const p of inRow) {
        if (p.box.x1 <= x0 || p.box.x0 >= x1) continue;
        const ring = convexIntersection(p.ring, tile);
        const area = Math.abs(signedPolygonArea(ring));
        if (area > 0) fragments.push({ ring, area });
      }
      // An opening can separate two cuts inside a single grid cell.
      for (const group of connectedAreaPieces(fragments)) {
        const area = group.reduce((sum, part) => sum + part.area, 0);
        const b = boxOf(group.length === 1 && group[0] ? group[0].ring : group.flatMap((part) => part.ring));
        const along = b.x1 - b.x0, across = b.y1 - b.y0;
        if (Math.min(along, across) < SAME_MM) continue;
        laidMm2 += area;
        // Round the two sides independently. A small hole still needs cutting
        // even when its area is less than half a millimetre along a whole edge.
        const rectangle = along * across - area <= SAME_MM ** 2;
        if (rectangle && length - along < SAME_MM && width - across < SAME_MM) {
          full++;
          continue;
        }
        cut++;
        smallest = Math.min(smallest, along, across);
        if (minCutMm !== undefined && Math.min(along, across) < minCutMm - 1e-6) narrow++;
        const size = { lengthMm: Math.round(along), widthMm: Math.round(across), rectangle };
        const key = `${size.lengthMm}|${size.widthMm}|${size.rectangle}`;
        cuts.set(key, { ...size, count: (cuts.get(key)?.count ?? 0) + 1 });
      }
    }
  }
  const needed = full + cut, order = wholePackages(needed * (1 + wasteRatio));
  return {
    planM2: surfaceMm2 / Math.hypot(1, face.slope?.rise ?? 0) / 1e6, surfaceM2: surfaceMm2 / 1e6, tileM2: laidMm2 / 1e6, full, cut,
    cuts: [...cuts.values()].sort((a, b) => b.count - a.count || b.lengthMm * b.widthMm - a.lengthMm * a.widthMm || a.lengthMm - b.lengthMm),
    smallestCutMm: cut > 0 ? smallest : null, narrowCuts: minCutMm === undefined ? null : narrow,
    needed, order, boxes: perBox === undefined ? null : wholePackages(order / perBox),
  };
}

/** The area tile can go on: a slab or floor finish less its openings, or a room's outline. Else why it isn't known. */
export function tileFaceOf(elements: Readonly<Record<string, BimElement>>, elementId: string): TileFace | { readonly refused: string } {
  const el = elements[elementId];
  if (!el) return { refused: `${elementId} isn't in the model.` };
  if (el.kind === "slab") {
    if (slabMaterialProblem(elements, el)) return { refused: `Tile can't be laid out on ${elementId}: something hosted on it may cut it, or its outline can't be read. Draw its openings in the slab itself.` };
    const p = el.placement?.kind === "area" ? el.placement : null;
    return { from: "slab", outline: el.outline, ...(p?.holes ? { holes: p.holes } : {}), ...(p?.slope ? { slope: p.slope } : {}) };
  }
  if (el.kind === "component" && el.category === "floor_finish" && el.placement?.kind === "area") {
    const { outline, holes, slope } = el.placement;
    return { from: "floor_finish", outline, ...(holes ? { holes } : {}), ...(slope ? { slope } : {}) };
  }
  if (el.kind === "space") {
    const b = el.bounds;
    if ((b.kind !== "outline" && b.kind !== "bounded") || (b.kind === "bounded" && b.open)) return { refused: `Room ${elementId} has no closed outline.` };
    return { from: "room", outline: b.outline };
  }
  return { refused: `${elementId} isn't a slab, a room, or a floor finish drawn as an area.` };
}
