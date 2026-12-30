// SPDX-License-Identifier: Apache-2.0
import {
  areaConvexPieces, closestSegmentPair3, doorwayObstructions, findPathsOfTravel, flatSlabTopOffsetMm, isLiveElement, levelOf, linkedBodyBounds, openingThroat, outlineAreaMm2, planHostHoles, planObstaclesInBand, recordsOfKinds, segmentOutlineDistance, slabIsSloped, slabMaterialProblem, spaceOutlines, standingPoint, unitSystemOf, elementsOfKind,
  isLinkedSpace, linkedElementKey, OutlineGrid, REFERENCE_GRID_MM, summarizeLinkedModels,
  type BimElement, type ElementId, type LinkedSurfaceSource, type ModelState, type PathOfTravelPoint, type PlanObstacle, type PlanObstacleRead, type Vec2,
} from "@permitzip/bim-kernel";
import { resolvedStair } from "./building-code-geometry";
import { doorLeafSweeps } from "./graphics";
import { asStair, STAIR_KIND } from "./kinds";

/**
 * Ways out that a person names stop by stop: a room, doors, stairs, the last door. Each stretch is walked for a body of
 * the width given, and each stair is measured up its slope. Nothing here picks a route or knows a code limit.
 */

export interface EgressRouteSpec {
  readonly name: string;
  /** Room, door and stair ids, room numbers, or door and stair marks, in order. A stair is named between two levels. */
  readonly stops: readonly string[];
}

export interface EgressRouteOptions {
  readonly routes: readonly EgressRouteSpec[];
  /** The width kept clear all the way, mm. */
  readonly widthMm: number;
  /** The width kept clear in a doorway, mm. Default: `widthMm`. */
  readonly doorWidthMm?: number;
  /** Ids in unreadIds or linkedNearIds that a person checked and found out of the way. */
  readonly setAside?: readonly string[];
  /** The longest a route may be, mm. */
  readonly longestMm?: number;
  /** The longest two routes from one place may run together, mm. */
  readonly longestSharedMm?: number;
  /** What the host read of the linked models. Their bodies are only outlines here, so one near a walk makes it unknown, never obstructed. */
  readonly linked?: readonly LinkedSurfaceSource[];
  /** Names of linked models that weren't read, or not all of them. Any makes every walk unknown. */
  readonly linkedUnread?: readonly string[];
  /** The host could not supply every linked body, even if it named no unread links. */
  readonly linkedIncomplete?: boolean;
}

/** `continuous`: a clear way was found and measured. `obstructed`: something named is in it. `unknown`: neither is shown. */
export type EgressStatus = "continuous" | "obstructed" | "unknown";

/**
 * How a door opens for someone walking the route: `with_travel` away from them, `against_travel` toward them, `both` ways,
 * or `no_swing` for one that slides, folds, rolls or revolves. `unknown` when the door or the way through it can't be read.
 */
export type EgressDoorOpens = "with_travel" | "against_travel" | "both" | "no_swing" | "unknown";
export interface EgressDoor { readonly id: ElementId; readonly name: string; readonly leaves: number; readonly opens: EgressDoorOpens }

export interface EgressLeg {
  readonly kind: "walk" | "stair";
  readonly from: string;
  readonly to: string;
  readonly levelId: ElementId;
  readonly status: EgressStatus;
  /** Why it has that status. */
  readonly basis: string;
  readonly lengthMm: number | null;
  /** The doors it goes through, in order. */
  readonly through: readonly string[];
  /** Each door this stretch goes through or ends at, and how it opens. A fact to check against your own rules: it changes no status. */
  readonly doors: readonly EgressDoor[];
  /** The narrowest place outside a doorway, mm. For a stair, its width. */
  readonly narrowestMm: number | null;
  /** In plan, model coordinates. */
  readonly points: readonly Vec2[];
  /** What is in the way, when it is known. */
  readonly blockedBy: readonly ElementId[];
  /** Bodies in linked models at walking height on the way found, as `linked:<link>:<GlobalId>`. */
  readonly linkedNear: readonly string[];
}

