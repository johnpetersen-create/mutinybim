// SPDX-License-Identifier: Apache-2.0
import {
  convexHull2D, elbowFrame, evaluateRoutingZones, executeCommand, fittingBody, fineLengthText, lengthText, linksOf, orthogonalPaths, pointOutlineDistance, portInfoIn,
  reviewRouteSelection, straightPiece, tradeSizeEnvelope, unitSystemOf,
  type BimElement, type Command, type ModelState, type OrthogonalPath, type RunSize, type Vec2,
} from "@permitzip/bim-kernel";
import { checkRouteLegs } from "@permitzip/bim-kernel/rated-routes";
import { aabbOfPoints, aabbOverlap, bodiesNear, clearanceGap, elementShape, isNotChecked, isTangentJoint, prismConvex, type Aabb, type NearbyBody } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { evaluateClashes } from "./kit-checks";
import type { RouteSpec } from "./kit-routes";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import type { LinkedModelElement } from "./slice";
import { routeLinkLimits } from "./route-link-coverage";
import { onCompleteWorking } from "./working";

/**
 * `routes.suggestConduit`: level, square routes for one conduit between two
 * known ends. The kernel's bounded search proposes paths, the kernel's own
 * `route_run` builds each on a copy of the model, and the bodies it builds are
 * measured against everything standing near. The copies are thrown away.
 */

type RouteRun = Extract<Command, { type: "route_run" }>;

/** Where the conduit starts or ends: a free point, or a connector or open run end already in the model. */
export type ConduitRouteEnd =
  | {
    readonly at: PlanPoint;
    /** The way the end faces, out toward the route: 0 east, 90 north. Leave it out only when any way will do. */
    readonly facingDeg?: number;
  }
  | {
    /** `routes.atConnector(partId, connectorId)` or `routes.atRunEnd(pieceId, "end")`. Its place and the way it faces are read. */
    readonly on: NonNullable<RouteSpec["from"]>;
  };

export interface ConduitRouteSuggestionSpec {
  /** The level the route is drawn on (its id). */
  readonly level: string;
  /** `routes.conduit(units.in(1), "emt")`. */
  readonly size: RunSize;
  readonly system: RouteSpec["system"];
  /** Centreline height above the level. The whole route stays at it. */
  readonly height: Measure;
  readonly start: ConduitRouteEnd;
  readonly end: ConduitRouteEnd;
  /** The whole conduit stays inside this box. */
  readonly region: { readonly min: PlanPoint; readonly max: PlanPoint };
  /** Clear distance from the conduit's outside to anything else. No default: it is the project's to set. */
  readonly clearance: Measure;
  /** Bends of 90° to try, 0 to 8 (default 4). A limit on the search, not a code limit: the conduit family's own bend limit still applies. */
  readonly maxBends?: number;
  /** Routes to try round what is in the way, 1 to 12 (default 6). */
  readonly maxRoutes?: number;
  /** As `routes.along`'s. */
  readonly fittings?: RouteSpec["fittings"];
}

/**
 * clear: built, and at least `clearance` from everything measured. too_close: nearer than that. blocked: it runs
 * into something or breaks a routing rule. unknown: something near can't be measured. refused: the kernel can't build it.
 */
export type ConduitRouteStatus = "clear" | "too_close" | "blocked" | "unknown" | "refused";

export interface ConduitRouteNeighbour {
  readonly id: string;
  /** A linked obstacle keeps its source and its placement, even if its IFC ID matches a local element. */
  readonly linkedModelId?: string;
  readonly linkedPlacementId?: string;
  readonly name: string;
  /** Clear distance to the conduit's outside. Null when they overlap. */
  readonly gap: Measure | null;
  /**
   * The least the real gap can be, when it can be less than `gap`: the conduit's round outside is measured as
   * 12-sided, so its curve can stand nearer than the flat sides. Absent when `gap` is exact or null.
   */
  readonly leastGap?: Measure;
}

export interface ConduitRouteCandidate {
  readonly status: ConduitRouteStatus;
  /** 1 is the shortest clear route. Routes of equal length and bends share a rank. Null unless clear. */
  readonly rank: number | null;
  /** Both ends and each corner. */
  readonly points: readonly PlanPoint[];
  /** Along the centreline, round the bends. */
  readonly length: Measure;
  readonly bends: number;
  /** All the bends added up. */
  readonly bendDeg: number;
  /** Why it isn't clear, one sentence each. Empty when it is. */
  readonly reasons: readonly string[];
  /** What is nearer than `clearance`, nearest first. */
  readonly near: readonly ConduitRouteNeighbour[];
  /** Give this to `routes.along` once a person has picked the route. */
  readonly route: RouteSpec;
}

