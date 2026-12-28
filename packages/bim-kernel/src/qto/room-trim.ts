// SPDX-License-Identifier: Apache-2.0
import { polygonBounds } from "../drawing/polygon-clip";
import { hostLineOf, openingHoleSpan } from "../hosting/rows";
import { hostVoidsOf } from "../hosting/voids";
import { levelOf } from "../fields/providers/level-room";
import { areaConvexPieces, isConvexRing } from "../placement/area-pieces";
import { sampleWallProfileMm, wallProfileCoversBand, wallProfileStretch } from "../placement/wall-span";
import { boundaryFactsIn } from "../spaces/boundary-facts";
import type { BoundaryRef, Space } from "../spaces/types";
import type { BimElement, ElementId, Vec2 } from "../types";
import { hostedIds } from "./hosted";

/**
 * Baseboard and crown lengths of rooms, along the wall faces that bound them, less the openings that cut the trim.
 * Reads the room's stored edges and the voids hosted in its walls. Nothing is drawn, created or priced.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The height a trim takes up on the wall, mm above the room's level. */
export interface TrimBand {
  readonly bottomMm: number;
  readonly topMm: number;
}

export interface RoomTrimOptions {
  /** Rooms to measure. Absent: every space. */
  readonly spaceIds?: readonly string[];
  /** Height of the baseboard above the room's level, mm. Absent: no baseboard. */
  readonly baseboardHeightMm?: number;
  /** Top of the crown above the room's level, and how far it comes down the wall (default 0: a line at that height), mm. Absent: no crown. */
  readonly crown?: { readonly topMm: number; readonly heightMm?: number };
}

export interface TrimOpening {
  readonly elementId: ElementId;
  readonly hostId: ElementId;
  /** Length of this room's edge it covers at the trim's heights, mm. Overlapping openings each show their own, but are deducted once. */
  readonly lengthMm: number;
}

export type TrimProblem =
  /** A hosted opening with no usable size or position: the net is withheld. */
  | "unknown_opening"
  /** The wall stops short of the trim, or starts above it, on part or all of the edge: the edge is left out. */
  | "wall_misses_trim"
  /** The bounding element has no straight line to place its openings along: the net is withheld. */
  | "unsupported_host"
  /** The bounding element is gone: the edge is left out. */
  | "missing_element";

export interface TrimIssue {
  readonly problem: TrimProblem;
  readonly elementIds: readonly ElementId[];
  /** Length of edge it concerns, mm. */
  readonly lengthMm: number;
}

/** One straight stretch of wall face the trim covers without a break, from a corner or opening to the next. */
export interface TrimPiece {
  readonly hostId: ElementId;
  readonly start: Vec2;
  readonly end: Vec2;
  readonly lengthMm: number;
}

export interface TrimRun {
  readonly band: TrimBand;
  /** Built edges the trim can run along, before openings, mm. */
  readonly grossMm: number;
  /** Length openings take out, each stretch once, mm. */
  readonly deductedMm: number;
  /** `grossMm` less `deductedMm`. Null when an issue makes the deduction unknown. */
  readonly netMm: number | null;
  /** The walls (and other built edges) measured. */
  readonly sourceIds: readonly ElementId[];
  readonly openings: readonly TrimOpening[];
  /** What the openings leave of each edge, in order round the room. They add up to `netMm`. An edge whose openings aren't all known has none here. */
  readonly pieces: readonly TrimPiece[];
  readonly issues: readonly TrimIssue[];
}

export interface RoomTrim {
  readonly spaceId: ElementId;
  readonly number: string;
  readonly name: string;
  /** Separation lines and air boundaries, where there is no wall to trim, mm. */
  readonly virtualMm: number;
  readonly baseboard?: TrimRun;
  readonly crown?: TrimRun;
}

export type RoomNotMeasuredReason =
  | "not_found"
  /** Drawn or typed, not found from its walls, so it has no wall edges. */
  | "no_wall_edges"
  /** Its walls no longer close, so its stored edges are out of date. */
  | "walls_open";

export interface RoomTrimTakeoff {
  readonly rooms: readonly RoomTrim[];
  readonly notMeasured: readonly { readonly spaceId: string; readonly reason: RoomNotMeasuredReason }[];
}

type Span = readonly [number, number];

/** Total length the spans cover, each stretch once. */
function coveredMm(spans: readonly Span[]): number {
  let total = 0;
  let reached = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, b - Math.max(a, reached));
    reached = Math.max(reached, b);
  }
  return total;
}

/** Shorter than this is round-off between an opening and a corner, mm. */
const NO_PIECE_MM = 0.01;

/** The stretches of `span` the cuts leave. */
function leftOf([from, to]: Span, cuts: readonly Span[]): Span[] {
  const out: Span[] = [];
  let reached = from;
  for (const [a, b] of [...cuts].sort((x, y) => x[0] - y[0])) {
    if (a - reached > NO_PIECE_MM) out.push([reached, a]);
    reached = Math.max(reached, b);
  }
  if (to - reached > NO_PIECE_MM) out.push([reached, to]);
  return out;
}

