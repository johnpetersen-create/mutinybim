import {
  applyMat4, canonicalJson, CARRY_TRIGGER, clearanceFaceElevation, DEFAULT_WALKER_BODY, effectLinksOf, elementBodyBox, GROUND_BODY, INTERACTION_REACH_MM, interactionStateIndex, isPartModel3, lengthText, levelValue, paramValue, partClearances, partFloorMm,
  partInteractions, reachesPlanBox, resolveDim, resolvePartModel, rideOn, rideSettings, unitSystemOf, usablesOf,
  type ModelState, type ParamValue, type PartInstance, type PartInteraction, type PartTypeDefinition, type RideOf, type UnitSystem,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, boxConvex, closestVector, elementName, growAabb, loftConvex, p3, type Aabb, type Convex, type P3 } from "@permitzip/bim-lint";
import { namesNoBody } from "./bodiless-record";
import { depthOf, goesDeeper, goesIn, INSIDE_MM } from "./goes-deeper";
import type { MoveLink } from "./linked-bounds";
import { moveHeldPieces } from "./move-held-part";
import { moved, placeOf } from "./move-load";
import { byCodePoint, openScene, outerCylinder, readFor, type Body } from "./moves";
import { slideContactInterval } from "./slide-contact";
import { sweepTurn } from "./turn-contact";

/**
 * Can this be opened all the way where it stands? Asked of one thing people can use on a placed part (a cover that
 * swings, a drawer that slides out), or of one of the clear spaces it asks for.
 */
export interface UseMove {
  readonly kind: "use";
  readonly partId: string;
  /** Which of its uses, by id. Left out: the only one a person works. */
  readonly use?: string;
  /** The state it starts in, by name, or a level's value. Left out: the one it is in. */
  readonly from?: string | number;
  /** The state to reach. Left out: the last one, or the first when it is in the last. For a level, the end farther away. */
  readonly to?: string | number;
  /** In place of a use: one of its clear spaces, by id. */
  readonly clearance?: string;
  /** Someone standing there to work it. */
  readonly person?: UsePerson;
}
export interface UsePerson {
  /** Where their feet are. Without `z`, on what the part stands on. */
  readonly at: { readonly x: number; readonly y: number; readonly z?: number };
  readonly radiusMm?: number;
  readonly eyeHeightMm?: number;
}

export interface UseObstacle {
  readonly obstacleId: string;
  /** How much of the way is free of it, 0 to 1. */
  readonly share: number;
  /** The room there is before it, straight ahead of what moves. Null when it stands off to the side. */
  readonly hasMm: number | null;
  /** False: only its outline is known here, so it may be less in the way than this. */
  readonly sure: boolean;
}

export interface UseMoveAnswer {
  readonly kind: "use";
  readonly partId: string;
  /** The use or the clear space it is about. When it couldn't be measured, still the one that was meant, or "" when nothing says which. */
  readonly use: string;
  /** What it was tried to: a state by name, or a level's value. Absent for a clear space, and when nothing says which. */
  readonly to?: string | number;
  /** `blocked` is proven, and so is `clear`. `not-proven` is neither: it couldn't be told, and `notChecked` or an obstacle that isn't `sure` says why. */
  readonly state: "clear" | "blocked" | "not-proven";
  /** How far it goes, and how much of that is proven free. */
  readonly opens: { readonly share: number; readonly of: number; readonly unit: "mm" | "deg" } | null;
  /** The room it takes to go all the way, measured the way the piece sets off. */
  readonly needsMm: number | null;
  /** The room there is that way, where something straight ahead stops it. */
  readonly hasMm: number | null;
  /** What it meets, nearest first. */
  readonly inTheWay: readonly UseObstacle[];
  /** What couldn't be checked, and why. The part's own id: nothing about the use could be. */
  readonly notChecked: readonly { readonly id: string; readonly reason: string }[];
  readonly person: {
    /** From their eyes to what they work, and whether a walker reaches that far. */
    readonly reachMm: number;
    readonly reaches: boolean;
    /** What they would be standing in. */
    readonly standsIn: readonly string[];
    /** How much of the way it goes before it meets them. Null: it never does. */
    readonly meetsAt: number | null;
  } | null;
  /** One or two sentences for a person, in the model's units. */
  readonly says: string;
  readonly basis: { readonly modelId: string; readonly revision: number };
}

export interface UseCheck { check(move: Omit<UseMove, "kind">): UseMoveAnswer }