export interface ConduitRouteSuggestions {
  /**
   * found: at least one clear route. unknown: none is clear, but one might be. none_found: this search found none, which
   * doesn't show that none exists. incomplete: an input is missing. refused: these inputs can't be routed.
   */
  readonly status: "found" | "unknown" | "none_found" | "incomplete" | "refused";
  readonly message: string;
  /** Inputs still to give. */
  readonly missing: readonly string[];
  /** Clear routes, shortest first, then fewest bends. */
  readonly suggestions: readonly ConduitRouteCandidate[];
  /** The clear route with the fewest bends, when it isn't the shortest. */
  readonly fewestBends: ConduitRouteCandidate | null;
  /** Routes tried and not suggested, with the reason. */
  readonly rejected: readonly ConduitRouteCandidate[];
  readonly outsideDiameter: Measure | null;
  /** Elements in the region that couldn't be measured. */
  readonly unread: readonly { readonly id: string; readonly name: string; readonly why: string }[];
  /** What this didn't look at. */
  readonly notChecked: readonly string[];
  /** False when the search stopped at a limit before it ran out of routes to try. */
  readonly searchedAll: boolean;
}

const OPTIONS = knownOptionKeys<ConduitRouteSuggestionSpec>({
  level: true, size: true, system: true, height: true, start: true, end: true, region: true, clearance: true, maxBends: true, maxRoutes: true, fittings: true,
});
const NEEDED = ["level", "size", "system", "height", "start", "end", "region", "clearance"] as const;
/** Lengths nearer than this are the same length. */
const SAME_MM = 0.1;
// Rank to the displayed precision. Keep the unrounded clearance for the decision.
const ROUND_OFF_MM = 1e-6;
const TRIAL = "conduit-route-trial";
const NOT_SOLID_LINKED: ReadonlySet<string> = new Set(["space", "opening"]);

const len = (mmv: number): Measure => measure("length", Math.round(mmv * 10) / 10, "mm");
const planPoint = (p: Vec2): PlanPoint => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") });

function lengthMm(m: Measure | undefined, what: string): number {
  if (!m || typeof m !== "object" || m.kind !== "length") throw new ScriptRunError(`${what} is a length, like units.ft(9).`);
  refuseExtraUnit(m, what);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite length.`);
  return v;
}
const planMm = (p: PlanPoint | undefined, what: string): Vec2 => ({ x: lengthMm(p?.x, `${what} x`), y: lengthMm(p?.y, `${what} y`) });
function whole(v: number | undefined, fallback: number, lo: number, hi: number, what: string): number {
  if (v === undefined) return fallback;
  if (!Number.isInteger(v) || v < lo || v > hi) throw new ScriptRunError(`${what} is a whole number from ${lo} to ${hi}.`);
  return v;
}

interface End {
  readonly at: Vec2;
  /** Unit vector out toward the route. */
  readonly out?: Vec2;
  readonly on?: NonNullable<RouteRun["from"]>;
  readonly ownerId?: string;
}

const SQUARE = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];
const squared = (d: Vec2) => SQUARE.find((s) => Math.abs(s.x - d.x) < 1e-3 && Math.abs(s.y - d.y) < 1e-3);

function readEnd(model: ModelState, given: ConduitRouteEnd, name: "start" | "end", levelId: string, heightMm: number): End | { readonly refused: string } {
  const units = unitSystemOf(model);
  if (!("on" in given)) {
    const at = planMm(given.at, `${name}.at`);
    if (given.facingDeg === undefined) return { at };
    if (!Number.isFinite(given.facingDeg)) throw new ScriptRunError(`${name}.facingDeg is a number of degrees: 0 east, 90 north.`);
    const a = (given.facingDeg * Math.PI) / 180, out = squared({ x: Math.cos(a), y: Math.sin(a) });
    return out ? { at, out } : { refused: `The ${name} faces ${given.facingDeg}°. This search only draws routes east-west and north-south.` };
  }
  const on = given.on;
  if (on?.kind !== "part" && on?.kind !== "run_end") return { refused: `The ${name} must be a point, a part's connector or an open run end. This search doesn't branch off a run.` };
  const [ownerId, port] = on.kind === "part" ? [on.partId, on.connectorId] : [on.elementId, on.port];
  const info = portInfoIn(model.elements, { elementId: ownerId as BimElement["id"], port }, levelId);
  if (!info) return { refused: `The ${name} "${port}" on ${ownerId} isn't in the model.` };
  if (info.link) return { refused: `The ${name} "${port}" on ${ownerId} is already connected.` };
  const out = squared(info.direction);
  if (!out) return { refused: `The ${name} "${port}" on ${ownerId} faces up, down or off square. This search only draws level routes east-west and north-south.` };
  if (Math.abs(info.position.z - heightMm) > model.settings.connectorToleranceMm) {
    return { refused: `The ${name} "${port}" on ${ownerId} is ${lengthText(info.position.z, units)} above the level and the route is at ${lengthText(heightMm, units)}. This search only draws level routes, so give the same height for both.` };
  }
  return { at: { x: info.position.x, y: info.position.y }, out, on, ownerId };
}

