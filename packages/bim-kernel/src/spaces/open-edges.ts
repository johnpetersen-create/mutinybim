// SPDX-License-Identifier: Apache-2.0
import { HOST_VOID_POINT } from "../hosting/contract";
import { hostLineOf, PLAIN_OPENING_TYPES } from "../hosting/rows";
import { hostVoidsOf } from "../hosting/voids";
import { lineLevelId } from "../joins/rows";
import { activePackSet } from "../packs/scope";
import { sampleWallProfileMm, wallSpan } from "../placement/wall-span";
import { signedArea } from "../propose/perimeter";
import { hostIdOf } from "../qto/hosted";
import { elementsOfKind, recordsOfKinds } from "../store";
import type { BimElement, ElementId, Vec2, Wall } from "../types";
import { standingSegmentsNear } from "./boundaries/boundary-index";
import { BOUNDING_ELEMENT_POINT } from "./boundaries/rows";
import { levelOfRoom, sameList, type RoomVolume } from "./room-volumes";
import { boxOf, containsPoint, type Box } from "./space-geometry";

/**
 * Where two rooms meet with nothing built between them: a stair open to a
 * lobby, an open plan split by lines, a wide opening in a wall. Light, sound
 * and air go through there as through one room. A door is not such a place, nor
 * is a window: something fills them.
 */

type Elements = Readonly<Record<string, BimElement>>;

export interface OpenEdge {
  /** The smaller room, whose edge it is on, and the one beyond. */
  readonly between: readonly [ElementId, ElementId];
  /** Its ends in plan, mm, along the smaller room's edge. Good to about half `STEP_MM` where the room beyond ends. */
  readonly start: Vec2;
  readonly end: Vec2;
  /** Open from this height to this one, mm. */
  readonly bottomMm: number;
  readonly topMm: number;
}

/** How far past an edge the other room may start (mm): rooms can be drawn to the faces of a wall that has an opening in it. */
const TOUCHING_MM = 60;
const DEPTHS_MM = [TOUCHING_MM, 160, 320, 640] as const;
const DEEPEST_MM = 640;
/** A wall whose faces are this far inside the edge still stands on it: rooms can be drawn to its middle, or its far face. */
const BACK_MM = 300;
/** Just inside the edge, where the room itself is asked for (mm). */
const INSIDE_MM = 60;
/** The room beyond is asked for this often along an edge. */
const STEP_MM = 250;
/** Anything narrower or lower is a gap in how it was drawn. */
const LEAST_WIDE_MM = 300;
const LEAST_HIGH_MM = 500;
/** Stretches of a bent edge are one as long as it stays this close to a line (mm). */
const BEND_MM = 100;
/** A wall that changes can trim the faces of those it meets this far off (mm). */
const TRIM_MM = 1000;
const CELL_MM = 5000;
/** With more changed than this, every room is read again. */
const MOST_CHANGED = 64;

type Range = readonly [number, number];

/** What is left of some ranges without what is in `[lo, hi]`, only where that is still high enough. */
function without(ranges: readonly Range[], lo: number, hi: number): Range[] {
  return ranges.flatMap(([a, b]): Range[] => (hi <= a || lo >= b ? [[a, b]] : [[a, lo], [hi, b]])).filter(([a, b]) => b - a >= LEAST_HIGH_MM);
}

/** What stands along a stretch of an edge, from `t0` to `t1`. */
interface Standing {
  readonly t0: number;
  readonly t1: number;
  /** The heights it takes up at a place along the edge. */
  heightsAt(t: number): readonly Range[];
  /** Where those change. */
  readonly changes: readonly number[];
}

/** A line `a` to `b` of a room's outline: `u` goes along it, `n` out of the room. */
interface Edge {
  readonly a: Vec2;
  readonly u: Vec2;
  readonly n: Vec2;
  readonly length: number;
}

