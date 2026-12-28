// SPDX-License-Identifier: Apache-2.0
import {
  ancestorsOf, asElementId, boundarySegmentsOnLevel, clipSegmentToPolygon, containsPoint, elementsOfKind, elementValueSource, hostLineOf, hostVoidsOf, isBuildingStoryLevel, isRoofDatumLevel, isLiveElement, modelLevels, outlineCentroid, sideBeyondEdge, signedPolygonArea, slabMaterialProblem, slabTopAt, spaceAt, spaceBoundaryFacts, wallBodyProfile, wallProfileAt, WALL_JOIN_ROW, zoneBoundsOf,
  type BimElement, type ElementId, type Level, type ModelState, type Space, type Vec2, type Zone,
} from "@permitzip/bim-kernel";
import { ratingOf, ratingSourceOf } from "@permitzip/bim-kernel/rated-routes";
import { insideSlab, slabRings } from "./building-code-geometry";
import { FIRE_RESISTANCE_RATING } from "./ratings";

/**
 * Named compartments and what is modeled round them. A compartment is a zone with a purpose such as `fire_area`: its
 * rooms, or its own outline. Nothing is assigned here and no requirement is known: the caller gives the hours to
 * compare with. Only modeled walls, doors and windows are read, never joints, fill or what is inside a wall.
 */

export interface CompartmentOptions {
  /** Zone ids. Absent: every zone of `purpose`. */
  readonly ids?: readonly string[];
  /** Default `fire_area`. */
  readonly purpose?: string;
  /** Hours the walls must have, and the doors and windows in them. */
  readonly wallHours?: number;
  readonly openingHours?: number;
  /** A parameter that names each rating's source, such as a tested assembly number. */
  readonly evidenceKey?: string;
  /** Don't compare walls with no room modeled beyond them. They are still listed. */
  readonly skipOutside?: boolean;
}

export type CompartmentBeyond =
  | { readonly kind: "compartment"; readonly id: ElementId; readonly name: string }
  | { readonly kind: "room"; readonly id: ElementId; readonly name: string }
  /** No room is modeled there. It may be outdoors, or a room nobody drew. */
  | { readonly kind: "nothing_modeled" };

export interface CompartmentRating {
  readonly hours: number | null;
  /** Whether the element sets it, or its type does. */
  readonly from: "element" | "type" | null;
  /** The text under `evidenceKey`. Null when none is given, or no key was asked for. */
  readonly evidence: string | null;
}

export type CompartmentIssue = "not_built" | "no_rating" | "under_rated" | "stops_short" | "height_unknown" | "no_evidence" | "open_hole";

export interface CompartmentOpening extends CompartmentRating {
  readonly id: ElementId;
  readonly name: string;
  readonly issues: readonly CompartmentIssue[];
}

export interface CompartmentSide extends CompartmentRating {
  /** The wall or separation line. Null where the outline follows nothing. */
  readonly elementId: ElementId | null;
  readonly name: string;
  readonly built: "wall" | "line_only" | "nothing";
  readonly lengthMm: number;
  readonly beyond: readonly CompartmentBeyond[];
  /** Largest measured gap to the floor above. Null when no stretch could be measured.
   * A height_unknown issue means coverage was incomplete even if another stretch has a known gap. */
  readonly gapAboveMm: number | null;
  readonly openings: readonly CompartmentOpening[];
  readonly issues: readonly CompartmentIssue[];
  /** Where it is, for finding a stretch with no element. */
  readonly at: Vec2;
}

export type CompartmentProblemKind = "no_rooms" | "room_missing" | "room_in_two" | "room_has_no_walls" | "level_unread" | "outline_unread";

export interface Compartment {
  readonly id: ElementId;
  readonly name: string;
  /** Its rooms. For one drawn as an outline, the rooms whose middle is inside it. */
  readonly roomIds: readonly ElementId[];
  readonly drawnAs: "rooms" | "outline";
  readonly sides: readonly CompartmentSide[];
  readonly problems: readonly { readonly problem: CompartmentProblemKind; readonly ids: readonly ElementId[]; readonly message: string }[];
}

export interface CompartmentReport {
  readonly compartments: readonly Compartment[];
  /** Walls two compartments share, once each. */
  readonly shared: readonly { readonly between: readonly [ElementId, ElementId]; readonly elementIds: readonly ElementId[] }[];
  /** Rooms on the same levels that no compartment of this purpose holds. */
  readonly unassignedRoomIds: readonly ElementId[];
}

