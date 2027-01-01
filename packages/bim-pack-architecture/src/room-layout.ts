// SPDX-License-Identifier: Apache-2.0
import {
  componentBaseMm, componentHeightMm, componentPlanOutline, clipPolygonToConvex, convexHull2D, convexPlanOverlapExceeds, elementsOfKind, insetPlanOutline, isLiveElement, kindBodyBox, levelOf, outlineAreaMm2,
  OutlineGrid, planAreaCoverage, planObstaclesInBand, pointInOutline, polygonBounds, REFERENCE_GRID_MM, segmentWithinOutlines, type ModelState, type PartInstance, type Vec2,
} from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { roomConstraintName, roomConstraints, type RoomConstraints } from "./room-constraints";

/**
 * Whether each piece of furniture or casework fits where it is, or where it would go: inside the room, not
 * through a body, another piece or a zone kept clear. Bodies, door swings, door clear paths and part clearances
 * are `roomConstraints`, the read the drawings share. This adds the piece's own height, so a wall cabinet above
 * a counter is not in its way.
 *
 * Nothing is stored. It knows no code: the depth of a door's clear path is yours to give.
 */

/** A piece to try, before it is placed. A box turned about its middle. */
export interface LayoutPiece {
  readonly id: string;
  readonly label: string;
  readonly at: Vec2;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  /** Its bottom above the floor. */
  readonly baseMm: number;
  readonly rotationDeg: number;
}

export type LayoutClashKind = "outside_room" | "body" | "piece" | "door_swing" | "door_path" | "part_clearance";

export interface LayoutClash {
  readonly kind: LayoutClashKind;
  /** What it runs into: an element, another piece, or the door or part whose clear zone it stands in. Null outside the room. */
  readonly with: string | null;
  readonly label: string;
  /** Full floor area shared or outside the room. The touch limit decides whether to report it. */
  readonly overlapMm2: number;
}

/** clear: nothing found. clash: see `clashes`. unknown: nothing found, but something nearby could not be read exactly. */
export type LayoutStatus = "clear" | "clash" | "unknown";

export interface LayoutPieceCheck {
  readonly id: string;
  readonly label: string;
  /** False for a piece that is only being tried. */
  readonly placed: boolean;
  readonly footprint: readonly Vec2[];
  readonly status: LayoutStatus;
  readonly clashes: readonly LayoutClash[];
  /** Bodies read as a hull larger than they are that this piece may or may not touch. */
  readonly unsure: readonly string[];
}

export interface RoomLayoutCheck {
  readonly spaceId: string;
  readonly number: string;
  readonly name: string;
  readonly approachMm: number;
  readonly pieces: readonly LayoutPieceCheck[];
  /** Elements on the level whose body could not be read. While any is listed, no piece is called clear. */
  readonly unread: readonly string[];
}

export interface RoomLayoutQuery {
  readonly spaceId: string;
  /** Pieces to try. Leave out to check what stands in the room: its furniture and casework, and what `also` names. */
  readonly pieces?: readonly LayoutPiece[];
  /** Placed parts to treat as pieces too, by id, such as a sofa placed from the part library. Each is read as the outline round it. */
  readonly also?: readonly string[];
  /** Elements to read as not there: a piece you are about to move, or something a person looked at and says isn't in the way. */
  readonly setAside?: readonly string[];
  /** How far a door's clear path reaches into the room. Default 48 in., a layout default and not a code value. */
  readonly approachMm?: number;
  readonly jambSetbackMm?: number;
  /** How far a piece may overlap something and still only touch it, such as a wall base behind a desk. Default 1 mm, at most 50 mm. */
  readonly touchMm?: number;
}

const DEFAULT_TOUCH_MM = 1;
const MOST_TOUCH_MM = 50;
/** Heights a door's leaf and its path are kept clear for, as `roomConstraints` reads. A body lower than its bottom is floor. */
const DOOR_BAND_MM = { bottomMm: 50, topMm: 2000 } as const;
/** Nothing on one floor stands taller than this. */
const TALL_MM = 100_000;

/** A piece as it is checked. */
export interface LayoutBody {
  readonly id: string;
  readonly label: string;
  readonly placed: boolean;
  readonly footprint: readonly Vec2[];
  /** Checks for uncovered floor inside the piece, including holes between rooms. */
  readonly core: readonly Vec2[];
  readonly bottom: number;
  readonly top: number;
}

/** Test depth on the original convex outlines. Insetting a 45° tip moves it farther than the allowance. */
function shared(ring: readonly Vec2[], piece: LayoutBody, touchMm: number): number {
  if (!convexPlanOverlapExceeds(ring, piece.footprint, touchMm + 1e-6)) return 0;
  const cut = clipPolygonToConvex(ring, piece.footprint);
  return cut.length >= 3 ? outlineAreaMm2(cut) : 0;
}