const along = ({ a, u }: Edge, p: Vec2): number => (p.x - a.x) * u.x + (p.y - a.y) * u.y;
const across = ({ a, n }: Edge, p: Vec2): number => (p.x - a.x) * n.x + (p.y - a.y) * n.y;
const placeAt = ({ a, u, n }: Edge, t: number, out: number): Vec2 => ({ x: a.x + u.x * t + n.x * out, y: a.y + u.y * t + n.y * out });

/** The part of a line that is between `BACK_MM` inside an edge and `depth` outside it, as distances along the edge. */
function inStrip(edge: Edge, from: Vec2, to: Vec2, depth: number): Range | null {
  const s0 = across(edge, from), s1 = across(edge, to), t0 = along(edge, from), t1 = along(edge, to);
  let lo = 0, hi = 1;
  if (s0 === s1) {
    if (s0 < -BACK_MM || s0 > depth) return null;
  } else {
    const p = (-BACK_MM - s0) / (s1 - s0), q = (depth - s0) / (s1 - s0);
    lo = Math.max(0, Math.min(p, q));
    hi = Math.min(1, Math.max(p, q));
    if (lo > hi) return null;
  }
  const x = t0 + (t1 - t0) * lo, y = t0 + (t1 - t0) * hi;
  return x < y ? [x, y] : [y, x];
}

/** One of the things built near a room, with its lines in plan. */
interface Built {
  readonly el: BimElement;
  readonly lines: { readonly start: Vec2; readonly end: Vec2 }[];
}

const isPlainHole = (el: BimElement | undefined): boolean => el !== undefined && (el.kind !== "opening" || PLAIN_OPENING_TYPES.includes(el.openingType));

/** Rooms near a place in plan. */
class RoomGrid {
  private readonly cells = new Map<string, number[]>();

  constructor(readonly rooms: readonly RoomVolume[]) {
    for (const [i, { box }] of rooms.entries()) {
      for (const key of keysOf(box, 0)) {
        const cell = this.cells.get(key);
        if (cell) cell.push(i);
        else this.cells.set(key, [i]);
      }
    }
  }

  /** The places in `rooms` of those that come this near a box, the last (smallest) first. */
  near(box: Box, margin: number): number[] {
    const found = new Set<number>();
    for (const key of keysOf(box, margin)) for (const i of this.cells.get(key) ?? []) if (meets((this.rooms[i] as RoomVolume).box, box, margin)) found.add(i);
    return [...found].sort((a, b) => b - a);
  }
}

function* keysOf(box: Box, margin: number): Generator<string> {
  const x1 = Math.floor((box.maxX + margin) / CELL_MM), y1 = Math.floor((box.maxY + margin) / CELL_MM);
  for (let x = Math.floor((box.minX - margin) / CELL_MM); x <= x1; x++) for (let y = Math.floor((box.minY - margin) / CELL_MM); y <= y1; y++) yield `${x},${y}`;
}

const meets = (a: Box, b: Box, margin: number): boolean => a.minX <= b.maxX + margin && a.maxX >= b.minX - margin && a.minY <= b.maxY + margin && a.maxY >= b.minY - margin;

const lineMeets = (p: Vec2, q: Vec2, { minX, minY, maxX, maxY }: Box): boolean => Math.min(p.x, q.x) <= maxX && Math.max(p.x, q.x) >= minX && Math.min(p.y, q.y) <= maxY && Math.max(p.y, q.y) >= minY;

/** The storeys that have walls, and from where to where any of them stand. */
type Reach = ReadonlyMap<ElementId, Range>;

/** A hole in a wall: its ends in plan, and its heights. */
interface Hole {
  readonly start: Vec2;
  readonly end: Vec2;
  readonly lo: number;
  readonly hi: number;
}

interface WallAt {
  readonly floor: number;
  readonly holes: readonly Hole[];
}

/** One reading of the model. */
class Reading {
  private readonly walls = new Map<ElementId, WallAt>();