/** A wall's face can sit this far from the outline drawn on it, mm. */
const ON_LINE_MM = 2;
/** Stretches shorter than this are corners, mm. */
const SCRAP_MM = 5;
/** How far apart to look past an edge, mm, and how often at most. */
const LOOK_EVERY_MM = 1000, MAX_LOOKS = 40;
/** How far past an outline's edge to look for what is there: through the wall, at a few depths. */
const PROBES_MM = [60, 160, 320, 640] as const;

type Elements = ModelState["elements"];
interface Piece { readonly a: Vec2; readonly b: Vec2; readonly levelId: ElementId; readonly elementId: ElementId | null; readonly virtual: boolean; readonly space: Space | null }
interface Member { readonly zone: Zone; readonly drawnAs: "rooms" | "outline"; readonly rooms: readonly Space[]; readonly outline?: { readonly levelId: ElementId; readonly ring: readonly Vec2[] } }

const nameOfRoom = (s: Space): string => [s.number, s.name].map((t) => t.trim()).filter((t) => t !== "").join(" ") || s.id;
function nameOfElement(elements: Elements, id: ElementId): string {
  const el = elements[id];
  const stored = el && "mark" in el ? el.mark : undefined, value = el ? elementValueSource(elements, el, "mark").value : undefined;
  return [stored, value].map((m) => (typeof m === "string" ? m.trim() : "")).find((m) => m !== "") ?? id;
}
const levelOfRoom = (s: Space): ElementId | null => ("levelId" in s.bounds ? s.bounds.levelId : null);
/** A room split into smaller ones is held through them, and holding it holds them. */
const holds = (elements: Elements, rooms: readonly Space[], room: Space): boolean => { const ids = new Set<string>([room.id, ...ancestorsOf(elements, room).map((p) => p.id)]); return rooms.some((r) => ids.has(r.id)); };
const some = (names: readonly string[]): string => `${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}`;

function rated(elements: Elements, el: BimElement, evidenceKey: string | undefined): CompartmentRating {
  const source = ratingSourceOf(elements, el, FIRE_RESISTANCE_RATING.id);
  const hours = ratingOf(elements, el, FIRE_RESISTANCE_RATING.id);
  const text = evidenceKey === undefined ? undefined : elementValueSource(elements, el, evidenceKey).value;
  return { hours, from: hours === null ? null : (source?.ownKeys.length ?? 0) > 0 ? "element" : "type", evidence: typeof text === "string" && text.trim() !== "" ? text.trim() : null };
}

/** The outline's edges, cut where one wall ends and another starts. Where no wall's face is on it, the piece has no element. */
function outlinePieces(model: ModelState, levelId: ElementId, ring: readonly Vec2[]): readonly Piece[] | null {
  const read = boundarySegmentsOnLevel(model, levelId);
  if ("refused" in read) return null;
  const out: Piece[] = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a, len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) return;
    const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    const along = (p: Vec2): number => (p.x - a.x) * u.x + (p.y - a.y) * u.y;
    const off = (p: Vec2): number => Math.abs((p.x - a.x) * -u.y + (p.y - a.y) * u.x);
    const runs = read.flatMap((s) => {
      if (off(s.start) > ON_LINE_MM || off(s.end) > ON_LINE_MM) return [];
      const lo = Math.max(0, Math.min(along(s.start), along(s.end))), hi = Math.min(len, Math.max(along(s.start), along(s.end)));
      return hi - lo > SCRAP_MM ? [{ id: s.elementId, lo, hi }] : [];
    }).sort((p, q) => p.lo - q.lo || q.hi - p.hi);
    const at = (s: number): Vec2 => ({ x: a.x + u.x * s, y: a.y + u.y * s });
    const add = (lo: number, hi: number, id: ElementId | null): void => {
      if (hi - lo > SCRAP_MM) out.push({ a: at(lo), b: at(hi), levelId, elementId: id, virtual: id !== null && model.elements[id]?.kind === "space_separator", space: null });
    };
    let reached = 0;
    for (const run of runs) {
      if (run.hi <= reached) continue;
      add(reached, run.lo, null);
      add(Math.max(reached, run.lo), run.hi, run.id);
      reached = run.hi;
    }
    add(reached, len, null);
  });
  return out;
}