export interface EgressRoute {
  readonly name: string;
  readonly status: EgressStatus;
  /** Null until every leg is continuous. */
  readonly lengthMm: number | null;
  /** Null when there is no limit or no length to compare. */
  readonly overLongest: boolean | null;
  readonly legs: readonly EgressLeg[];
}

export interface EgressReport {
  readonly routes: readonly EgressRoute[];
  /** Routes that leave one place, and how far they run before the last door or stair they share. Two at a time. */
  readonly shared: readonly { readonly routes: readonly [string, string]; readonly until: string | null; readonly lengthMm: number; readonly over: boolean | null }[];
  /** Elements on a level walked that couldn't be read. A walk there is unknown while any is listed. */
  readonly unreadIds: readonly string[];
  /** The ones a person set aside, so they didn't make a walk unknown. */
  readonly setAsideIds: readonly string[];
  /** Linked bodies on a way found that no person has set aside. */
  readonly linkedNearIds: readonly string[];
  /** Linked models that weren't read, or not all of them. */
  readonly linkedUnread: readonly string[];
}

/** Above the floor: lower is stepped over, higher is walked under, mm. */
const BAND_MM = { bottomMm: 50, topMm: 2000 };
/** A person walks round a hole in the floor this wide or wider, mm. */
const HOLE_MM = 300;
/** Room kept between a stair and where someone turns onto it, mm. */
const STEP_OFF_MM = 10;
/** How far off a door's line a point must be to say which side of the door it is on, mm. */
const SIDE_MM = 50;

type Stop =
  | { readonly kind: "place"; readonly id: ElementId; readonly name: string; readonly levelId: ElementId; readonly door: boolean; at(read: LevelRead): Vec2 | null }
  | { readonly kind: "stair"; readonly id: ElementId; readonly name: string; readonly ends: readonly [StairEnd, StairEnd]; readonly lengthMm: number; readonly widthMm: number; readonly path: readonly Vec2[] };
/** Where a stair meets a level: its last nosing, and the way off it. */
interface StairEnd { readonly levelId: ElementId; readonly at: Vec2; readonly out: Vec2 }
interface Here { readonly id: ElementId; readonly name: string; readonly at: Vec2 | null; readonly door: boolean }
interface LevelRead { readonly obstacles: readonly PlanObstacle[]; readonly read: PlanObstacleRead }
/** A door passed, or a stair stepped on or off, and how far along the route it is. Two routes share it when `key` is the same. */
interface Passed { readonly key: string; readonly name: string; readonly alongMm: number }

/** A linked body that could stand in a way, in plan and in height. */
interface LinkedBody {
  readonly key: string; readonly outline: readonly Vec2[]; readonly z0: number; readonly z1: number;
  readonly fitted?: { readonly hull: readonly Vec2[]; readonly from: Vec2; readonly to: Vec2; readonly radius: number };
}
interface LinkedRead {
  readonly grid: OutlineGrid<LinkedBody>;
  readonly occurrences: ReadonlyMap<string, number>;
}

// One plan index per immutable host snapshot. Reference snapping would discard
// bodies outside its class rules and coalesce duplicate IFC ids.
const indexedLinks = new WeakMap<LinkedSurfaceSource, LinkedRead>();

function linkedBodies(source: LinkedSurfaceSource): LinkedRead {
  const held = indexedLinks.get(source);
  if (held) return held;
  const grid = new OutlineGrid<LinkedBody>(REFERENCE_GRID_MM, () => false);
  const occurrences = new Map<string, number>();
  for (const e of source.elements) {
    if (isLinkedSpace(e)) continue;
    const key = linkedElementKey({ sourceId: source.linkId ?? source.modelId, globalId: e.globalId });
    occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
    const [x0, y0, z0, x1, y1, z1] = linkedBodyBounds(e), hull = e.hull ?? [], ring: Vec2[] = [];
    for (let i = 0; i + 1 < hull.length; i += 2) ring.push({ x: hull[i] ?? 0, y: hull[i + 1] ?? 0 });
    // Index the fitted extent as well as the mesh. An inscribed hull can stop a cell short.
    const bounds = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    if (ring.length >= 3 && e.straight?.shape === "round") {
      const { from, to, widthMm } = e.straight;
      grid.add({ key, outline: bounds, z0, z1, fitted: {
        hull: ring, from: { x: from[0], y: from[1] }, to: { x: to[0], y: to[1] }, radius: widthMm / 2,
      } });
    } else grid.add({ key, outline: ring.length >= 3 ? ring : bounds, z0, z1 });
  }
  const read = { grid, occurrences };
  indexedLinks.set(source, read);
  return read;
}

