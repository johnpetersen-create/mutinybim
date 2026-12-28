// SPDX-License-Identifier: Apache-2.0
import {
  canonicalJson, convexHull2D, elementsOfKind, evaluateRoutingZones, executeCommand, fineLengthText, fittingBody, isGravity, isPumpedSegment, levelOf, linksOf, orthogonalPaths, reachesPlanBox, sha256HexOf, unitSystemOf,
  type BimElement, type Command, type ModelState, type Vec2,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, bodiesNear, elementShape, isNotChecked, isTangentJoint, measurePair, pointsInBand, type Aabb, type Convex, type NearbyBody } from "@permitzip/bim-lint";
import { boxSolid, CONTACT_LABELS, cutBoxesOf, isContactHost, isWoodFramingSet, isWoodTruss, savedFramingMember, serviceBodyOf, serviceContactsOf, trussPiecesOf, type FramingService, type HoleRule } from "@permitzip/bim-pack-structural";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { evaluateClashes } from "./kit-checks";
import { contactInfo, holeRuleRows, type HoleRuleSpec, type ServiceContactInfo } from "./kit-framing-cuts";
import { slopeInPerFt, type Slope } from "./kit-routes";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, withWorkingEdits } from "./working";

/**
 * structural.suggestServiceRoutes / useServiceRoute: ways to take one run past
 * the wood framing it clashes with, for a person to choose from.
 *
 * Both ends of the run stay where they are, on what they join. Between them it
 * tries the member's middle, the open webs of a truss, the bays beside, and
 * under the framing. The kernel's bounded path search (orthogonalPaths) goes
 * round what stands in the way at each height; the kernel's own route_run
 * builds each candidate on a copy of the model; and the copy is read by
 * structural.serviceContacts, the model's clash rules and its routing zones.
 * The copies are thrown away. No member and no other trade's element moves.
 */
type Run = Extract<BimElement, { kind: "run_segment" }>;
type RouteRun = Extract<Command, { type: "route_run" }>;
type End = NonNullable<RouteRun["from"]>;

export interface ServiceRoutesSpec {
  /** The straight run to take another way. */
  readonly run: string;
  /** Clear space from the run's outside to a member it doesn't cut, a truss's members, and anything else. No default: it is the project's to set. */
  readonly clearance: Measure;
  /** How far to either side, and up or down, to look. Default 4 ft. */
  readonly reach?: Measure;
  /** A drain: the least fall allowed. The system's own slope rule applies as well, and alone when this is left out. */
  readonly minSlope?: Slope;
  /** Bends to allow, 0 to 8. Default 6: down, across and back up takes four. A limit on the search, not a code limit. */
  readonly maxBends?: number;
  /** Clear routes to give back, 1 to 12. Default 5, and at most two of each kind of way. */
  readonly maxRoutes?: number;
  /** Maker's hole rows to use in place of the ones the framing states. */
  readonly holeRules?: readonly HoleRuleSpec[];
}
export type ServiceRouteThrough = "holes" | "open_web" | "bay" | "below" | "clear";
export interface ServiceRouteCandidate {
  /** 1 is the shortest clear route, then the fewest bends, then the fewest holes. Null when it isn't clear. */
  readonly rank: number | null;
  readonly through: ServiceRouteThrough;
  /** Both ends and each corner; heights above the run's level. */
  readonly points: readonly { readonly x: Measure; readonly y: Measure; readonly height: Measure }[];
  readonly length: Measure;
  readonly bends: number;
  /** Members it passes through a permitted hole in. */
  readonly holes: number;
  /** A drain's fall, inches per foot. */
  readonly slopeInPerFt?: number;
  /** Why it isn't clear, one sentence each. */
  readonly reasons: readonly string[];
  readonly contacts: readonly ServiceContactInfo[];
  /** A wall, floor or ceiling it goes through, as the run does now. */
  readonly notes: readonly string[];
}
export interface ServiceRouteSuggestions {
  readonly run: string;
  /** not_needed: the run is clear where it is. found: at least one clear route. none_found: this search found none, which doesn't show that none exists. unsupported: this run can't be searched. */
  readonly status: "not_needed" | "found" | "none_found" | "unsupported";
  readonly message: string;
  readonly suggestions: readonly ServiceRouteCandidate[];
  /** The nearest misses, with what stops each. */
  readonly rejected: readonly ServiceRouteCandidate[];
  readonly notChecked: readonly string[];
  /** What the run was when this was worked out. A route is refused once it has changed. */
  readonly basis: string;
  readonly clearance: Measure;
}