  constructor(
    private readonly elements: Elements,
    private readonly grid: RoomGrid,
    private readonly reach: Reach,
  ) {}

  /** The open edges of one room to those larger than it: theirs to it are the same ones. */
  edgesOf(index: number): OpenEdge[] {
    const { elements, grid } = this;
    const room = grid.rooms[index] as RoomVolume;
    const near = grid.near(room.box, DEEPEST_MM).filter((i) => i !== index && overlap(grid.rooms[i] as RoomVolume, room) >= LEAST_HIGH_MM);
    // A room on its own, or with only smaller ones round it, has none of its own to find.
    if (!near.some((i) => i < index)) return [];
    const el = elements[room.id];
    const level = el?.kind === "space" || el?.kind === "room" ? levelOfRoom(elements, el) : null;
    const built = level ? this.builtRound(room, level.id) : [];
    return room.outlines.flatMap((outline) => {
      const out: OpenEdge[] = [], turn = signedArea(outline) > 0 ? 1 : -1;
      for (let i = 0; i < outline.length; i++) {
        const a = outline[i] as Vec2, b = outline[(i + 1) % outline.length] as Vec2, length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < 1) continue;
        const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
        out.push(...this.along({ a, u, n: { x: u.y * turn, y: -u.x * turn }, length }, index, near, built));
      }
      return joined(out).filter(({ start, end }) => Math.hypot(end.x - start.x, end.y - start.y) >= LEAST_WIDE_MM);
    });
  }

  /** What is built round a room, of its own storey and of every other with walls as high as it is. */
  private builtRound(room: RoomVolume, own: ElementId): Built[] {
    const { box } = room, byId = new Map<ElementId, Built>();
    const wide: Box = { minX: box.minX - DEEPEST_MM, minY: box.minY - DEEPEST_MM, maxX: box.maxX + DEEPEST_MM, maxY: box.maxY + DEEPEST_MM };
    const levels = new Set([own]);
    for (const [level, [base, top]] of this.reach) if (Math.min(top, room.topMm) - Math.max(base, room.floorMm) > 0) levels.add(level);
    for (const level of levels) for (const { elementId, start, end } of standingSegmentsNear(this.elements, level, wide)) {
      const el = this.elements[elementId];
      // Only a wall says how high it stands. Anything else counts on its own storey, over all of it.
      if (!el || (el.kind !== "wall" && level !== own) || !lineMeets(start, end, wide)) continue;
      const one = byId.get(elementId);
      if (one) one.lines.push({ start, end });
      else byId.set(elementId, { el, lines: [{ start, end }] });
    }
    return [...byId.values()];
  }

  private along(edge: Edge, index: number, near: readonly number[], built: readonly Built[]): OpenEdge[] {
    const { rooms } = this.grid, room = rooms[index] as RoomVolume;
    const found: { readonly t0: number; readonly t1: number; readonly other: number; readonly heights: Range }[] = [];
    let left: readonly Range[] = [[0, edge.length]];
    for (const depth of DEPTHS_MM) {
      const standing = built.flatMap((one) => this.standingAlong(edge, one, depth) ?? []);
      // Rooms apart, with nothing built along the edge: the wall they were drawn to isn't in this model.
      if (depth > TOUCHING_MM && !standing.some(({ t0, t1 }) => t1 - t0 >= LEAST_WIDE_MM)) continue;
      const cuts = [...new Set(standing.flatMap(({ t0, t1, changes }) => [t0, t1, ...changes]))];
      const next: Range[] = [];
      for (const [from, to] of left) for (const [t0, t1] of pieces(from, to, cuts)) {
        const middle = (t0 + t1) / 2;
        let clear: Range[] = [[room.floorMm, room.topMm]];
        for (const one of standing) if (one.t0 < middle && one.t1 > middle) for (const [lo, hi] of one.heightsAt(middle)) clear = without(clear, lo, hi);
        if (clear.length === 0) continue;
        const steps = Math.ceil((t1 - t0) / STEP_MM), step = (t1 - t0) / steps;
        for (let i = 0; i < steps; i++) {
          const at = t0 + (i + 0.5) * step, stretch: Range = [t0 + i * step, t0 + (i + 1) * step];
          const beyond = this.roomsBeyond(edge, at, depth, index, near, clear);
          if (beyond === null) next.push(stretch);
          else for (const { other, heights } of beyond) found.push({ t0: stretch[0], t1: stretch[1], other, heights });
        }
      }
      left = next;
      if (left.length === 0) break;
    }
    // Steps to the same room, side by side, are one stretch.
    found.sort((p, q) => p.other - q.other || p.heights[0] - q.heights[0] || p.heights[1] - q.heights[1] || p.t0 - q.t0);
    const out: { t0: number; t1: number; readonly other: number; readonly heights: Range }[] = [];
    for (const one of found) {
      const last = out[out.length - 1];
      if (last && last.other === one.other && sameList(last.heights, one.heights) && one.t0 - last.t1 < 1) last.t1 = one.t1;
      else out.push({ ...one });
    }
    return out.map(({ t0, t1, other, heights: [bottomMm, topMm] }) => ({ between: [room.id, (rooms[other] as RoomVolume).id], start: placeAt(edge, t0, 0), end: placeAt(edge, t1, 0), bottomMm, topMm }));
  }

  /** The larger rooms this far past a place on an edge, each with the heights it is open over. Null: no other room is there. */
  private roomsBeyond(edge: Edge, t: number, depth: number, index: number, near: readonly number[], open: readonly Range[]): { readonly other: number; readonly heights: Range }[] | null {
    const { rooms } = this.grid, inside = placeAt(edge, t, -INSIDE_MM), beyond = placeAt(edge, t, depth);
    const isIn = (i: number, p: Vec2): boolean => (rooms[i] as RoomVolume).outlines.some((outline) => containsPoint(outline, p));
    const out: { readonly other: number; readonly heights: Range }[] = [];
    let clear = open;
    // Where a smaller room is on this side, that room is what one sees there.
    for (const i of near) if (i > index && isIn(i, inside)) clear = without(clear, (rooms[i] as RoomVolume).floorMm, (rooms[i] as RoomVolume).topMm);
    if (isIn(index, beyond)) return null;
    let any = false;
    for (const i of near) {
      if (!isIn(i, beyond)) continue;
      any = true;
      const { floorMm, topMm } = rooms[i] as RoomVolume;
      if (i < index) for (const [lo, hi] of clear) if (Math.min(hi, topMm) - Math.max(lo, floorMm) >= LEAST_HIGH_MM) out.push({ other: i, heights: [Math.max(lo, floorMm), Math.min(hi, topMm)] });
      clear = without(clear, floorMm, topMm);
    }
    return any ? out : null;
  }

  private standingAlong(edge: Edge, { el, lines }: Built, depth: number): Standing | null {
    let t0 = Infinity, t1 = -Infinity;
    for (const { start, end } of lines) {
      const part = inStrip(edge, start, end, depth);
      if (!part) continue;
      t0 = Math.min(t0, part[0]);
      t1 = Math.max(t1, part[1]);
    }
    if (t1 <= Math.max(t0, 0) || t0 >= edge.length) return null;
    return el.kind === "wall" ? this.wallAlong(edge, el, t0, t1) : { t0, t1, changes: [], heightsAt: () => [[-Infinity, Infinity]] };
  }

  private wallAlong(edge: Edge, wall: Wall, t0: number, t1: number): Standing {
    const { floor, holes } = this.wallAt(wall);
    const open = holes.map(({ start, end, lo, hi }) => {
      const p = along(edge, start), q = along(edge, end);
      return { t0: Math.min(p, q), t1: Math.max(p, q), lo, hi };
    });
    return {
      t0,
      t1,
      changes: open.flatMap((hole) => [hole.t0, hole.t1]),
      heightsAt: (t) => {
        const { base, top } = wallSpan(wall, placeAt(edge, t, 0));
        let solid: Range[] = [[floor + base, floor + top]];
        for (const hole of open) if (hole.t0 < t && hole.t1 > t) solid = solid.flatMap(([a, b]): Range[] => (hole.hi <= a || hole.lo >= b ? [[a, b]] : [[a, hole.lo], [hole.hi, b]])).filter(([a, b]) => b > a);
        return solid;
      },
    };
  }

  /** A wall's floor and the plain holes in it, read once however many rooms it is by. */
  private wallAt(wall: Wall): WallAt {
    const had = this.walls.get(wall.id);
    if (had) return had;
    const { elements } = this, floor = elevationOf(elements, lineLevelId(wall, elements)), line = hostLineOf(wall, elements), holes: Hole[] = [];
    const length = line ? Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y) : 0;
    if (line && length > 0) for (const { role, elementId, profile } of hostVoidsOf(elements, wall.id)) {
      if (role !== "open" || !isPlainHole(elements[elementId])) continue;
      const { minX, maxX, minY, maxY } = boxOf(profile), base = floor + sampleWallProfileMm(wall, (minX + maxX) / 2, 0).baseMm;
      const at = (s: number): Vec2 => ({ x: line.start.x + ((line.end.x - line.start.x) * s) / length, y: line.start.y + ((line.end.y - line.start.y) * s) / length });
      holes.push({ start: at(minX), end: at(maxX), lo: base + minY, hi: base + maxY });
    }
    const now = { floor, holes };
    this.walls.set(wall.id, now);
    return now;
  }
}

