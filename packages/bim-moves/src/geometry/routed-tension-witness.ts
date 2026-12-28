// SPDX-License-Identifier: Apache-2.0
import type { SiInput } from "@permitzip/bim-units";
type Metres = SiInput<"length", "m">;
type Newtons = SiInput<"force", "N">;
type Stiffness = SiInput<"linear_stiffness", "N/m">;
type Pair<T> = readonly [T, T];
/** Standalone binding reader (no runtime imports). Reconstruct the exact G5 question from the
 * authored route. The independent native graph reader replays that question;
 * mere agreement with this binding alone is not a motion or tension proof. */
type Band = readonly [number, number];
type Triple = readonly [Metres, Metres, Metres];
type Axis = 0 | 1 | 2;
type Expr = number | { d: number } | { lash: number }
  | { op: "+" | "-" | "*"; a: Expr; b: Expr }
  | { op: "square" | "sqrt" | "rad"; a: Expr }
  | { op: "point"; frame: number; point: Triple; axis: Axis }
  | { op: "sheaves"; span: Expr; radius: number; secondRadius: number; tension: Band };
export interface TensionAnchor {
  readonly frame: number;
  readonly point: Triple;
}
export type TensionRoute =
  /** Ordered, zero-radius frictionless eyes. Not finite sheave tangencies. */
  | { readonly kind: "eyes"; readonly anchors: readonly TensionAnchor[] }
  /** The existing G4 exact two-disc formula. No idler/tracking/traction claim. */
  | { readonly kind: "open-belt"; readonly a: TensionAnchor; readonly b: TensionAnchor;
      readonly radiiM: Pair<Metres>; readonly engagedGeometryBandN: Pair<Newtons> }
  /** Outer tangents around a strictly convex CCW polygon of equal-radius discs. */
  | { readonly kind: "convex-rollers"; readonly centers: readonly TensionAnchor[]; readonly radiusM: Metres };
export interface RoutedTensionMember {
  readonly id: string;
  readonly route: TensionRoute;
  readonly freeM: Pair<Metres>;
  readonly stiffnessNPerM: Pair<Stiffness>;
  /** Positive draws material out of the free path. One affine driver, or constant. */
  readonly takeUp: { baseM: Metres; driver?: number; mPerUnit?: number };
  readonly takeUpLimitsM: Pair<Metres>;
  readonly capN: Newtons;
  readonly mode: "taut" | "declared-slack";
  readonly slackLimitM?: Metres;
}
interface GraphBase {
  readonly drivers: readonly { id: string; range: Band }[];
  readonly joints: readonly { kind: string; parent: number; axis: Axis; at: Triple }[];
  readonly lash?: readonly Band[];
  readonly guards?: readonly unknown[];
  readonly hooks?: { readonly inflate: readonly unknown[]; readonly require: readonly unknown[] };
}
export interface RoutedTensionFixture<G extends GraphBase = GraphBase> {
  readonly graph: G;
  readonly members: readonly RoutedTensionMember[];
}
interface Reading {
  id: string;
  value: Expr;
  relation: ">=" | "<=" | ">";
  limit: number;
}
interface Measurements { id: string; length: Expr; takeUp: Expr; extension: Expr; signedN: Expr }
function requireValue(b: unknown, message: string): asserts b {
  if (!b) throw Error(message);
}
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing declared route value");
  return value;
}
function isArray(value: unknown): value is readonly unknown[] { return Array.isArray(value); }

/** Snapshot finite, dense JSON data into this module's realm. Never invoke
 * accessors or inherited serialization hooks while constructing a graph. */