const OPTIONS = knownOptionKeys<ServiceRoutesSpec>({ run: true, clearance: true, reach: true, minSlope: true, maxBends: true, maxRoutes: true, holeRules: true });
const NOT_CHECKED = [
  "The strength of a member with a hole in it, hangers, pressure loss and the bends a code limits aren't checked.",
  "Routes with a vertical run of their own, off square to the run, or past the reach given weren't tried.",
];
/** Built and measured at most: each is a copy of the model. */
const MOST = 60;
const len = (v: number) => measure("length", Math.round(v * 10) / 10, "mm");
const lengthMm = (m: Measure, what: string): number => {
  const v = m?.kind === "length" ? measureIn(m, "mm") : NaN;
  if (!Number.isFinite(v) || v < 0) throw new ScriptRunError(`${what} is a length of zero or more, like units.in(1).`);
  return v;
};
const whole = (v: number | undefined, fallback: number, lo: number, hi: number, what: string): number => {
  if (v === undefined) return fallback;
  if (!Number.isInteger(v) || v < lo || v > hi) throw new ScriptRunError(`${what} is a whole number from ${lo} to ${hi}.`);
  return v;
};

interface P { readonly x: number; readonly y: number; readonly z: number }
const digest = (v: unknown) => sha256HexOf(canonicalJson(v)).slice(0, 20);
const basisOf = (elements: ModelState["elements"], run: Run) => digest([run.start, run.end, run.size, run.insulation ?? null, run.links, levelOf(elements, run)?.elevationMm ?? 0]);
const endOf = (elements: ModelState["elements"], run: Run, port: "start" | "end"): End | null => {
  const link = linksOf(run).find(([p]) => p === port)?.[1];
  if (!link) return null;
  return elements[link.elementId]?.kind === "part" ? { kind: "part", partId: link.elementId, connectorId: link.port } : { kind: "run_end", elementId: link.elementId, port: link.port };
};

/** The two commands a route is made with: the old piece out, the new one in, joined where the old one was. Points in world mm, heights above the level. */
function commandsFor(model: ModelState, run: Run, points: readonly P[], idPrefix: string, slope: number | null): readonly Command[] {
  const from = endOf(model.elements, run, "start"), to = endOf(model.elements, run, "end");
  const system = model.elements[run.systemId];
  if (system?.kind !== "mep_system") throw new ScriptRunError(`${run.id}'s system isn't in what this script reads.`);
  const between = points.slice(from ? 1 : 0, to ? points.length - 1 : undefined);
  const falls = slope !== null && slope !== 0;
  return [
    { type: "delete_elements", ids: [run.id], policy: "disconnect" },
    {
      type: "route_run", idPrefix, levelId: run.levelId, domain: run.domain, size: run.size, system: { id: system.id, kind: system.systemKind, name: system.name }, insulation: run.insulation ?? null,
      elevationMm: points[0]?.z ?? 0, points: between.map((p) => ({ x: p.x, y: p.y, ...(slope === null ? { elevationMm: p.z } : {}) })), ...(from ? { from } : {}), ...(to ? { to } : {}),
      ...(isPumpedSegment(run) ? { pumped: true } : {}),
      ...(slope !== null ? { slopeInPerFt: Math.abs(slope), ...(falls ? { flow: slope > 0 ? "with_points" as const : "against_points" as const } : {}) } : {}),
    } as Command,
  ];
}
type Built = { readonly model: ModelState; readonly ids: readonly string[] } | { readonly refused: string };
function build(model: ModelState, commands: readonly Command[]): Built {
  let cur = model;
  for (const c of commands) {
    const r = executeCommand(cur, c);
    if (!r.ok) return { refused: r.error.message };
    cur = r.model;
  }
  return { model: cur, ids: Object.keys(cur.elements).filter((id) => !model.elements[id] && (cur.elements[id]?.kind === "run_segment" || cur.elements[id]?.kind === "run_fitting")) };
}