const elevationOf = (elements: Elements, levelId: string): number => {
  const level = elements[levelId];
  return level?.kind === "level" ? level.elevationMm : 0;
};

const overlap = (a: RoomVolume, b: RoomVolume): number => Math.min(a.topMm, b.topMm) - Math.max(a.floorMm, b.floorMm);

/** `[from, to]` cut at each of these places. */
function pieces(from: number, to: number, cuts: readonly number[]): Range[] {
  const at = [from, ...cuts.filter((t) => t > from && t < to).sort((a, b) => a - b), to];
  return at.slice(1).flatMap((t, i): Range[] => (t - (at[i] as number) > 1 ? [[at[i] as number, t]] : []));
}

/** A bent edge comes in many short pieces: those that follow one another to the same room are one, while they stay near a line. */
function joined(edges: readonly OpenEdge[]): OpenEdge[] {
  const out: { edge: OpenEdge; bends: Vec2[] }[] = [];
  for (const edge of edges) {
    const last = out.find(({ edge: { between, end, bottomMm, topMm } }) => between[1] === edge.between[1] && bottomMm === edge.bottomMm && topMm === edge.topMm && Math.hypot(end.x - edge.start.x, end.y - edge.start.y) < 1);
    const bends = last ? [...last.bends, edge.start] : [];
    if (last && bends.every((p) => offLine(p, last.edge.start, edge.end) < BEND_MM)) {
      last.edge = { ...last.edge, end: edge.end };
      last.bends = bends;
    } else out.push({ edge, bends: [] });
  }
  return out.map(({ edge }) => edge);
}