/** Stretches of an edge as pieces, in the edge's own direction. */
function piecesOf(edge: BoundaryRef, span: Span, forward: boolean, stretches: readonly Span[]): TrimPiece[] {
  const at = (s: number): Vec2 => {
    const t = (forward ? s - span[0] : span[1] - s) / (span[1] - span[0]);
    return { x: edge.start.x + (edge.end.x - edge.start.x) * t, y: edge.start.y + (edge.end.y - edge.start.y) * t };
  };
  const out = stretches.map(([a, b]): TrimPiece => ({ hostId: edge.elementId, start: at(forward ? a : b), end: at(forward ? b : a), lengthMm: b - a }));
  return forward ? out : out.reverse();
}

const elevationOf = (elements: Elements, el: BimElement): number => levelOf(elements, el)?.elevationMm ?? 0;

/** One edge laid along its host: where it starts and ends along the host's line. Null for a host with no line. */
function alongHost(elements: Elements, host: BimElement, a: Vec2, b: Vec2): Span | null {
  const line = hostLineOf(host, elements);
  if (!line) return null;
  const dx = line.end.x - line.start.x;
  const dy = line.end.y - line.start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;
  const at = (p: Vec2): number => ((p.x - line.start.x) * dx + (p.y - line.start.y) * dy) / length;
  const [s, e] = [at(a), at(b)];
  return s <= e ? [s, e] : [e, s];
}

/** Whether a wall's face covers the whole band all the way along the span. `rise` is its level above the room's, mm. */
function coversBand(host: BimElement, [a, b]: Span, band: TrimBand, rise: number): boolean {
  if (host.kind !== "wall") return true;
  return wallProfileCoversBand(wallProfileStretch(host, a, b, host.height), band.bottomMm - rise, band.topMm - rise);
}

/** An opening this little into the band (mm) only touches it. */
const TOUCH_MM = 0.01;

/** The stretches along the wall where an opening's own outline reaches into heights `low` to `high`, so a round one takes out only its width there. */
function cutSpans(profile: readonly Vec2[], low: number, high: number): Span[] {
  // A convex opening has one span. Splitting it introduces internal seams that can look like tangencies.
  const pieces = isConvexRing(profile) ? [profile] : areaConvexPieces(profile, []);
  return pieces.flatMap((piece): Span[] => {
    const bounds = polygonBounds(piece);
    // One that only touches the band takes nothing out of it.
    if (!bounds || high - bounds.min.y <= TOUCH_MM || bounds.max.y - low <= TOUCH_MM) return [];
    let left = Infinity;
    let right = -Infinity;
    const include = (x: number): void => {
      left = Math.min(left, x);
      right = Math.max(right, x);
    };
    piece.forEach((p, i) => {
      const q = piece[(i + 1) % piece.length] ?? p;
      if (p.y >= low && p.y <= high) include(p.x);
      for (const y of [low, high]) {
        if ((p.y - y) * (q.y - y) < 0) include(p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y));
      }
    });
    return right > left ? [[left, right]] : [];
  });
}