function roomPieces(model: ModelState, room: Space): readonly Piece[] | null {
  const facts = spaceBoundaryFacts(model, room.id);
  if ("refused" in facts || room.bounds.kind !== "bounded") return null;
  const { levelId, boundary } = room.bounds;
  return boundary.filter((ref) => model.elements[ref.elementId]).map((ref, i): Piece => ({ a: ref.start, b: ref.end, levelId, elementId: ref.elementId, virtual: facts[i]?.virtual ?? false, space: room }));
}

/** The gap between the lowest top of the wall's stretch and what is above it. */
function gapAbove(model: ModelState, levels: readonly Level[], wall: BimElement, piece: Piece): number | null {
  if (wall.kind !== "wall") return null;
  const own = model.elements[WALL_JOIN_ROW.line(wall, model.elements)?.levelId || piece.levelId];
  if (own?.kind !== "level") return null;
  const line = { x: wall.end.x - wall.start.x, y: wall.end.y - wall.start.y }, len = Math.hypot(line.x, line.y);
  if (len < 1e-6) return null;
  const along = (p: Vec2): number => ((p.x - wall.start.x) * line.x + (p.y - wall.start.y) * line.y) / len;
  const profile = wallBodyProfile(wall);
  const start = along(piece.a), run = along(piece.b) - start;
  if (Math.abs(run) < 1e-6) return null;
  const at = (t: number) => ({ x: piece.a.x + (piece.b.x - piece.a.x) * t, y: piece.a.y + (piece.b.y - piece.a.y) * t });
  const top = (t: number) => own.elevationMm + (profile ? wallProfileAt(profile, Math.max(0, Math.min(len, start + t * run))).topMm : wall.height);
  const here = model.elements[piece.levelId];
  const higher = levels.filter((l) => here?.kind === "level" && l.elevationMm > here.elevationMm + 1);
  // The top floor's walls run up to the roof level. A porch roof below the next floor isn't what's above.
  const above = higher.find(isBuildingStoryLevel) ?? higher[0];
  if (!above) return null;
  // Split at every profile change, slab edge and opening. A slab covering
  // just the middle must not hide a gap along the rest of the boundary.
  const cuts = new Set([0, 1]);
  const cut = (station: number) => { const t = (station - start) / run; if (t > 0 && t < 1) cuts.add(t); };
  for (const p of profile ?? []) cut(p.atMm);
  const floors = elementsOfKind(model.elements, "slab").filter(slab =>
    slab.placement?.kind === "area" && slab.placement.levelId === above.id && isLiveElement(slab));
  for (const floor of floors) {
    const { outline, holes } = slabRings(floor);
    const covered = clipSegmentToPolygon(piece.a, piece.b, outline);
    if (!covered.length) continue;
    // A registered cutter can depend on other records. Do not assume material
    // under the boundary when the kernel cannot establish the occupied region.
    if (slabMaterialProblem(model.elements, floor)) return null;
    for (const span of [...covered, ...holes.flatMap(ring => clipSegmentToPolygon(piece.a, piece.b, ring))]) {
      for (const end of span) cut(along(end));
    }
  }
  let worst = -Infinity;
  const stations = [...cuts].sort((a, b) => a - b);
  for (const [i, t] of stations.entries()) {
    const end = stations[i + 1];
    if (end === undefined || end - t < 1e-10) continue;
    const mid = at((t + end) / 2);
    const covering = floors.filter(floor => insideSlab(floor, mid.x, mid.y));
    const gap = (u: number) => above.elevationMm - top(u) +
      (covering.length ? Math.min(...covering.map(floor => slabTopAt(floor, at(u)) - floor.thickness)) : 0);
    worst = Math.max(worst, gap(t), gap(end));
    // At overlapping slopes the lower face can change between the two ends.
    for (const [k, a] of covering.entries()) for (const b of covering.slice(k + 1)) {
      const difference = (u: number) => slabTopAt(a, at(u)) - a.thickness - slabTopAt(b, at(u)) + b.thickness;
      const x = difference(t), y = difference(end);
      if (x * y < 0) worst = Math.max(worst, gap(t + (end - t) * x / (x - y)));
    }
  }
  return Number.isFinite(worst) ? Math.round(worst) : null;
}

