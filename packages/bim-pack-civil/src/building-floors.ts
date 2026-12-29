import {
  areaConvexPieces,
  convexIntersectionArea,
  distanceToOutline,
  elementLevel,
  elementsOfKind,
  isFloorAreaSlab,
  isLiveElement,
  outlineAreaMm2,
  pointInOutline,
  previewRoomFromWalls,
  roomBody,
  slabTopRange,
  structureAboveAt,
  wallSpan,
  type ElementId,
  type ModelState,
  type Slab,
  type Vec2,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-pack/runtime";

type Elements = ModelState["elements"];

/** A floor's top can sit this far from the datum of its level, or of the rooms on it (a slab recess, a dock, a topping), mm. */
const FLOOR_STEP_MM = 1000;
/** A wall no taller than this on a deck is a parapet or a curb, not a storey, mm. */
const PARAPET_MAX_MM = 1500;
/** Plan overlap below this is two edges that meet, mm². */
const MIN_OVERLAP_MM2 = 100_000;
/** How far apart a wall is sampled to see whether it runs over a slab, mm. */
const WALL_STEP_MM = 300;
/** A pad lies within this of the floor it serves, mm. */
const PAD_REACH_MM = 1000;
/** A pad is at most this share of the floor it serves. A bigger slab could be a wing with no walls yet. */
const PAD_SHARE = 0.25;
/** A wall's centreline this close to a slab's edge is on the edge, mm. */
const EDGE_MM = 25;

/** Paving, walks, lawns and beds: slabs the site is made of, never a building's floor. */
export function isSiteSlab(elements: Elements, slab: Slab): boolean {
  return !isFloorAreaSlab(elements, slab) || slab.partition?.discipline === "civil" || slab.id.startsWith("site-slab-")
    || (typeof slab.typeId === "string" && slab.typeId.startsWith("type-slab-civil"));
}

/** A slab that could be a building's floor: not a roof, and not the site's own paving, walks, lawns or beds. */
function isBuildingSlab(elements: Elements, slab: Slab): boolean {
  if (isSiteSlab(elements, slab) || !Array.isArray(slab.outline) || slab.outline.length < 3) return false;
  return !("role" in slab && slab.role === "roof");
}

/** True when a stored corner has coordinates. A damaged file can hold null in place of a whole corner. */
export function hasCoordinates(corner: unknown): corner is Vec2 {
  return typeof corner === "object" && corner !== null && "x" in corner && "y" in corner
    && Number.isFinite(corner.x) && Number.isFinite(corner.y);
}

/** True for a list of three corners or more, all with coordinates. */
export function isWholeOutline(stored: readonly Vec2[]): boolean {
  if (!Array.isArray(stored) || stored.length < 3) return false;
  // Not every(), which skips an empty slot.
  for (const corner of stored) if (!hasCoordinates(corner)) return false;
  return true;
}

interface Shape {
  readonly outline: readonly Vec2[];
  readonly areaMm2: number;
  readonly pieces: readonly (readonly Vec2[])[];
}
interface Floor extends Shape {
  readonly slab: Slab;
  readonly topMm: number;
  /** Its top above its own level, mm. */
  readonly raisedMm: number;
  /** A corner has no coordinates, so the shape is only what its other corners give. */
  readonly damaged: boolean;
}
interface RoomFloor extends Shape {
  readonly floorMm: number;
}
interface StoreyWall {
  readonly id: ElementId;
  readonly levelId?: ElementId;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly baseMm: number;
}

/** The slab with only its sound corners: the slab itself when every corner is there. */
export function withSoundCorners(slab: Slab): Slab {
  if (!Array.isArray(slab.outline)) return { ...slab, outline: [] };
  // Array.every skips holes in a sparse ring. A missing index is also a missing corner.
  for (const corner of slab.outline) {
    if (!hasCoordinates(corner)) return { ...slab, outline: slab.outline.filter(hasCoordinates) };
  }
  return slab;
}

/** The shape of an outline's sound corners. Fewer than three give a shape with no area, which nothing overlaps. */
function shapeOf(stored: readonly Vec2[]): Shape {
  const outline = stored.filter(hasCoordinates);
  return { outline, areaMm2: outlineAreaMm2(outline), pieces: outline.length >= 3 ? areaConvexPieces(outline) : [] };
}

function overlaps(a: Shape, b: Shape): boolean {
  let shared = 0;
  for (const p of a.pieces) for (const q of b.pieces) {
    shared += Math.abs(convexIntersectionArea(p, q));
    if (shared > MIN_OVERLAP_MM2) return true;
  }
  return false;
}

/** True when a wall's centreline runs over the slab, not only along its edge. */
function runsOver(wall: StoreyWall, outline: readonly Vec2[]): boolean {
  const steps = Math.max(2, Math.ceil(Math.hypot(wall.b.x - wall.a.x, wall.b.y - wall.a.y) / WALL_STEP_MM));
  let inside = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) / steps;
    const p = { x: wall.a.x + (wall.b.x - wall.a.x) * t, y: wall.a.y + (wall.b.y - wall.a.y) * t };
    if (pointInOutline(p, outline) && distanceToOutline(p, outline) > EDGE_MM && ++inside > 1) return true;
  }
  return false;
}

/** True when two outlines come within a pad's reach of each other. */
function beside(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  return a.some((p) => pointInOutline(p, b) || distanceToOutline(p, b) <= PAD_REACH_MM) || b.some((p) => distanceToOutline(p, a) <= PAD_REACH_MM);
}