type Piece = Extract<BimElement, { kind: "run_segment" | "run_fitting" }>;
const isPiece = (el: BimElement | undefined): el is Piece => el?.kind === "run_segment" || el?.kind === "run_fitting";

export interface Trial { readonly model: ModelState; readonly pieces: readonly Piece[]; readonly bendDeg: number; readonly lengthMm: number; readonly straightMm: number }

/** Builds one route on a copy. An end piece the route carried straight on counts by how much it grew. `routes.comparePreview` builds its choices with it too. */
export function buildRouteTrial(model: ModelState, cmd: RouteRun): Trial | { readonly refused: string } {
  const r = executeCommand(model, cmd);
  if (!r.ok) return { refused: r.error.message };
  const pieces: Piece[] = [];
  let bendDeg = 0, lengthMm = 0, straightMm = 0;
  for (const id of r.changedIds) {
    const el = r.model.elements[id], before = model.elements[id];
    if (!isPiece(el)) continue;
    if (el.kind === "run_segment") {
      const grown = straightPiece(r.model.elements, el).lengthMm - (before?.kind === "run_segment" ? straightPiece(model.elements, before).lengthMm : 0);
      if (before && Math.abs(grown) < 1e-3) continue;
      straightMm += grown;
      lengthMm += grown;
    } else {
      if (before) continue;
      const frame = elbowFrame(el, r.model.elements);
      if (frame) bendDeg += frame.turnDeg;
      // Mitred profile bends have no elbow frame. Follow their centreline to
      // the corner from each face, using the actual fitting takeoffs.
      if (frame || cmd.domain === "profile") {
        const body = fittingBody(r.model.elements, el);
        lengthMm += frame && body.radiusMm !== undefined && body.radiusMm > 0
          ? body.radiusMm * frame.turnDeg * (Math.PI / 180)
          : Object.values(body.takeoffs).reduce((a, b) => a + b, 0);
      }
    }
    pieces.push(el);
  }
  return { model: r.model, pieces, bendDeg, lengthMm, straightMm };
}

/** The bend the kernel would place, read off a trial corner with long legs. */
function bendRadius(model: ModelState, cmd: RouteRun): number | { readonly refused: string } {
  const { from: _from, to: _to, ...free } = cmd;
  const trial = buildRouteTrial(model, { ...free, points: [{ x: 0, y: 0 }, { x: 30_000, y: 0 }, { x: 30_000, y: 30_000 }] });
  if ("refused" in trial) return trial;
  const bend = trial.pieces.find((p) => p.kind === "run_fitting" && elbowFrame(p, trial.model.elements));
  const takeoffs = bend?.kind === "run_fitting" ? Object.values(fittingBody(trial.model.elements, bend).takeoffs) : [];
  return takeoffs.length ? Math.max(...takeoffs) : { refused: "The kernel placed no bend for this conduit, so its room can't be worked out." };
}

