import { hostLineOf } from "../hosting/rows";
import { hostVoidRow } from "../hosting/contract";
import { hostVoidsOf, voidAreaM2 } from "../hosting/voids";
import type { PackRefusal } from "../packs/points";
import { activePackSet } from "../packs/scope";
import { RATING_KIND_POINT, ratingOf } from "../registry/rating-kind-point";
import { lineJoinsOf } from "../joins/solve";
import type { BimElement, ElementId, ModelState, Vec2 } from "../types";
import { boundarySegmentsNear } from "./boundaries/boundary-index";
import { ancestorsOf } from "./nesting";
import { parseEdgeBoundaryOverrides, resolveEdgeBoundaryOverride, resolveWallEdgeBoundary, type BoundaryConditionOverride } from "./boundary-semantics";
import { containsPoint } from "./space-geometry";
import { spaceAt } from "./space-index";
import type { Space } from "./types";
import { storedField } from "../stored-record";

/**
 * Space boundary facts (contract 1.11.0). Each bounded space publishes its
 * edges as facts any load section, requirement input or space-type table
 * reads like any other quantity. Envelope load calculation stays outside the
 * kernel; this only says what is there.
 */

export const SPACES_BOUNDED_FEATURE = "spaces:bounded";

/** What is on the other side of one edge. */
export type BoundarySide =
  | { readonly kind: "space"; readonly spaceId: ElementId }
  | { readonly kind: "outside" }
  | { readonly kind: "adiabatic" }
  | { readonly kind: "air_boundary"; readonly adjacentSpaceId?: ElementId }
  | { readonly kind: "unknown" };

/** An opening hosted in a bounding element along one edge (a door, a window, a cased opening). */
export interface BoundaryOpening {
  readonly elementId: ElementId;
  /** The opening's kind row label or class label ("Door", "Window"). */
  readonly label: string;
  readonly typeId?: ElementId;
  /** m². */
  readonly areaM2: number;
  /** The hosted kind's void role: `fill` (door / window) or `open` (cased opening, shaft). */
  readonly role: "fill" | "open";
  /** What is beyond the opening itself. One long edge can face a room for part of its length and outdoors for the rest. */
  readonly otherSide: BoundarySide;
}

/** One edge of a space. */
export interface BoundaryFact {
  readonly elementId: ElementId;
  /** The bounding element's kind (`wall`, `space_separator`, an add-on's kind). */
  readonly elementKind: string;
  readonly typeId?: ElementId;
  /** mm. */
  readonly lengthMm: number;
  /** mm, level to ceiling (ceiling record, else the space's ceiling height). */
  readonly heightMm: number;
  readonly otherSide: BoundarySide;
  /** Each opening once per face of its wall, on the edge that holds its centre. */
  readonly openings: readonly BoundaryOpening[];
  /** m². What openings take out of this edge's own stretch of wall. One that runs on past the edge's end takes out only its part here. */
  readonly cutAreaM2: number;
  /** A separation line: bounds, never built, carries no wall area. */
  readonly virtual: boolean;
  /** Explicit authored boundary semantic override when present (`adiabatic`, `air_boundary`, `interior_virtual`, `exterior`). */
  readonly boundaryOverride?: BoundaryConditionOverride;
  /** The bounding element's ratings by rating kind id (`fire_resistance` → 1). */
  readonly ratings: Readonly<Record<string, number>>;
}

/** Quantity keys published on a bounded space's quantity bag. */
export const BOUNDARY_QUANTITY_KEYS = {
  exteriorLength: "qto.boundary.exterior_length",
  exteriorWallArea: "qto.boundary.exterior_wall_area",
  interiorWallArea: "qto.boundary.interior_wall_area",
  windowArea: "qto.boundary.window_area",
  doorCount: "qto.boundary.door_count",
  ratedLength: "qto.boundary.rated_length",
} as const;
export type BoundaryQuantityKey = (typeof BOUNDARY_QUANTITY_KEYS)[keyof typeof BOUNDARY_QUANTITY_KEYS];

type Elements = Readonly<Record<string, BimElement>>;