/** Direct calculations and live sheets must also account for unloaded references. */
function unreadLinks(model: ModelState, options: EgressRouteOptions): string[] {
  const unread = new Set(options.linkedUnread), supplied = new Set<string>();
  for (const source of options.linked ?? []) {
    supplied.add(source.modelId);
    if (source.linkId) supplied.add(source.linkId);
    if (source.partlyRead || (!source.elements.length && !source.verifiedEmpty)) unread.add(source.label || source.linkId || source.modelId);
  }
  if (options.linkedIncomplete && !unread.size) unread.add("some not named");
  for (const ref of summarizeLinkedModels([], model.elements)) if (!supplied.has(ref.id)) unread.add(ref.name);
  return [...unread].sort();
}

/** How a door opens for someone walking `route`, from which side of the door they come. */
function doorOpens(model: ModelState, id: ElementId, center: Vec2 | undefined, route: readonly Vec2[]): Pick<EgressDoor, "leaves" | "opens"> {
  const el = model.elements[id], sweeps = el ? doorLeafSweeps(el, model.elements) : null, [leaf] = sweeps ?? [];
  if (!sweeps) return { leaves: 0, opens: "unknown" };
  if (!leaf) return { leaves: 0, opens: "no_swing" };
  // A double-acting leaf has two sweeps, one on each face of the wall.
  if (sweeps.some((s) => s.out.x * leaf.out.x + s.out.y * leaf.out.y < 0)) return { leaves: sweeps.length / 2, opens: "both" };
  const first = route[0], last = route.at(-1);
  if (!center || !first || !last) return { leaves: sweeps.length, opens: "unknown" };
  const across = (p: Vec2): number => (p.x - center.x) * leaf.out.x + (p.y - center.y) * leaf.out.y;
  // Walk back from the door to the nearest point clearly on one side, else on from it.
  const upto = along(route, center);
  let done = 0, before = 0, after = 0;
  route.forEach((p, i) => {
    const prev = route[i - 1];
    if (prev) done += Math.hypot(p.x - prev.x, p.y - prev.y);
    const off = across(p);
    if (Math.abs(off) < SIDE_MM) return;
    if (done <= upto) before = off;
    else if (after === 0) after = off;
  });
  const travel = before !== 0 ? -before : after;
  return { leaves: sweeps.length, opens: travel === 0 ? "unknown" : travel > 0 ? "with_travel" : "against_travel" };
}

const nameOfLevel = (model: ModelState, id: ElementId): string => { const l = model.elements[id]; return l?.kind === "level" ? l.name : id; };
const lengthOf = (pts: readonly Vec2[]): number => pts.reduce((sum, p, i) => { const a = pts[i - 1]; return a ? sum + Math.hypot(p.x - a.x, p.y - a.y) : 0; }, 0);
const markOf = (el: BimElement): string | null => ("mark" in el && typeof el.mark === "string" && el.mark.trim() !== "" ? el.mark.trim() : null);
const textValue = (el: BimElement, key: string): string | null => { const v = (el as { values?: Readonly<Record<string, unknown>> }).values?.[key]; return typeof v === "string" && v.trim() !== "" ? v.trim() : null; };