/** Use the kernel's joined wall faces. Isolated walls in four directions do not enclose a floor. */
function walledIn(elements: Elements, p: Vec2, walls: readonly StoreyWall[]): boolean {
  if (walls.length < 3) return false;
  const ids = new Set(walls.map((w) => w.id));
  const levels = new Set(walls.map((w) => w.levelId));
  for (const level of levels) {
    if (level && previewRoomFromWalls(elements, level, p, (id) => ids.has(id)).ok) return true;
  }
  return false;
}

/** The middle of a shape's largest convex piece, so always inside it. */
function middleOf(shape: Shape): Vec2 {
  let best: readonly Vec2[] = shape.outline;
  let area = -1;
  for (const piece of shape.pieces) {
    const a = Math.abs(convexIntersectionArea(piece, piece));
    if (a > area) [best, area] = [piece, a];
  }
  return { x: best.reduce((s, q) => s + q.x, 0) / best.length, y: best.reduce((s, q) => s + q.y, 0) / best.length };
}

export interface BuildingSlabs {
  /** Slabs people use as floors: what gross floor area and the building's footprint count. */
  readonly floors: readonly Slab[];
  /** Pads outside the building (a door landing, a stoop, an equipment pad): hard surface, but no floor area. */
  readonly pads: readonly Slab[];
}

/**
 * Sorts a building's slabs into floors, pads and roof decks (left out of both).
 * A slab with a room, a space or a storey's walls on it, or with walls all
 * round it, is a floor. One with none of these is
 *  - a roof deck, when it covers a lower slab and either stands well above its
 *    own level, or has nothing over it and the slab below is in use;
 *  - a pad, when it is small and beside a slab at its height that is in use.
 * Any other stays a floor: a wing or a whole building drawn only as slabs so
 * far keeps its area.
 * A slab with a damaged corner is sorted by its sound corners, but never left
 * out as a roof deck: its real shape isn't known, so the caller names it.
 */
export function buildingSlabs(model: Pick<ModelState, "elements">): BuildingSlabs {
  const { elements } = model;
  // Once per element record: a site plan and every vehicle path ask for the same sort, and each slab in it traces the walls around it.
  const sorted = activePackSet().memo("civil.buildingSlabs", () => new WeakMap<Elements, BuildingSlabs>());
  const held = sorted.get(elements);
  if (held) return held;
  const slabs: Floor[] = [];
  for (const slab of elementsOfKind(elements, "slab")) {
    if (!isLiveElement(slab) || !isBuildingSlab(elements, slab)) continue;
    const shape = shapeOf(slab.outline);
    const top = slabTopRange({ ...slab, outline: shape.outline });
    const raisedMm = (top.lowMm + top.highMm) / 2;
    slabs.push({ ...shape, slab, raisedMm, damaged: shape.outline.length < slab.outline.length, topMm: (elementLevel(elements, slab)?.elevationMm ?? 0) + raisedMm });
  }
  if (slabs.length < 2) return { floors: slabs.map((s) => s.slab), pads: [] };

  const rooms: RoomFloor[] = [];
  for (const room of elementsOfKind(elements, "room")) {
    if (room.outline?.length >= 3) rooms.push({ ...shapeOf(room.outline), floorMm: (elementLevel(elements, room)?.elevationMm ?? 0) + roomBody(room).floorOffsetMm });
  }
  for (const space of elementsOfKind(elements, "space")) {
    // A space that follows rooms is already here as its rooms.
    if (space.bounds.kind !== "rooms" && "outline" in space.bounds) rooms.push({ ...shapeOf(space.bounds.outline), floorMm: elementLevel(elements, space)?.elevationMm ?? 0 });
  }
  const walls: StoreyWall[] = [];
  for (const wall of elementsOfKind(elements, "wall")) {
    const span = wallSpan(wall);
    if (span.top - span.base <= PARAPET_MAX_MM) continue;
    const level = elementLevel(elements, wall);
    walls.push({ id: wall.id, ...(level ? { levelId: level.id } : {}), a: wall.start, b: wall.end, baseMm: (level?.elevationMm ?? 0) + span.base });
  }

  const near = (a: number, b: number): boolean => Math.abs(a - b) <= FLOOR_STEP_MM;
  const used = new Set<Floor>();
  for (const s of slabs) {
    const standing = walls.filter((w) => near(w.baseMm, s.topMm));
    // With fewer than three sound corners there is no middle to look from.
    if (s.outline.length < 3) continue;
    if (rooms.some((r) => near(r.floorMm, s.topMm) && overlaps(s, r)) || standing.some((w) => runsOver(w, s.outline)) || walledIn(elements, middleOf(s), standing)) used.add(s);
  }

  const floors: Slab[] = [];
  const pads: Slab[] = [];
  for (const s of slabs) {
    if (used.has(s) || s.outline.length < 3) {
      floors.push(s.slab);
      continue;
    }
    const under = slabs.filter((o) => o.topMm < s.topMm - FLOOR_STEP_MM && overlaps(s, o));
    if (!s.damaged && under.length > 0 && (s.raisedMm > FLOOR_STEP_MM || (under.some((o) => used.has(o)) && structureAboveAt(model, middleOf(s), s.topMm, isLiveElement) === null))) continue;
    if ([...used].some((o) => near(o.topMm, s.topMm) && s.areaMm2 <= o.areaMm2 * PAD_SHARE && beside(s.outline, o.outline))) pads.push(s.slab);
    else floors.push(s.slab);
  }
  const result: BuildingSlabs = { floors, pads };
  sorted.set(elements, result);
  return result;
}
