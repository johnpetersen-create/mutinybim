// SPDX-License-Identifier: Apache-2.0
import { elementLevel, surfaceFaceKinds } from "../surfaces/faces";
import { structureAboveAt } from "../surfaces/surfaces-at";
import { nextStoryLevel } from "../routing/levels-across";
import { isLiveElement, elementsOfKind, recordsOfKinds } from "../store";
import type { BimElement, ElementId, Level, Room, Vec2 } from "../types";
import { roomBody, roomFloorPlacement } from "./room-body";
import { boxOf, containsPoint, outlineAreaMm2, spaceOutlines, type Box } from "./space-geometry";
import type { Space } from "./types";

/**
 * The rooms of a building as volumes: where each one is, from its floor to its
 * top. For whoever asks what is in a room, or which room a place is in, in
 * three dimensions: light, sound, air.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** How high a room is taken to be when neither it nor a storey over it says. */
const UNSTATED_HEIGHT_MM = 4200;

export interface RoomVolume {
  readonly id: ElementId;
  readonly floorMm: number;
  /** As the room says, or to the storey over it: its ceiling, when it has one. */
  readonly topMm: number;
  /** The underside of the floors and roofs over it, where it is lowest and highest. Null: nothing is over it. */
  readonly structure: { readonly lowMm: number; readonly highMm: number } | null;
  /** Each with three corners or more. */
  readonly outlines: ReadonlyArray<readonly Vec2[]>;
  readonly box: Box;
  readonly areaMm2: number;
}

type Roomlike = Space | Room;

const stated = (mm: number | null | undefined): number | null => (typeof mm === "number" && Number.isFinite(mm) && mm > 0 ? mm : null);

/** The storey a room is on. */
export function levelOfRoom(elements: Elements, el: Roomlike): Level | null {
  const own = el.kind === "space" ? (el.levelId ?? (el.bounds.kind === "bounded" ? el.bounds.levelId : undefined)) : undefined;
  const level = own ? elements[own] : undefined;
  return level?.kind === "level" ? level : elementLevel(elements, el);
}

/** Resolve each contributing floor separately. A missing room or level leaves the whole result unknown. */
export function roomFloorRegions(elements: Elements, target: Roomlike): readonly {
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly floorMm: number;
}[] | null {
  const sources: Roomlike[] = [];
  if (target.kind === "space" && target.bounds.kind === "rooms") {
    for (const id of new Set(target.bounds.roomIds)) {
      const room = elements[id];
      if (room?.kind !== "room" || !isLiveElement(room)) return null;
      sources.push(room);
    }
  } else sources.push(target);
  const floors = [];
  for (const source of sources) {
    const level = levelOfRoom(elements, source);
    if (!level || !isLiveElement(level) || !Number.isFinite(level.elevationMm)) return null;
    if (source.kind === "room") {
      floors.push({ outline: source.outline, holes: roomFloorPlacement(source)?.holes ?? [],
        floorMm: level.elevationMm + roomBody(source).floorOffsetMm });
    } else {
      for (const outline of spaceOutlines(elements, source)) floors.push({ outline, holes: [], floorMm: level.elevationMm });
    }
  }
  return floors;
}

/** From a space's floor to its top, mm: the height it states, else to the storey over it. `levels` are the model's. */
export function spaceExtentMm(elements: Elements, space: Space, levels: readonly Level[]): { readonly floorMm: number; readonly topMm: number } {
  const floorMm = levelOfRoom(elements, space)?.elevationMm ?? 0;
  return { floorMm, topMm: floorMm + (stated(space.ceilingHeightMm) ?? stated(space.slabToSlabMm) ?? toNextStorey(levels, floorMm)) };
}

function toNextStorey(levels: readonly Level[], floorMm: number): number {
  const next = nextStoryLevel(levels, floorMm);
  return next ? next.elevationMm - floorMm : UNSTATED_HEIGHT_MM;
}

function volumeOf(elements: Elements, el: Roomlike, levels: readonly Level[]): RoomVolume | null {
  const outlines = (el.kind === "room" ? [el.outline] : spaceOutlines(elements, el)).filter((o) => o.length >= 3 && o.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));
  const areaMm2 = outlines.reduce((sum, outline) => sum + outlineAreaMm2(outline), 0);
  if (!(areaMm2 > 1)) return null;
  const extent = el.kind === "space" ? spaceExtentMm(elements, el, levels) : roomExtentMm(elements, el, levels);
  return { id: el.id, ...extent, structure: structureOver(elements, outlines, extent.floorMm), outlines, box: boxOf(outlines.flat()), areaMm2 };
}

/** Corners are asked this far in along both sides, so a wall or an edge over them isn't what is found. */
const INSET = 0.1;
/** Of an outline with many corners, about this many. */
const MOST_CORNERS = 12;

