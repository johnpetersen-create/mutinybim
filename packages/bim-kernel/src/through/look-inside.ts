import { elementViewCategory } from "../categories/element";
import type { BimElement, ModelState } from "../types";
import type { Point3 } from "../view3d";
import { bodyMeetsCylinder, bodySpans, entryNormal, type LineBody } from "./body-line";
import { bodiesNear, crossedAlong, lineEnds, THROUGH_REACH_MM, type CrossedElement, type LayersMissing, type ThroughLine } from "./through-model";

/**
 * A round window into what someone aims at: which bodies are opened, how
 * deep, the layers down its side and what stands inside. The one place that
 * decides it, so a script, everyone in a walk and a guest get the same answer
 * from the same aim. It says what the model holds there and, as plainly, what
 * it doesn't.
 */

export const LOOK_INSIDE_RADIUS_MM = 600;
/** A window goes no deeper than this into bodies. What is in the open behind them is still in view. */
export const LOOK_INSIDE_DEPTH_MM = 1200;
/** Bodies this close behind one another are one build-up. */
const TOUCHING_MM = 10;
/** Something small this far off a surface doesn't stop the surface from being opened. */
const IN_FRONT_MM = 150;
/** An upright body opens right through when something else begins this near behind it: a space nobody stands in. */
const CAVITY_MM = 600;
/** The surface may be this uneven under the window. */
const UNEVEN_MM = 5;
/** A face turned up or down this far is one to look through, not to look into. */
const FLAT = Math.SQRT1_2;
const RIM = 8;
const MAX_OPENED = 6;

export interface LookInside extends Pick<ThroughLine, "from" | "direction" | "reachMm" | "ids"> {
  readonly radiusMm?: number;
  /** Elements the model has here that whoever looks isn't shown (a view hides them). Never opened or named under the middle, but still said to be inside. */
  readonly unseen?: Iterable<string>;
}

/** One layer down the side of the window, or a whole body whose layers aren't placed. */
export interface InsideStep {
  readonly elementId: string;
  /** The layer's material name, or the element's own name. Null: a layer whose material the model doesn't name. */
  readonly name: string | null;
  readonly materialId: string | null;
  readonly color: string | null;
  readonly function: string | null;
  /** Straight into the surface from the window. */
  readonly fromMm: number;
  readonly toMm: number;
  readonly thicknessMm: number;
  readonly hollow: boolean;
  /** Whether this is a layer the model places, rather than a whole body. */
  readonly layer: boolean;
}

export interface InsideElement {
  readonly elementId: string;
  readonly name: string;
  readonly size: string | null;
}

export interface InsideWindow {
  /** The middle of the window, on the surface it opens. */
  readonly at: Point3;
  /** Straight into the surface, a unit vector. */
  readonly axis: Point3;
  readonly radiusMm: number;
  /** What it opens, nearest first. Empty: what is aimed at is too small for a window, and `under` names it. */
  readonly opened: readonly (InsideElement & { readonly kind: string; readonly layersMissing: LayersMissing | null })[];
  readonly steps: readonly InsideStep[];
  /** How deep it is open. */
  readonly depthMm: number;
  /** It opens on what is behind the last body. Otherwise the last step is left closed. */
  readonly through: boolean;
  /** What is in the middle of it as seen along the aim: the first body past the surface that isn't opened. `behind`: it begins on the far side of what is opened, not in it. Null when there is none. */
  readonly under: (InsideElement & { readonly fromMm: number; readonly behind: boolean }) | null;
  /** The bodies with some part inside the window, down to its depth. */
  readonly inside: readonly string[];
  /** Those of them that are structure. Empty: the model has no framing here. */
  readonly members: readonly string[];
  /** Those of them that were given as `unseen`. */
  readonly unseen: readonly string[];
}

const plus = (p: Point3, d: Point3, k: number): Point3 => ({ x: p.x + d.x * k, y: p.y + d.y * k, z: p.z + d.z * k });
const dot = (p: Point3, q: Point3): number => p.x * q.x + p.y * q.y + p.z * q.z;
const cross = (p: Point3, q: Point3): Point3 => ({ x: p.y * q.z - p.z * q.y, y: p.z * q.x - p.x * q.z, z: p.x * q.y - p.y * q.x });
const unit = (p: Point3): Point3 => {
  const long = Math.hypot(p.x, p.y, p.z) || 1;
  return { x: p.x / long, y: p.y / long, z: p.z / long };
};

/** Two directions square to `axis` and each other. The first is level, so an upright window's frame stands straight. */
export function windowFrame(axis: Point3): { readonly u: Point3; readonly v: Point3 } {
  const u = unit(axis.x === 0 && axis.y === 0 ? { x: 1, y: 0, z: 0 } : { x: -axis.y, y: axis.x, z: 0 });
  return { u, v: cross(axis, u) };
}

interface Near {
  readonly el: BimElement;
  readonly body: LineBody;
}

/** Whether the body has a surface at this depth under at least half of the window's rim. */
function covers(body: LineBody, at: Point3, axis: Point3, radiusMm: number, depthMm: number): boolean {
  const { u, v } = windowFrame(axis);
  let under = 0;
  for (let i = 0; i < RIM; i++) {
    const turn = (2 * Math.PI * i) / RIM;
    const rim = plus(plus(plus(at, u, radiusMm * Math.cos(turn)), v, radiusMm * Math.sin(turn)), axis, depthMm - 2 * UNEVEN_MM);
    const reach = 4 * UNEVEN_MM;
    if (bodySpans(body, rim, plus(rim, axis, reach)).some((span) => Math.abs(span.from * reach - 2 * UNEVEN_MM) <= UNEVEN_MM)) under++;
  }
  return 2 * under >= RIM;
}