/** The most room a bend takes off a leg, read off the ones the kernel places on a long trial route. */
function bendRoom(model: ModelState, run: Run, drain: boolean): number | { readonly refused: string } {
  const far = 30_000, z = run.start.z;
  const cmd = commandsFor(model, { ...run, links: {} }, [{ x: 0, y: 0, z }, { x: far, y: 0, z }, { x: far, y: far, z }, ...(drain ? [] : [{ x: far, y: far, z: z + 3000 }])], "bend-trial", null)[1];
  const built = cmd ? build(model, [cmd]) : { refused: "it can't be read" };
  if ("refused" in built) return built;
  const rooms = built.ids.flatMap((id) => { const e = built.model.elements[id]; return e?.kind === "run_fitting" ? Object.values(fittingBody(built.model.elements, e).takeoffs) : []; });
  return rooms.length ? Math.max(...rooms) : { refused: "the kernel placed no bend for it" };
}

/** What stands within reach of a run, read once: the framing, and every other body. */
interface Around {
  readonly hosts: readonly string[];
  /** Services whose holes count toward the spacing between holes. */
  readonly bodies: readonly NearbyBody[];
  readonly unread: readonly { readonly id: string; readonly name: string; readonly why: string }[];
  /** What the run goes through now that isn't a service: any other way between the same ends may have to as well. */
  readonly through: ReadonlySet<string>;
  readonly unreadLinks: readonly string[];
}
const isService = (e: BimElement | undefined): e is FramingService => e?.kind === "run_segment" || e?.kind === "run_fitting" || e?.kind === "part";
const PASSED_THROUGH: ReadonlySet<string> = new Set(["wall", "slab", "ceiling", "roof"]);

function aroundOf(ctx: ScriptContext, model: ModelState, run: Run, near: Aabb): Around {
  const { elements } = model;
  const boxOf = (e: BimElement) => elementShape(elements, e, () => null)?.box;
  const within = (e: BimElement) => { const b = boxOf(e); return b !== undefined && aabbOverlap(b, near); };
  const hosts = [...elementsOfKind(elements, "component"), ...elementsOfKind(elements, "part")].filter((e) => isContactHost(elements, e) && within(e));
  // The framing is read member by member, so its set, its wall's outline and its saved parts aren't also bodies in the way.
  const skip = new Set<string>([run.id, ...hosts.map((h) => h.id)]);
  const fresh = new Set<string>();
  for (const h of hosts) if (isWoodFramingSet(h)) { const read = cutBoxesOf(elements, h); if (read.wallId) skip.add(read.wallId); if (!read.stale) fresh.add(h.id); }
  // Parts saved before the set last changed stand where they stand, so they stay bodies.
  for (const p of elementsOfKind(elements, "part")) if (fresh.has(savedFramingMember(elements, p)?.set.id ?? "")) skip.add(p.id);
  const found = bodiesNear(model, near, skip);
  const own = elementShape(elements, run, () => null)?.pieces() ?? [];
  const loaded = new Set(ctx.model.linkedElements().map((e) => e.linkedModelId));
  return {
    hosts: hosts.map((h) => h.id), bodies: found.bodies,
    // A tee or tap on a pipe is drawn with its pipe, which is measured.
    unread: found.unread.filter((u) => { const e = elements[u.id]; return !(e?.kind === "run_fitting" && e.host); }),
    through: new Set(found.bodies.filter((b) => PASSED_THROUGH.has(elements[b.id]?.kind ?? "") && measurePair(own, b.pieces, 1).kind === "overlap").map((b) => b.id)),
    unreadLinks: ctx.model.linkedModels().filter((l) => !loaded.has(l.id)).map((l) => l.name),
  };
}