/** Plan area of the convex `piece` inside the union of the room's rings, mm². Overlapping rings count once. A string says why it can't be worked out. */
function insideRooms(rings: readonly (readonly Vec2[])[], piece: readonly Vec2[]): number | string {
  const measured = [{ outline: piece }];
  let sum = 0;
  for (const [index, ring] of rings.entries()) {
    const coverage = planAreaCoverage({ outline: ring }, rings.slice(0, index).map((outline) => ({ outline })), measured);
    if (typeof coverage === "string") return coverage;
    sum += measureIn(coverage.coveredArea, "mm2");
  }
  return sum;
}

/** A part with no mark or label is named by its product family, not its id. */
function pieceName(model: ModelState, part: PartInstance): string {
  const name = roomConstraintName(model, part.id), type = model.elements[part.typeId];
  return name === part.id && type?.kind === "part_type" ? type.definition.familyName : name;
}

const meets = (a: { readonly bottom: number; readonly top: number }, b: { readonly bottom: number; readonly top: number }): boolean => a.top > b.bottom + 1e-6 && b.top > a.bottom + 1e-6;

type Refused = { readonly refused: string };
interface Examined { readonly pieces: readonly LayoutPieceCheck[]; readonly unread: readonly string[] }

/** A room read once, to check any number of pieces against. */
export interface RoomLayoutReader {
  readonly room: RoomConstraints;
  /** What stands in the room now, as pieces. */
  readonly standing: readonly LayoutBody[];
  /** The body a piece would have. Refuses a size or place that can't be read. */
  bodyOf(piece: LayoutPiece): LayoutBody | Refused;
  /** Checks `checked` against the room and against `pieces`. */
  examine(checked: readonly LayoutBody[], pieces: readonly LayoutBody[]): Examined | Refused;
}

/** Reject invalid sizes before searching, even if no candidate position exists. */
export function validLayoutSize(piece: Pick<LayoutPiece, "widthMm" | "depthMm" | "heightMm" | "baseMm">): boolean {
  return [piece.widthMm, piece.depthMm, piece.heightMm, piece.baseMm].every(Number.isFinite)
    && Math.min(piece.widthMm, piece.depthMm) > 2 * MOST_TOUCH_MM && piece.heightMm > 0 && piece.baseMm >= 0;
}

/** Whether two bodies share floor and height, past the touch allowance. */
export const layoutBodiesClash = (a: LayoutBody, b: LayoutBody, touchMm = DEFAULT_TOUCH_MM): boolean => meets(a, b) && shared(a.footprint, b, touchMm) > 1;

/** Checks the pieces given, or the furniture and casework standing in the room. Says why when it can't. */
export function checkRoomLayout(model: ModelState, query: RoomLayoutQuery): RoomLayoutCheck | Refused {
  const reader = readRoomLayout(model, query);
  if ("refused" in reader) return reader;
  const tried: LayoutBody[] = [];
  for (const piece of query.pieces ?? []) {
    if (tried.some((t) => t.id === piece.id)) return { refused: `Two pieces have the id ${piece.id}. Give each its own.` };
    const body = reader.bodyOf(piece);
    if ("refused" in body) return body;
    tried.push(body);
  }
  const { room, standing } = reader;
  const out = reader.examine(query.pieces === undefined ? standing : tried, [...standing, ...tried]);
  if ("refused" in out) return out;
  return { spaceId: room.spaceId, number: room.number, name: room.name, approachMm: room.approachMm, ...out };
}