function lookBeyond(model: ModelState, members: readonly Member[], own: Member, piece: Piece): { readonly inside: boolean; readonly beyond: readonly CompartmentBeyond[] } {
  const { a, b, levelId } = piece, len = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.min(MAX_LOOKS, Math.ceil(len / LOOK_EVERY_MM)));
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const found = new Map<string, CompartmentBeyond>();
  let inside = true;
  const add = (b: CompartmentBeyond | "own"): void => { if (b === "own") return; inside = false; found.set(b.kind === "nothing_modeled" ? b.kind : b.id, b); };
  const roomBeyond = (room: Space): CompartmentBeyond | "own" => {
    if (holds(model.elements, own.rooms, room)) return "own";
    const holder = members.find((m) => m !== own && holds(model.elements, m.rooms, room));
    return holder ? { kind: "compartment", id: holder.zone.id, name: holder.zone.name } : { kind: "room", id: room.id, name: nameOfRoom(room) };
  };
  const drawnAt = (p: Vec2): Member | undefined => members.find((m) => m !== own && m.outline?.levelId === levelId && containsPoint(m.outline.ring, p));
  for (let i = 0; i < n; i++) {
    const s = (len * (i + 0.5)) / n;
    const points = PROBES_MM.map((d): Vec2 => ({ x: a.x + u.x * s + u.y * d, y: a.y + u.y * s - u.x * d }));
    const drawn = points.map(drawnAt).find((m) => m !== undefined);
    if (piece.space) {
      const side = sideBeyondEdge(model.elements, piece.space, levelId, a, b, s);
      const room = side.kind === "space" ? model.elements[side.spaceId] : undefined;
      if (room?.kind === "space" && roomBeyond(room) === "own") continue;
      add(drawn ? { kind: "compartment", id: drawn.zone.id, name: drawn.zone.name } : room?.kind === "space" ? roomBeyond(room) : { kind: "nothing_modeled" });
    } else {
      const room = points.map((p) => spaceAt(model.elements, levelId, p)).find((r) => r !== null) ?? null;
      const beyond = room ? roomBeyond(room) : null;
      add(drawn ? { kind: "compartment", id: drawn.zone.id, name: drawn.zone.name } : beyond && beyond !== "own" ? beyond : { kind: "nothing_modeled" });
    }
  }
  return { inside, beyond: [...found.values()] };
}

function holesIn(model: ModelState, wallId: ElementId, piece: Piece, options: CompartmentOptions): readonly CompartmentOpening[] {
  const wall = model.elements[wallId], line = wall && hostLineOf(wall, model.elements);
  if (!line) return [];
  const len = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
  if (len < 1e-6) return [];
  const along = (p: Vec2): number => ((p.x - line.start.x) * (line.end.x - line.start.x) + (p.y - line.start.y) * (line.end.y - line.start.y)) / len;
  const lo = Math.min(along(piece.a), along(piece.b)), hi = Math.max(along(piece.a), along(piece.b));
  return hostVoidsOf(model.elements, wallId).flatMap((v): CompartmentOpening[] => {
    const xs = v.profile.map((p) => p.x), el = model.elements[v.elementId];
    // A door or hole can straddle a division between two stretches of wall.
    if (!el || Math.max(...xs) <= lo || Math.min(...xs) >= hi) return [];
    const rating = rated(model.elements, el, options.evidenceKey);
    const issues: CompartmentIssue[] = [];
    if (v.role === "open") issues.push("open_hole");
    else if (rating.hours === null) issues.push("no_rating");
    else if (options.openingHours !== undefined && rating.hours < options.openingHours - 1e-9) issues.push("under_rated");
    if (rating.hours !== null && options.evidenceKey !== undefined && rating.evidence === null) issues.push("no_evidence");
    return [{ id: el.id, name: nameOfElement(model.elements, el.id), ...rating, issues }];
  });
}