/** How far past an edge to look for the room on its other side (mm): through the wall's thickness, at a few depths. */
const PROBES_MM = [60, 160, 320, 640] as const;

function numberField(el: BimElement | undefined, key: string): number | null {
  const v = el ? storedField(el, key) : undefined;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function typeIdOf(el: BimElement): ElementId | undefined {
  return "typeId" in el && typeof el.typeId === "string" ? (el.typeId as ElementId) : undefined;
}

/** Clear of a wall's face when stepping aside from it (mm). */
const STEP_MM = 10;
/** Walls standing side by side against one edge: how many to step past each way. */
const MAX_BUTTING = 4;

/** Where a line leaves the closed outline it is inside at `s`, as distances along it. */
function crossingAt(outline: readonly Vec2[], from: Vec2, u: Vec2, s: number): readonly [number, number] | null {
  let lo = -Infinity;
  let hi = Infinity;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i] as Vec2;
    const q = outline[(i + 1) % outline.length] as Vec2;
    const dp = (p.x - from.x) * -u.y + (p.y - from.y) * u.x;
    const dq = (q.x - from.x) * -u.y + (q.y - from.y) * u.x;
    if (dp > 0 === dq > 0) continue;
    const t = dp / (dp - dq);
    const at = (p.x + (q.x - p.x) * t - from.x) * u.x + (p.y + (q.y - p.y) * t - from.y) * u.y;
    if (at <= s) lo = Math.max(lo, at);
    if (at >= s) hi = Math.min(hi, at);
  }
  return Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : null;
}

/** The stretch, along `u` from `from`, that lies inside a wall's body at `s`; null when no body is there. */
function bodyAcross(elements: Elements, levelId: ElementId, from: Vec2, u: Vec2, s: number): readonly [number, number] | null {
  const p = { x: from.x + u.x * s, y: from.y + u.y * s };
  const ids = new Set(boundarySegmentsNear(elements, levelId, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }).map((seg) => seg.elementId));
  for (const id of ids) {
    const body = lineJoinsOf(elements, id)?.outline;
    if (body && body.length >= 3 && containsPoint(body, p)) return crossingAt(body, from, u, s);
  }
  return null;
}

/**
 * What is beyond an edge of a space at one place along it (`atMm` from `a`;
 * default its middle): the room a probe just past it lands in (not this space
 * or one it sits inside), outside when none is, unknown off a level.
 *
 * Where a wall butts the far side of the edge, the probe runs up the inside
 * of that wall and finds no room there, so the reading is taken just past
 * each side of it. With a room on one side only, the edge is outside.
 *
 * The one reader of an edge's other side: the boundary facts, the 3D
 * extractor and an opening's own side all ask it. `outline` runs
 * counter-clockwise, so outside is to the right of each edge.
 */
export function sideBeyondEdge(elements: Elements, space: Space, levelId: ElementId, a: Vec2, b: Vec2, atMm?: number): BoundarySide {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len === 0) return { kind: "unknown" };
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const n = { x: u.y, y: -u.x };
  const own = new Set<string>([space.id, ...ancestorsOf(elements, space).map((p) => p.id)]);
  const roomAt = (s: number): BoundarySide | null => {
    for (const d of PROBES_MM) {
      const hit = spaceAt(elements, levelId, { x: a.x + u.x * s + n.x * d, y: a.y + u.y * s + n.y * d });
      if (hit && !own.has(hit.id)) return { kind: "space", spaceId: hit.id };
    }
    return null;
  };
  const at = atMm ?? len / 2;
  const direct = roomAt(at);
  if (direct) return direct;
  const deepest = PROBES_MM[PROBES_MM.length - 1] as number;
  const from = { x: a.x + n.x * deepest, y: a.y + n.y * deepest };
  const sides: (BoundarySide | null)[] = [];
  for (const way of [0, 1] as const) {
    let s = at;
    for (let i = 0; i < MAX_BUTTING; i++) {
      const body = bodyAcross(elements, levelId, from, u, s);
      if (!body) break;
      s = way === 0 ? body[0] - STEP_MM : body[1] + STEP_MM;
    }
    if (s === at) return { kind: "outside" };
    if (s >= 0 && s <= len) sides.push(roomAt(s));
  }
  const [first] = sides;
  return first && sides.every((side) => side !== null) ? first : { kind: "outside" };
}