/** What the built pieces meet: the framing in one word each, the clearance to every other body, then the model's own clash rules and routing zones. */
function readBuilt(built: { readonly model: ModelState; readonly ids: readonly string[] }, around: Around, clearMm: number, rules: readonly HoleRule[] | undefined) {
  const { model, ids } = built;
  const units = unitSystemOf(model);
  const pieces = ids.flatMap((id) => { const e = model.elements[id]; return isService(e) ? [e] : []; });
  const read = serviceContactsOf(model.elements, around.hosts, units, { services: pieces, clearanceMm: clearMm, ...(rules ? { holeRules: rules } : {}) });
  const contacts = read.contacts;
  const reasons = contacts.filter((c) => c.class !== "permitted" && c.class !== "intended").map((c) => `${CONTACT_LABELS[c.class]}, ${c.role.replace(/_/g, " ")}: ${c.why}`);
  const notes = new Set<string>();
  // Round a joint, a piece and the next two along its own line touch or nearly do.
  const next = (from: readonly string[]) => from.flatMap((id) => { const e = model.elements[id]; return e ? linksOf(e).map(([, ref]) => ref.elementId as string) : []; });
  const shapes = pieces.map((p) => ({ piece: p, joined: new Set<string>([...next([p.id]), ...next(next([p.id]))]), pieces: elementShape(model.elements, p, () => null)?.pieces() ?? [] }));
  if (shapes.some((s) => s.pieces.length === 0 && !isTangentJoint(model.elements, s.piece))) reasons.push("not known: part of the route has no shape that can be measured");
  for (const body of around.bodies) {
    let gap = Infinity;
    for (const s of shapes) {
      if (s.joined.has(body.id)) continue;
      const m = measurePair(s.pieces, body.pieces, clearMm + 1, "intersection", 0);
      gap = Math.min(gap, m.kind === "overlap" ? 0 : m.gapMm);
    }
    if (gap > 0 && gap >= clearMm - 1e-6) continue;
    if (around.through.has(body.id)) notes.add(`It meets ${body.name}, as the run does now.`);
    else reasons.push(body.outer ? `not known: only a shape round ${body.name} is known, and the route is near it` : gap <= 0 ? `it runs into ${body.name}` : `${fineLengthText(gap, units)} from ${body.name}: ${fineLengthText(clearMm, units)} is the clearance stated`);
  }
  const points = shapes.flatMap((s) => s.pieces.flatMap((p) => p.points));
  const { min, max } = aabbOfPoints(points);
  const plan = { minX: min.x - clearMm, minY: min.y - clearMm, maxX: max.x + clearMm, maxY: max.y + clearMm };
  for (const u of around.unread) if (points.length === 0 || reachesPlanBox(model, model.elements[u.id] as BimElement, plan) !== false) reasons.push(`not known: ${u.name} is near and can't be measured (${u.why})`);
  // The project's own rules see what a gap can't, such as the working space in front of a panel. They are read last: they cost the most.
  if (reasons.length === 0) {
    const segments = pieces.filter((p) => p.kind === "run_segment").map((p) => p.id);
    for (const v of evaluateRoutingZones(model, { segmentIds: segments }).violations) reasons.push(v.message);
    for (const f of evaluateClashes(model, { ids: [...ids], types: ["hard", "clearance", "dedicated_space"], includeLinked: true })) {
      if (f.elementIds.some((id) => around.through.has(id) || around.hosts.includes(id))) continue;
      reasons.push(isNotChecked(f) ? `not known: ${f.message}` : f.message);
    }
  }
  return { contacts, reasons: [...new Set(reasons)], notes: [...notes] };
}

/** A route's plan length and the times it turns. */
function shapeOf(points: readonly P[]) {
  let length = 0, bends = 0;
  points.forEach((p, i) => {
    const q = points[i - 1], o = points[i - 2];
    if (!q) return;
    const d = [p.x - q.x, p.y - q.y, p.z - q.z] as const, l = Math.hypot(...d);
    length += l;
    if (o) { const e = [q.x - o.x, q.y - o.y, q.z - o.z] as const; if (d[0] * e[0] + d[1] * e[1] + d[2] * e[2] < 0.999 * l * Math.hypot(...e)) bends += 1; }
  });
  return { length, bends };
}
/** Without repeats and points on a straight leg. */
const tidy = (points: readonly P[]): P[] => points.filter((p, i) => { const q = points[i - 1]; return !q || Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) > 0.5; })
  .filter((p, i, all) => { const a = all[i - 1], b = all[i + 1]; return !a || !b || shapeOf([a, p, b]).bends > 0; });