function offLine(p: Vec2, a: Vec2, b: Vec2): number {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  return length < 1 ? Infinity : Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / length;
}

/**
 * Reads the open edges of one model as it changes. Only the rooms near what
 * changed are read again, and with nothing changed the whole list comes back
 * as the very same one.
 */
export class OpenEdgeReader {
  private rooms: readonly RoomVolume[] = [];
  private built: readonly BimElement[] = [];
  private holes: readonly BimElement[] = [];
  /** A wall's storey and type say where it stands as well. */
  private others: readonly BimElement[] = [];
  private grid = new RoomGrid([]);
  private kept = new Map<RoomVolume, readonly OpenEdge[]>();
  private read_: readonly OpenEdge[] = [];
  /** Rooms read the last time. */
  readCount = 0;

  /** `rooms` as `RoomVolumeReader` gives them for these elements. */
  read(elements: Elements, rooms: readonly RoomVolume[]): readonly OpenEdge[] {
    const set = activePackSet();
    const built = recordsOfKinds(elements, set.items(BOUNDING_ELEMENT_POINT).map(({ kind }) => kind)).filter(({ kind }) => kind !== "space_separator");
    const holes = recordsOfKinds(elements, set.items(HOST_VOID_POINT).map(({ kind }) => kind));
    const others = elementsOfKind(elements, "level", "element_type");
    this.readCount = 0;
    const sameRooms = rooms === this.rooms, sameRest = sameList(others, this.others);
    if (sameRooms && sameRest && sameList(built, this.built) && sameList(holes, this.holes)) return this.read_;
    const changed = sameRest ? this.changedBoxes(elements, rooms, built, holes) : null;
    if (!sameRooms) this.grid = new RoomGrid(rooms);
    const reading = new Reading(elements, this.grid, reachOf(elements, built));
    const kept: typeof this.kept = new Map();
    for (const [i, room] of rooms.entries()) {
      const was = this.kept.get(room);
      if (was && changed && !changed.some((box) => meets(box, room.box, DEEPEST_MM + TRIM_MM))) kept.set(room, was);
      else {
        const now = reading.edgesOf(i);
        this.readCount++;
        kept.set(room, was && was.length === now.length && was.every((edge, k) => sameEdge(edge, now[k] as OpenEdge)) ? was : now);
      }
    }
    this.rooms = rooms;
    this.built = built;
    this.holes = holes;
    this.others = others;
    this.kept = kept;
    const all = [...kept.values()].flat();
    if (!sameList(all, this.read_)) this.read_ = all;
    return this.read_;
  }