/** An opening met along an edge: how far its centre is from where the edge starts, and whether the edge runs the host's way (which face it is on). */
interface MetOpening {
  readonly opening: BoundaryOpening;
  readonly fromStartMm: number;
  readonly forward: boolean;
}

/** The area of an outline between two stations along its host, m². */
function areaBetweenM2(profile: readonly Vec2[], lo: number, hi: number): number {
  let sum = 0;
  profile.forEach((p, i) => {
    const q = profile[(i + 1) % profile.length] ?? p;
    if (p.x === q.x) return;
    const from = Math.min(hi, Math.max(lo, p.x));
    const to = Math.min(hi, Math.max(lo, q.x));
    const heightAt = (x: number): number => p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x);
    sum += ((heightAt(from) + heightAt(to)) / 2) * (to - from);
  });
  return Math.abs(sum) / 1e6;
}

interface EdgeOpenings {
  readonly met: readonly MetOpening[];
  readonly cutAreaM2: number;
}
const NO_OPENINGS: EdgeOpenings = { met: [], cutAreaM2: 0 };

/** The voids hosted in `host` whose centre lies along this edge's stretch of it, and the area all its voids cut from that stretch. */
function openingsAlong(elements: Elements, host: BimElement, a: Vec2, b: Vec2, sideAt: (alongMm: number) => BoundarySide): EdgeOpenings {
  const line = hostLineOf(host, elements);
  if (!line) return NO_OPENINGS;
  const len = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  if (len === 0) return NO_OPENINGS;
  const ux = (line.end.x - line.start.x) / len;
  const uy = (line.end.y - line.start.y) / len;
  const along = (p: Vec2): number => (p.x - line.start.x) * ux + (p.y - line.start.y) * uy;
  const lo = Math.min(along(a), along(b));
  const hi = Math.max(along(a), along(b));
  const voids = hostVoidsOf(elements, host.id);
  const cutAreaM2 = voids.reduce((sum, v) => sum + (elements[v.elementId] ? areaBetweenM2(v.profile, lo, hi) : 0), 0);
  const met = voids.flatMap((v): MetOpening[] => {
    const xs = v.profile.map((p) => p.x);
    const centre = (Math.min(...xs) + Math.max(...xs)) / 2;
    if (centre < lo || centre > hi) return [];
    const el = elements[v.elementId];
    if (!el) return [];
    const type = "openingType" in el && typeof el.openingType === "string" ? el.openingType : null;
    const label = type ? `${type.charAt(0).toUpperCase()}${type.slice(1)}` : (hostVoidRow(el.kind)?.label ?? el.kind.replace(/_/g, " "));
    const typeId = typeIdOf(el);
    const fromStartMm = Math.abs(centre - along(a));
    return [{ opening: { elementId: el.id, label, ...(typeId ? { typeId } : {}), areaM2: voidAreaM2(v), role: v.role, otherSide: sideAt(fromStartMm) }, fromStartMm, forward: along(b) > along(a) }];
  });
  return { met, cutAreaM2 };
}

/**
 * Each edge's openings, with one whose centre is exactly where two edges of the same face meet kept on the edge that
 * starts there, so it is counted once. One the space meets on both faces of its wall stays on both.
 */
function eachOnce(edges: readonly (readonly MetOpening[])[]): BoundaryOpening[][] {
  const face = (m: MetOpening): string => `${m.forward ? "+" : "-"}${m.opening.elementId}`;
  const keeper = new Map<string, MetOpening>();
  for (const m of edges.flat()) {
    const kept = keeper.get(face(m));
    if (!kept || m.fromStartMm < kept.fromStartMm) keeper.set(face(m), m);
  }
  return edges.map((met) => met.filter((m) => keeper.get(face(m)) === m).map((m) => m.opening));
}

function ratingsOf(elements: Elements, el: BimElement): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of activePackSet().items(RATING_KIND_POINT)) {
    const r = ratingOf(elements, el, row.id);
    if (r !== null) out[row.id] = r;
  }
  return out;
}