export const serviceRoutes = {
  suggestServiceRoutes(ctx: ScriptContext, spec: ServiceRoutesSpec): ServiceRouteSuggestions {
    const helper = "structural.suggestServiceRoutes";
    if (!spec || typeof spec !== "object") throw new ScriptRunError(`${helper} needs { run, clearance }.`);
    assertKnownOptions(spec, OPTIONS, helper);
    if (!spec.clearance) throw new ScriptRunError(`${helper}: state the clearance to keep, like units.in(1). There is no default.`);
    const clearMm = lengthMm(spec.clearance, "clearance"), reach = spec.reach ? lengthMm(spec.reach, "reach") : 4 * 304.8;
    const maxBends = whole(spec.maxBends, 6, 0, 8, "maxBends"), maxRoutes = whole(spec.maxRoutes, 5, 1, 12, "maxRoutes");
    const rules = spec.holeRules ? holeRuleRows(helper, spec.holeRules) : undefined;
    return onCompleteWorking(ctx, helper, (model) => {
      const units = unitSystemOf(model);
      const say = (v: number) => fineLengthText(v, units);
      const run = model.elements[spec.run];
      const stop = (status: ServiceRouteSuggestions["status"], message: string, more: Partial<ServiceRouteSuggestions> = {}): ServiceRouteSuggestions =>
        ({ run: spec.run, status, message, suggestions: [], rejected: [], notChecked: NOT_CHECKED, basis: run?.kind === "run_segment" ? basisOf(model.elements, run) : "", clearance: spec.clearance, ...more });
      if (run?.kind !== "run_segment") throw new ScriptRunError(`${helper}: ${spec.run} is not a pipe, duct or conduit run in this model.`);
      const body = serviceBodyOf(model.elements, run);
      if (run.flex || !body?.line) return stop("unsupported", "A flexible run has no straight line to route from: straighten it, or move it in the field.");
      if (run.branches.length) return stop("unsupported", `${run.branches.length} branch${run.branches.length === 1 ? " leaves" : "es leave"} this run, and another way would cut ${run.branches.length === 1 ? "it" : "them"} off. Move the branch first.`);
      const base = levelOf(model.elements, run)?.elevationMm ?? 0;
      const L = Math.hypot(run.end.x - run.start.x, run.end.y - run.start.y);
      if (L < 300) return stop("unsupported", "It is a riser, or too short to turn: this looks for ways past framing along a run in plan.");
      const system = model.elements[run.systemId];
      const drain = system?.kind === "mep_system" && isGravity(system.systemKind) && !isPumpedSegment(run);
      const [w, h] = [body.line.w, body.line.h];
      const u: Vec2 = { x: (run.end.x - run.start.x) / L, y: (run.end.y - run.start.y) / L };
      const local = (p: Vec2): Vec2 => ({ x: (p.x - run.start.x) * u.x + (p.y - run.start.y) * u.y, y: (p.y - run.start.y) * u.x - (p.x - run.start.x) * u.y });
      const world = (p: Vec2): Vec2 => ({ x: Math.round((run.start.x + p.x * u.x - p.y * u.y) * 10) / 10, y: Math.round((run.start.y + p.x * u.y + p.y * u.x) * 10) / 10 });
      const [z0, z1] = [run.start.z, run.end.z];
      const least = spec.minSlope ? slopeInPerFt(spec.minSlope) : 0;

      // What stands within reach: members one by one, everything else as its own solids.
      const corners = [{ x: -reach, y: -reach }, { x: L + reach, y: -reach }, { x: L + reach, y: reach }, { x: -reach, y: reach }].map(world);
      const near: Aabb = aabbOfPoints([-reach, reach].flatMap((d) => corners.map((p) => ({ ...p, z: base + (d < 0 ? Math.min(z0, z1) : Math.max(z0, z1)) + d }))));
      const around = aroundOf(ctx, model, run, near);
      const now = readBuilt({ model, ids: [run.id] }, around, clearMm, rules).reasons;
      if (now.length === 0) return stop("not_needed", "This run is clear where it is.");
      const members: { readonly solid: Convex; readonly box: ReturnType<typeof cutBoxesOf>["boxes"][number] }[] = [];
      const trusses: Convex[] = [];
      for (const id of around.hosts) {
        const el = model.elements[id];
        if (!el) continue;
        if (isWoodTruss(model.elements, el)) { const read = trussPiecesOf(model.elements, el); if (!("problem" in read)) trusses.push(...read.pieces.flatMap((p) => p.solids)); }
        else for (const box of cutBoxesOf(model.elements, el, units).boxes) { const solid = boxSolid(box); if (aabbOverlap(aabbOfPoints(solid.points), near)) members.push({ solid, box }); }
      }
      const joined = new Set<string>(linksOf(run).map(([, r]) => r.elementId));
      const other = around.bodies.filter((b) => !joined.has(b.id) && !around.through.has(b.id)).flatMap((b) => b.pieces);
      const spans = [...members.map((m) => m.solid), ...trusses].map((s) => aabbOfPoints(s.points));
      if (spans.length === 0) return stop("unsupported", `No wood framing or truss stands within ${say(reach)} of this run.`);
      const underside = Math.min(...spans.map((b) => b.min.z)) - base, topside = Math.max(...spans.map((b) => b.max.z)) - base;

      // Heights to try: its own, each member's middle, up the open web of a truss, and just under the framing.
      const middles = members.filter((m) => Math.abs(m.box.d.z) > 0.5).map((m) => { const b = aabbOfPoints(m.solid.points); return (b.min.z + b.max.z) / 2 - base; });
      const webs = trusses.length ? [0.25, 0.375, 0.5, 0.625, 0.75].map((s) => { const b = aabbOfPoints(trusses.flatMap((t) => t.points)); return b.min.z + (b.max.z - b.min.z) * s - base; }) : [];
      const tenth = (v: number) => Math.round(v * 10) / 10;
      const bend = bendRoom(model, run, drain);
      if (typeof bend !== "number") return stop("unsupported", `Its bends can't be worked out: ${bend.refused}`);
      const drop = 2 * bend + 2, leg = Math.max(model.settings.minStraightMm, drop);
      const under = underside - clearMm - h / 2 - 1;
      const heights = drain ? [tenth((z0 + z1) / 2)] : [...new Set([z0, ...middles, ...webs, under, Math.min(under, z0 - drop)].map(tenth))].filter((z) => Math.abs(z - z0) <= reach).sort((a, b) => Math.abs(a - z0) - Math.abs(b - z0));
      // Lines to try beside its own: the middle of each stud's depth, for a run along a wall.
      const lines = [...new Set([0, ...members.filter((m) => Math.abs(m.box.d.z) <= 0.5 && Math.abs(m.box.l.z) > 0.5).map((m) => { const b = aabbOfPoints(m.solid.points); return tenth(local({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 }).y); })])].filter((y) => Math.abs(y) <= reach).sort((a, b) => Math.abs(a) - Math.abs(b)).slice(0, 4);
      // Where to turn: at the ends, a straight away from them, and in the middle of the first bays, clear of the members.
      const across = members.map((m) => { const xs = m.solid.points.map((p) => local(p)); return { x0: Math.min(...xs.map((p) => p.x)), x1: Math.max(...xs.map((p) => p.x)), y0: Math.min(...xs.map((p) => p.y)), y1: Math.max(...xs.map((p) => p.y)) }; })
        .filter((b) => b.y0 <= w / 2 && b.y1 >= -w / 2 && b.x1 > 0 && b.x0 < L).sort((a, b) => a.x0 - b.x0);
      const bays: number[] = [];
      let seen = 0;
      for (const b of across) { if (b.x0 - seen > w + 2 * clearMm) bays.push((seen + b.x0) / 2); seen = Math.max(seen, b.x1); }
      if (L - seen > w + 2 * clearMm) bays.push((seen + L) / 2);
      const turns = (from: readonly number[]) => [0, leg, ...from.slice(0, 3)].map(tenth).filter((k) => k < L / 2.5);
      const starts = turns(bays), ends = turns(bays.map((b) => L - b).reverse());
      const jogs = [...new Map(starts.flatMap((a, i) => { const b = ends[Math.min(i, ends.length - 1)]; return b === undefined ? [] : [[`${a},${b}`, { a, b }] as const]; })).values()];

      const outlines = (solids: readonly Convex[], z: number) => solids.flatMap((s) => {
        const ring = convexHull2D(pointsInBand(s, (q) => q.z - base - z, h / 2 + clearMm, 0).map((q) => local(q)));
        return ring.length >= 3 ? [{ outline: ring }] : [];
      });
      const routes = new Map<string, P[]>();
      const add = (plan: readonly (Vec2 & { readonly z: number })[]) => {
        const points = tidy(plan.map((p) => ({ ...world(p), z: tenth(p.z) })));
        const { bends } = shapeOf(points);
        const key = points.map((p) => `${p.x},${p.y},${p.z}`).join(";");
        // Its own line is the clash being solved.
        if (points.length > 2 && bends <= maxBends) routes.set(key, points);
      };
      for (const z of heights) {
        const own = drain || Math.abs(z - z0) < 0.5;
        const at = (p: Vec2) => ({ ...p, z });
        const wrap = (path: readonly Vec2[], a: number, b: number) => drain || own && Math.abs(z0 - z1) < 0.5 ? path.map(at) : [{ x: 0, y: 0, z: z0 }, { x: a, y: 0, z: z0 }, ...path.map(at), { x: L - b, y: 0, z: z1 }, { x: L, y: 0, z: z1 }];
        for (const { a, b } of own ? [{ a: 0, b: 0 }] : jogs) {
          const search = { start: { x: a, y: 0 }, end: { x: L - b, y: 0 }, region: { min: { x: 0, y: -reach }, max: { x: L, y: reach } }, keepMm: w / 2 + clearMm, bendRadiusMm: bend, minLegMm: leg, maxBends: Math.min(maxBends, 6), maxPaths: 4 };
          add(wrap([search.start, search.end], a, b));
          for (const inWay of [[...trusses, ...other], [...trusses, ...other, ...members.map((m) => m.solid)]]) {
            for (const path of orthogonalPaths({ ...search, obstacles: outlines(inWay, z), ...(own && joined.size ? { leave: { x: 1, y: 0 }, endFaces: { x: -1, y: 0 } } : {}) }).paths) add(wrap(path.points, a, b));
          }
        }
        for (const y of lines) if (y !== 0) for (const { a, b } of jogs) add([{ x: 0, y: 0, z: z0 }, { x: a, y: 0, z: z0 }, { x: a, y, z: z0 }, { x: a, y, z }, { x: L - b, y, z }, { x: L - b, y, z: z1 }, { x: L - b, y: 0, z: z1 }, { x: L, y: 0, z: z1 }].map((p) => (drain ? { ...p, z } : p)));
      }

      const order = [...routes.values()].map((points) => ({ points, ...shapeOf(points) })).sort((a, b) => a.length - b.length || a.bends - b.bends);
      const clear: ServiceRouteCandidate[] = [], rejected: ServiceRouteCandidate[] = [];
      for (const { points, length, bends } of order.slice(0, MOST)) {
        if (clear.length >= maxRoutes) break;
        const slope = drain ? ((z0 - z1) / length) * 12 : null;
        const shown = drain ? points.map((p, i) => ({ ...p, z: z0 - ((z0 - z1) * shapeOf(points.slice(0, i + 1)).length) / length })) : points;
        const base_ = { points: shown.map((p) => ({ x: len(p.x), y: len(p.y), height: len(p.z) })), length: len(length), bends, ...(slope !== null ? { slopeInPerFt: Math.round(Math.abs(slope) * 1000) / 1000 } : {}) };
        if (slope !== null && Math.abs(slope) < least - 1e-6) { rejected.push({ ...base_, rank: null, through: "clear", holes: 0, contacts: [], notes: [], reasons: [`it would fall ${Math.abs(slope).toFixed(3)} in per ft between its two fixed ends: ${least.toFixed(3)} is the least`] }); continue; }
        const built = build(model, commandsFor(model, run, points, `trial-${digest([run.id, points])}`, slope));
        if ("refused" in built) { rejected.push({ ...base_, rank: null, through: "clear", holes: 0, contacts: [], notes: [], reasons: [built.refused] }); continue; }
        const read = readBuilt(built, around, clearMm, rules);
        const holes = read.contacts.filter((c) => c.class === "permitted" && !c.supplier).length;
        const mid = shown.reduce((s, p) => s + p.z, 0) / shown.length;
        const lowest = Math.max(...shown.slice(1, -1).map((p) => p.z), -Infinity);
        const through: ServiceRouteThrough = holes ? "holes" : read.contacts.some((c) => c.supplier) ? "open_web" : (drain ? mid : Math.min(...shown.map((p) => p.z), lowest)) + h / 2 <= underside ? "below" : mid <= topside && mid >= underside ? "bay" : "clear";
        const out = { ...base_, through, holes, contacts: read.contacts.map(contactInfo), notes: read.notes };
        if (read.reasons.length) rejected.push({ ...out, rank: null, reasons: read.reasons.slice(0, 6) });
        // Two of a kind are enough to choose between: the rest are the same way, turned a little later.
        else if (clear.filter((c) => c.through === through).length < 2) clear.push({ ...out, rank: 0, reasons: [] });
      }
      const mm = (m: Measure) => measureIn(m, "mm");
      clear.sort((a, b) => (Math.abs(mm(a.length) - mm(b.length)) > 0.1 ? mm(a.length) - mm(b.length) : a.bends - b.bends || a.holes - b.holes));
      const suggestions = clear.map((c, i) => ({ ...c, rank: i + 1 }));
      const misses = rejected.sort((a, b) => a.reasons.length - b.reasons.length || mm(a.length) - mm(b.length)).slice(0, 8);
      const notChecked = [...NOT_CHECKED, ...(around.unreadLinks.length ? [`Linked models weren't read: ${around.unreadLinks.join(", ")}.`] : []), ...(order.length > MOST ? [`${order.length - MOST} longer routes weren't built: this stops at ${MOST}.`] : [])];
      const [best] = suggestions;
      if (best) return stop("found", `${suggestions.length} clear route${suggestions.length === 1 ? "" : "s"}. The shortest is ${say(mm(best.length))} with ${best.bends} bends. Nothing was changed.`, { suggestions, rejected: misses, notChecked });
      const why = misses[0] ? `The nearest miss: ${misses[0].reasons[0]?.replace(/\.$/, "")}` : `${drain ? "Its ends fix its fall, and no" : "No"} other line fits between them. Where it is now: ${now[0]}`;
      return stop("none_found", `No clear route was found within ${say(reach)}${drain ? ", keeping its fall between its two fixed ends" : ""}. ${why}. Moving an end, a wider reach or a smaller clearance may open one. An opening in the framing is the structural engineer's to give.`, { rejected: misses, notChecked });
    });
  },

  /**
   * Puts a suggested route in place of the run, as edits in this script's preview for a person to approve, then reads
   * what it built. Refused when the run has changed since, or when the result meets the framing or anything else badly.
   */
  useServiceRoute(ctx: ScriptContext, from: Pick<ServiceRouteSuggestions, "run" | "basis" | "clearance">, route: Pick<ServiceRouteCandidate, "points" | "slopeInPerFt" | "rank">, options: { readonly holeRules?: readonly HoleRuleSpec[] } = {}): { readonly pieces: readonly string[]; readonly contacts: readonly ServiceContactInfo[] } {
    const helper = "structural.useServiceRoute";
    if (route.rank === null) throw new ScriptRunError(`${helper}: that route isn't clear. Pick one of the suggestions.`);
    const id = ctx.id("reroute");
    return withWorkingEdits(ctx, helper, () => {
      const { before, around, commands } = onCompleteWorking(ctx, helper, (model) => {
        const el = model.elements[from.run];
        if (el?.kind !== "run_segment" || basisOf(model.elements, el) !== from.basis) throw new ScriptRunError(`${helper}: ${from.run} has changed since the route was suggested. Suggest again.`);
        const points = route.points.map((p) => ({ x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm"), z: measureIn(p.height, "mm") }));
        const base = levelOf(model.elements, el)?.elevationMm ?? 0;
        const slope = route.slopeInPerFt === undefined ? null : ((el.start.z - el.end.z) / shapeOf(points.map((p) => ({ ...p, z: 0 }))).length) * 12;
        const xs = [el.start, ...points.map((p) => ({ x: p.x, y: p.y, z: 0 }))], pad = 600;
        const box: Aabb = { min: { x: Math.min(...xs.map((p) => p.x)) - pad, y: Math.min(...xs.map((p) => p.y)) - pad, z: base + Math.min(...points.map((p) => p.z)) - pad }, max: { x: Math.max(...xs.map((p) => p.x)) + pad, y: Math.max(...xs.map((p) => p.y)) + pad, z: base + Math.max(...points.map((p) => p.z)) + pad } };
        return { before: model, around: aroundOf(ctx, model, el, box), commands: commandsFor(model, el, points, id, slope) };
      });
      // An offset replaces one run with several pieces. A tag on the old run
      // need not belong on any particular piece, so leave that choice to the author.
      for (const c of commands) ctx.edit(c.type === "delete_elements" ? { ...c, preserveTags: true } : c);
      return onCompleteWorking(ctx, helper, (model) => {
        const ids = Object.keys(model.elements).filter((k) => !before.elements[k] && (model.elements[k]?.kind === "run_segment" || model.elements[k]?.kind === "run_fitting"));
        const read = readBuilt({ model, ids }, around, measureIn(from.clearance, "mm"), options.holeRules ? holeRuleRows(helper, options.holeRules) : undefined);
        if (read.reasons.length) throw new ScriptRunError(`${helper}: read again after routing, it isn't clear: ${read.reasons[0]}. Nothing was changed.`);
        return { pieces: ids, contacts: read.contacts.map(contactInfo) };
      });
    });
  },
};