function stairStop(model: ModelState, el: BimElement): Stop | { readonly refused: string } {
  const stair = asStair(el), resolved = stair ? resolvedStair(model.elements, stair) : null;
  const name = markOf(el) ?? textValue(el, "mark") ?? el.id;
  const path = resolved?.layout.walkPath ?? [], flights = resolved?.layout.flights ?? [];
  const [first] = flights, last = flights.at(-1), start = path[0], end = path.at(-1);
  if (!stair || !resolved || !first || !last || !start || !end) return { refused: `Stair ${name} has no flight to measure.` };
  const slope = flights.reduce((sum, f) => sum + Math.hypot(f.runMm, f.z1 - f.z0) - f.runMm, 0);
  return {
    kind: "stair", id: el.id, name, path, widthMm: Math.min(...flights.map((f) => f.widthMm)), lengthMm: lengthOf(path) + slope,
    ends: [{ levelId: stair.levelId as ElementId, at: start, out: { x: -first.u.x, y: -first.u.y } }, { levelId: resolved.topLevelId as ElementId, at: end, out: last.u }],
  };
}

/** Each id, room number and door or stair mark, and what it names. */
function stopFinder(model: ModelState): (ref: string) => Stop | { readonly refused: string } {
  const { elements } = model, named = new Map<string, BimElement[]>();
  const add = (key: string | null, el: BimElement): void => { if (key) named.set(key, [...(named.get(key) ?? []), el]); };
  for (const el of elementsOfKind(elements, "space")) if (isLiveElement(el)) add(el.number.trim() || null, el);
  for (const el of elementsOfKind(elements, "opening")) if (isLiveElement(el) && el.openingType === "door") add(markOf(el), el);
  for (const el of recordsOfKinds(elements, [STAIR_KIND])) if (isLiveElement(el)) add(markOf(el) ?? textValue(el, "mark"), el);
  return (ref) => {
    const byId = Object.hasOwn(elements, ref) ? elements[ref] : undefined, matches = byId && isLiveElement(byId) ? [byId] : named.get(ref) ?? [];
    const [el] = matches;
    if (!el) return { refused: `There is no room, door or stair called ${ref}.` };
    if (matches.length > 1) return { refused: `${matches.length} things are called ${ref}: ${matches.slice(0, 4).map((m) => m.id).join(", ")}. Use the id.` };
    if (String(el.kind) === STAIR_KIND) return stairStop(model, el);
    if (el.kind === "opening" && el.openingType === "door") {
      const wall = elements[el.hostId], levelId = wall ? levelOf(elements, wall)?.id : undefined;
      if (!levelId) return { refused: `Door ${ref} isn't in a wall on a level.` };
      return { kind: "place", id: el.id, name: markOf(el) ?? el.id, levelId, door: true, at: ({ read }) => read.openings.find((o) => o.id === el.id)?.center ?? null };
    }
    if (el.kind === "space") {
      const levelId = el.levelId ?? (el.bounds && "levelId" in el.bounds ? el.bounds.levelId : undefined);
      if (!levelId) return { refused: `Room ${ref} isn't on a level.` };
      return {
        kind: "place", id: el.id, name: [el.number, el.name].map((t) => t.trim()).filter((t) => t !== "").join(" ") || el.id, levelId, door: false,
        at: ({ obstacles }) => spaceOutlines(elements, el).map((o) => standingPoint(o, obstacles)).filter((p) => p !== null).sort((a, b) => b.clearanceMm - a.clearanceMm)[0]?.at ?? null,
      };
    }
    return { refused: `${ref} isn't a room, a door or a stair.` };
  };
}