function measureRun(elements: Elements, space: Space, edges: readonly BoundaryRef[], missing: readonly BoundaryRef[], band: TrimBand): TrimRun {
  const roomElevation = elevationOf(elements, space);
  const sourceIds = new Set<ElementId>();
  const openings: TrimOpening[] = [];
  const pieces: TrimPiece[] = [];
  const issues: TrimIssue[] = [];
  const lengthOf = (e: BoundaryRef): number => Math.hypot(e.end.x - e.start.x, e.end.y - e.start.y);
  let grossMm = 0;
  let deductedMm = 0;
  let known = true;
  for (const e of missing) issues.push({ problem: "missing_element", elementIds: [e.elementId], lengthMm: lengthOf(e) });
  for (const edge of edges) {
    const host = elements[edge.elementId];
    if (!host) continue;
    const length = lengthOf(edge);
    const span = alongHost(elements, host, edge.start, edge.end);
    if (!span) {
      grossMm += length;
      sourceIds.add(host.id);
      if (hostedIds(elements, host.id).length > 0) {
        known = false;
        issues.push({ problem: "unsupported_host", elementIds: [host.id], lengthMm: length });
      } else {
        pieces.push({ hostId: host.id, start: edge.start, end: edge.end, lengthMm: length });
      }
      continue;
    }
    const rise = elevationOf(elements, host) - roomElevation;
    if (!coversBand(host, span, band, rise)) {
      issues.push({ problem: "wall_misses_trim", elementIds: [host.id], lengthMm: length });
      continue;
    }
    grossMm += length;
    sourceIds.add(host.id);
    const voids = hostVoidsOf(elements, host.id);
    const placed = new Set<string>(voids.map((v) => v.elementId));
    const unknown = [...hostedIds(elements, host.id)].flatMap((id) => {
      const el = elements[id];
      if (el?.kind !== "opening" || placed.has(id)) return [];
      // The centre can lie in the next room while the rough opening reaches this one.
      if (!Number.isFinite(el.offset) || !Number.isFinite(el.width) || el.width <= 0) return [el.id];
      const { a, b } = openingHoleSpan(el, elements);
      return b <= span[0] || a >= span[1] ? [] : [el.id];
    });
    const cuts: Span[] = [];
    for (const v of voids) {
      const bounds = polygonBounds(v.profile);
      if (!bounds || v.profile.length < 3 || !v.profile.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) {
        unknown.push(v.elementId);
        continue;
      }
      const base = rise + sampleWallProfileMm(host, (bounds.min.x + bounds.max.x) / 2, 0).baseMm;
      const own = cutSpans(v.profile, band.bottomMm - base, band.topMm - base)
        .map(([from, to]): Span => [Math.max(from, span[0]), Math.min(to, span[1])]).filter(([from, to]) => to > from);
      if (own.length === 0) continue;
      cuts.push(...own);
      openings.push({ elementId: v.elementId, hostId: host.id, lengthMm: coveredMm(own) });
    }
    if (unknown.length > 0) {
      known = false;
      issues.push({ problem: "unknown_opening", elementIds: unknown, lengthMm: length });
    } else if (cuts.length === 0) {
      // Whole, also round a wall's end, where the edge has no length along the wall.
      pieces.push({ hostId: host.id, start: edge.start, end: edge.end, lengthMm: length });
    } else {
      const line = hostLineOf(host, elements);
      const forward = !line || (edge.end.x - edge.start.x) * (line.end.x - line.start.x) + (edge.end.y - edge.start.y) * (line.end.y - line.start.y) >= 0;
      pieces.push(...piecesOf(edge, span, forward, leftOf(span, cuts)));
    }
    deductedMm += coveredMm(cuts);
  }
  return { band, grossMm, deductedMm, netMm: known ? grossMm - deductedMm : null, sourceIds: [...sourceIds], openings, pieces, issues };
}

/** Baseboard and crown lengths, room by room, in id order. See `RoomTrimOptions` for what sets each trim's height. */
export function roomTrimTakeoff(elements: Elements, options: RoomTrimOptions): RoomTrimTakeoff {
  const { baseboardHeightMm, crown } = options;
  if (baseboardHeightMm === undefined && !crown) throw new Error("Give a baseboard height, a crown, or both.");
  if (baseboardHeightMm !== undefined && !(Number.isFinite(baseboardHeightMm) && baseboardHeightMm > 0)) throw new Error("The baseboard height must be more than 0.");
  const drop = crown?.heightMm ?? 0;
  if (crown && !(Number.isFinite(crown.topMm) && Number.isFinite(drop) && drop >= 0 && crown.topMm - drop > 0)) throw new Error("The crown must sit wholly above the floor, with a height of 0 or more.");

  // A drawn room (kind "room") has no wall edges: it is named, as cost.roomWallFinishes names it, never left out.
  const ids = options.spaceIds ? [...new Set(options.spaceIds)] : Object.values(elements).filter((el) => el.kind === "space" || el.kind === "room").map((el) => el.id);
  const rooms: RoomTrim[] = [];
  const notMeasured: { spaceId: string; reason: RoomNotMeasuredReason }[] = [];
  for (const id of ids.sort()) {
    const space = elements[id];
    if (space?.kind !== "space" && space?.kind !== "room") {
      notMeasured.push({ spaceId: id, reason: "not_found" });
      continue;
    }
    if (space.kind === "room" || space.bounds.kind !== "bounded") {
      notMeasured.push({ spaceId: id, reason: "no_wall_edges" });
      continue;
    }
    if (space.bounds.open) {
      notMeasured.push({ spaceId: id, reason: "walls_open" });
      continue;
    }
    const present = space.bounds.boundary.filter((ref) => elements[ref.elementId]);
    const missing = space.bounds.boundary.filter((ref) => !elements[ref.elementId]);
    // One fact per edge whose element is present, in the same order.
    const facts = boundaryFactsIn(elements, space);
    const built = present.filter((_, i) => !facts[i]?.virtual);
    const run = (band: TrimBand): TrimRun => measureRun(elements, space, built, missing, band);
    rooms.push({
      spaceId: space.id,
      number: space.number,
      name: space.name,
      virtualMm: facts.reduce((sum, f) => sum + (f.virtual ? f.lengthMm : 0), 0),
      ...(baseboardHeightMm !== undefined ? { baseboard: run({ bottomMm: 0, topMm: baseboardHeightMm }) } : {}),
      ...(crown ? { crown: run({ bottomMm: crown.topMm - drop, topMm: crown.topMm }) } : {}),
    });
  }
  return { rooms, notMeasured };
}
