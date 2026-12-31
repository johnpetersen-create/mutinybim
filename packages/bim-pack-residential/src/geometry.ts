// SPDX-License-Identifier: Apache-2.0
import {
  areaConvexPieces,
  elementsOfKind,
  isLiveElement,
  type PhaseStanding,
  elementTypeValue,
  lengthText,
  levelOf,
  openingHoleSpan,
  openingSillMm,
  pointInPolygon,
  pointSegmentDistanceMm,
  polygonBounds,
  recordsOfKinds,
  segmentsCross,
  signedPolygonArea,
  wallBaseAtMm,
  wallBodyProfile,
  wallExteriorSide,
  wallSpan,
  type BimElement,
  type Opening,
  type Room,
  type UnitSystem,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { ARCH_SHARED_PARAM, ARCH_ROOF_KIND, RESIDENTIAL_PARAM } from "./ids";

export type Elements = Readonly<Record<string, BimElement>>;

/** New orders describe what remains after all recorded demolition. */
export function retained(el: BimElement): boolean {
  return isLiveElement(el) && !el.phaseDemolished;
}

/** Whether an element is still there once demolition is done. An opening goes with its host. Checks and orders skip what doesn't stand. */
export function stands(elements: Elements, el: BimElement): boolean {
  if (!retained(el)) return false;
  const host = el.kind === "opening" ? elements[el.hostId] : undefined;
  return host === undefined || retained(host);
}

export const ORDER_STANDING: PhaseStanding = {
  key: "residential.retained",
  of: (el) => retained(el) ? "existing" : "absent",
  meets: (a, b) => retained(a) && retained(b),
  cuts: (host, cutter) => retained(host) && retained(cutter),
};

export interface Interval {
  readonly start: number;
  readonly end: number;
}

/**
 * An opening's hole on its host wall. `lo` and `hi` are above the wall's
 * level, the datum `wallBodyProfile` uses, so a hole and the wall body around
 * it compare directly. `sillMm` alone is above the wall's own base, as authored.
 */
export interface WallOpeningSpan {
  readonly opening: Opening;
  /** Horizontal span along host wall from wall start, mm. */
  readonly a: number;
  readonly b: number;
  readonly lo: number;
  readonly hi: number;
  readonly sillMm: number;
}

/** An outside corner of one storey's clad walls. */
export interface WallCorner {
  readonly key: string;
  readonly point: Vec2;
  /** The two walls whose exterior faces meet here, one per corner board. */
  readonly wallIds: readonly [string, string];
  readonly heightMm: number;
}

export const EPS_MM = 0.5;
/** Wall ends this close meet at one corner. */
export const CORNER_TOL_MM = 150;
/** Walls within 15° of straight make no corner. */
export const MIN_CORNER_SIN = Math.sin((15 * Math.PI) / 180);

export function readNumberValue(elements: Elements, el: BimElement, key: string): number | undefined {
  const value = elementTypeValue(elements, el, key);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function readBooleanValue(elements: Elements, el: BimElement, key: string): boolean | undefined {
  const value = elementTypeValue(elements, el, key);
  return typeof value === "boolean" ? value : undefined;
}

export function readStringValue(elements: Elements, el: BimElement, key: string): string | undefined {
  const value = elementTypeValue(elements, el, key);
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function wallLengthMm(wall: Pick<Wall, "start" | "end">): number {
  return Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
}

export function wallUnitAxes(wall: Pick<Wall, "start" | "end">): { readonly tangent: Vec2; readonly normal: Vec2; readonly lengthMm: number } {
  const len = wallLengthMm(wall);
  if (len <= 1e-6) return { tangent: { x: 1, y: 0 }, normal: { x: 0, y: 1 }, lengthMm: 0 };
  const tx = (wall.end.x - wall.start.x) / len;
  const ty = (wall.end.y - wall.start.y) / len;
  return { tangent: { x: tx, y: ty }, normal: { x: -ty, y: tx }, lengthMm: len };
}

/** Live world position of an opening computed straight from host wall + offset (ignores stale cached `position`). */
export function liveOpeningWorldPoint(wall: Wall, opening: Pick<Opening, "offset">): Vec2 {
  const { tangent } = wallUnitAxes(wall);
  return { x: wall.start.x + tangent.x * opening.offset, y: wall.start.y + tangent.y * opening.offset };
}

function openingWorldSegment(wall: Wall, span: Pick<WallOpeningSpan, "a" | "b">): { readonly p0: Vec2; readonly p1: Vec2 } {
  const { tangent } = wallUnitAxes(wall);
  return {
    p0: { x: wall.start.x + tangent.x * span.a, y: wall.start.y + tangent.y * span.a },
    p1: { x: wall.start.x + tangent.x * span.b, y: wall.start.y + tangent.y * span.b },
  };
}

export function segmentToSegmentDistMm(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): number {
  if (segmentsCross(a0, a1, b0, b1)) return 0;
  return Math.min(
    pointSegmentDistanceMm(a0, b0, b1),
    pointSegmentDistanceMm(a1, b0, b1),
    pointSegmentDistanceMm(b0, a0, a1),
    pointSegmentDistanceMm(b1, a0, a1),
  );
}

/** Whether two outlines share any of the plan, or touch within 1 mm. */
export function ringsOverlapXY(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  if (a.some((p) => pointInPolygon(p, b, 1)) || b.some((p) => pointInPolygon(p, a, 1))) return true;
  return a.some((a0, i) => b.some((b0, j) => segmentToSegmentDistMm(a0, a[(i + 1) % a.length] ?? a0, b0, b[(j + 1) % b.length] ?? b0) <= 1));
}

/** The mean of an outline's corners: where a finding on it is placed. */
export function ringCenter(ring: readonly Vec2[]): Vec2 {
  const n = Math.max(1, ring.length);
  return { x: ring.reduce((s, p) => s + p.x, 0) / n, y: ring.reduce((s, p) => s + p.y, 0) / n };
}

/**
 * The storey an element is on: its level's id, an opening's through its host
 * wall. A name that resolves to no level still tells storeys apart. Null when
 * nothing says, which matches no other element.
 */
export function storeyKeyOf(elements: Elements, el: BimElement): string | null {
  const on = (el.kind === "opening" ? elements[el.hostId] : undefined) ?? el;
  const level = levelOf(elements, on);
  if (level) return level.id;
  return on.partition?.level ? `name:${on.partition.level}` : null;
}

/** `storeyKeyOf`, with everything on no known storey kept together. */
export const levelKeyOf = (elements: Elements, el: BimElement): string => storeyKeyOf(elements, el) ?? "__default__";

/** Doors on a wall with no storey are still near the other openings in that wall. */
const doorKeyOf = (elements: Elements, op: Opening): string => storeyKeyOf(elements, op) ?? `wall:${op.hostId}`;

interface DoorEntry {
  readonly opening: Opening;
  readonly hostId: string;
  readonly span: WallOpeningSpan;
  readonly seg: { readonly p0: Vec2; readonly p1: Vec2 };
}

interface ElementIndex {
  readonly walls: readonly Wall[];
  readonly roofs: readonly BimElement[];
  readonly openingsByHost: ReadonlyMap<string, readonly WallOpeningSpan[]>;
  readonly doorsByStorey: ReadonlyMap<string, readonly DoorEntry[]>;
  readonly roomsByOpening: ReadonlyMap<string, readonly Room[]>;
  readonly openingsByRoom: ReadonlyMap<string, readonly Opening[]>;
}

const elementIndexCache = new WeakMap<Elements, ElementIndex>();

export function openingSpanOf(elements: Elements, op: Opening): WallOpeningSpan {
  const hole = openingHoleSpan(op, elements);
  const host = elements[op.hostId];
  const baseMm = host ? wallBaseAtMm(host, op.offset) : 0;
  return { opening: op, a: hole.a, b: hole.b, lo: baseMm + hole.lo, hi: baseMm + hole.hi, sillMm: openingSillMm(op, elements) };
}

interface RoomEntry {
  readonly room: Room;
  readonly min: Vec2;
  readonly max: Vec2;
}

/** A point this close to a room's outline is in the room, mm. */
const ROOM_EDGE_TOL_MM = 5;

function roomsByStorey(elements: Elements): ReadonlyMap<string, readonly RoomEntry[]> {
  const out = new Map<string, RoomEntry[]>();
  for (const room of elementsOfKind(elements, "room").filter(retained).sort((a, b) => a.id.localeCompare(b.id))) {
    const storey = storeyKeyOf(elements, room);
    const box = polygonBounds(room.outline);
    if (storey === null || !box) continue;
    pushTo(out, storey, { room, min: box.min, max: box.max });
  }
  return out;
}

export function pushTo<T>(map: Map<string, T[]>, key: string, item: T): void {
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

function roomsBeside(host: Wall, op: Opening, rooms: readonly RoomEntry[]): Room[] {
  const center = liveOpeningWorldPoint(host, op);
  const { normal } = wallUnitAxes(host);
  const reach = Math.max(host.thickness / 2, 100) + 150;
  const probes: readonly Vec2[] = [
    center,
    { x: center.x + normal.x * reach, y: center.y + normal.y * reach },
    { x: center.x - normal.x * reach, y: center.y - normal.y * reach },
  ];
  const holds = ({ room, min, max }: RoomEntry, p: Vec2): boolean =>
    p.x >= min.x - ROOM_EDGE_TOL_MM &&
    p.x <= max.x + ROOM_EDGE_TOL_MM &&
    p.y >= min.y - ROOM_EDGE_TOL_MM &&
    p.y <= max.y + ROOM_EDGE_TOL_MM &&
    pointInPolygon(p, room.outline, ROOM_EDGE_TOL_MM);
  return rooms.filter((entry) => probes.some((p) => holds(entry, p))).map((entry) => entry.room);
}

function buildElementIndex(elements: Elements): ElementIndex {
  const walls = elementsOfKind(elements, "wall").filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const openings = elementsOfKind(elements, "opening").filter((op) => stands(elements, op)).sort((a, b) => a.id.localeCompare(b.id));
  const roofs = recordsOfKinds(elements, [ARCH_ROOF_KIND]).filter(retained).sort((a, b) => a.id.localeCompare(b.id));
  const rooms = roomsByStorey(elements);

  const openingsByHost = new Map<string, WallOpeningSpan[]>();
  const doorsByStorey = new Map<string, DoorEntry[]>();
  const roomsByOpening = new Map<string, readonly Room[]>();
  const openingsByRoom = new Map<string, Opening[]>();

  for (const op of openings) {
    const span = openingSpanOf(elements, op);
    pushTo(openingsByHost, op.hostId, span);

    const host = elements[op.hostId];
    if (host?.kind === "wall" && op.openingType === "door") {
      pushTo(doorsByStorey, doorKeyOf(elements, op), { opening: op, hostId: host.id, span, seg: openingWorldSegment(host, span) });
    }

    const explicitId = readStringValue(elements, op, RESIDENTIAL_PARAM.roomId);
    let served: readonly Room[] = [];
    if (explicitId) {
      const target = elements[explicitId];
      if (target?.kind === "room" && retained(target)) served = [target];
    } else if (host?.kind === "wall") {
      served = roomsBeside(host, op, rooms.get(storeyKeyOf(elements, op) ?? "") ?? []);
    }
    roomsByOpening.set(op.id, served);
    if (op.openingType !== "window" && op.openingType !== "door") continue;
    // Interior glazing can be a safety hazard, but cannot serve daylight or escape.
    if (host?.kind !== "wall") continue;
    const exterior = readBooleanValue(elements, host, ARCH_SHARED_PARAM.isExternal);
    const openingExterior = readBooleanValue(elements, op, ARCH_SHARED_PARAM.isExternal);
    if (exterior === false || openingExterior === false || !(exterior || openingExterior)) continue;
    for (const r of served) pushTo(openingsByRoom, r.id, op);
  }

  for (const list of openingsByHost.values()) {
    list.sort((x, y) => x.a - y.a || x.lo - y.lo || x.opening.id.localeCompare(y.opening.id));
  }
  return { walls, roofs, openingsByHost, doorsByStorey, roomsByOpening, openingsByRoom };
}

export function elementIndexOf(elements: Elements): ElementIndex {
  const cached = elementIndexCache.get(elements);
  if (cached) return cached;
  const built = buildElementIndex(elements);
  elementIndexCache.set(elements, built);
  return built;
}

/** A stretch of wall body with straight base and top lines, mm above the wall's level. */
interface BodyPiece {
  readonly x0: number;
  readonly x1: number;
  readonly base0: number;
  readonly base1: number;
  readonly top0: number;
  readonly top1: number;
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** The wall body between two stations, split where its base or top bends or steps. */
function wallBodyPieces(wall: Wall, from: number, to: number): readonly BodyPiece[] {
  const profile = wallBodyProfile(wall) ?? [
    { atMm: 0, baseMm: 0, topMm: wall.height },
    { atMm: wallLengthMm(wall), baseMm: 0, topMm: wall.height },
  ];
  const runs = profile.flatMap((a, i) => {
    const b = profile[i + 1];
    return b && b.atMm - a.atMm > 1e-6 ? [{ a, b }] : [];
  });
  return runs.flatMap(({ a, b }, i) => {
    // Profile stations are whole millimetres, so the end pieces carry on to the wall's true ends.
    const x0 = i === 0 ? from : Math.max(from, a.atMm);
    const x1 = i === runs.length - 1 ? to : Math.min(to, b.atMm);
    if (x1 - x0 <= 1e-6) return [];
    const t0 = (x0 - a.atMm) / (b.atMm - a.atMm);
    const t1 = (x1 - a.atMm) / (b.atMm - a.atMm);
    return [{ x0, x1, base0: mix(a.baseMm, b.baseMm, t0), base1: mix(a.baseMm, b.baseMm, t1), top0: mix(a.topMm, b.topMm, t0), top1: mix(a.topMm, b.topMm, t1) }];
  });
}

export interface WallBodyExtent {
  readonly minBaseMm: number;
  readonly maxTopMm: number;
  /** The lowest the top comes, which a rectangular hole has to clear. */
  readonly minTopMm: number;
}

/** How low and high the wall body reaches between two stations: the long point of a piece cut to cover them. */
export function wallBodyExtent(wall: Wall, from: number, to: number): WallBodyExtent | null {
  const pieces = wallBodyPieces(wall, from, to);
  if (pieces.length === 0) return null;
  const tops = pieces.flatMap((p) => [p.top0, p.top1]);
  return { minBaseMm: Math.min(...pieces.flatMap((p) => [p.base0, p.base1])), maxTopMm: Math.max(...tops), minTopMm: Math.min(...tops) };
}

/** Clip the actual profiled wall face to the room span and cut the union of its openings. */
export function wallFaceAreaMm2(wall: Wall, from: number, to: number,
  cuts: readonly Pick<WallOpeningSpan, "a" | "b" | "lo" | "hi">[], maxHeight = Infinity): number {
  const holes = cuts.map(({ a, b, lo, hi }) => [
    { x: a, y: lo }, { x: b, y: lo }, { x: b, y: hi }, { x: a, y: hi },
  ]);
  let area = 0;
  for (const { x0, x1, base0, base1, top0, top1 } of wallBodyPieces(wall, from, to)) {
    const face = [
      { x: x0, y: base0 }, { x: x1, y: base1 },
      { x: x1, y: Math.min(base1 + maxHeight, top1) }, { x: x0, y: Math.min(base0 + maxHeight, top0) },
    ];
    for (const piece of areaConvexPieces(face, holes)) area += Math.abs(signedPolygonArea(piece));
  }
  return area;
}

export function wallGrossAreaMm2(wall: Wall): number {
  return wallBodyPieces(wall, 0, wallLengthMm(wall)).reduce(
    (sum, p) => sum + (p.x1 - p.x0) * ((Math.max(0, p.top0 - p.base0) + Math.max(0, p.top1 - p.base1)) / 2),
    0,
  );
}

/** The part of 0..1 where a line from `v0` to `v1` is above zero, narrowed from `within`. */
function whereAbove([lo, hi]: readonly [number, number], v0: number, v1: number): readonly [number, number] {
  if (v0 <= 0 && v1 <= 0) return [0, 0];
  if (v0 >= 0 && v1 >= 0) return [lo, hi];
  const t = v0 / (v0 - v1);
  return v1 > v0 ? [Math.max(lo, t), hi] : [lo, Math.min(hi, t)];
}

/** Where along a wall its body reaches into a horizontal band at all, so a piece covering the band is cut to its long point. */
export function wallBandIntervals(wall: Wall, bandBottomMm: number, bandTopMm: number, from = 0, to = wallLengthMm(wall)): readonly Interval[] {
  const spans: Interval[] = [];
  for (const p of wallBodyPieces(wall, from, to)) {
    let part: readonly [number, number] = [0, 1];
    part = whereAbove(part, bandTopMm - p.base0, bandTopMm - p.base1);
    part = whereAbove(part, p.top0 - bandBottomMm, p.top1 - bandBottomMm);
    part = whereAbove(part, p.top0 - p.base0, p.top1 - p.base1);
    const [lo, hi] = part;
    if (hi - lo <= 1e-9) continue;
    const depthAt = (t: number): number => Math.min(mix(p.top0, p.top1, t), bandTopMm) - Math.max(mix(p.base0, p.base1, t), bandBottomMm);
    // The covered depth peaks at an end, or where the top or base line crosses the band's edge.
    const crossings = [(bandTopMm - p.top0) / (p.top1 - p.top0), (bandBottomMm - p.base0) / (p.base1 - p.base0)].filter((t) => t > lo && t < hi);
    if (Math.max(...[lo, hi, ...crossings].map(depthAt)) <= EPS_MM) continue;
    spans.push({ start: mix(p.x0, p.x1, lo), end: mix(p.x0, p.x1, hi) });
  }
  return mergeIntervals(spans);
}

/** Whether the wall body fills a rectangle of its face. */
export function wallCoversCell(wall: Wall, x0: number, x1: number, y0: number, y1: number): boolean {
  const pieces = wallBodyPieces(wall, x0, x1);
  return pieces.length > 0 && pieces.every((p) => Math.max(p.base0, p.base1) <= y0 + EPS_MM && Math.min(p.top0, p.top1) >= y1 - EPS_MM);
}

export function mergeIntervals(raw: readonly Interval[]): readonly Interval[] {
  if (raw.length <= 1) return raw.filter((iv) => iv.end - iv.start > EPS_MM);
  const sorted = raw.filter((iv) => iv.end - iv.start > EPS_MM).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const iv of sorted) {
    const prev = out[out.length - 1];
    if (prev && iv.start <= prev.end + EPS_MM) out[out.length - 1] = { start: prev.start, end: Math.max(prev.end, iv.end) };
    else out.push({ start: iv.start, end: iv.end });
  }
  return out;
}

export function subtractIntervals(bases: readonly Interval[], cuts: readonly Interval[]): readonly Interval[] {
  if (cuts.length === 0) return bases;
  const mergedCuts = mergeIntervals(cuts);
  const out: Interval[] = [];
  for (const base of bases) {
    let cursor = base.start;
    for (const cut of mergedCuts) {
      if (cut.end <= cursor + EPS_MM) continue;
      if (cut.start >= base.end - EPS_MM) break;
      if (cut.start > cursor + EPS_MM) out.push({ start: cursor, end: cut.start });
      cursor = Math.max(cursor, cut.end);
      if (cursor >= base.end - EPS_MM) break;
    }
    if (base.end > cursor + EPS_MM) out.push({ start: cursor, end: base.end });
  }
  return out;
}

/** An opening as a siding piece meets it: along the piece's length and across its width. */
export interface PieceCut {
  readonly along: Interval;
  readonly across: Interval;
}

/**
 * What is left of a siding piece's length after openings. An opening that
 * leaves some of the width only notches the piece, which runs on past it; one
 * that takes the whole width cuts it in two. `solidAt` gives the width the
 * piece covers over a stretch of its length.
 */
export function uncutRuns(run: Interval, cuts: readonly PieceCut[], solidAt: (stretch: Interval) => readonly Interval[]): readonly Interval[] {
  const near = cuts.filter((c) => c.along.end > run.start + EPS_MM && c.along.start < run.end - EPS_MM);
  if (near.length === 0) return [run];
  const stops = [run.start, run.end, ...near.flatMap((c) => [c.along.start, c.along.end]).filter((s) => s > run.start && s < run.end)].sort((a, b) => a - b);
  const removed: Interval[] = [];
  stops.forEach((start, i) => {
    const end = stops[i + 1];
    if (end === undefined || end - start <= 1e-6) return;
    const mid = (start + end) / 2;
    const across = near.filter((c) => c.along.start <= mid && c.along.end >= mid).map((c) => c.across);
    if (across.length > 0 && subtractIntervals(solidAt({ start, end }), across).length === 0) removed.push({ start, end });
  });
  return subtractIntervals([run], removed);
}

/** Indexed live openings hosted on `wall`, sorted left-to-right along the wall. */
export function wallOpeningsOf(elements: Elements, wall: Wall): readonly WallOpeningSpan[] {
  return elementIndexOf(elements).openingsByHost.get(wall.id) ?? [];
}

export function openingExceedsWallBounds(wall: Wall, span: WallOpeningSpan, units: UnitSystem): readonly string[] {
  const issues: string[] = [];
  const len = wallLengthMm(wall);
  if (span.a < -EPS_MM) issues.push(`extends ${lengthText(-span.a, units)} past the wall start`);
  if (span.b > len + EPS_MM) issues.push(`extends ${lengthText(span.b - len, units)} past the wall end`);
  // The hole is level and stands on the base at the opening's centre, so a sloped base is compared there.
  const baseMm = wallBaseAtMm(wall, span.opening.offset);
  if (span.lo < baseMm - EPS_MM) issues.push(`sill sits ${lengthText(baseMm - span.lo, units)} below the wall base`);
  const body = wallBodyExtent(wall, Math.max(0, span.a + EPS_MM), Math.min(len, span.b - EPS_MM));
  if (body && span.hi > body.minTopMm + EPS_MM) issues.push(`head extends ${lengthText(span.hi - body.minTopMm, units)} above the wall top`);
  return issues;
}

interface CornerEnd {
  readonly wall: Wall;
  readonly point: Vec2;
  /** The way the wall leaves the corner, radians. */
  readonly angle: number;
  /** Whether its exterior face is on the left, looking that way. */
  readonly exteriorLeft: boolean;
}

/**
 * Corners of clad walls, storey by storey. Between two neighbouring walls whose
 * exterior faces look at each other, more than half a turn is an outside corner
 * and less is an inside one, which takes no corner boards. Straight joints
 * (within 15°) are neither.
 */
export function wallCornersOf(elements: Elements, walls: readonly Wall[]): { readonly outside: readonly WallCorner[]; readonly insideCount: number } {
  const storeys = new Map<string, CornerEnd[][]>();
  for (const wall of walls) {
    const { tangent, lengthMm } = wallUnitAxes(wall);
    if (lengthMm <= EPS_MM) continue;
    const storey = storeyKeyOf(elements, wall) ?? "";
    const clusters = storeys.get(storey) ?? [];
    storeys.set(storey, clusters);
    const left = wallExteriorSide({ elements }, wall) === "left";
    const ends: readonly CornerEnd[] = [
      { wall, point: wall.start, angle: Math.atan2(tangent.y, tangent.x), exteriorLeft: left },
      { wall, point: wall.end, angle: Math.atan2(-tangent.y, -tangent.x), exteriorLeft: !left },
    ];
    for (const end of ends) {
      const hit = clusters.find(([rep]) => rep !== undefined && Math.hypot(rep.point.x - end.point.x, rep.point.y - end.point.y) <= CORNER_TOL_MM);
      if (hit) hit.push(end);
      else clusters.push([end]);
    }
  }

  const outside: WallCorner[] = [];
  let insideCount = 0;
  for (const [storey, clusters] of storeys) {
    for (const cluster of clusters) {
      const ends = [...cluster].sort((a, b) => a.angle - b.angle || a.wall.id.localeCompare(b.wall.id));
      ends.forEach((end, i) => {
        const next = ends[(i + 1) % ends.length];
        if (!next || next.wall.id === end.wall.id || !end.exteriorLeft || next.exteriorLeft) return;
        const turn = (next.angle - end.angle + 2 * Math.PI) % (2 * Math.PI);
        if (Math.abs(Math.sin(turn)) < MIN_CORNER_SIN) return;
        if (turn < Math.PI) {
          insideCount += 1;
          return;
        }
        const bodies = ends.map((e) => wallSpan(e.wall, e.point));
        outside.push({
          key: `${storey}:${Math.round(end.point.x)},${Math.round(end.point.y)}`,
          point: end.point,
          wallIds: [end.wall.id, next.wall.id],
          heightMm: Math.max(0, Math.max(...bodies.map((b) => b.top)) - Math.min(...bodies.map((b) => b.base))),
        });
      });
    }
  }
  return { outside: outside.sort((a, b) => a.key.localeCompare(b.key)), insideCount };
}

export function roomAreaFt2(room: Room): number {
  const m2 = Number.isFinite(room.areaSqM) && room.areaSqM > 0 ? room.areaSqM : Math.abs(signedPolygonArea(room.outline)) / 1e6;
  return m2 / (0.3048 * 0.3048);
}

export function roomsForOpening(elements: Elements, opening: Opening): readonly Room[] {
  return elementIndexOf(elements).roomsByOpening.get(opening.id) ?? [];
}

export function openingsServingRoom(elements: Elements, room: Room): readonly Opening[] {
  return elementIndexOf(elements).openingsByRoom.get(room.id) ?? [];
}

/**
 * Horizontal distance from an opening to the nearest door jamb on the same
 * wall OR any other wall on the same storey (or explicit
 * parameter override).
 */
export function nearestDoorDistanceMm(elements: Elements, opening: Opening): number | null {
  const explicit = readNumberValue(elements, opening, RESIDENTIAL_PARAM.adjacentDoorDistanceMm);
  if (explicit !== undefined && explicit >= 0) return explicit;
  const host = elements[opening.hostId];
  if (host?.kind !== "wall") return null;
  const targetSpan = openingSpanOf(elements, opening);
  const targetSeg = openingWorldSegment(host, targetSpan);
  const doors = elementIndexOf(elements).doorsByStorey.get(doorKeyOf(elements, opening)) ?? [];
  let best: number | null = null;
  for (const door of doors) {
    if (door.opening.id === opening.id) continue;
    const vertOverlap = targetSpan.hi > door.span.lo + EPS_MM && targetSpan.lo < door.span.hi - EPS_MM;
    if (!vertOverlap) continue;
    const dist =
      door.hostId === host.id
        ? Math.max(0, targetSpan.a - door.span.b, door.span.a - targetSpan.b)
        : segmentToSegmentDistMm(targetSeg.p0, targetSeg.p1, door.seg.p0, door.seg.p1);
    if (best === null || dist < best) best = dist;
  }
  return best;
}