/** What stands on a level, with the holes in its floor that no other floor there covers. */
function readLevel(model: ModelState, levelId: ElementId): LevelRead {
  const read = planObstaclesInBand(model, levelId, BAND_MM);
  const slabs = elementsOfKind(model.elements, "slab").filter((s) => isLiveElement(s) && s.placement?.kind === "area" && s.placement.levelId === levelId);
  const floors = slabs.map((slab) => ({ slab, cuts: planHostHoles(model.elements, slab) }));
  if (!floors.some((f) => f.cuts.length)) return { read, obstacles: read.obstacles };
  // A shared level ID does not put two slabs at the same height. Count only
  // flat support at the walking plane, and decompose it once per level.
  const supports = floors.flatMap(({ slab, cuts }) => {
    if (slab.placement?.kind !== "area" || slabIsSloped(slab) || Math.abs(flatSlabTopOffsetMm(slab)) > BAND_MM.bottomMm) return [];
    if (slabMaterialProblem(model.elements, slab)) return [];
    return [{ id: slab.id, pieces: areaConvexPieces(slab.placement.outline, cuts) }];
  });
  const holes = floors.flatMap(({ slab, cuts }) => cuts.flatMap((ring): PlanObstacle[] => {
    const xs = ring.map((p) => p.x), ys = ring.map((p) => p.y);
    if (Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < HOLE_MM || outlineAreaMm2(ring) <= 0) return [];
    // Only the floor another slab really holds up closes the opening. What it leaves open stays an obstacle.
    const supported = supports.flatMap((s) => s.id === slab.id ? [] : s.pieces);
    // Keep the exposed pieces of a qualifying opening, even narrow strips
    // between supports. Decompose a concave opening even without a cover.
    return areaConvexPieces(ring, supported).map((outline): PlanObstacle => ({ id: slab.id, outline, grade: "exact" }));
  }));
  return { read, obstacles: [...read.obstacles, ...holes] };
}

const along = (route: readonly Vec2[], at: Vec2): number => {
  let best = Infinity, found = 0, done = 0;
  route.forEach((b, i) => {
    const a = route[i - 1];
    if (!a) return;
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy), t = len > 0 ? Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / (len * len))) : 0;
    const off = Math.hypot(a.x + dx * t - at.x, a.y + dy * t - at.y);
    if (off < best) { best = off; found = done + len * t; }
    done += len;
  });
  return found;
};