/** Bodies as plan outlines, for the search to go round. Many small pieces become one outline. */
function outlinesInBand(body: NearbyBody, lo: number, hi: number): Vec2[][] {
  const inBand = body.pieces.map((p) => p.points).filter((pts) => {
    const box = aabbOfPoints(pts);
    return box.max.z > lo && box.min.z < hi;
  });
  const groups = inBand.length > 6 ? [inBand.flat()] : inBand;
  return groups.map((pts) => convexHull2D(pts)).filter((o) => o.length >= 3);
}

type RouteObstacle = NearbyBody & Pick<ConduitRouteNeighbour, "linkedModelId" | "linkedPlacementId">;

/** Linked elements that reach the box, each as the box round it. */
function linkedBoxes(linked: readonly LinkedModelElement[], near: Aabb): RouteObstacle[] {
  return linked.flatMap((el): RouteObstacle[] => {
    const [x0, y0, z0, x1, y1, z1] = el.box;
    if (!aabbOverlap({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } }, near)) return [];
    const plan = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    return [{ id: el.globalId, linkedModelId: el.linkedModelId, linkedPlacementId: el.linkedPlacementId ?? el.linkedModelId, name: `${el.name || el.ifcClass} (linked, ${el.linkedModelLabel})`, pieces: [prismConvex(plan, z0, z1)], outer: true }];
  });
}