export function snapshotRoutedTensionData<T>(input: T, receipt = false): T {
  // Native graph receipts can be substantially larger than the authored fixture.
  const budget = receipt ? 4_000_000 : 100_000, maxDepth = receipt ? 256 : 96;
  let visited = 0;
  const ancestors = new Set<object>();
  const invalid = () => { throw new TypeError("Routed tension requires finite, dense JSON fixture data"); };
  function visit(value: unknown, depth: number): unknown {
    if (++visited > budget || depth > maxDepth) return invalid();
    if (value === null || typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : invalid();
    if (typeof value !== "object" || ancestors.has(value)) return invalid();
    ancestors.add(value);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(value);
    const dense = !isArray(value) || keys.length <= budget - visited + 1 && keys.length === value.length + 1 &&
      keys.every((key, i) => key === (i === keys.length - 1 ? "length" : String(i)));
    const proto: unknown = Object.getPrototypeOf(value);
    // Accept plain data from another JS realm, without consulting Symbol.toStringTag.
    const plainRecord = proto === null || (typeof proto === "object" && Object.getPrototypeOf(proto) === null);
    if (!dense || !(isArray(value) || plainRecord)) return invalid();
    const entries: [string, unknown][] = [];
    for (const key of keys) {
      if (typeof key !== "string") return invalid();
      if (isArray(value) && key === "length") continue;
      const d = descriptors[key];
      if (d === undefined || !d.enumerable || !Object.hasOwn(d, "value")) return invalid();
      entries.push([key, visit(d.value, depth + 1)]);
    }
    ancestors.delete(value);
    return isArray(value) ? entries.map(([, v]) => v) : Object.fromEntries(entries);
  }
  return visit(input, 0) as T;
}

export function isRoutedTensionData(input: unknown): boolean {
  try { snapshotRoutedTensionData(input); return true; } catch { return false; }
}

function fields(value: unknown, required: readonly string[], optional: readonly string[] = []): boolean {
  if (value === null || typeof value !== "object" || isArray(value)) return false;
  const keys = Object.keys(value);
  return required.every(k => Object.hasOwn(value, k)) && keys.every(k => required.includes(k) || optional.includes(k));
}

const finite = (x: number) => Number.isFinite(x) && Math.abs(x) <= 1e6;
const band = (b: Band) => isArray(b) && b.length === 2 && finite(b[0]) && finite(b[1]) && b[0] <= b[1];
const add = (a: Expr, b: Expr): Expr => ({ op: "+", a, b });
const sub = (a: Expr, b: Expr): Expr => ({ op: "-", a, b });
const mul = (a: Expr, b: Expr): Expr => ({ op: "*", a, b });
const point = ({ frame, point }: TensionAnchor, axis: Axis): Expr => ({ op: "point", frame, point, axis });
const axes = [0, 1, 2] as const;
function distance(a: TensionAnchor, b: TensionAnchor): Expr {
  return { op: "sqrt", a: axes.map(axis => ({ op: "square", a: sub(point(a, axis), point(b, axis)) } as Expr)).reduce(add) };
}
function anchor(a: TensionAnchor, n: number) {
  requireValue(fields(a, ["frame", "point"]) && a && Number.isInteger(a.frame) && a.frame < n && a.frame >= -1 &&
    isArray(a.point) && a.point.length === 3 && a.point.every(finite), "invalid route anchor");
}
function flatRollerChain(a: TensionAnchor, j: GraphBase["joints"]) {
  // Geometrically lock each spinning axis to world +Z, with zero elevation
  // difference. No oblique or rotating roller receives the planar G4 law.
  let i = a.frame;
  while (i >= 0) {
    const at = j[i];
    if (!at || !(at.kind === "fixed" || at.kind === "P" && at.axis !== 2) ||
      at.at[2] !== 0 || !Number.isInteger(at.parent) || at.parent < -1 || at.parent >= i) return false;
    i = at.parent;
  }
  return true;
}

export function routeTensionQuestion<G extends GraphBase>(f: RoutedTensionFixture<G>) {
  requireValue(isRoutedTensionData(f) && fields(f, ["graph", "members"]) && f && f.graph && isArray(f.graph.joints) && isArray(f.graph.drivers) &&
    isArray(f.members) && f.members.length >= 1 && f.members.length <= 8, "invalid route fixture");
  requireValue(f.graph.hooks === undefined || fields(f.graph.hooks, ["inflate", "require"]), "unknown or incomplete graph hooks");
  const g = f.graph, lash = [...g.lash ?? []], names = new Set<string>(), require: Reading[] = [];
  const guards: Reading[] = [];
  const bands = (b: Band): Expr => ({ lash: lash.push(b) - 1 });
  const measurements: Measurements[] = [];
  for (const m of f.members as readonly RoutedTensionMember[]) {
    requireValue(fields(m, ["id", "route", "freeM", "stiffnessNPerM", "takeUp", "takeUpLimitsM", "capN", "mode"], ["slackLimitM"]) && fields(m.takeUp, ["baseM"], ["driver", "mPerUnit"]), "unknown route member or take-up field");
    requireValue(typeof m.id === "string" && /^[a-zA-Z][a-zA-Z0-9 -]{0,31}$/.test(m.id) &&
      !names.has(m.id), "invalid or duplicate member");
    names.add(m.id);
    requireValue(band(m.freeM) && m.freeM[0] > 0 && band(m.stiffnessNPerM) && m.stiffnessNPerM[0] > 0 &&
      band(m.takeUpLimitsM) && finite(m.capN) && m.capN > 0 && finite(m.takeUp.baseM), "invalid declared material band");
    const { driver, mPerUnit } = m.takeUp;
    requireValue((driver === undefined && mPerUnit === undefined) ||
      (driver !== undefined && Number.isInteger(driver) && driver >= 0 && driver < g.drivers.length &&
        mPerUnit !== undefined && finite(mPerUnit)), "invalid take-up drive");
    requireValue(m.mode === "taut" && m.slackLimitM === undefined ||
      m.mode === "declared-slack" && m.slackLimitM !== undefined && finite(m.slackLimitM) && m.slackLimitM >= 0,
    "invalid slack declaration");
    const takeUp = driver === undefined ? m.takeUp.baseM : add(m.takeUp.baseM, mul(present(mPerUnit), { d: driver }));
    const route = m.route;
    let length: Expr;
    if (route.kind === "eyes") {
      requireValue(fields(route, ["kind", "anchors"]) && isArray(route.anchors) && route.anchors.length >= 2 && route.anchors.length <= 12, "invalid eye route");
      route.anchors.forEach(a => anchor(a, g.joints.length));
      length = route.anchors.slice(1).map((b, i) => distance(present(route.anchors[i]), b)).reduce(add);
    } else if (route.kind === "convex-rollers") {
      const { centers, radiusM } = route;
      requireValue(fields(route, ["kind", "centers", "radiusM"]) && m.mode === "taut" && finite(radiusM) && radiusM > 0 && isArray(centers) &&
        centers.length >= 3 && centers.length <= 6, "invalid convex roller list");
      const ring = centers as readonly TensionAnchor[];
      ring.forEach(a => {
        anchor(a, g.joints.length);
        requireValue(flatRollerChain(a, g.joints) && a.point[2] === present(ring[0]).point[2],
          "convex rollers require coplanar parallel sheaves");
      });
      const guard = (id: string, value: Expr, limit: number) =>
        guards.push({ id: m.id + ": " + id, value, relation: ">", limit });
      const edges = ring.map((a, i) => {
        const next = (i + 1) % ring.length, b = present(ring[next]);
        const dx = sub(point(b, 0), point(a, 0)), dy = sub(point(b, 1), point(a, 1));
        // Every other center must lie strictly left of every directed edge.
        // This is stronger than checking local turns, which also admits stars.
        ring.forEach((c, k) => {
          if (k === i || k === next) return;
          const cx = sub(point(c, 0), point(a, 0)), cy = sub(point(c, 1), point(a, 1));
          guard("convex edge " + i + " over " + k, sub(mul(dx, cy), mul(dy, cx)), 0);
        });
        ring.forEach((c, k) => {
          if (k > i) guard("separation " + i + " to " + k, distance(a, c), 2 * radiusM);
        });
        return distance(a, b);
      });
      // Parallel external tangents sum to the center polygon's perimeter.
      // Its strictly convex CCW turns sum to 360°; the equal-radius arcs add
      // exactly one circumference, even when the individual wraps change.
      length = add(edges.reduce(add), mul(radiusM, { op: "rad", a: 360 }));
    } else {
      requireValue(fields(route, ["kind", "a", "b", "radiiM", "engagedGeometryBandN"]) && route.kind === "open-belt" && isArray(route.radiiM) && route.radiiM.length === 2 &&
        route.radiiM.every(r => finite(r) && r > 0) && band(route.engagedGeometryBandN) &&
        route.engagedGeometryBandN[0] > 0 && m.mode === "taut", "invalid G4 open-belt declaration");
      anchor(route.a, g.joints.length); anchor(route.b, g.joints.length);
      requireValue(flatRollerChain(route.a, g.joints) && flatRollerChain(route.b, g.joints) &&
        route.a.point[2] === route.b.point[2], "G4 requires coplanar parallel sheaves");
      length = { op: "sheaves", span: distance(route.a, route.b), radius: route.radiiM[0],
        secondRadius: route.radiiM[1], tension: route.engagedGeometryBandN };
    }
    const free = sub(bands(m.freeM), takeUp), extension = sub(length, free);
    const signedN = mul(extension, bands(m.stiffnessNPerM));
    const row = (metric: string, value: Expr, relation: Reading["relation"], limit: number) =>
      require.push({ id: m.id + ": " + metric, value, relation, limit });
    row("remaining free material m", free, ">", 0);
    row("take-up minimum m", takeUp, ">=", m.takeUpLimitsM[0]);
    row("take-up maximum m", takeUp, "<=", m.takeUpLimitsM[1]);
    if (m.mode === "taut") row("tension minimum N", signedN, ">", 0);
    else row("slack limit m", extension, ">=", -present(m.slackLimitM));
    // max(0,signedN) <= positive cap iff signedN <= positive cap.
    row(m.mode === "taut" ? "tension cap N" : "signed law cap N", signedN, "<=", m.capN);
    measurements.push({ id: m.id, length, takeUp, extension, signedN });
  }
  const hooks = { inflate: [...g.hooks?.inflate ?? []], require: [...g.hooks?.require ?? [], ...require] };
  return { request: { graph: { ...g, lash, hooks, guards: [...g.guards ?? [], ...guards] }, motion: { kind: "box" } as const }, measurements };
}
const canonical = (v: unknown): unknown => isArray(v) ? v.map(canonical) :
  v && typeof v === "object" ? Object.fromEntries(Object.entries(v)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, t]) => [k, canonical(t)])) : v;

export function readRoutedTensionBinding(f: RoutedTensionFixture, graphRequest: unknown): boolean {
  try {
    return JSON.stringify(canonical(routeTensionQuestion(f).request)) === JSON.stringify(canonical(graphRequest));
  } catch {
    return false;
  }
}

export function sameRoutedTensionFixture(a: unknown, b: unknown): boolean {
  try { return isRoutedTensionData(a) && isRoutedTensionData(b) && JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)); }
  catch { return false; }
}