export function egressRoutes(model: ModelState, options: EgressRouteOptions): EgressReport | { readonly refused: string } {
  const { widthMm } = options, doorMm = options.doorWidthMm ?? widthMm;
  if (options.routes.length === 0) return { refused: "Name at least one route, with the places it goes through in order." };
  if (!(widthMm > 0 && Number.isFinite(widthMm))) return { refused: "Give the clear width a route must have, above 0." };
  if (!(doorMm > 0 && doorMm <= widthMm)) return { refused: "The clear width in a doorway must be above 0 and no more than the route's." };
  for (const [what, v] of [["longest route", options.longestMm], ["longest shared stretch", options.longestSharedMm]] as const) if (v !== undefined && !(v > 0 && Number.isFinite(v))) return { refused: `The ${what} must be above 0.` };
  const names = options.routes.map((r) => r.name.trim());
  if (names.some((n) => n === "") || new Set(names).size < names.length) return { refused: "Give every route its own name." };

  const links = (options.linked ?? []).map(linkedBodies), linkedAside: string[] = [], gone: string[] = [];
  const aside = new Set(options.setAside);
  for (const id of aside) {
    const matches = links.reduce((n, link) => n + (link.occurrences.get(id) ?? 0), 0);
    if (matches > 1 || (matches && model.elements[id])) return { refused: `${id} names more than one thing. Give a unique id to set aside.` };
    if (matches) linkedAside.push(id);
    else if (model.elements[id] === undefined) gone.push(id);
  }
  if (gone.length > 0) return { refused: `${gone.join(", ")} to set aside ${gone.length === 1 ? "isn't" : "aren't"} in the model.` };
  const linkedUnread = unreadLinks(model, options);
  const find = stopFinder(model), levels = new Map<ElementId, LevelRead>(), units = unitSystemOf(model);
  const levelRead = (id: ElementId): LevelRead => { const had = levels.get(id); if (had) return had; const read = readLevel(model, id); levels.set(id, read); return read; };
  const doorName = (read: PlanObstacleRead, id: string): string => read.openings.find((o) => o.id === id)?.mark || id;

  /** Linked bodies at walking height within half the route's width of the way found. */
  const linkedOn = (levelId: ElementId, route: readonly Vec2[]): readonly string[] => {
    const level = model.elements[levelId], base = level?.kind === "level" ? level.elevationMm : 0;
    const near = new Set<string>();
    for (const { grid } of links) {
      for (const body of grid.candidates(route, widthMm / 2)) {
        if (body.z1 <= base + BAND_MM.bottomMm || body.z0 >= base + BAND_MM.topMm || aside.has(body.key)) continue;
        if (route.some((p, i) => { const a = route[i - 1]; return a !== undefined && nearLinkedBody(a, p, body, widthMm / 2); })) near.add(body.key);
      }
    }
    return [...near].sort();
  };

  const walk = (levelId: ElementId, from: Here, to: Here): { readonly leg: EgressLeg; readonly passed: readonly Passed[] } => {
    const { read, obstacles } = levelRead(levelId);
    const leg = (status: EgressStatus, basis: string, more: Partial<EgressLeg> = {}): EgressLeg => ({ kind: "walk", from: from.name, to: to.name, levelId, status, basis, lengthMm: null, through: [], narrowestMm: null, points: [], doors: [], blockedBy: [], linkedNear: [], ...more });
    if (!from.at || !to.at) return { leg: leg("unknown", `${from.at ? to.name : from.name} has no place to stand that could be read.`), passed: [] };
    const start: PathOfTravelPoint = { id: from.name, at: from.at, ...(from.door ? { snapMm: 0 } : {}) }, end: PathOfTravelPoint = { id: to.name, at: to.at, ...(to.door ? { snapMm: 0 } : {}) };
    const search = (standing: readonly PlanObstacle[]) => findPathsOfTravel({ unitSystem: units, obstacles: standing, origins: [start], targets: [end], widthMm, throats: read.openings.map((o) => openingThroat(o, widthMm / 2, doorMm)) });
    const found = search(obstacles), [route] = found.routes;
    if (route?.status === "reached") {
      const through = route.through.filter((id) => id !== to.id && id !== from.id);
      const passed = through.map((id): Passed => ({ key: id, name: doorName(read, id), alongMm: along(route.route, read.openings.find((o) => o.id === id)?.center ?? route.route[0] ?? { x: 0, y: 0 }) }));
      const doorIds = [...(from.door ? [from.id] : []), ...through as ElementId[], ...(to.door ? [to.id] : [])];
      const doors = doorIds.map((id): EgressDoor => ({ id, name: doorName(read, id), ...doorOpens(model, id, read.openings.find((o) => o.id === id)?.center, route.route) }));
      const linkedNear = linkedOn(levelId, route.route);
      const more = { doors, linkedNear, lengthMm: route.lengthMm + route.startMovedMm, points: route.route, through: passed.map((p) => p.name), narrowestMm: route.narrowest?.widthMm ?? null };
      const unread = read.unread.filter((id) => !aside.has(id)).length;
      const doubts = [
        ...(unread > 0 ? [`${unread} ${unread === 1 ? "thing" : "things"} on ${nameOfLevel(model, levelId)} couldn't be read`] : []),
        ...(linkedNear.length > 0 ? [`${linkedNear.length} linked ${linkedNear.length === 1 ? "body stands" : "bodies stand"} on it, and an opening in one can't be seen from here`] : []),
        ...(linkedUnread.length > 0 ? [`linked models weren't fully read (${linkedUnread.slice(0, 3).join(", ")}${linkedUnread.length > 3 ? ` and ${linkedUnread.length - 3} more` : ""})`] : []),
      ];
      return doubts.length > 0
        ? { leg: leg("unknown", `A way was found, but ${doubts.join("; ")}.`, more), passed }
        : { leg: leg("continuous", "A clear way was found and measured.", more), passed };
    }
    const inside = route?.status === "no_route" ? [route.inside as ElementId] : [];
    // With only the walls, columns and floor holes left, a way that appears was closed by something that can be moved.
    const fixed: PlanObstacle[] = [], movable: PlanObstacle[] = [];
    for (const o of obstacles) { const kind = model.elements[o.id]?.kind; (kind === "wall" || kind === "column" || kind === "slab" ? fixed : movable).push(o); }
    const bare = movable.length > 0 ? search(fixed).routes[0] : undefined;
    if (bare?.status === "reached") {
      const near = [...new Set(movable.filter((o) => bare.route.some((b, i) => { const a = bare.route[i - 1]; return a !== undefined && crossesNear(a, b, o.outline, doorMm / 2); })).map((o) => o.id as ElementId))];
      const doorways = doorwayObstructions(read, widthMm / 2).filter((d) => bare.through.includes(d.opening)).flatMap((d) => d.by as ElementId[]).filter((id) => movable.some((o) => o.id === id));
      const by = [...new Set([...inside, ...near, ...doorways])];
      if (by.length > 0) return { leg: leg("obstructed", "There is a way past the walls alone. What stands on the floor closes it.", { blockedBy: by }), passed: [] };
    }
    if (inside.length > 0) return { leg: leg("obstructed", `${from.name} starts inside something.`, { blockedBy: inside }), passed: [] };
    if (found.targetsBlocked.length > 0) return { leg: leg("unknown", `A person this wide couldn't be fitted at ${to.name}.`), passed: [] };
    return { leg: leg("unknown", "No way was found at this width. That doesn't prove there is none."), passed: [] };
  };

  const routes: EgressRoute[] = [], trails: { readonly name: string; readonly start: ElementId; readonly passed: readonly Passed[]; readonly lengthMm: number | null }[] = [];
  for (const [i, spec] of options.routes.entries()) {
    const name = names[i] ?? "", stops: Stop[] = [];
    if (spec.stops.length < 2) return { refused: `Route ${name} needs at least two places.` };
    for (const ref of spec.stops) { const stop = find(ref.trim()); if ("refused" in stop) return { refused: `Route ${name}: ${stop.refused}` }; stops.push(stop); }
    const [first, ...rest] = stops;
    if (!first || first.kind === "stair" || stops.at(-1)?.kind === "stair") return { refused: `Route ${name} must start and end at a room or a door.` };
    const legs: EgressLeg[] = [], passed: Passed[] = [];
    let here = { id: first.id, name: first.name, levelId: first.levelId, at: first.at(levelRead(first.levelId)), door: first.door }, so = 0;
    const take = (step: ReturnType<typeof walk>): void => { legs.push(step.leg); passed.push(...step.passed.map((p) => ({ ...p, alongMm: p.alongMm + so }))); so += step.leg.lengthMm ?? 0; };
    for (const stop of rest) {
      if (stop.kind === "place") {
        if (stop.levelId !== here.levelId) return { refused: `Route ${name}: ${here.name} is on ${nameOfLevel(model, here.levelId)} and ${stop.name} is on ${nameOfLevel(model, stop.levelId)}. Name the stair between them.` };
        const at = stop.at(levelRead(stop.levelId));
        take(walk(here.levelId, here, { id: stop.id, name: stop.name, at, door: stop.door }));
        passed.push({ key: stop.id, name: stop.name, alongMm: so });
        here = { id: stop.id, name: stop.name, levelId: stop.levelId, at, door: stop.door };
        continue;
      }
      const up = stop.ends[0].levelId === here.levelId;
      const [on, off] = up ? stop.ends : [stop.ends[1], stop.ends[0]];
      if (on.levelId !== here.levelId) return { refused: `Route ${name}: stair ${stop.name} doesn't reach ${nameOfLevel(model, here.levelId)}.` };
      const clear = widthMm / 2 + STEP_OFF_MM;
      const beside = (end: StairEnd): Vec2 => ({ x: end.at.x + end.out.x * clear, y: end.at.y + end.out.y * clear });
      take(walk(here.levelId, here, { id: stop.id, name: stop.name, at: beside(on), door: false }));
      passed.push({ key: stop.id, name: stop.name, alongMm: so });
      const wide = stop.widthMm >= widthMm - 1e-6, lengthMm = stop.lengthMm + 2 * clear;
      legs.push({
        kind: "stair", from: nameOfLevel(model, on.levelId), to: nameOfLevel(model, off.levelId), levelId: here.levelId, status: wide ? "continuous" : "obstructed",
        basis: wide ? "Measured up the slope of its flights and across its landings. Headroom, rails and linked models aren't read." : "It is narrower than the width you gave.",
        lengthMm: wide ? lengthMm : null, through: [stop.name], narrowestMm: stop.widthMm, points: up ? stop.path : [...stop.path].reverse(), doors: [], blockedBy: wide ? [] : [stop.id], linkedNear: [],
      });
      so += lengthMm;
      passed.push({ key: `${stop.id} to ${off.levelId}`, name: stop.name, alongMm: so });
      here = { id: stop.id, name: stop.name, levelId: off.levelId, at: beside(off), door: false };
    }
    const status: EgressStatus = legs.some((l) => l.status === "obstructed") ? "obstructed" : legs.some((l) => l.status === "unknown") ? "unknown" : "continuous";
    const lengthMm = status === "continuous" ? legs.reduce((sum, l) => sum + (l.lengthMm ?? 0), 0) : null;
    routes.push({ name, status, lengthMm, overLongest: options.longestMm === undefined || lengthMm === null ? null : lengthMm > options.longestMm + 1e-6, legs });
    trails.push({ name, start: first.id, passed, lengthMm });
  }

  const shared: EgressReport["shared"][number][] = [];
  trails.forEach((a, i) => trails.slice(i + 1).forEach((b) => {
    if (a.start !== b.start || a.lengthMm === null || b.lengthMm === null) return;
    let n = 0;
    while (n < a.passed.length && a.passed[n]?.key === b.passed[n]?.key) n++;
    const lengthMm = n === 0 ? 0 : Math.max(a.passed[n - 1]?.alongMm ?? 0, b.passed[n - 1]?.alongMm ?? 0);
    shared.push({ routes: [a.name, b.name], until: n === 0 ? null : a.passed[n - 1]?.name ?? null, lengthMm, over: options.longestSharedMm === undefined ? null : lengthMm > options.longestSharedMm + 1e-6 });
  }));
  const unread = [...new Set([...levels.values()].flatMap((l) => l.read.unread))].sort();
  return { routes, shared, unreadIds: unread.filter((id) => !aside.has(id)), setAsideIds: [...unread.filter((id) => aside.has(id)), ...linkedAside].sort(),
    linkedNearIds: [...new Set(routes.flatMap((route) => route.legs.flatMap((l) => l.linkedNear)))].sort(), linkedUnread };
}