/** One body's layers as steps, or the body itself when its layers aren't placed. */
function stepsOf(crossed: CrossedElement, toMm: number): InsideStep[] {
  const { elementId } = crossed;
  if (crossed.layers.length === 0) {
    return [{ elementId, name: crossed.name, materialId: null, color: null, function: null, fromMm: crossed.fromMm, toMm, thicknessMm: toMm - crossed.fromMm, hollow: false, layer: false }];
  }
  return crossed.layers.map(({ name, materialId, color, function: what, fromMm, toMm: end, thicknessMm, hollow }) => ({ elementId, name, materialId, color, function: what, fromMm, toMm: end, thicknessMm, hollow, layer: true }));
}

/** What a round window at the end of an aim shows. Null when the aim meets nothing the model holds. */
export function lookInside(model: ModelState, look: LookInside): InsideWindow | null {
  const { radiusMm = LOOK_INSIDE_RADIUS_MM, reachMm = THROUGH_REACH_MM } = look;
  const ends = lineEnds({ ...look, reachMm });
  if (!ends) return null;
  const margin = radiusMm + LOOK_INSIDE_DEPTH_MM + CAVITY_MM;
  const unseen = new Set(look.unseen);
  const all: readonly Near[] = bodiesNear(model, ends.a, ends.b, look.ids && [...look.ids, ...unseen], margin);
  const near = unseen.size > 0 ? all.filter(({ el }) => !unseen.has(el.id)) : all;
  const aimed = crossedAlong(model, near, ends.a, ends.b).filter((one) => one.fromMm > 0);
  const first = aimed[0];
  if (!first) return null;
  const way = unit(look.direction);
  const bodyOf = new Map(near.map((one) => [one.el.id as string, one]));
  const words = ({ elementId, name, size }: CrossedElement): InsideElement => ({ elementId, name, size });

  let host: { readonly at: Point3; readonly axis: Point3; readonly fromMm: number } | null = null;
  for (const one of aimed) {
    if (one.fromMm > first.fromMm + IN_FRONT_MM) break;
    const body = bodyOf.get(one.elementId)?.body;
    const normal = body && entryNormal(body, plus(ends.a, way, Math.max(0, one.fromMm - 1)), ends.b);
    const at = plus(ends.a, way, one.fromMm);
    const axis = normal && { x: -normal.x, y: -normal.y, z: -normal.z };
    if (axis && covers(body, at, axis, radiusMm, 0)) {
      host = { at, axis, fromMm: one.fromMm };
      break;
    }
  }
  if (!host) {
    const { x, y, z } = way;
    return { at: plus(ends.a, way, first.fromMm), axis: { x, y, z }, radiusMm, opened: [], steps: [], depthMm: 0, through: false, under: { ...words(first), fromMm: 0, behind: false }, inside: [], members: [], unseen: [] };
  }

  // From just off the surface, so that the surface itself is met.
  const { at, axis } = host;
  const lift = 1;
  const straight = crossedAlong(model, near, plus(at, axis, -lift), plus(at, axis, LOOK_INSIDE_DEPTH_MM + CAVITY_MM)).map((one) => shift(one, -lift));
  const opened: CrossedElement[] = [];
  let depth = 0;
  for (const one of straight) {
    if (opened.length >= MAX_OPENED || one.fromMm > depth + TOUCHING_MM || depth >= LOOK_INSIDE_DEPTH_MM) break;
    const end = one.toMm ?? one.fromMm;
    const body = bodyOf.get(one.elementId)?.body;
    if (end <= depth || !body || !covers(body, at, axis, radiusMm, one.fromMm)) continue;
    opened.push(one);
    depth = Math.min(end, LOOK_INSIDE_DEPTH_MM);
  }
  const ids = new Set(opened.map((one) => one.elementId));
  const steps = opened.flatMap((one) => stepsOf(one, Math.min(one.toMm ?? one.fromMm, depth))).filter((step) => step.fromMm < depth);
  const beyond = straight.find((one) => !ids.has(one.elementId) && one.fromMm >= depth);
  const through = depth < LOOK_INSIDE_DEPTH_MM && (Math.abs(axis.z) > FLAT || (beyond !== undefined && beyond.fromMm - depth <= CAVITY_MM));

  const frame = windowFrame(axis);
  const inside: string[] = [];
  const members: string[] = [];
  for (const { el, body } of all) {
    if (ids.has(el.id) || !bodyMeetsCylinder(body, at, axis, frame, radiusMm, 0, depth)) continue;
    inside.push(el.id);
    if (elementViewCategory(model.elements, el) === "structure") members.push(el.id);
  }
  const { fromMm: surface } = host;
  const seen = aimed.find((one) => !ids.has(one.elementId) && (one.toMm ?? one.fromMm) > surface + 1);
  // Along a slanting aim the window is deeper than straight in.
  const farSide = depth / Math.max(0.05, dot(way, axis));
  const from = seen ? Math.max(0, seen.fromMm - surface) : 0;
  const under = seen && (through || from <= farSide) ? { ...words(seen), fromMm: from, behind: from >= farSide - 1 } : null;
  return { at, axis, radiusMm, opened: opened.map((one) => ({ ...words(one), kind: one.kind, layersMissing: one.layersMissing })), steps, depthMm: depth, through, under, inside, members, unseen: inside.filter((id) => unseen.has(id)) };
}

function shift(one: CrossedElement, by: number): CrossedElement {
  return { ...one, fromMm: Math.max(0, one.fromMm + by), toMm: one.toMm === null ? null : one.toMm + by, layers: one.layers.map((layer) => ({ ...layer, fromMm: Math.max(0, layer.fromMm + by), toMm: layer.toMm + by })) };
}