/** One rigid piece on one hinge or one track, all the way. */
interface Going {
  readonly solid: Convex;
  readonly exact: boolean;
  /** The joint that carries it. */
  readonly joint?: string;
  readonly by: { readonly kind: "turn"; readonly pivot: P3; readonly axis: P3; readonly deg: number } | { readonly kind: "slide"; readonly along: P3; readonly mm: number };
}
type Turn = Extract<Going["by"], { kind: "turn" }>;
/** One solid of something in the model, and the joint of the part that takes it along: null when it stays where it is. */
interface Loose { readonly solid: Convex; readonly box: Aabb; readonly exact: boolean; readonly goes: string | null }
interface Plan {
  readonly id: string; readonly to?: string | number; readonly name: string; readonly needs: string; readonly pieces: readonly Going[];
  /** What a thing put on the part does as it moves, solid by solid. Null for anything that isn't put on it. */
  readonly riding: (thing: Standing) => readonly Loose[] | "unread" | null;
}
interface Reach { readonly piece: Going; readonly box: Aabb; readonly along: P3; readonly needsMm: number }

/** One thing in the model, as far as it could be read. */
interface Standing { readonly id: string; readonly grade: string; readonly reason: string; readonly solids: readonly { readonly solid: Convex; readonly box: Aabb }[]; readonly box: Aabb | null }
const standingOf = (id: string, grade: string, reason: string, pieces: readonly Convex[]): Standing =>
  ({ id, grade, reason, solids: pieces.map((solid) => ({ solid, box: aabbOfPoints(solid.points) })), box: pieces.length > 0 ? aabbOfPoints(pieces.flatMap((c) => c.points)) : null });

const RAD = Math.PI / 180;
/** A drawing's curves are cut to chords, and a plan line has no thickness, so what is drawn may be this much bigger. */
const DRAWN_MM = 25;
const NEAR_MM = 1000;
/** Poses looked at to see that each joint goes one way only. */
const LOOKS = 8;
const SAME = 1e-6;
const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: P3, b: P3) => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const less = (a: P3, b: P3) => p3(a.x - b.x, a.y - b.y, a.z - b.z);
const times = (a: P3, k: number) => p3(a.x * k, a.y * k, a.z * k);
const size = (a: P3) => Math.hypot(a.x, a.y, a.z);
const unit = (a: P3) => times(a, 1 / size(a));
const shifted = (c: Convex, n: P3, mm: number): Convex => ({ ...c, points: c.points.map((p) => p3(p.x + n.x * mm, p.y + n.y * mm, p.z + n.z * mm)) });
/** How far each corner is from the hinge. */
const armsOf = ({ points }: Convex, { pivot, axis }: Turn) => points.map((p) => size(cross(axis, less(p, pivot))));

function turned(c: Convex, { pivot, axis: k }: Turn, deg: number): Convex {
  const cos = Math.cos(deg * RAD), sin = Math.sin(deg * RAD);
  const spun = (v: P3) => {
    const x = cross(k, v), along = dot(k, v) * (1 - cos);
    return p3(v.x * cos + x.x * sin + k.x * along, v.y * cos + x.y * sin + k.y * along, v.z * cos + x.z * sin + k.z * along);
  };
  const point = (p: P3) => { const q = spun(less(p, pivot)); return p3(q.x + pivot.x, q.y + pivot.y, q.z + pivot.z); };
  return { points: c.points.map(point), normals: c.normals.map(spun), edges: c.edges.map(spun) };
}