/** What is over a room, asked near its corners: a sloped roof is lowest and highest there. */
function structureOver(elements: Elements, outlines: readonly (readonly Vec2[])[], floorMm: number): RoomVolume["structure"] {
  let lowMm = Infinity, highMm = -Infinity;
  for (const outline of outlines) {
    const step = Math.ceil(outline.length / MOST_CORNERS);
    for (let i = 0; i < outline.length; i += step) {
      const at = outline[i] as Vec2, before = outline[(i + outline.length - 1) % outline.length] as Vec2, after = outline[(i + 1) % outline.length] as Vec2;
      const point = { x: at.x + (before.x + after.x - 2 * at.x) * INSET, y: at.y + (before.y + after.y - 2 * at.y) * INSET };
      const over = containsPoint(outline, point) ? structureAboveAt({ elements }, point, floorMm) : null;
      if (!over) continue;
      lowMm = Math.min(lowMm, over.elevationMm);
      highMm = Math.max(highMm, over.elevationMm);
    }
  }
  return lowMm <= highMm ? { lowMm, highMm } : null;
}

function roomExtentMm(elements: Elements, room: Room, levels: readonly Level[]): { readonly floorMm: number; readonly topMm: number } {
  const { floorOffsetMm, heightMm } = roomBody(room);
  const floorMm = (elementLevel(elements, room)?.elevationMm ?? 0) + floorOffsetMm;
  return { floorMm, topMm: floorMm + (heightMm ?? toNextStorey(levels, floorMm)) };
}

export const sameList = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((one, i) => one === b[i]);

/**
 * Reads the volumes of one model as it changes. A room that is as it was comes
 * back as the very same volume, and so does the whole list when none changed,
 * so a caller finds what an edit touched by comparing.
 */
export class RoomVolumeReader {
  private read_: readonly RoomVolume[] = [];
  private sources: readonly Roomlike[] = [];
  private levels: readonly Level[] = [];
  /** The floors and roofs that can be over a room. */
  private faced: readonly BimElement[] = [];
  private kept = new Map<ElementId, { readonly from: readonly BimElement[]; readonly volume: RoomVolume | null }>();

  /** Every room that is drawn, the largest first: where two overlap, the smaller one says more about the place (as in `spaceAt`). */
  read(elements: Elements): readonly RoomVolume[] {
    const spaces = elementsOfKind(elements, "space"), rooms = elementsOfKind(elements, "room");
    const levels = elementsOfKind(elements, "level");
    const sources: readonly Roomlike[] = [...spaces, ...rooms];
    const faced = recordsOfKinds(elements, surfaceFaceKinds());
    const sameRound = sameList(levels, this.levels) && sameList(faced, this.faced);
    if (sameRound && sameList(sources, this.sources)) return this.read_;
    // A room that a space follows is that space.
    const followed = new Set<ElementId>(spaces.flatMap(({ bounds }) => (bounds.kind === "rooms" ? bounds.roomIds : [])));
    const roomById = new Map<ElementId, Room>(rooms.map((room) => [room.id, room]));
    const kept: typeof this.kept = new Map();
    const volumes: RoomVolume[] = [];
    for (const el of sources) {
      if (el.kind === "room" && followed.has(el.id)) continue;
      const from: readonly BimElement[] = el.kind === "space" && el.bounds.kind === "rooms" ? [el, ...el.bounds.roomIds.flatMap((id) => roomById.get(id) ?? [])] : [el];
      const was = this.kept.get(el.id);
      const one = was && sameRound && sameList(was.from, from) ? was : { from, volume: volumeOf(elements, el, levels) };
      // A storey or a roof elsewhere changes no room it isn't over.
      const same = was?.volume && one.volume && one !== was && sameVolume(was.volume, one.volume) ? { from, volume: was.volume } : one;
      kept.set(el.id, same);
      if (same.volume) volumes.push(same.volume);
    }
    volumes.sort((a, b) => b.areaMm2 - a.areaMm2 || (a.id < b.id ? -1 : 1));
    this.kept = kept;
    this.sources = sources;
    this.levels = levels;
    this.faced = faced;
    if (!sameList(volumes, this.read_)) this.read_ = volumes;
    return this.read_;
  }
}

/** Outlines are compared as lists of the same points: an edit makes new ones. */
const sameVolume = (a: RoomVolume, b: RoomVolume): boolean =>
  a.floorMm === b.floorMm && a.topMm === b.topMm && a.structure?.lowMm === b.structure?.lowMm && a.structure?.highMm === b.structure?.highMm && a.outlines.length === b.outlines.length && a.outlines.every((outline, i) => sameList(outline, b.outlines[i] ?? []));