/** Reads the room, what stands in it and what is kept clear. `pieces` in the query are not used here. */
export function readRoomLayout(model: ModelState, query: Omit<RoomLayoutQuery, "pieces">): RoomLayoutReader | Refused {
  const touch = query.touchMm ?? DEFAULT_TOUCH_MM;
  if (!(touch >= 0 && touch <= MOST_TOUCH_MM)) return { refused: "The touch allowance must be from 0 to 50 mm (about 2 in)." };
  const gone = new Set(query.setAside ?? []);
  const missing = [...gone].filter((id) => model.elements[id] === undefined);
  if (missing.length > 0) return { refused: `${missing.join(", ")} can't be set aside. No element has that id.` };
  const left: ModelState = gone.size === 0 ? model : { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => !gone.has(id))) };
  let room: RoomConstraints;
  try {
    room = roomConstraints(left, { spaceId: query.spaceId, jambSetbackMm: query.jambSetbackMm ?? 0, band: DOOR_BAND_MM, clearanceBandMm: { bottomMm: -TALL_MM, topMm: TALL_MM }, ...(query.approachMm === undefined ? {} : { approachMm: query.approachMm }) });
  } catch (error) {
    return { refused: error instanceof Error ? error.message : "The room can't be read." };
  }
  const { levelId, outlines, keepOut } = room;
  const level = left.elements[levelId];
  const floor = level?.kind === "level" ? level.elevationMm : 0;
  const inside = (p: Vec2): boolean => outlines.some((ring) => pointInOutline(p, ring));

  const read = planObstaclesInBand(left, levelId, { bottomMm: DOOR_BAND_MM.bottomMm, topMm: TALL_MM });
  const bodyOf = (id: string, label: string, placed: boolean, outline: readonly Vec2[], bottom: number, top: number): LayoutBody | Refused => {
    const footprint = convexHull2D(outline);
    const core = insetPlanOutline(footprint, touch);
    if (!core.ok) return { refused: `${label}: the touch allowance leaves no usable outline. Check its dimensions or reduce the allowance.` };
    return { id, label, placed, bottom, top, footprint, core: core.points };
  };
  const standing: LayoutBody[] = [];
  for (const el of elementsOfKind(left.elements, "component")) {
    if (!isLiveElement(el) || (el.category !== "furniture" && el.category !== "casework") || levelOf(left.elements, el)?.id !== levelId || !inside(el.position)) continue;
    const base = componentBaseMm(el);
    const body = bodyOf(el.id, roomConstraintName(left, el.id), true, componentPlanOutline(el), base, base + (componentHeightMm(el) ?? 0));
    if ("refused" in body) return body;
    standing.push(body);
  }
  for (const id of new Set(query.also ?? [])) {
    if (standing.some((s) => s.id === id)) continue;
    const el = left.elements[id], own = read.obstacles.filter((o) => o.id === id);
    if (el?.kind !== "part") return { refused: `${id} isn't a placed part in this model. Name parts such as a sofa or a table by their ids.` };
    if (own.length === 0) return { refused: `${id} has nothing standing on the floor of ${room.number || room.spaceId}'s level.` };
    const body = bodyOf(id, pieceName(left, el), true, own.flatMap((o) => o.outline), Math.min(...own.map((o) => (o.zMm?.bottom ?? floor) - floor)), Math.max(...own.map((o) => (o.zMm?.top ?? floor + TALL_MM) - floor)));
    if ("refused" in body) return body;
    standing.push(body);
  }
  standing.sort((a, b) => (a.id < b.id ? -1 : 1));

  const tryPiece = (piece: LayoutPiece): LayoutBody | Refused => {
    if (![piece.at.x, piece.at.y, piece.rotationDeg].every(Number.isFinite) || !validLayoutSize(piece)) {
      return { refused: `${piece.label}: give a place, a width and depth over 100 mm (about 4 in), a height above 0 and a base at or above the floor.` };
    }
    if (left.elements[piece.id] !== undefined) return { refused: `${piece.id} is already in the model. Choose another id, or list it in setAside if you are replacing it.` };
    return bodyOf(piece.id, piece.label, false, componentPlanOutline({ position: piece.at, size: { x: piece.widthMm, y: piece.depthMm }, rotationDeg: piece.rotationDeg }), piece.baseMm, piece.baseMm + piece.heightMm);
  };
  const zoneLabel = (zone: (typeof keepOut)[number]): string => {
    const owner = left.elements[zone.of];
    return owner?.kind === "part" && zone.label.startsWith(owner.id) ? `${pieceName(left, owner)}${zone.label.slice(owner.id.length)}` : zone.label;
  };
  // A level can hold thousands of bodies and a proposal tries hundreds of places, so most pairs are told apart by their boxes.
  const obstacles = read.obstacles.map((o) => ({ ...o, box: polygonBounds(o.outline) }));
  // A single check needs no index. On repeat checks query the actual footprint, even outside the room.
  // Fall back to the full list if the grid could skip a damaged outline.
  let examined = false;
  let grid: OutlineGrid<(typeof obstacles)[number]> | null | undefined;
  const unreadBoxes = new Map<string, ReturnType<typeof kindBodyBox>>();
  const examine = (checked: readonly LayoutBody[], pieces: readonly LayoutBody[]): Examined | Refused => {
    if (examined && grid === undefined) {
      grid = obstacles.every((o) => o.outline.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))
        ? new OutlineGrid(REFERENCE_GRID_MM, () => false, obstacles) : null;
    }
    examined = true;
    const pieceIds = new Set(pieces.map((p) => p.id));
    // Not `room.unread`: that also lists bodies whose floor area couldn't be worked out, and those are read here.
    // A proposal may hide a survey in the display. Its whole body can still
    // prove it is below the band or away from every piece. Keep missing bounds.
    const unread = read.unread.filter((id) => {
      let box = unreadBoxes.get(id);
      if (box === undefined) {
        const el = left.elements[id];
        box = el ? kindBodyBox(left.elements, el, floor) : null;
        unreadBoxes.set(id, box);
      }
      if (!box) return true;
      if (box.max.z <= read.bandMm.bottom || box.min.z >= read.bandMm.top) return false;
      return checked.some(({ footprint }) =>
        !footprint.every((p) => p.x < box.min.x) && !footprint.every((p) => p.x > box.max.x)
        && !footprint.every((p) => p.y < box.min.y) && !footprint.every((p) => p.y > box.max.y));
    }).sort();

    const overhangs = new Map<string, number>();
    for (const piece of checked) {
      const covered = insideRooms(outlines, piece.footprint);
      if (typeof covered === "string") return { refused: `${piece.label}: the room's floor can't be compared with it. ${covered}` };
      const outside = outlineAreaMm2(piece.footprint) - covered;
      if (outside <= 1) continue;
      // The allowance affects classification only. Keep the physical area, even for a diagonal tip.
      const edgesFit = touch > 0 && piece.footprint.every((a, i, points) => {
        const b = points[(i + 1) % points.length];
        return b !== undefined && segmentWithinOutlines(outlines, a, b, touch);
      });
      if (edgesFit) {
        if (outlines.length === 1) continue;
        // A union can enclose a hole wholly inside the piece. Its perimeter alone is insufficient.
        const interior = insideRooms(outlines, piece.core);
        if (typeof interior === "string") return { refused: `${piece.label}: the room's floor can't be compared with it. ${interior}` };
        if (outlineAreaMm2(piece.core) - interior <= 1) continue;
      }
      overhangs.set(piece.id, outside);
    }
    const out = checked.map((piece): LayoutPieceCheck => {
      const clashes: LayoutClash[] = [];
      const unsure = new Set<string>();
      const outsideMm2 = overhangs.get(piece.id);
      if (outsideMm2 !== undefined) clashes.push({ kind: "outside_room", with: null, label: "Outside the room", overlapMm2: Math.round(outsideMm2) });
      for (const other of pieces) {
        if (other.id === piece.id || !meets(piece, other)) continue;
        const area = shared(other.footprint, piece, touch);
        if (area > 1) clashes.push({ kind: "piece", with: other.id, label: other.label, overlapMm2: Math.round(area) });
      }
      const bodies = new Map<string, number>();
      const box = polygonBounds(piece.footprint);
      for (const o of grid && box ? grid.nearBox(box.min, box.max) : obstacles) {
        if (pieceIds.has(o.id)) continue;
        if (box && o.box && (box.max.x < o.box.min.x || box.min.x > o.box.max.x || box.max.y < o.box.min.y || box.min.y > o.box.max.y)) continue;
        const z = o.zMm ? { bottom: o.zMm.bottom - floor, top: o.zMm.top - floor } : null;
        if (z && !meets(piece, z)) continue;
        const area = shared(o.outline, piece, touch);
        if (area <= 1) continue;
        if (o.grade === "outer" || z === null) unsure.add(o.id);
        else bodies.set(o.id, Math.max(bodies.get(o.id) ?? 0, area));
      }
      for (const [id, area] of [...bodies].sort(([a], [b]) => (a < b ? -1 : 1))) {
        unsure.delete(id);
        clashes.push({ kind: "body", with: id, label: roomConstraintName(left, id), overlapMm2: Math.round(area) });
      }
      for (const zone of keepOut) {
        // A part clearance has its own vertical extent. A door's leaf and path are kept clear across the door band.
        const z = zone.zMm ? { bottom: zone.zMm.bottom - floor, top: zone.zMm.top - floor } : { bottom: DOOR_BAND_MM.bottomMm, top: DOOR_BAND_MM.topMm };
        if (meets(piece, z)) {
          const area = shared(zone.outline, piece, touch);
          if (area > 1 && zone.of !== piece.id) clashes.push({ kind: zone.source, with: zone.of, label: zoneLabel(zone), overlapMm2: Math.round(area) });
        }
      }
      return {
        id: piece.id, label: piece.label, placed: piece.placed, footprint: piece.footprint, clashes, unsure: [...unsure].sort(),
        status: clashes.length > 0 ? "clash" : unsure.size > 0 || unread.length > 0 ? "unknown" : "clear",
      };
    });
    return { pieces: out, unread };
  };
  return { room, standing, bodyOf: tryPiece, examine };
}