/** A bounded space's edges in `elements`, in outline order; empty for any other space. */
export function boundaryFactsIn(elements: Elements, space: Space): BoundaryFact[] {
  if (space.bounds.kind !== "bounded") return [];
  const { levelId, boundary } = space.bounds;
  const parsedOverrides = parseEdgeBoundaryOverrides(space);
  const met: EdgeOpenings[] = [];
  const facts = boundary.flatMap((ref, edgeIdx) => {
    const el = elements[ref.elementId];
    if (!el) return [];
    const typeId = typeIdOf(el);
    const isSeparator = el.kind === "space_separator";
    const inferredSide = sideBeyondEdge(elements, space, levelId, ref.start, ref.end);
    const override = resolveEdgeBoundaryOverride(space, edgeIdx, { segmentId: ref.elementId, host: el, parsedOverrides });
    let otherSide: BoundarySide = inferredSide;
    let virtual = isSeparator;
    if (override) {
      const inferredAdj =
        inferredSide.kind === "space"
          ? ({ kind: "surface", adjacentSpaceId: inferredSide.spaceId } as const)
          : ({ kind: "outside" } as const);
      const resolved = resolveWallEdgeBoundary(inferredAdj, isSeparator, override);
      virtual = resolved.virtual;
      if (resolved.adjacency.kind === "adiabatic") otherSide = { kind: "adiabatic" };
      else if (resolved.adjacency.kind === "air_boundary") {
        otherSide = {
          kind: "air_boundary",
          ...(resolved.adjacency.adjacentSpaceId ? { adjacentSpaceId: resolved.adjacency.adjacentSpaceId } : {}),
        };
      } else if (resolved.adjacency.kind === "surface") otherSide = { kind: "space", spaceId: resolved.adjacency.adjacentSpaceId };
      else otherSide = { kind: "outside" };
    }
    met.push(virtual ? NO_OPENINGS : openingsAlong(elements, el, ref.start, ref.end, (s) => (override ? otherSide : sideBeyondEdge(elements, space, levelId, ref.start, ref.end, s))));
    return [
      {
        elementId: el.id,
        elementKind: el.kind,
        ...(typeId ? { typeId } : {}),
        lengthMm: Math.hypot(ref.end.x - ref.start.x, ref.end.y - ref.start.y),
        heightMm: space.ceilingHeightMm ?? numberField(el, "height") ?? 0,
        otherSide,
        virtual,
        ...(override ? { boundaryOverride: override } : {}),
        ratings: virtual ? {} : ratingsOf(elements, el),
      },
    ];
  });
  const openings = eachOnce(met.map((edge) => edge.met));
  return facts.map((fact, i) => ({ ...fact, openings: openings[i] ?? [], cutAreaM2: met[i]?.cutAreaM2 ?? 0 }));
}

/** Every record the facts read: the bounding elements, their types and what they host. A change to any re-reads them. */
export function boundaryFactReads(elements: Elements, space: Space): string[] {
  if (space.bounds.kind !== "bounded") return [];
  const ids = new Set<string>();
  for (const ref of space.bounds.boundary) {
    ids.add(ref.elementId);
    // A rating can be inherited from the bounding element's type.
    const el = elements[ref.elementId];
    const typeId = el && typeIdOf(el);
    if (typeId) ids.add(typeId);
    for (const v of hostVoidsOf(elements, ref.elementId)) ids.add(v.elementId);
  }
  return [...ids];
}

/** One space's edges: what bounds it, how long and high, what is beyond, the doors and windows in it, its ratings. */
export function spaceBoundaryFacts(model: ModelState, spaceId: ElementId): readonly BoundaryFact[] | PackRefusal {
  const s = model.elements[spaceId];
  if (s?.kind !== "space") return { refused: `There is no space ${spaceId}` };
  if (s.bounds.kind !== "bounded") return { refused: `${[s.name, s.number].filter((t) => t.trim() !== "").join(" ") || spaceId} isn't bounded by walls, so it has no wall-by-wall facts. Make it from its walls (Room from walls) to get them` };
  return boundaryFactsIn(model.elements, s);
}