export function suggestConduitRoutes(ctx: ScriptContext, spec: ConduitRouteSuggestionSpec, command: (spec: RouteSpec) => RouteRun): ConduitRouteSuggestions {
  if (!spec || typeof spec !== "object") throw new ScriptRunError("routes.suggestConduit needs { level, size, system, height, start, end, region, clearance }.");
  assertKnownOptions(spec, OPTIONS, "routes.suggestConduit");
  const stop = (status: ConduitRouteSuggestions["status"], message: string, more: Partial<ConduitRouteSuggestions> = {}): ConduitRouteSuggestions =>
    ({ status, message, missing: [], suggestions: [], fewestBends: null, rejected: [], outsideDiameter: null, unread: [], notChecked: [], searchedAll: true, ...more });
  const missing = NEEDED.filter((k) => spec[k] === undefined || spec[k] === null);
  if (missing.length) return stop("incomplete", `Give ${missing.join(", ")}. Nothing was searched.`, { missing });
  if (spec.size.shape !== "conduit") throw new ScriptRunError('routes.suggestConduit routes conduit: give `size: routes.conduit(units.in(1), "emt")`.');
  const heightMm = lengthMm(spec.height, "height"), clearMm = lengthMm(spec.clearance, "clearance");
  if (clearMm < 0) throw new ScriptRunError("clearance can't be below zero.");
  const box = { min: planMm(spec.region.min, "region.min"), max: planMm(spec.region.max, "region.max") };
  if (!(box.max.x > box.min.x && box.max.y > box.min.y)) throw new ScriptRunError("region.max must be above and to the right of region.min.");
  const maxBends = whole(spec.maxBends, 4, 0, 8, "maxBends"), maxRoutes = whole(spec.maxRoutes, 6, 1, 12, "maxRoutes");
  // A linked model that was read gives a box round each of its elements. One that wasn't read could be anywhere.
  const linked = ctx.model.linkedElements().filter((el) => !NOT_SOLID_LINKED.has(el.kind.toLowerCase()));
  // One IFC can be placed more than once. Geometry at one transform says
  // nothing about another placement, even if their element IDs are identical.
  const loaded = new Map<string, Set<string>>();
  for (const { linkedModelId, linkedPlacementId } of linked) {
    let placements = loaded.get(linkedModelId);
    if (!placements) loaded.set(linkedModelId, placements = new Set<string>());
    placements.add(linkedPlacementId ?? linkedModelId);
  }
  const unreadLinks = ctx.model.linkedModels()
    .filter((l) => l.source !== "host" || !l.elementCount || !loaded.get(l.id)?.has(l.linkedPlacementId ?? l.id))
    .map((l) => l.linkedPlacementId ? `${l.name} (${l.linkedPlacementId})` : l.name);
  const linkLimits = routeLinkLimits(ctx, unreadLinks);

  return onCompleteWorking(ctx, "routes.suggestConduit", (model) => {
    const units = unitSystemOf(model);
    const say = (v: number) => lengthText(v, units);
    let trialId = TRIAL;
    while (Object.keys(model.elements).some((id) => id.startsWith(trialId))) trialId += "-x";
    const routeSpec = (points: readonly Vec2[], start?: End, end?: End): RouteSpec => ({
      level: spec.level, domain: "conduit", size: spec.size, system: spec.system, height: spec.height,
      points: points.slice(start?.on ? 1 : 0, end?.on ? points.length - 1 : undefined).map(planPoint),
      ...(start?.on ? { from: start.on } : {}), ...(end?.on ? { to: end.on } : {}), ...(spec.fittings ? { fittings: spec.fittings } : {}),
    });
    const trialOf = (route: RouteSpec) => command({ ...route, id: trialId });

    const probe = trialOf(routeSpec([]));
    const level = model.elements[probe.levelId];
    if (level?.kind !== "level") return stop("refused", `${spec.level} isn't a level.`);
    const radius = bendRadius(model, probe);
    if (typeof radius !== "number") return stop("refused", radius.refused);
    const envelope = tradeSizeEnvelope(spec.size);
    if (envelope?.basis !== "standard") return stop("refused", "This conduit size has no tabulated outside diameter, so its clearance can't be measured. Choose a listed type and trade size.");
    const od = envelope.diameterMm;
    const known = { outsideDiameter: len(od) };

    const start = readEnd(model, spec.start, "start", level.id, heightMm);
    if ("refused" in start) return stop("refused", start.refused, known);
    const end = readEnd(model, spec.end, "end", level.id, heightMm);
    if ("refused" in end) return stop("refused", end.refused, known);
    const region = { min: { x: box.min.x + od / 2, y: box.min.y + od / 2 }, max: { x: box.max.x - od / 2, y: box.max.y - od / 2 } };
    for (const [name, p] of [["start", start.at], ["end", end.at]] as const) {
      if (p.x < region.min.x || p.x > region.max.x || p.y < region.min.y || p.y > region.max.y) return stop("refused", `The ${name} isn't inside the region with room for the conduit's ${say(od)} outside diameter.`, known);
    }

    // Everything standing within the clearance of the region, at the conduit's height.
    const z = level.elevationMm + heightMm, reach = od / 2 + clearMm;
    const around = { min: { x: box.min.x - clearMm, y: box.min.y - clearMm, z: z - reach }, max: { x: box.max.x + clearMm, y: box.max.y + clearMm, z: z + reach } };
    const found = bodiesNear(model, around);
    const bodies: RouteObstacle[] = [...found.bodies, ...linkedBoxes(linked, around)];
    const joins = (body: RouteObstacle) => body.linkedModelId !== undefined ? undefined
      : body.id === start.ownerId ? "start" as const : body.id === end.ownerId ? "end" as const : undefined;
    const outlines = bodies.flatMap((b) => outlinesInBand(b, z - reach, z + reach).map((outline) => ({ body: b, outline })));
    const search = {
      start: start.at, end: end.at, ...(start.out ? { leave: start.out } : {}), ...(end.out ? { endFaces: end.out } : {}),
      region, keepMm: reach, bendRadiusMm: radius, minLegMm: model.settings.minStraightMm, minStraightMm: model.settings.minStraightMm, maxBends,
    };
    // The plain routes first, so what stops them can be said; then the ways round.
    const plain = orthogonalPaths({ ...search, obstacles: [], maxPaths: 1 });
    const round = orthogonalPaths({
      ...search, maxPaths: maxRoutes,
      obstacles: outlines.map(({ body, outline }) => { const j = joins(body); return { outline, ...(j ? { joins: j } : {}) }; }),
    });
    const key = (p: OrthogonalPath) => p.points.map((q) => `${Math.round(q.x * 10)},${Math.round(q.y * 10)}`).join(";");
    const paths = [...new Map([...plain.paths, ...round.paths].map((p) => [key(p), p])).values()];

    const tried = paths.map((path): { candidate: Omit<ConduitRouteCandidate, "rank">; lengthMm: number } => {
      const route = routeSpec(path.points, start, end);
      const base = { points: path.points.map(planPoint), bends: path.bends, route };
      const trial = buildRouteTrial(model, trialOf(route));
      if ("refused" in trial) return { lengthMm: path.lengthMm, candidate: { ...base, status: "refused", length: len(path.lengthMm), bendDeg: path.bends * 90, reasons: [trial.refused], near: [] } };
      const judged = judge(trial, start, end);
      return { lengthMm: trial.lengthMm, candidate: { ...base, ...judged, length: len(trial.lengthMm), bendDeg: Math.round(trial.bendDeg * 100) / 100 } };
    });

    function judge(trial: Trial, from: End, to: End): Pick<ConduitRouteCandidate, "status" | "reasons" | "near"> {
      const ids = new Set<string>(trial.pieces.map((p) => p.id));
      const segments = trial.pieces.filter((p) => p.kind === "run_segment").map((p) => p.id);
      const blocked: string[] = [], close: string[] = [], unknown: string[] = [];
      const neighbours: (Omit<ConduitRouteNeighbour, "gap" | "leastGap"> & { gapMm: number | null; leastMm?: number })[] = [];

      const systemId = trial.pieces[0]?.systemId;
      const review = systemId ? reviewRouteSelection(trial.model, { system: systemId, members: [...ids] }) : null;
      if (!review || review.components.length !== 1) return { status: "refused", reasons: ["The kernel didn't build it as one joined run."], near: [] };
      if (review.issues.length) return { status: "refused", reasons: review.issues.map((i) => i.message), near: [] };
      if (review.unexpectedOpen.length > (from.on ? 0 : 1) + (to.on ? 0 : 1)) return { status: "refused", reasons: ["It has an open end between its two ends."], near: [] };

      const shapes = trial.pieces.map((p) => ({ piece: p, joined: new Set<string>(linksOf(p).map(([, ref]) => ref.elementId)), pieces: elementShape(trial.model.elements, p, () => null)?.pieces() ?? [] }));
      if (shapes.some((s) => s.pieces.length === 0 && !isTangentJoint(trial.model.elements, s.piece))) unknown.push("Part of the conduit has no shape that can be measured.");
      for (const body of bodies) {
        if (body.linkedModelId === undefined && ids.has(body.id)) continue;
        let gapMm: number | null = Infinity, leastMm = Infinity;
        for (const s of shapes) {
          // A joint touches what it joins. Every other piece keeps its distance from it.
          if (body.linkedModelId === undefined && s.joined.has(body.id)) continue;
          const m = clearanceGap(s.pieces, body.pieces, clearMm);
          if (m.kind === "overlap") { gapMm = null; break; }
          gapMm = Math.min(gapMm, m.gapMm);
          leastMm = Math.min(leastMm, m.leastMm);
        }
        // Clear only if even the least the real gap can be is clear: a gap measured on corners is the most it can be.
        if (gapMm !== null && leastMm >= clearMm - ROUND_OFF_MM) continue;
        const ranged = gapMm !== null && leastMm < gapMm - ROUND_OFF_MM;
        neighbours.push({ id: body.id, name: body.name, gapMm, ...(ranged ? { leastMm } : {}),
          ...(body.linkedModelId === undefined ? {} : { linkedModelId: body.linkedModelId, linkedPlacementId: body.linkedPlacementId ?? body.linkedModelId }),
        });
        if (body.outer) unknown.push(`Only a shape round ${body.name} is known, and the conduit ${gapMm === null ? "meets it" : ranged ? `may be ${fineLengthText(leastMm, units)} to ${fineLengthText(gapMm, units)} from it` : `is ${fineLengthText(gapMm, units)} from it`}.`);
        else if (gapMm === null) blocked.push(`Runs into ${body.name}.`);
        else if (gapMm >= clearMm - ROUND_OFF_MM) close.push(`May be too close: ${fineLengthText(leastMm, units)} to ${fineLengthText(gapMm, units)} from ${body.name}, as round sections are measured as 12-sided. ${fineLengthText(clearMm, units)} was asked for.`);
        else close.push(`${fineLengthText(gapMm, units)} from ${body.name}. ${fineLengthText(clearMm, units)} was asked for.`);
      }
      const hull = aabbOfPoints(shapes.flatMap((s) => s.pieces.flatMap((p) => p.points)));
      const spot = { min: { x: hull.min.x - clearMm, y: hull.min.y - clearMm, z: hull.min.z - clearMm }, max: { x: hull.max.x + clearMm, y: hull.max.y + clearMm, z: hull.max.z + clearMm } };
      if (found.unread.length) for (const u of bodiesNear(model, spot).unread) if (!ids.has(u.id)) unknown.push(`${u.name} is near and can't be measured: ${u.why}.`);

      for (const leg of checkRouteLegs(trial.model, segments)) {
        if (leg.refused) unknown.push(leg.refused);
        for (const hit of leg.hits) blocked.push(hit.message);
      }
      for (const v of evaluateRoutingZones(trial.model, { segmentIds: segments }).violations) blocked.push(v.message);
      // The project's own clash rules see what a measured gap can't, such as working space kept clear in front of equipment.
      if (!blocked.length && !close.length) {
        for (const f of evaluateClashes(trial.model, { ids: [...ids], types: ["hard", "clearance", "dedicated_space"], includeLinked: false })) (isNotChecked(f) ? unknown : blocked).push(f.message);
      }
      unknown.push(...linkLimits);
      const status = blocked.length ? "blocked" : close.length ? "too_close" : unknown.length ? "unknown" : "clear";
      return {
        status, reasons: [...new Set([...blocked, ...close, ...unknown])],
        near: neighbours.sort((a, b) => (a.gapMm ?? -1) - (b.gapMm ?? -1)).map(({ gapMm, leastMm, ...identity }) => ({ ...identity, gap: gapMm === null ? null : len(gapMm), ...(leastMm === undefined ? {} : { leastGap: len(leastMm) }) })),
      };
    }

    const inOrder = [...tried].sort((a, b) => (Math.abs(a.lengthMm - b.lengthMm) > SAME_MM ? a.lengthMm - b.lengthMm : a.candidate.bends - b.candidate.bends));
    const clear = inOrder.filter((t) => t.candidate.status === "clear");
    const suggestions: ConduitRouteCandidate[] = [];
    clear.forEach((t, i) => {
      const last = clear[i - 1], tie = last && Math.abs(last.lengthMm - t.lengthMm) <= SAME_MM && last.candidate.bends === t.candidate.bends;
      suggestions.push({ ...t.candidate, rank: (tie ? suggestions[i - 1]?.rank : undefined) ?? i + 1 });
    });
    const rejected = inOrder.filter((t) => t.candidate.status !== "clear").map((t) => ({ ...t.candidate, rank: null }));
    const few = suggestions.reduce<ConduitRouteCandidate | null>((best, s) => (!best || s.bends < best.bends ? s : best), null);

    const notChecked = [
      "Routes at another height, off square, with a rise or drop, or through a wall or floor weren't tried.",
      ...(found.unplaced.length ? [`${found.unplaced.length} planned part${found.unplaced.length === 1 ? " has" : "s have"} no place yet, so ${found.unplaced.length === 1 ? "it wasn't" : "they weren't"} measured.`] : []),
      ...linkLimits,
      ...(linked.length ? ["Linked models were measured by the box round each element, so a route near one can't be shown to be clear."] : []),
    ];
    const more = {
      ...known, suggestions, rejected, notChecked, fewestBends: few && few.bends < (suggestions[0]?.bends ?? 0) ? few : null,
      unread: found.unread, searchedAll: plain.exhausted && round.exhausted,
    };
    const best = suggestions[0];
    if (best) return stop("found", `${suggestions.length} clear route${suggestions.length === 1 ? "" : "s"}. The shortest is ${say(measureIn(best.length, "mm"))} with ${best.bends} bend${best.bends === 1 ? "" : "s"}. Nothing was drawn.`, more);
    const unsure = rejected.filter((r) => r.status === "unknown").length;
    if (unsure) return stop("unknown", `No route is shown to be clear. ${unsure} may be: see each one's reasons. Nothing was drawn.`, more);
    const shut = ([["start", start.at], ["end", end.at]] as const).flatMap(([name, p]) =>
      outlines.filter((o) => !joins(o.body) && pointOutlineDistance(p, o.outline) < reach - ROUND_OFF_MM).slice(0, 1).map((o) => `The ${name} itself is too near ${o.body.name}.`));
    const why = shut.length ? shut.join(" ")
      : plain.paths.length === 0 ? `Even with nothing in the way, no route of up to ${maxBends} bends fits the region, the way the ends face, the ${say(radius)} bend radius and the ${say(model.settings.minStraightMm)} shortest straight.`
        : `No clear route of up to ${maxBends} bends was found in the region at this height.`;
    return stop("none_found", `${why} This search is limited, so a route may still exist. Nothing was drawn.`, more);
  }, "routes.suggestConduit measures against everything near the route, so nothing unread looks clear. Set reads: { all: true } and run the script again.");
}