function sidesOf(model: ModelState, levels: readonly Level[], members: readonly Member[], own: Member, pieces: readonly Piece[], options: CompartmentOptions): CompartmentSide[] {
  const rows = new Map<string, { side: CompartmentSide; openings: Map<string, CompartmentOpening> }>();
  for (const piece of pieces) {
    const { inside, beyond } = lookBeyond(model, members, own, piece);
    if (inside) continue;
    const el = piece.elementId === null ? undefined : model.elements[piece.elementId];
    const built = !el ? "nothing" : piece.virtual ? "line_only" : "wall";
    const lengthMm = Math.hypot(piece.b.x - piece.a.x, piece.b.y - piece.a.y);
    const rating: CompartmentRating = el && built === "wall" ? rated(model.elements, el, options.evidenceKey) : { hours: null, from: null, evidence: null };
    const gap = el && built === "wall" ? gapAbove(model, levels, el, piece) : null;
    const issues: CompartmentIssue[] = [];
    if (built !== "wall") issues.push("not_built");
    else {
      if (rating.hours === null) issues.push("no_rating");
      else if (options.wallHours !== undefined && rating.hours < options.wallHours - 1e-9) issues.push("under_rated");
      if (gap === null) issues.push("height_unknown");
      else if (gap > 1) issues.push("stops_short");
      if (rating.hours !== null && options.evidenceKey !== undefined && rating.evidence === null) issues.push("no_evidence");
    }
    const skip = options.skipOutside === true && beyond.every((b) => b.kind === "nothing_modeled");
    if (skip && built === "wall") issues.length = 0;
    const openings = el && built === "wall" ? holesIn(model, el.id, piece, options).map((o) => (skip ? { ...o, issues: [] } : o)) : [];
    // One wall can bound several rooms of a compartment. What is beyond it keeps the rows apart.
    const key = el ? `${el.id}|${beyond.map((b) => (b.kind === "nothing_modeled" ? "" : b.id)).sort().join(",")}` : `gap ${rows.size}`;
    const had = rows.get(key);
    const all = new Map([...(had?.openings ?? []), ...openings.map((o) => [String(o.id), o] as const)]);
    // A shaft over one room can leave its stretch unmeasurable. Keep the
    // largest known gap from the other rooms alongside the height warning.
    const previous = had?.side.gapAboveMm ?? null;
    const gapAboveMm = previous === null ? gap : gap === null ? previous : Math.max(previous, gap);
    const side: CompartmentSide = {
      elementId: el?.id ?? null, name: el ? nameOfElement(model.elements, el.id) : "No wall", built, lengthMm: lengthMm + (had?.side.lengthMm ?? 0), beyond, ...rating, gapAboveMm, openings: [],
      issues: [...new Set([...(had?.side.issues ?? []), ...issues])], at: had?.side.at ?? { x: (piece.a.x + piece.b.x) / 2, y: (piece.a.y + piece.b.y) / 2 },
    };
    rows.set(key, { side, openings: all });
  }
  return [...rows.values()].map(({ side, openings }) => ({ ...side, openings: [...openings.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || b.lengthMm - a.lengthMm);
}

export function compartmentReport(model: ModelState, options: CompartmentOptions = {}): CompartmentReport | { readonly refused: string } {
  for (const [key, hours] of [["wallHours", options.wallHours], ["openingHours", options.openingHours]] as const) if (hours !== undefined && !(hours > 0 && Number.isFinite(hours))) return { refused: `${key} must be above 0 hours.` };
  const purpose = options.purpose ?? "fire_area";
  const zones: Zone[] = [];
  for (const id of options.ids ?? []) {
    const zone = model.elements[id];
    if (zone?.kind !== "zone" || !isLiveElement(zone)) return { refused: `${id} isn't a zone in this model.` };
    if (!zones.includes(zone)) zones.push(zone);
  }
  if (options.ids === undefined) zones.push(...elementsOfKind(model.elements, "zone").filter((z) => z.purpose === purpose && isLiveElement(z)));
  // Another compartment of the same purpose counts as beyond, whether or not this call reports it.
  const purposes = new Set(options.ids === undefined ? [purpose] : zones.map((z) => z.purpose));
  const allRooms = elementsOfKind(model.elements, "space").filter(isLiveElement);
  const members = [...new Set([...zones, ...elementsOfKind(model.elements, "zone").filter((z) => purposes.has(z.purpose) && isLiveElement(z))])].map((zone): Member & { readonly missing: readonly ElementId[] } => {
    const bounds = zoneBoundsOf(zone);
    if (bounds.kind === "outline") {
      const ring = signedPolygonArea(bounds.outline) < 0 ? [...bounds.outline].reverse() : bounds.outline;
      const rooms = allRooms.filter((s) => levelOfRoom(s) === bounds.levelId && "outline" in s.bounds && (s.bounds.outline ?? []).length > 2 && containsPoint(ring, middleOf(s.bounds.outline ?? [])));
      return { zone, drawnAs: "outline", rooms, outline: { levelId: bounds.levelId, ring }, missing: [] };
    }
    const ids = bounds.kind === "spaces" ? bounds.spaceIds : [];
    const rooms = ids.flatMap((id) => { const s = model.elements[id]; return s?.kind === "space" && isLiveElement(s) ? [s] : []; });
    return { zone, drawnAs: "rooms", rooms, missing: ids.filter((id) => !rooms.some((r) => r.id === id)) };
  });
  const levels = modelLevels(model).filter((l) => isBuildingStoryLevel(l) || isRoofDatumLevel(l)).sort((a, b) => a.elevationMm - b.elevationMm);

  const compartments = zones.map((zone): Compartment => {
    const own = members.find((m) => m.zone === zone);
    if (!own) throw new Error(`${zone.id} was not read.`);
    const problems: Compartment["problems"][number][] = [];
    if (own.missing.length > 0) problems.push({ problem: "room_missing", ids: own.missing, message: `${some(own.missing)} ${own.missing.length === 1 ? "is" : "are"} no longer in the model.` });
    if (own.drawnAs === "rooms" && own.rooms.length === 0) problems.push({ problem: "no_rooms", ids: [], message: "No rooms are assigned to it." });
    const twice = own.rooms.filter((r) => members.some((m) => m !== own && m.zone.purpose === zone.purpose && holds(model.elements, m.rooms, r)));
    if (twice.length > 0) problems.push({ problem: "room_in_two", ids: twice.map((r) => r.id), message: `${some(twice.map(nameOfRoom))} ${twice.length === 1 ? "is" : "are"} in another compartment too.` });
    const pieces: Piece[] = [];
    if (own.outline) {
      const read = outlinePieces(model, own.outline.levelId, own.outline.ring);
      if (read) pieces.push(...read); else problems.push({ problem: "outline_unread", ids: [], message: "The walls on its level couldn't be read." });
    } else {
      const unread = own.rooms.filter((room) => { const read = roomPieces(model, room); if (read) pieces.push(...read); return !read; });
      if (unread.length > 0) problems.push({ problem: "room_has_no_walls", ids: unread.map((r) => r.id), message: `${some(unread.map(nameOfRoom))} ${unread.length === 1 ? "isn't" : "aren't"} bounded by walls, so ${unread.length === 1 ? "its" : "their"} sides aren't checked. Make ${unread.length === 1 ? "it" : "them"} from the walls.` });
    }
    return { id: zone.id, name: zone.name, roomIds: own.rooms.map((r) => r.id), drawnAs: own.drawnAs, sides: sidesOf(model, levels, members, own, pieces, options), problems };
  });

  const shared = new Map<string, { between: readonly [ElementId, ElementId]; ids: Set<ElementId> }>();
  for (const c of compartments) for (const side of c.sides) for (const b of side.beyond) {
    if (b.kind !== "compartment" || side.elementId === null) continue;
    const between = [c.id, b.id].sort() as [ElementId, ElementId], key = between.join("|");
    const row = shared.get(key) ?? { between, ids: new Set<ElementId>() };
    row.ids.add(side.elementId);
    shared.set(key, row);
  }
  const onLevels = new Set(members.filter((m) => zones.includes(m.zone)).flatMap((m) => [...m.rooms.map(levelOfRoom), m.outline?.levelId ?? null]));
  const everyRoom = members.flatMap((m) => m.rooms);
  const split = new Set(allRooms.flatMap((r) => ancestorsOf(model.elements, r).map((p) => String(p.id))));
  return {
    compartments, shared: [...shared.values()].map((s) => ({ between: s.between, elementIds: [...s.ids].sort() })),
    unassignedRoomIds: allRooms.filter((s) => !split.has(s.id) && !holds(model.elements, everyRoom, s) && onLevels.has(levelOfRoom(s))).map((s) => asElementId(s.id)).sort(),
  };
}

/** A place inside the ring: its centroid, or for a bent room the middle of its first corner that is inside. */
function middleOf(ring: readonly Vec2[]): Vec2 {
  const corners = ring.map((a, i): Vec2 => { const b = ring[(i + 1) % ring.length] ?? a, c = ring[(i + 2) % ring.length] ?? a; return { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 }; });
  const centre = outlineCentroid(ring);
  return [...(centre ? [centre] : []), ...corners].find((p) => containsPoint(ring, p)) ?? ring[0] ?? { x: 0, y: 0 };
}