const either = (words: readonly string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`);

const moverSays = (mover = "an add-on") => `${mover} moves it, and only that add-on knows how`;

function chosenUse(def: PartTypeDefinition, id: string | undefined): PartInteraction {
  const movable = partInteractions(def).filter((u) => u.trigger !== CARRY_TRIGGER && (u.states || u.level));
  const [use, another] = movable.filter((u) => (id === undefined ? u.trigger === "use" : u.id === id));
  if (use && !another) return use;
  const ids = either(movable.map((u) => u.id));
  throw new Error(movable.length === 0 ? "nothing on it can be moved" : id === undefined ? `name one of its uses: ${ids}` : `it has no use "${id}", only ${ids}`);
}

type Values = Readonly<Record<string, ParamValue>>;

/** The parameter values at both ends of the move, what the far one is called, and what a person does to get there. */
function endsOf(use: PartInteraction, move: Pick<UseMove, "from" | "to">, valueOf: (name: string) => ParamValue | undefined): { readonly from: Values; readonly to: Values; readonly target: string | number; readonly action: string } {
  if (use.level) {
    const { level } = use, read = (v: string | number | undefined, or: number) => {
      if (v === undefined) return or;
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`it goes from ${level.min} to ${level.max}, so give a number`);
      return levelValue(level, v);
    };
    const now = valueOf(level.param), from = read(move.from, typeof now === "number" ? now : level.start);
    const to = read(move.to, level.max - from >= from - level.min ? level.max : level.min);
    return { from: { [level.param]: from }, to: { [level.param]: to }, target: to, action: `go to ${to}${level.unit ?? ""}` };
  }
  const states = use.states ?? [], at = (name: string | number) => {
    const i = states.findIndex((s) => s.name === name);
    if (i < 0) throw new Error(`it has no state "${name}", only ${either(states.map((s) => s.name))}`);
    return i;
  };
  const from = move.from === undefined ? Math.max(0, interactionStateIndex(use, valueOf)) : at(move.from);
  const to = move.to === undefined ? (from === states.length - 1 ? 0 : states.length - 1) : at(move.to);
  const a = states[from], b = states[to];
  if (!a || !b || a === b) throw new Error("it starts where it should end");
  return { from: a.values, to: b.values, target: b.name, action: b.action?.toLowerCase() ?? `reach “${b.name}”` };
}

/**
 * Which use is meant and how far, by what the thing itself says people do with it. It holds for what nobody here can
 * measure too: a door an add-on moves, or a switch that only its wiring gives something to do.
 */
function meantBy(model: ModelState, move: Pick<UseMove, "partId" | "use" | "from" | "to" | "clearance">): Pick<UseMoveAnswer, "use" | "to"> {
  if (move.clearance !== undefined) return { use: move.clearance };
  const said = { use: move.use ?? "", ...(move.to === undefined ? {} : { to: move.to }) };
  const el = model.elements[move.partId], type = el?.kind === "part" ? model.elements[el.typeId] : undefined;
  if (!el) return said;
  const own = usablesOf(model.elements, el.id), uses = own.length > 0 ? own : effectLinksOf(model.elements).uses.usesOf(el.id);
  const meant = uses.filter((u) => u.trigger !== CARRY_TRIGGER && (move.use === undefined ? u.trigger === "use" : u.id === move.use));
  const moving = meant.filter((u) => u.states || u.level), [use, another] = moving.length > 0 ? moving : meant;
  if (!use || another) return said;
  try {
    const values = el.kind === "part" ? el.values : {}, def = type?.kind === "part_type" ? type.definition : undefined;
    return { use: use.id, to: endsOf(use, move, (name) => (def ? paramValue(def, values, name) : undefined)).target };
  } catch {
    // It has one state, no such state, or is there already.
    return { ...said, use: use.id };
  }
}

function between(a: Values, b: Values, t: number): Values {
  return Object.fromEntries(Object.entries({ ...a, ...b }).map(([name, end]) => {
    const start = a[name] ?? end;
    return [name, typeof start === "number" && typeof end === "number" ? start + (end - start) * t : t < 1 ? start : end];
  }));
}

/** Everything of the part that moves on this use: each piece, with the one hinge or track that carries it. */
function planUse(model: ModelState, part: PartInstance, def: PartTypeDefinition, move: Pick<UseMove, "use" | "from" | "to">): Plan {
  const use = chosenUse(def, move.use), mechanism = def.model;
  if (use.mover !== undefined) throw new Error(moverSays(use.mover));
  if (!mechanism || !isPartModel3(mechanism)) throw new Error("it has no moving pieces");
  const { from, to, target, action } = endsOf(use, move, (name) => paramValue(def, part.values, name));
  const poses = Array.from({ length: LOOKS + 1 }, (_, i) => {
    const values = { ...part.values, ...between(from, to, i / LOOKS) };
    const pose = resolvePartModel(mechanism, (d) => resolveDim(def, values, d), { detail: "fine" });
    const [issue] = [...pose.issues, ...(pose.unloaded ?? [])];
    if (issue) throw new Error(issue.message);
    return pose;
  });
  const start = poses[0], end = poses[LOOKS], joints = start?.joints ?? [];
  if (!start || !end) throw new Error("it has no moving pieces");

  /** How far each joint that moves goes, all told. */
  const goes = new Map<string, number>();
  for (const { id } of joints) {
    const values = poses.map((p) => p.joints?.find((j) => j.id === id)?.value ?? 0), by = (values[LOOKS] ?? 0) - (values[0] ?? 0);
    const steps = values.slice(1).map((v, i) => v - (values[i] ?? v));
    if (steps.some((d) => d * Math.sign(by) < -SAME || (by === 0 && Math.abs(d) > SAME))) throw new Error("a piece goes forward and back on the way");
    if (Math.abs(by) > SAME) goes.set(id, by);
  }
  const byChild = new Map(joints.map((j) => [j.child, j]));
  /** The one moving joint a body rides on. Undefined for a body that stays. */
  const carrierOf = (body: string) => {
    let found: (typeof joints)[number] | undefined, left = joints.length;
    for (let j = byChild.get(body); j && left-- > 0; j = byChild.get(j.parent)) {
      if (!goes.has(j.id)) continue;
      if (found) throw new Error("one of its pieces moves on another that also moves");
      found = j;
    }
    return found;
  };
  const going = new Map((start.bodies ?? []).flatMap((body) => { const joint = carrierOf(body.id); return joint && body.program.steps.length > 0 ? [[body.id, { body, joint }] as const] : []; }));
  if (going.size === 0) throw new Error("nothing on it moves");
  const shapeOf = (steps: unknown) => canonicalJson(steps ?? null);
  for (const { body } of going.values()) {
    if (shapeOf(body.program.steps) !== shapeOf(end.bodies?.find((b) => b.id === body.id)?.program.steps)) throw new Error("a piece changes its shape on the way");
  }

  const place = placeOf(model, part), held = moveHeldPieces(model, { ...part, values: { ...part.values, ...from } }, def, new Set(going.keys()));
  const solids = held ? held.map(({ body, solid, round }) => ({ body, solid: round ? outerCylinder(solid) : solid, exact: !round }))
    // A piece with a shape of its own: the box round it can only rule things out.
    : [...going.values()].flatMap(({ body }) => body.program.steps.map(({ id }) => {
      const box = start.featureBounds.find((b) => b.id === id);
      if (!box) throw new Error("a piece that moves couldn't be read");
      return { body: body.id, exact: false, solid: moved(boxConvex({ min: p3(...box.min), max: p3(...box.max) }), place) };
    }));
  const pieces = solids.map(({ body, solid, exact }): Going => {
    const joint = going.get(body)?.joint, by = goes.get(joint?.id ?? "");
    if (!joint?.axis || by === undefined) throw new Error("a joint's axis couldn't be read");
    const { at, along } = joint.axis, pivot = p3(...applyMat4(place, at));
    const axis = unit(less(p3(...applyMat4(place, [at[0] + along[0], at[1] + along[1], at[2] + along[2]])), pivot));
    return { solid, exact, joint: joint.id, by: joint.kind === "revolute" ? { kind: "turn", pivot, axis, deg: by } : { kind: "slide", along: times(axis, Math.sign(by)), mm: Math.abs(by) } };
  });
  // Hardware is drawn at the saved pose. A check may start elsewhere, e.g.
  // closing an open drawer in a model saved with that drawer shut.
  const placeRider = (solid: Convex, joint: string, saved: number): Convex => {
    const by = pieces.find((p) => p.joint === joint)?.by;
    const startValue = joints.find((j) => j.id === joint)?.value;
    if (!by || startValue == null) throw new Error("a moving attachment has no starting position");
    const delta = startValue - saved;
    return by.kind === "turn" ? turned(solid, by, delta) : shifted(solid, by.along, delta * Math.sign(goes.get(joint) ?? 0));
  };
  return { id: use.id, to: target, name: use.name, needs: `to ${action}`, pieces, riding: ridingOn(model, part, def, (body) => carrierOf(body)?.id ?? null, placeRider) };
}

/**
 * Follows a walk's rule for what is put on a part (`ride.ts`): each of its bodies goes with the piece it names, stays
 * where it says so, and otherwise goes with the piece it is nearest.
 */
function ridingOn(model: ModelState, part: PartInstance, def: PartTypeDefinition, jointOf: (body: string) => string | null,
  placeRider: (solid: Convex, joint: string, saved: number) => Convex): Plan["riding"] {
  const saved = new Map<string, number>();
  let read: readonly { readonly id: string; readonly boxes: readonly Convex[] }[] | undefined;
  // As saved, which is where what is put on it was placed.
  const bodies = () => (read ??= (() => {
    const { model: mechanism } = def, place = placeOf(model, part);
    if (!mechanism || !isPartModel3(mechanism)) return [];
    const pose = resolvePartModel(mechanism, (d) => resolveDim(def, part.values, d), { detail: "fine" });
    for (const joint of pose.joints ?? []) if (joint.value !== null) saved.set(joint.id, joint.value);
    const boxOf = new Map(pose.featureBounds.map((b) => [b.id, moved(boxConvex({ min: p3(...b.min), max: p3(...b.max) }), place)]));
    return (pose.bodies ?? []).map(({ id, program }) => ({ id, boxes: program.steps.flatMap((step) => boxOf.get(step.id) ?? []) }));
  })());
  const goesWith = (ride: RideOf, { min, max }: Aabb): string | null => {
    if (ride === "stays") return null;
    if (ride && bodies().some((b) => b.id === ride.piece)) return jointOf(ride.piece);
    const middle: Convex = { points: [p3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2)], normals: [], edges: [] };
    let nearest = Infinity, on: string | null = null;
    for (const { id, boxes } of bodies()) for (const box of boxes) {
      const away = size(closestVector(box, middle));
      if (away < nearest) { nearest = away; on = id; }
    }
    return on === null ? null : jointOf(on);
  };
  const loose = (solid: Convex, exact: boolean, ride: RideOf): Loose => {
    const box = aabbOfPoints(solid.points), goes = goesWith(ride, box);
    if (goes === null) return { solid, box, exact, goes };
    const value = saved.get(goes);
    if (value === undefined) throw new Error("a moving attachment has no saved position");
    const posed = placeRider(solid, goes, value);
    return { solid: posed, box: aabbOfPoints(posed.points), exact, goes };
  };
  return ({ id, grade, solids }) => {
    const ride = rideOn(model.elements, part.id, id), thing = model.elements[id];
    if (!ride || thing?.kind !== "part") return null;
    const type = model.elements[thing.typeId], its = type?.kind === "part_type" ? type.definition : undefined;
    const held = its?.model ? moveHeldPieces(model, thing, its) : null;
    if (held) {
      return held.map(({ solid: drawn, round, body, feature }) => {
        return loose(round ? outerCylinder(drawn) : drawn, !round, ride.of(body, feature));
      });
    }
    // Its solids can't be told apart by body, so they have to all do the same.
    const owner = new Map(its?.model && isPartModel3(its.model) ? its.model.bodies.flatMap((b) => b.features.map((f) => [f, b.id] as const)) : []);
    const features = its?.model?.features.map((f) => ride.of(owner.get(f.id) ?? GROUND_BODY, f.id)) ?? [];
    const [first = null, ...others] = features.length > 0 ? features : [ride.of(GROUND_BODY)];
    if (others.some((o) => canonicalJson(o) !== canonicalJson(first)) || solids.length === 0) return "unread";
    return solids.map(({ solid }) => loose(solid, grade === "exact", first));
  };
}

/** A clear space, as a sheet the size of its face pushed out through it. */
function planClearance(model: ModelState, part: PartInstance, id: string): Plan {
  const zones = partClearances(model, part), zone = zones.find((z) => z.id === id);
  if (!zone) throw new Error(zones.length === 0 ? "it asks for no clear space" : `it has no clear space "${id}", only ${either(zones.map((z) => z.id))}`);
  const { name, face, corners: [a, b, , d], topMm } = zone;
  if (zone.excludes !== undefined) throw new Error(`only some things are kept out of ${name}`);
  const lo = clearanceFaceElevation(zone), origin = p3(a.x, a.y, lo), x = p3(b.x - a.x, b.y - a.y, 0), y = p3(d.x - a.x, d.y - a.y, 0), z = p3(0, 0, topMm - lo);
  const [out, u, v] = face === "top" || face === "bottom" ? [z, x, y] : face === "front" || face === "back" ? [x, y, z] : [y, x, z];
  const mm = size(out);
  if (!(mm > SAME && size(u) > SAME && size(v) > SAME)) throw new Error(`${name} has no size`);
  const back = face === "back" || face === "right" || face === "bottom", along = unit(times(out, back ? -1 : 1));
  const ring = (k: number) => ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([i, j]) => p3(origin.x + u.x * i + v.x * j + along.x * k, origin.y + u.y * i + v.y * j + along.y * k, origin.z + u.z * i + v.z * j + along.z * k));
  // It starts a hair thick just behind the face, inside the part.
  const front = back ? -mm : 0, solid = loftConvex(ring(front - 1), ring(front));
  return { id, name, needs: "clear", pieces: [{ solid, exact: true, by: { kind: "slide", along, mm } }], riding: () => null };
}

/** How far a corner gets the way `along` on its turn, at the farthest, from the pivot. */
function farthest(p: P3, { pivot, axis, deg }: Turn, along: P3): number {
  const q = less(p, pivot), still = dot(axis, q) * dot(axis, along), c = dot(q, along) - still, s = dot(cross(axis, q), along) * Math.sign(deg);
  const end = Math.min(Math.abs(deg), 360) * RAD, peak = (Math.atan2(s, c) + 2 * Math.PI) % (2 * Math.PI);
  return still + (peak <= end ? Math.hypot(c, s) : Math.max(c, c * Math.cos(end) + s * Math.sin(end)));
}

/** The way a piece sets off, and the room it takes that way. */
function ahead({ solid, by }: Going): { readonly along: P3; readonly needsMm: number } {
  if (by.kind === "slide") return { along: by.along, needsMm: by.mm };
  let along = p3(0, 0, 0), arm = 0;
  for (const p of solid.points) {
    const v = cross(by.axis, less(p, by.pivot)), l = size(v);
    if (l > arm) { arm = l; along = times(v, Math.sign(by.deg) / l); }
  }
  // A flat piece sets off square to its face, not to the line from its hinge to a corner.
  let square = 0.9, face = along;
  for (const n of solid.normals) { const u = unit(n), d = dot(u, along); if (Math.abs(d) > square) { square = Math.abs(d); face = times(u, Math.sign(d)); } }
  const front = Math.max(...solid.points.map((p) => dot(less(p, by.pivot), face)));
  return { along: face, needsMm: Math.max(0, Math.max(...solid.points.map((p) => farthest(p, by, face))) - front) };
}

function reachOf(piece: Going): Reach {
  const { solid, by } = piece;
  if (by.kind === "slide") return { piece, ...ahead(piece), box: growAabb(aabbOfPoints([...solid.points, ...shifted(solid, by.along, by.mm).points]), 1) };
  const { pivot: { x, y, z } } = by, r = Math.max(...solid.points.map((p) => size(less(p, by.pivot)))) + 1;
  return { piece, ...ahead(piece), box: { min: p3(x - r, y - r, z - r), max: p3(x + r, y + r, z + r) } };
}

/** The share of its way after which a piece goes into a solid. Null when it never does. `unsure`: it can't be told. */
function meets({ solid, by }: Going, still: Convex, unsure: (reason: string) => void): number | null {
  const parked = depthOf(solid, still);
  if (parked.overlapMm > INSIDE_MM) { unsure("the piece starts inside it"); return null; }
  const close = () => unsure("the piece passes too close to tell");
  if (by.kind === "slide") {
    const way = { poseAt: (t: number) => shifted(solid, by.along, by.mm * t), goesMm: by.mm, bowMm: () => 0 };
    return goesIn(parked, by.mm, (than, from) => goesDeeper(way, still, than, from, undefined, close) !== null, () => {
      const span = slideContactInterval(solid, still, by.along, by.mm);
      return span && span[0] / by.mm;
    });
  }
  const arms = armsOf(solid, by), goesMm = Math.max(...arms) * Math.abs(by.deg) * RAD, bow = (by.deg * RAD) ** 2 / 8;
  if (goesMm === 0) return null;
  const way = { poseAt: (t: number) => turned(solid, by, by.deg * t), goesMm, bowMm: (n: P3, corner: number) => (arms[corner] ?? 0) * bow * size(cross(by.axis, n)) };
  return goesIn(parked, goesMm, (than, from) => goesDeeper(way, still, than, from, undefined, close) !== null, () => {
    const met = sweepTurn(solid, still, by.pivot, by.axis, 0, by.deg, 0);
    if (met.state === "clear") return null;
    if (met.state === "blocked") return Math.min(Math.abs(met.loDeg), Math.abs(met.hiDeg)) / Math.abs(by.deg);
    close();
    return met.travelDeg / Math.abs(by.deg);
  });
}

const travelOf = ({ by }: Going) => (by.kind === "turn" ? Math.abs(by.deg) : by.mm);

/** A length as someone with a tape says it: whole inches, or quarters under a foot. What it needs rounds up and what there is rounds down, so one never reads as the other. */
function taped(mm: number, units: UnitSystem, round: "up" | "down"): string {
  if (units === "metric") return lengthText(mm, units, { round });
  const inches = mm / 25.4, step = inches < 12 ? 0.25 : 1;
  return `${(round === "up" ? Math.ceil(inches / step - 1e-3) : Math.floor(inches / step + 1e-3)) * step} in.`;
}

/** Why a body can't be read, in words. An attached model that isn't here has no name to give. */
function wordsFor(id: string, reason: string): string {
  if (id === "$linked-inventory") return "whether other models are attached isn't known here";
  if (id.endsWith("/$unloaded")) return "an attached model isn't loaded here";
  return reason.replaceAll("-", " ");
}
/** Not one thing in this model but another model, which isn't here. */
const isUnseen = (id: string) => id === "$linked-inventory" || id.endsWith("/$unloaded");

function sentence(name: string, needs: string, units: UnitSystem, { state, inTheWay, notChecked, needsMm, opens }: Pick<UseMoveAnswer, "state" | "inTheWay" | "notChecked" | "needsMm" | "opens">, call: (id: string) => string): string {
  const ask = `${name} needs ${taped(needsMm ?? 0, units, "up")} ${needs}.`;
  if (state === "clear") return `${ask} There is room.`;
  const stop = inTheWay.find((o) => o.sure);
  if (stop) {
    if (stop.hasMm !== null) return `${ask} There is ${taped(stop.hasMm, units, "down")} to ${call(stop.obstacleId)}.`;
    const of = opens?.of ?? 0, goes = opens?.unit === "deg" ? `${Math.floor(stop.share * of + 1e-3)} of ${Math.round(of)} degrees` : `${taped(stop.share * of, units, "down")} of ${taped(of, units, "up")}`;
    return `${name} goes ${goes}, then meets ${call(stop.obstacleId)}.`;
  }
  const [maybe] = inTheWay, doubt = notChecked.find(({ id }) => !isUnseen(id)) ?? notChecked[0];
  const why = maybe ? `${call(maybe.obstacleId)} may be in the way, but only its outline is known` : doubt ? (isUnseen(doubt.id) ? `Nothing read here is in the way, but ${doubt.reason}` : `${call(doubt.id)}: ${doubt.reason}`) : "it couldn't be read";
  return `Not checked: ${ask} ${why}.`;
}

/**
 * Reads what stands in a model once, then answers for any of its uses, each at the cost of what is near it. In the way
 * is everything solid but the part itself and what goes along with the piece that moves.
 */
export function openUses(model: ModelState, links: readonly MoveLink[]): UseCheck {
  const units = unitSystemOf(model), basis = { modelId: model.modelId, revision: Number(model.revision) };
  let known: readonly Standing[] | null = null;
  // Index riders while reading the scene. A projecting grip can miss the
  // drawer's entire travel box, yet hit a wall before the drawer does.
  const riders = new Map<string, Standing[]>();
  // What has no stated top, to be read again for how high each use gets.
  const topless = new Map<string, Body>();
  const scene = () => (known ??= openScene(model, links).flatMap(([id, body]) => {
    const { grade, reason, pieces } = body;
    if (grade === "reference") return [];
    if (body.topNotStated) topless.set(id, body);
    const standing = standingOf(id, grade, reason, pieces), el = model.elements[id];
    const on = el?.kind === "part" && rideSettings(el, model.elements).on;
    if (on) {
      let list = riders.get(on);
      if (!list) riders.set(on, (list = []));
      list.push(standing);
    }
    return [standing];
  }));
  const drawn = new Map<string, Standing | null>();
  /** What can't be read as solids may still be drawn: then the box round the drawing is its outline. Null when it is nowhere near. */
  const roughly = (unread: Standing, near: Aabb): Standing | null => {
    const { id } = unread, el = model.elements[id];
    if (!el) return unread;
    const placed = reachesPlanBox(model, el, { minX: near.min.x, minY: near.min.y, maxX: near.max.x, maxY: near.max.y });
    if (placed === false) return null;
    let rough = drawn.get(id);
    if (rough === undefined) {
      const body = elementBodyBox(model, id);
      const box = body && aabbOfPoints([0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => p3(body.origin.x + body.ax.x * i + body.ay.x * j, body.origin.y + body.ax.y * i + body.ay.y * j, body.origin.z + body.az.z * k)))));
      // A line on the ground is nowhere anything could stand, and has no body. Something that stands here and draws nothing may yet have one.
      rough = box ? standingOf(id, "outer", unread.reason, [boxConvex(growAabb(box, DRAWN_MM))]) : placed === null && namesNoBody(el, model.elements) ? null : unread;
      drawn.set(id, rough);
    }
    return rough;
  };
  // A typical copy's id ends in its original's.
  const call = (id: string) => { const el = model.elements[id] ?? model.elements[id.slice(id.lastIndexOf("/") + 1)]; return el ? elementName(model.elements, el) : id; };

  const standsAt = ({ at, radiusMm = DEFAULT_WALKER_BODY.radiusMm, eyeHeightMm = DEFAULT_WALKER_BODY.eyeHeightMm }: UsePerson, floorMm: number, reaches: readonly Reach[]): NonNullable<UseMoveAnswer["person"]> => {
    const feet = at.z ?? floorMm;
    const ring = (z: number) => Array.from({ length: 12 }, (_, i) => p3(at.x + radiusMm * Math.cos(i * 30 * RAD), at.y + radiusMm * Math.sin(i * 30 * RAD), z));
    // What they can step over is under them, not in their way.
    const body = loftConvex(ring(feet + DEFAULT_WALKER_BODY.maxStepMm), ring(feet + eyeHeightMm + 100)), box = aabbOfPoints(body.points);
    const eye: Convex = { points: [p3(at.x, at.y, feet + eyeHeightMm)], normals: [], edges: [] };
    const reachMm = Math.min(...reaches.map(({ piece }) => size(closestVector(piece.solid, eye))));
    const met = reaches.flatMap(({ piece }) => meets(piece, body, () => undefined) ?? []);
    return {
      reachMm, reaches: reachMm <= INTERACTION_REACH_MM, meetsAt: met.length > 0 ? Math.min(...met) : null,
      standsIn: scene().filter(({ grade, solids }) => grade === "exact" && solids.some((s) => aabbOverlap(s.box, box) && depthOf(body, s.solid).mm > INSIDE_MM)).map(({ id }) => id),
    };
  };

  return {
    check(move) {
      const { partId } = move, part = model.elements[partId], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      const unread = (reason: string): UseMoveAnswer => ({
        kind: "use", partId, ...meantBy(model, move), state: "not-proven", opens: null, needsMm: null, hasMm: null, inTheWay: [], notChecked: [{ id: partId, reason }], person: null,
        says: `Not checked: ${call(partId)}: ${reason}.`, basis,
      });
      if (part?.kind !== "part" || type?.kind !== "part_type") {
        const [theirs] = part ? usablesOf(model.elements, partId) : [];
        return unread(theirs ? moverSays(theirs.mover) : part ? "only a placed part can be measured" : "there is no such part");
      }
      if (part.planned !== undefined) return unread("it isn't placed yet");
      let plan: Plan;
      try {
        plan = move.clearance === undefined ? planUse(model, part, type.definition, move) : planClearance(model, part, move.clearance);
      } catch (error) {
        // A formula that fails says so itself.
        return unread(error instanceof Error ? error.message : "it couldn't be read");
      }

      const reaches = plan.pieces.map(reachOf), inTheWay: UseObstacle[] = [], notChecked: { id: string; reason: string }[] = [];
      const surroundings = scene(), carried = new Map<string, readonly Loose[] | "unread">();
      try {
        for (const other of riders.get(partId) ?? []) {
          const bodies = plan.riding(other);
          if (!bodies) continue;
          if (bodies === "unread") return unread("which of its attached pieces go along couldn't be read");
          carried.set(other.id, bodies);
          for (const { solid, exact, goes } of bodies) {
            if (goes === null) continue;
            const joint = plan.pieces.find((p) => p.joint === goes);
            if (!joint) return unread("an attachment's joint couldn't be read");
            reaches.push(reachOf({ ...joint, solid, exact }));
          }
        }
      } catch (error) {
        return unread(error instanceof Error ? error.message : "its attachments couldn't be read");
      }
      const all = aabbOfPoints(reaches.flatMap(({ box }) => [box.min, box.max])), near = growAabb(all, NEAR_MM);
      for (const standing of surroundings) {
        const { id } = standing, open = topless.get(id);
        if (open && readFor(open, all.max.z) !== open) { notChecked.push({ id, reason: wordsFor(id, open.reason) }); continue; }
        const body = standing.grade === "unknown" ? roughly(standing, near) : standing;
        if (id === partId || !body || (body.box && !aabbOverlap(body.box, all))) continue;
        const { grade, solids } = body;
        if (grade === "unknown") { notChecked.push({ id, reason: wordsFor(id, body.reason) }); continue; }
        const riding = carried.get(id) ?? plan.riding(body);
        if (riding === "unread") { notChecked.push({ id, reason: "which of its pieces go along couldn't be read" }); continue; }
        const loose: readonly Loose[] = riding ?? solids.map((s) => ({ ...s, exact: grade === "exact", goes: null }));
        let best: { readonly share: number; readonly sure: boolean } | null = null, hasMm: number | null = null, why: string | null = null;
        for (const { piece, box, along, needsMm } of reaches) for (const s of loose) {
          if ((s.goes !== null && s.goes === piece.joint) || !aabbOverlap(s.box, box)) continue;
          const share = meets(piece, s.solid, (r) => { why ??= r; });
          if (share === null) continue;
          // Where it is by then depends on how fast each of them goes.
          if (s.goes !== null) { why ??= "it moves at the same time"; continue; }
          const sure = s.exact && piece.exact, span = slideContactInterval(piece.solid, s.solid, along, needsMm);
          if (span) hasMm = Math.min(hasMm ?? Infinity, Math.max(0, span[0]));
          // The nearest that is sure, else the nearest.
          if (!best || (sure === best.sure ? share < best.share : sure)) best = { share, sure };
        }
        if (best) inTheWay.push({ obstacleId: id, share: best.share, hasMm, sure: best.sure });
        else if (why !== null) notChecked.push({ id, reason: why });
      }
      inTheWay.sort((a, b) => a.share - b.share || byCodePoint(a.obstacleId, b.obstacleId));
      const stop = inTheWay.find((o) => o.sure), longest = plan.pieces.reduce((a, b) => (travelOf(b) > travelOf(a) ? b : a));
      const answer = {
        kind: "use" as const, partId, use: plan.id, ...(plan.to === undefined ? {} : { to: plan.to }), state: stop ? "blocked" as const : inTheWay.length > 0 || notChecked.length > 0 ? "not-proven" as const : "clear" as const,
        opens: { share: notChecked.length > 0 ? 0 : inTheWay[0]?.share ?? 1, of: travelOf(longest), unit: longest.by.kind === "turn" ? "deg" as const : "mm" as const },
        needsMm: Math.max(...reaches.map((r) => r.needsMm)), hasMm: stop?.hasMm ?? null, inTheWay, notChecked,
        person: move.person ? standsAt(move.person, partFloorMm(model, part), reaches) : null,
      };
      return { ...answer, says: sentence(plan.name, plan.needs, units, answer, call), basis };
    },
  };
}

/** Whether one thing on a placed part can be opened all the way, and if not what is in the way and by how much. `openUses` asks for many at the cost of one reading. */
export function checkUseMove(model: ModelState, { kind: _kind, ...move }: UseMove, links: readonly MoveLink[]): UseMoveAnswer {
  return openUses(model, links).check(move);
}