/** Whether a stretch passes within `nearMm` of a convex outline. */
function crossesNear(a: Vec2, b: Vec2, ring: readonly Vec2[], nearMm: number): boolean {
  const beyond = (axis: "x" | "y"): boolean => ring.every((p) => p[axis] > Math.max(a[axis], b[axis]) + nearMm) || ring.every((p) => p[axis] < Math.min(a[axis], b[axis]) - nearMm);
  return !beyond("x") && !beyond("y") && segmentOutlineDistance(a, b, ring) < nearMm;
}

/** Keep observed geometry. For round services also check the fitted radius in
 * plan, bounded by the measured ends. A near miss at a sloped end may need review. */
function nearLinkedBody(a: Vec2, b: Vec2, body: LinkedBody, nearMm: number): boolean {
  const fit = body.fitted;
  if (!fit) return crossesNear(a, b, body.outline, nearMm);
  if (crossesNear(a, b, fit.hull, nearMm)) return true;
  if (!crossesNear(a, b, body.outline, nearMm)) return false;
  const { distanceSquared } = closestSegmentPair3({ ...a, z: 0 }, { ...b, z: 0 }, { ...fit.from, z: 0 }, { ...fit.to, z: 0 });
  return distanceSquared < (nearMm + fit.radius) ** 2;
}