  /** Where anything is or was that isn't as it was. Null: too much of it, or some that doesn't say where it is. */
  private changedBoxes(elements: Elements, rooms: readonly RoomVolume[], built: readonly BimElement[], holes: readonly BimElement[]): readonly Box[] | null {
    const boxes = [...differing(this.rooms, rooms)].map(({ box }) => box);
    const boxOfWall = (el: BimElement | undefined): boolean => {
      if (el?.kind !== "wall") return false;
      boxes.push(boxOf([el.start, el.end]));
      return true;
    };
    for (const el of differing(this.built, built)) if (!boxOfWall(el)) return null;
    if (boxes.length > MOST_CHANGED) return null;
    for (const el of differing(this.holes, holes)) {
      // A hole whose host is gone went with it, and that one has changed as well.
      const host = elements[hostIdOf(el) ?? ""];
      if (host && !boxOfWall(host)) return null;
      if (boxes.length > MOST_CHANGED) return null;
    }
    return boxes;
  }
}

const sameEdge = (a: OpenEdge, b: OpenEdge): boolean =>
  a.between[0] === b.between[0] && a.between[1] === b.between[1] && a.bottomMm === b.bottomMm && a.topMm === b.topMm && a.start.x === b.start.x && a.start.y === b.start.y && a.end.x === b.end.x && a.end.y === b.end.y;

/** Those that are only in one of two lists. */
function differing<T>(before: readonly T[], after: readonly T[]): Set<T> {
  const out = new Set(before);
  for (const one of after) if (!out.delete(one)) out.add(one);
  return out;
}

function reachOf(elements: Elements, built: readonly BimElement[]): Reach {
  const out = new Map<ElementId, Range>();
  for (const el of built) {
    if (el.kind !== "wall") continue;
    const level = lineLevelId(el, elements);
    if (!level) continue;
    const floor = elevationOf(elements, level), { base, top } = wallSpan(el), was = out.get(level);
    out.set(level, [Math.min(was?.[0] ?? Infinity, floor + base), Math.max(was?.[1] ?? -Infinity, floor + top)]);
  }
  return out;
}
