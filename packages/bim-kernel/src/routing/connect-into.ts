import { z } from "zod";
import { lengthText, unitSystemOf } from "../display-units";
import type { Command } from "../commands";
import { refuse, refuseMissing, type ExecuteResult } from "../command-core";
import { KernelError } from "../model";
import { peerReads } from "../elements/feature";
import type { ConnectFace, SourceCandidate, SourceEndRef, SourcesForFace } from "../connections/faces";
import { livePartType, type SystemKind } from "../parts";
import { asElementId, type BimElement, type ElementId, type ModelState, type Vec2 } from "../types";
import { workAxes, workingAngleOf } from "../work-frame";
import { Chain } from "./command-chain";
import { FLEX_DOMAIN, FLEX_LENGTH_WARNING_MM } from "./flex";
import { connectorSize, hostHalfHeight, isPlumbRiserSegment, isVertical, partConnector, portInfo, segmentAxisLengthMm } from "./geometry";
import { uprightPaths } from "./facing-verticals";
import { frameShiftMm } from "./levels-across";
import { resolveSegmentFlowSign } from "./flow-direction";
import { isGravity } from "./pipe/design";
import { exactDrag } from "./trim-end";
import { bodyReachMm } from "./pipe/geometry";
import { pipeBranchForAngle } from "./pipe/families";
import { drawnWidth } from "./pipe/geometry";
import { isPitchedOrLevel, isPumpedEndpoint, isPumpedSegment } from "./pipe/gravity";
import { connectorDomainOf } from "./rules";
import { planDistanceToRun, runsNear } from "./run-index";
import { gripRoutesDomain } from "./commands";
import { RUN_DOMAINS, type MepSystem, type RunFitting, type RunPoint, type RunSegment, type RunSize } from "./types";
import { serviceBranchesFrom } from "./service-branch";
import { runHeightIssue, runHeightSchema } from "./run-height";
import { partLabelOf, runLabel } from "./validate";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";

/**
 * Connect into (contract 1.13.0): join one or many open ends (a part's
 * connector, or a run's start or end) into a run, or into the nearest run of
 * the same system that takes them, in one action. The answer is a plan per
 * source: which fittings join it, the slope the system's rule asks for, any
 * flexible length, and the commands that build it; or, for that source, a
 * refusal in words. Sources that can join land as one undo step; refused
 * ones are named with the reason and nothing is built for them.
 *
 * Which fitting joins which (a wye into a level run, a tee into an upright
 * one) is the system's fitting preferences, never the kernel's choice.
 * Peers that store what it builds advertise the feature.
 */
export const ROUTING_CONNECT_INTO_FEATURE = "routing:connect_into";

/** What contract 1.13.0's placeholder refused every request with; round 15 builds the planner and nothing returns it now. */
export const CONNECT_INTO_NOT_BUILT = "Connect into isn't built yet";

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);

/** An open end: a part's connector (its id) or a run's `start` / `end`, as `connect_runs` names one. */
export const connectIntoSourceSchema = z.object({ elementId: idSchema, port: z.string().min(1).max(40) }).strict();
export type ConnectIntoSource = z.infer<typeof connectIntoSourceSchema>;

/** At most this many sources in one request. */
export const MAX_CONNECT_INTO_SOURCES = 200;

/** Older peers must never silently discard the drawn path. */
export const ROUTING_CONNECT_INTO_POINTS_FEATURE = "routing:connect_into_points";
export const MAX_CONNECT_INTO_POINTS = 100;

export const connectIntoCommandSchemas = [
  z.object({
    type: z.literal("connect_into"),
    /** The ends to join, in the order they are planned. */
    from: z.array(connectIntoSourceSchema).min(1).max(MAX_CONNECT_INTO_SOURCES),
    /** The run they join, or the nearest run of each source's system that takes it. */
    into: z.union([idSchema, z.literal("nearest")]),
    /** Ordered waypoints in mm, from one source toward a named host run. */
    points: z.array(z.object({
      x: z.number().finite(),
      y: z.number().finite(),
      elevationMm: runHeightSchema.optional(),
    }).strict()).min(1).max(MAX_CONNECT_INTO_POINTS).optional(),
    /** New ids start with this (a retried request builds the same elements). */
    idPrefix: z.string().min(1).max(80),
    /** Lifted / pressurized connection on a gravity system: skips gravity pitching and stamps `flow.pumped: true` on generated segments. Absent: auto-detected from lifted endpoints. */
    pumped: z.boolean().optional(),
  }),
] as const;

export type ConnectIntoCommand = z.infer<(typeof connectIntoCommandSchemas)[number]>;
/** A plan point a caller draws the connection through, mm; `elevationMm` sets the height there. */
export type ConnectIntoPoint = Vec2 & { readonly elevationMm?: number };
/**
 * The request, as the planner and the agent tool take it. `points`: the plan
 * points the connection follows, in order from the source (the path a drawing
 * shows), for one source into a named run. The last leg meets the run square
 * on from the last point (or the last point is on the run).
 */
export type ConnectInto = Omit<ConnectIntoCommand, "type">;

const TYPES: ReadonlySet<string> = new Set(connectIntoCommandSchemas.map((s) => s.shape.type.value));

export function isConnectIntoCommand(command: { readonly type: string }): command is ConnectIntoCommand {
  return TYPES.has(command.type);
}

/** One fitting the plan places, in order from the source to the run. */
export interface ConnectIntoFitting {
  /** The fitting type placed (a catalog or firm library part type id). */
  readonly partDefinitionId: string;
  /** What a person reads ("Wye and 1/8 bend", "Tee"). */
  readonly label: string;
}

/** How one source joins its run. */
export interface ConnectIntoSourcePlan {
  readonly source: ConnectIntoSource;
  /** The run it joins (the named one, or the nearest that takes it). */
  readonly intoRunId: ElementId;
  readonly fittings: readonly ConnectIntoFitting[];
  /** Rise over run the new pieces keep, from the system's slope rule; null when the system has none. */
  readonly slope: { readonly ratio: number } | null;
  /** A flexible length at the source, when the system allows one; null otherwise. */
  readonly flex: { readonly lengthMm: number } | null;
  /** The commands that build this source's connection (they run inside the plan's one batch). */
  readonly commands: readonly Command[];
}

/** A source that can't join, and why, in words. */
export interface ConnectIntoSourceRefusal {
  readonly source: ConnectIntoSource;
  readonly refused: string;
  /** The ids the refusal names that the model doesn't hold (the source, or the run named in `into`). */
  readonly missing?: readonly ElementId[];
}

export type ConnectIntoAnswer = ConnectIntoSourcePlan | ConnectIntoSourceRefusal;

export interface ConnectIntoPlan {
  /** One answer per source, in request order. */
  readonly sources: readonly ConnectIntoAnswer[];
  /** One `batch_edits` building every source that can join; empty when none can. */
  readonly commands: readonly Command[];
}

export function isConnectIntoRefusal(answer: ConnectIntoAnswer): answer is ConnectIntoSourceRefusal {
  return "refused" in answer;
}

type Elements = Readonly<Record<string, BimElement>>;
type Execute = (model: ModelState, command: Command) => ExecuteResult;

type BatchStep = Extract<Command, { type: "batch_edits" }>["commands"][number];
const isBatchStep = (c: Command): c is BatchStep => c.type !== "batch_edits";

/** One `batch_edits` of the steps (none of them is itself a batch). */
function batchOf(steps: readonly Command[]): Command {
  return { type: "batch_edits", label: "Connect into", commands: steps.filter(isBatchStep) };
}

let registeredExecute: Execute | null = null;

/** The kernel's command runner, registered once by `commands.ts` when it loads (it imports this module, so this one can't import it back). */
export function registerConnectIntoExecutor(exec: Execute): void {
  registeredExecute = exec;
}

function executor(): Execute {
  if (!registeredExecute) throw new Error("Connect into has no command runner: load @permitzip/bim-kernel's commands before planning a connection");
  return registeredExecute;
}

const FT = 304.8;
/** How far "nearest" looks for a run, widening: 10 ft, 30 ft, then 100 ft. */
const NEAREST_RADII_MM = [10 * FT, 30 * FT, 100 * FT] as const;
/** Runs tried per source, nearest first, before it is refused. */
const MAX_RUNS_TRIED = 3;
/** A run's end keeps this many shortest straight pieces clear of a new branch (the takeoff and a joint). */
const END_CLEAR_PIECES = 2;

interface SourceEnd {
  readonly source: ConnectIntoSource;
  readonly label: string;
  readonly position: RunPoint;
  readonly direction: RunPoint;
  readonly levelId: ElementId;
  /** What it carries, in the connector domain words its run would use. */
  readonly carries: string;
  /** A run end's own size; a part connector's is read against the run it joins. */
  readonly size: RunSize | null;
  readonly connectorSizeFor: ((like: RunSize) => RunSize | null) | null;
  readonly systemKind: SystemKind | null;
  /** A run end joins only its own system. */
  readonly systemId: ElementId | null;
  readonly part: { readonly partId: ElementId; readonly connectorId: string } | null;
  readonly ownRunId: ElementId | null;
}

/** A record the request names that the model doesn't hold: a script's slice may have left it out, so it is refused as not found, by id. */
interface Missing {
  readonly missing: string;
  readonly words: string;
}

function sourceEnd(elements: Elements, source: ConnectIntoSource): SourceEnd | Missing | string {
  const el = elements[source.elementId];
  if (!el) return { missing: source.elementId, words: `There is no ${source.elementId} in the model` };
  if (el.kind === "part") {
    const name = partLabelOf(elements, el);
    const type = livePartType(elements, el);
    if (!type) return `${name} has no part type to read its connectors from`;
    const w = partConnector(el, type, source.port);
    if (!w) return `${name} has no connector ${source.port}`;
    const label = `${name}'s ${w.connector.label.toLowerCase()}`;
    if (el.links?.[source.port]) return `${label} is already connected`;
    const conn = w.connector;
    return { source, label, position: w.position, direction: w.direction, levelId: el.levelId, carries: conn.domain, size: null, connectorSizeFor: (like) => connectorSize(conn, like), systemKind: conn.systemKind, systemId: null, part: { partId: el.id, connectorId: source.port }, ownRunId: null };
  }
  if (el.kind === "run_segment" || el.kind === "run_fitting") {
    const name = runLabel(elements, el);
    const info = portInfo(elements, { elementId: el.id, port: source.port });
    if (!info) return `${name} has no end called ${source.port}`;
    if (info.link) return `That end of ${name} is already connected`;
    const system = elements[el.systemId];
    const size = info.size ?? (el.kind === "run_segment" ? el.size : null);
    return { source, label: `the end of ${name}`, position: info.position, direction: info.direction, levelId: el.levelId, carries: connectorDomainOf(el.domain), size, connectorSizeFor: null, systemKind: system?.kind === "mep_system" ? system.systemKind : null, systemId: el.systemId, part: null, ownRunId: el.kind === "run_segment" ? el.id : null };
  }
  return `${source.elementId} isn't a part's connector or a run's open end`;
}

const planLength = (seg: Pick<RunSegment, "start" | "end">) => Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);

/** Why this run can't take the end, in words; null when it can. */
/**
 * A run's open end may join a named run of another system when an add-on lets the end's service leave that one
 * (`SERVICE_BRANCH_POINT`). Only a named run: "nearest" keeps to the end's own system, so it never picks another system's run.
 */
function joinsAcross(elements: Elements, end: SourceEnd, trunkSystem: MepSystem): boolean {
  const own = end.systemId ? elements[end.systemId] : undefined;
  return own?.kind === "mep_system" && own.id !== trunkSystem.id && own.systemKind !== trunkSystem.systemKind && serviceBranchesFrom(own.systemKind, trunkSystem.systemKind);
}

function runRefusal(elements: Elements, end: SourceEnd, seg: RunSegment, named = false): string | null {
  const name = runLabel(elements, seg);
  if (seg.id === end.ownRunId) return `${name} is the run that end belongs to`;
  if (connectorDomainOf(seg.domain) !== end.carries) return `${name} carries ${seg.domain}; ${end.label} takes ${end.carries}`;
  const system = elements[seg.systemId];
  if (system?.kind !== "mep_system") return `${name} has no system`;
  if ((end.systemId ? system.id !== end.systemId : system.systemKind !== end.systemKind) && !(named && joinsAcross(elements, end, system))) return `${name} is on ${system.name}, a different system from ${end.label}`;
  // A named run can be on another level: route_run compares true heights and checks the takeoff and
  // clearances there. "nearest" keeps to the end's own level, so it never picks a run on another floor.
  if (!named && seg.levelId !== end.levelId) return `${name} is on another level. Name it to join it there`;
  if (seg.flex) return `${name} is flexible; join the rigid run it comes off`;
  if (planLength(seg) >= 1 && Math.abs(seg.end.z - seg.start.z) > 1 && !(seg.domain === "pipe" && isPitchedOrLevel(seg))) return `${name} climbs at an angle; join a level, sloped or upright run`;
  return null;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
type PlanPoint = Vec2 & { elevationMm?: number };

/** One way to join the end to the run: the commands, run in order as one step. */
interface Attempt {
  readonly commands: (model: ModelState) => readonly Command[] | null;
}

function attemptsFor(model: ModelState, end: SourceEnd, trunk: RunSegment, prefix: string, explicitPumped?: boolean, drawn?: readonly ConnectIntoPoint[]): Attempt[] {
  const elements = model.elements;
  const system = elements[trunk.systemId];
  if (system?.kind !== "mep_system") return [];
  const own = end.systemId ? elements[end.systemId] : undefined;
  const routeSystem = own?.kind === "mep_system" && joinsAcross(elements, end, system) ? own : system;
  const size = end.size ?? end.connectorSizeFor?.(trunk.size) ?? trunk.size;
  const minStraight = model.settings.minStraightMm;
  const from = end.part ? ({ kind: "part", partId: end.part.partId, connectorId: end.part.connectorId } as const) : ({ kind: "run_end", elementId: end.source.elementId, port: end.source.port } as const);
  const trunkGravity = trunk.domain === "pipe" && isGravity(system.systemKind);
  const pumped = trunk.domain === "pipe" ? (explicitPumped ?? (trunkGravity && isPumpedEndpoint(elements, from))) : false;
  const gravity = trunkGravity && !pumped;
  const base = {
    type: "route_run" as const,
    idPrefix: prefix,
    levelId: trunk.levelId,
    domain: trunk.domain,
    size,
    // The new piping is on the end's own system when that is another one the trunk takes (a relief line joining the line it relieves).
    system: { id: routeSystem.id, kind: routeSystem.systemKind },
    from,
    to: { kind: "run_branch" as const, segmentId: trunk.id },
    ...(explicitPumped !== undefined ? { pumped: explicitPumped } : pumped ? { pumped: true } : {}),
  };
  const route = (points: readonly PlanPoint[], elevationMm?: number): Attempt => ({ commands: () => [{ ...base, points: [...points], ...(elevationMm !== undefined ? { elevationMm: r3(elevationMm) } : {}) }] });
  // The end may be on another level: everything here is measured from the trunk's.
  const P = { ...end.position, z: end.position.z + frameShiftMm(elements, end.levelId, trunk.levelId) };
  const d = end.direction;
  const upDown = isVertical(d);
  const L = planLength(trunk);

  const workDeg = workingAngleOf(model);
  const axes = workDeg === 0 ? { x: { x: 1, y: 0 }, y: { x: 0, y: 1 } } : workAxes({ angleDeg: workDeg, origin: { x: 0, y: 0 } });
  const orthoCorners = (fromPt: Vec2, toPt: Vec2): readonly [Vec2, Vec2] => {
    const dx = toPt.x - fromPt.x;
    const dy = toPt.y - fromPt.y;
    const uComp = dx * axes.x.x + dy * axes.x.y;
    const vComp = dx * axes.y.x + dy * axes.y.y;
    return [
      { x: r3(fromPt.x + axes.x.x * uComp), y: r3(fromPt.y + axes.x.y * uComp) },
      { x: r3(fromPt.x + axes.y.x * vComp), y: r3(fromPt.y + axes.y.y * vComp) },
    ];
  };

  const off = (q: Vec2, at: Vec2) => Math.hypot(q.x - at.x, q.y - at.y);
  const tol = model.settings.connectorToleranceMm;
  // Vertical sources have no inherited route height. Their first specified height sets the initial turn.
  const firstHeight = drawn?.find((p) => p.elevationMm !== undefined)?.elevationMm;
  // An upright run (a stack): the branch leaves it level, towards the end.
  if (L < 1) {
    const H = { x: r3(trunk.start.x), y: r3(trunk.start.y) };
    const last = drawn?.at(-1);
    const path = drawn && last ? (off(last, H) <= tol ? drawn : [...drawn, H]) : undefined;
    if (path && (!upDown || firstHeight !== undefined)) return [route(path, upDown ? firstHeight : undefined)];
    if (upDown) {
      // Side-facing ends inherit their height through route_run. These offsets are
      // explicit heights above the riser's floor.
      const sign = d.z < 0 ? -1 : 1;
      const [c1, c2] = orthoCorners(P, H);
      const distinct = (c: Vec2) => Math.hypot(c.x - P.x, c.y - P.y) > 1 && Math.hypot(c.x - H.x, c.y - H.y) > 1;
      const bends = [c1, c2].filter(distinct);
      const out: Attempt[] = [];
      for (const k of [1, 1.5, 2, 3]) {
        const z = P.z + sign * k * FT;
        out.push(route(path ?? [H], z));
        if (!path) for (const c of bends) out.push(route([c, H], z));
      }
      // A riser that starts above the end (or stops below it) has no side to join there: its own open end takes the route.
      if (!path && !gravity) {
        for (const port of ["start", "end"] as const) {
          const foot = portInfo(elements, { elementId: trunk.id, port });
          if (!foot || foot.link) continue;
          for (const way of uprightPaths({ position: P, direction: d }, foot, bends)) {
            out.push({ commands: () => [{ ...base, to: { kind: "run_end", elementId: trunk.id, port }, points: [...way.points], elevationMm: way.elevationMm }] });
          }
        }
      }
      return out;
    }
    const P1 = { x: r3(P.x + d.x * minStraight * 2), y: r3(P.y + d.y * minStraight * 2) };
    const [c1, c2] = orthoCorners(P1, H);
    const ways = [route([H])];
    // An end that stops on the stack's centreline, or too near it for the fitting: its own pipe is cut back along itself,
    // then runs on into the fitting. One step, and only on this end's own run.
    const ahead = (H.x - P.x) * d.x + (H.y - P.y) * d.y;
    const aside = Math.abs((H.x - P.x) * d.y - (H.y - P.y) * d.x);
    const own = end.part ? undefined : elements[end.source.elementId];
    const room = bodyReachMm(trunk.size) + minStraight;
    if (own?.kind === "run_segment" && aside <= tol && ahead < 2 * room && ahead > minStraight - room) {
      for (const leg of [room, 2 * room]) {
        const back = Math.max(leg - ahead, tol);
        if (Math.hypot(own.end.x - own.start.x, own.end.y - own.start.y, own.end.z - own.start.z) - back < minStraight) continue;
        const port = end.source.port === "start" ? "start" : "end";
        ways.push({ commands: () => [{ type: "drag_run", ...exactDrag(), elementId: own.id, grip: port, delta: { x: r3(-d.x * back), y: r3(-d.y * back), z: r3(-d.z * back) } }, ...(route([H]).commands(model) ?? [])] });
      }
    }
    return [...ways, route([P1, c1, H]), route([P1, c2, H])];
  }

  const u = { x: (trunk.end.x - trunk.start.x) / L, y: (trunk.end.y - trunk.start.y) / L };
  const margin = Math.min(L / 2, END_CLEAR_PIECES * minStraight);
  const onTrunk = (q: Vec2) => {
    // Only automatic routing may move a takeoff along the host. The run checks the actual end clearance.
    const station = (q.x - trunk.start.x) * u.x + (q.y - trunk.start.y) * u.y;
    const t = drawn ? station : Math.min(L - margin, Math.max(margin, station));
    return { at: { x: r3(trunk.start.x + u.x * t), y: r3(trunk.start.y + u.y * t) }, z: trunk.start.z + ((trunk.end.z - trunk.start.z) * t) / L };
  };
  const clear = 2 * minStraight;
  const out: Attempt[] = [];
  const levelWays = (points: readonly PlanPoint[], zT: number, riseAt: readonly Vec2[]): Attempt[] => {
    const ways: Attempt[] = [];
    // A drain's own fall (and the drop it adds by itself) may meet the run with no rise drawn: tried first.
    if (gravity || Math.abs(P.z - zT) <= 1) ways.push(route(points));
    if (Math.abs(P.z - zT) <= 1) return ways;
    for (const q of riseAt) {
      const i = points.findIndex((p) => p.x === q.x && p.y === q.y);
      ways.push(route(i >= 0 ? points.map((p, j) => (j === i ? { ...p, elevationMm: r3(zT) } : p)) : [{ ...q, elevationMm: r3(zT) }, ...points]));
    }
    return ways;
  };

  if (drawn) {
    // The caller's path: through its points, then square onto the run from the last one (unless that one is on it).
    // Heights given on the points are kept; otherwise a rise or drop to the run's height goes at a drawn point, the last first.
    const last = drawn[drawn.length - 1];
    if (!last) return [];
    const { at: H, z } = onTrunk(last);
    const path: readonly PlanPoint[] = off(last, H) <= tol ? drawn : [...drawn, H];
    const initial = upDown ? firstHeight ?? z : undefined;
    const ways = [route(path, initial)];
    // The last point locates the tap. Only free waypoints after the last
    // specified bend can carry the final rise. Keep the tap and each explicit
    // height intact, even when the same plan coordinate is visited twice.
    const tap = path.at(-1)?.elevationMm;
    if (tap !== undefined && Math.abs(tap - z) > tol) return ways;
    for (let i = path.length - 2; i >= 0; i--) {
      if (path[i]?.elevationMm !== undefined) break;
      // Only construct the next path if the previous one failed.
      ways.push({ commands: (m) => route(path.map((p, j) => (j === i ? { ...p, elevationMm: r3(z) } : p)), initial).commands(m) });
    }
    return ways;
  }

  if (upDown) {
    const { at: H, z: zT } = onTrunk(P);
    const dist = off(P, H);
    if (dist < clear) {
      // Right over (or under) a level run or a sloped drain: into its top (or bottom).
      const sloped = Math.abs(trunk.end.z - trunk.start.z) > 1;
      if (sloped && !(trunkGravity && isPitchedOrLevel(trunk))) return [refused(`the ${runLabel(elements, trunk)} slopes, and an end drops only into the top of a level run or a sloped drain. Move ${end.label} off the run and connect it from the side`)];
      const face = d.z < 0 ? "top" : "bottom";
      if (face === "bottom" && gravity) return [refused("a gravity branch can't rise into the bottom of a drain")];
      const faceZ = r3(zT + (face === "top" ? hostHalfHeight(trunk.size) : -hostHalfHeight(trunk.size)));
      // In line: straight on. Not quite: step across halfway, where there is room for the two elbows.
      const height = dist <= tol || gravity ? faceZ : r3((P.z + faceZ) / 2);
      return [{ commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face }, points: [H], elevationMm: height }] }];
    }
    // A part's connector facing up or down, off a run that flex is made in: a short rigid branch, then flex into the connector.
    if (trunk.domain === FLEX_DOMAIN && end.part) {
      // The rigid piece keeps room for its takeoff and a straight piece; the flex takes the rest, within its usual length.
      const reach = Math.min(dist - 3 * clear, Math.max(0, Math.sqrt(Math.max(0, FLEX_LENGTH_WARNING_MM ** 2 - (zT - P.z) ** 2)) * 0.8));
      if (reach >= FT) {
        const toward = { x: (P.x - H.x) / dist, y: (P.y - H.y) / dist };
        const E = { x: r3(H.x + toward.x * (dist - reach)), y: r3(H.y + toward.y * (dist - reach)) };
        const part = end.part;
        out.push({
          commands: (m) => {
            const branch: Command = { type: "route_run", idPrefix: prefix, levelId: trunk.levelId, domain: trunk.domain, size, system: base.system, from: { kind: "run_branch", segmentId: trunk.id }, points: [H, E], elevationMm: r3(zT) };
            const tried = executor()(m, branch);
            if (!tried.ok) return null;
            const open = openSegmentOf(tried.model, prefix);
            if (!open) return null;
            return [branch, { type: "route_flex", segmentId: `${prefix}-flex`, from: { elementId: open.id, port: "end" }, to: { partId: part.partId, connectorId: part.connectorId } }];
          },
        });
      }
    }
    // A rigid vertical end below or above a level flex-capable trunk: tap the trunk's bottom or top face directly instead of jogging out to its side.
    const sloped = Math.abs(trunk.end.z - trunk.start.z) > 1;
    if (trunk.domain === FLEX_DOMAIN && !sloped) {
      const bottom = zT - hostHalfHeight(trunk.size);
      const top = zT + hostHalfHeight(trunk.size);
      const [c1, c2] = orthoCorners(P, H);
      const distinct = (c: Vec2) => Math.hypot(c.x - P.x, c.y - P.y) > 1 && Math.hypot(c.x - H.x, c.y - H.y) > 1;
      const bends = [c1, c2].filter(distinct);
      if (d.z > 0 && P.z < bottom - clear) {
        const zMid = r3((P.z + bottom) / 2);
        const faceCmd = (pts: readonly PlanPoint[]): Attempt => ({
          commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face: "bottom" }, points: [...pts], elevationMm: zMid }],
        });
        out.push(faceCmd([H]));
        for (const c of bends) out.push(faceCmd([c, H]));
      } else if (d.z < 0 && P.z > top + clear) {
        const zMid = r3((P.z + top) / 2);
        const faceCmd = (pts: readonly PlanPoint[]): Attempt => ({
          commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face: "top" }, points: [...pts], elevationMm: zMid }],
        });
        out.push(faceCmd([H]));
        for (const c of bends) out.push(faceCmd([c, H]));
      }
    }
    out.push(route([H], zT));
    return out;
  }

  /** The last thing tried where square turns have no room: the same height change on a 45° slope. A drain's fall is its own rule. */
  const slopedRises = (points: readonly Vec2[], zT: number, riseAt: readonly Vec2[]): Attempt[] =>
    trunk.domain !== "pipe" || gravity || Math.abs(P.z - zT) <= 1 ? [] : riseAt.map((q) => ({
      commands: () => [{ ...base, riseStyle: "45" as const, points: [{ ...q, elevationMm: r3(zT) }, ...points] }],
    }));

  // Sideways: straight out of the end, then square into the run's side at its height there.
  const P1 = { x: r3(P.x + d.x * clear), y: r3(P.y + d.y * clear) };
  const straight = onTrunk(P);
  const facing = (straight.at.x - P.x) * d.x + (straight.at.y - P.y) * d.y;
  const across = Math.abs((straight.at.x - P.x) * d.y - (straight.at.y - P.y) * d.x);
  if (facing > clear && across < 1) {
    // Facing the run square on: one straight leg (with a rise or drop on it when the heights differ), or straight into its top/bottom face when clear above/below.
    const H = straight.at;
    const mid = (k: number) => ({ x: r3(P.x + (H.x - P.x) * k), y: r3(P.y + (H.y - P.y) * k) });
    out.push(...levelWays([H], straight.z, [mid(0.5), mid(0.25), mid(0.75)]));
    const lastResort = slopedRises([H], straight.z, [mid(0.5), mid(0.75)]);
    const sloped = Math.abs(trunk.end.z - trunk.start.z) > 1;
    if (!sloped) {
      const top = straight.z + hostHalfHeight(trunk.size);
      const bottom = straight.z - hostHalfHeight(trunk.size);
      if (P.z > top + minStraight) {
        out.push({ commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face: "top" }, points: [H], elevationMm: r3(P.z) }] });
      } else if ((!gravity || pumped) && P.z < bottom - minStraight) {
        out.push({ commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face: "bottom" }, points: [H], elevationMm: r3(P.z) }] });
      }
    }
    return [...out, ...lastResort];
  }
  if (facing > drawnWidth(trunk.size) / 2 && across < 1 && Math.abs(P.z - straight.z) <= 1) {
    // Facing the run at its own height and close to it: straight on. What fits is the router's to say, as for a longer leg.
    out.push(route([straight.at]));
    // Too short a leg for a straight piece: the end's own run gives up the difference, as dragging that end onto the run does.
    const own = end.source;
    if (!end.part && !gravity && routeSystem === system && !pumped) out.push({ commands: () => [{ type: "stretch_to_side", from: own, onto: trunk.id, idPrefix: prefix }] });
    return out;
  }
  // Approaching a horizontal pipe trunk at 45° in the downstream direction: direct 45° lateral wye join.
  if (trunk.domain === "pipe" && size.shape === "pipe" && pipeBranchForAngle(system.systemKind, size, 45) !== null) {
    const dPlan = Math.hypot(d.x, d.y);
    if (dPlan > 0.1) {
      const dx = d.x / dPlan;
      const dy = d.y / dPlan;
      const dn = resolveSegmentFlowSign(elements, trunk);
      const dotDown = (dx * u.x + dy * u.y) * dn;
      const det = dx * u.y - dy * u.x;
      if (dotDown > 0.65 && dotDown < 0.76 && Math.abs(det) > 0.65) {
        const tRay = ((trunk.start.x - P.x) * u.y - (trunk.start.y - P.y) * u.x) / det;
        const sRay = ((trunk.start.x - P.x) * dy - (trunk.start.y - P.y) * dx) / det;
        if (tRay >= minStraight && sRay >= margin && sRay <= L - margin) {
          const H45 = { x: r3(P.x + dx * tRay), y: r3(P.y + dy * tRay) };
          const z45 = trunk.start.z + ((trunk.end.z - trunk.start.z) * sRay) / L;
          const route45 = (points: readonly PlanPoint[]): Attempt => ({
            commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, angleDeg: 45 }, points: [...points] }],
          });
          if (gravity || Math.abs(P.z - z45) <= 1) out.push(route45([H45]));
          if (Math.abs(P.z - z45) > 1) {
            const mid45 = { x: r3((P.x + H45.x) / 2), y: r3((P.y + H45.y) / 2), elevationMm: r3(z45) };
            out.push(route45([mid45, H45]));
          }
        }
      }
    }
  }
  if (facing < -1 && across < 1) {
    // Facing away from it: out, along the run, and back square into its side.
    const P2 = { x: r3(P1.x + u.x * clear * 2), y: r3(P1.y + u.y * clear * 2) };
    const { at: H, z } = onTrunk(P2);
    out.push(...levelWays([P1, P2, H], z, [P1, P2]));
    return out;
  }
  const { at: H, z } = onTrunk(P1);
  if (off(P1, H) < clear) {
    // An end over (or below) the run, facing along it: out, then straight vertically into the run's top or bottom.
    const top = z + hostHalfHeight(trunk.size);
    const bottom = z - hostHalfHeight(trunk.size);
    const sloped = Math.abs(trunk.end.z - trunk.start.z) > 1;
    if (sloped && !(trunkGravity && isPitchedOrLevel(trunk))) return [refused(`the ${runLabel(elements, trunk)} slopes, and an end drops only into the top of a level run or a sloped drain. Move ${end.label} off the run and connect it from the side`)];
    const [c1, c2] = orthoCorners(P1, H);
    const distinct = (c: Vec2) => Math.hypot(c.x - P1.x, c.y - P1.y) > 1 && Math.hypot(c.x - H.x, c.y - H.y) > 1;
    const faceAttempts = (face: "top" | "bottom", faceZ: number): Attempt[] => {
      const list: Attempt[] = [
        { commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face }, points: [H], elevationMm: r3(P.z) }] },
        { commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face }, points: [{ ...P1, elevationMm: r3(faceZ) }, H], elevationMm: r3(P.z) }] },
      ];
      for (const c of [c1, c2].filter(distinct)) {
        list.push({ commands: () => [{ ...base, to: { kind: "run_branch", segmentId: trunk.id, face }, points: [P1, c, H], elevationMm: r3(P.z) }] });
      }
      return list;
    };
    if (P.z > top + minStraight) {
      out.push(...faceAttempts("top", top));
      return out;
    }
    if ((!gravity || pumped) && P.z < bottom - minStraight) {
      out.push(...faceAttempts("bottom", bottom));
      return out;
    }
    if (facing > drawnWidth(trunk.size) / 2 && across < 1) {
      // Beside the run, not over it. A drain may still arrive on its own fall; otherwise the height change has no room for its fittings.
      const rise = lengthText(Math.abs(P.z - straight.z), unitSystemOf(model));
      const why = `${end.label} faces the ${runLabel(elements, trunk)} from ${lengthText(facing, unitSystemOf(model))} away and ${rise} ${P.z > straight.z ? "above" : "below"} it, too close for the fittings that height change takes. Shorten that run so its end is further back, or bring it to the ${runLabel(elements, trunk)}'s height`;
      return [refused(why), ...(gravity ? [route([straight.at])] : [])];
    }
    return [refused(`${end.label} sits over the ${runLabel(elements, trunk)} at its height, with no room to drop into it. Place it higher, or route the run below it`)];
  }
  out.push(...levelWays([P1, H], z, [P1]));
  return out;
}

/** Why a drain can't join from lower down, whatever leg was tried: null when that isn't what stops it. */
function uphillRefusal(model: ModelState, end: SourceEnd, trunk: RunSegment, pumped: boolean | undefined): string | null {
  const system = model.elements[trunk.systemId];
  if (trunk.domain !== "pipe" || system?.kind !== "mep_system" || !isGravity(system.systemKind)) return null;
  const L = planLength(trunk);
  const from = end.part ? ({ kind: "part", partId: end.part.partId, connectorId: end.part.connectorId } as const) : ({ kind: "run_end", elementId: end.source.elementId, port: end.source.port } as const);
  if (L < 1 || (pumped ?? isPumpedEndpoint(model.elements, from))) return null;
  const s = Math.max(0, Math.min(1, ((end.position.x - trunk.start.x) * (trunk.end.x - trunk.start.x) + (end.position.y - trunk.start.y) * (trunk.end.y - trunk.start.y)) / (L * L)));
  const under = trunk.start.z + (trunk.end.z - trunk.start.z) * s - end.position.z;
  if (under <= 1) return null;
  return `it is ${lengthText(under, unitSystemOf(model))} below the drain there, and a gravity branch can't run uphill. Bring the branch in at the drain's height or above, join the drain further downstream where it is lower, or give pumped: true for a lifted connection`;
}

/** A way that can't work, said in words (the planner reports the first one). */
function refused(message: string): Attempt {
  return {
    commands: () => {
      refuse("unsupported_geometry", message);
    },
  };
}

/** Plumb segments linked straight along one vertical stack (e.g. a stack cut at story boundaries), ordered with spanning pieces first. */
function plumbRiserChain(elements: Elements, seed: RunSegment, end: SourceEnd): readonly RunSegment[] {
  if (!isPlumbRiserSegment(seed)) return [seed];
  const seen = new Set<string>([seed.id]);
  const pieces: RunSegment[] = [seed];
  const queue: RunSegment[] = [seed];
  const sameAxis = (s: RunSegment) => Math.hypot(s.start.x - seed.start.x, s.start.y - seed.start.y) <= 1;
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) break;
    for (const link of [cur.links.start, cur.links.end]) {
      if (!link) continue;
      let target = elements[link.elementId];
      // Step across an inline 2-port vertical transition (stack size step between floors).
      if (target?.kind === "run_fitting" && target.fittingType === "transition" && !target.host && target.ports.length === 2) {
        const far = target.ports.find((p) => p.id !== link.port)?.link;
        target = far ? elements[far.elementId] : undefined;
      }
      if (target?.kind === "run_segment" && !seen.has(target.id) && target.systemId === seed.systemId && isPlumbRiserSegment(target) && sameAxis(target)) {
        seen.add(target.id);
        pieces.push(target);
        queue.push(target);
      }
    }
  }
  if (pieces.length === 1) return pieces;
  const elevOf = (levelId: ElementId) => {
    const lvl = elements[levelId];
    return lvl?.kind === "level" ? lvl.elevationMm : 0;
  };
  const endWorldZ = end.position.z + elevOf(end.levelId);
  const span = (s: RunSegment) => {
    const e = elevOf(s.levelId);
    return { lo: Math.min(s.start.z, s.end.z) + e, hi: Math.max(s.start.z, s.end.z) + e };
  };
  const distToSpan = (s: RunSegment) => {
    const { lo, hi } = span(s);
    return endWorldZ < lo ? lo - endWorldZ : endWorldZ > hi ? endWorldZ - hi : 0;
  };
  return [...pieces].sort((a, b) => distToSpan(a) - distToSpan(b) || (a.id === seed.id ? -1 : b.id === seed.id ? 1 : 0));
}

/** A connector that feeds its run (a discharge), whichever service it is on. */
function isOutlet(elements: Elements, partId: ElementId, connectorId: string): boolean {
  const part = elements[partId];
  const type = part?.kind === "part" ? livePartType(elements, part) : undefined;
  return type !== undefined && type.definition.connectors.some((c) => c.id === connectorId && c.flowDirection === "out");
}

/** The most pieces followed from a riser to the equipment under or over it. */
const MAX_OUTLET_PIECES = 40;

/**
 * The part whose outlet a run comes straight off, followed piece by piece through fittings with two ends (a reducer, a
 * coupling; an elbow too when `turns`). Null when it reaches a tee, an open end or anything that isn't an outlet.
 */
function outletAlong(elements: Elements, seg: RunSegment, port: "start" | "end", turns: boolean): ElementId | null {
  let link = seg.links[port];
  let came: ElementId = seg.id;
  for (let i = 0; link && i < MAX_OUTLET_PIECES; i++) {
    const at = elements[link.elementId];
    if (at?.kind === "part") return isOutlet(elements, at.id, link.port) ? at.id : null;
    if (at?.kind === "run_segment") {
      if (!turns && !isPlumbRiserSegment(at)) return null;
      link = at.links.start?.elementId === came ? at.links.end : at.links.start;
    } else if (at?.kind === "run_fitting") {
      if (at.host || at.ports.length !== 2) return null;
      const from: ElementId = came;
      link = at.ports.find((p) => p.link && p.link.elementId !== from)?.link;
    } else return null;
    came = at.id;
  }
  return null;
}

const plumbOutlet = (elements: Elements, seg: RunSegment): ElementId | null => outletAlong(elements, seg, "start", false) ?? outletAlong(elements, seg, "end", false);

/** The part whose outlet this end carries on from: the connector itself, or the pipe already run off it. A gravity drain isn't one: drains are meant to join. */
function outletOf(elements: Elements, end: SourceEnd): ElementId | null {
  // On a gravity service only a lifted discharge counts: one that faces up, or pipe already marked pumped.
  const drains = end.systemKind !== null && isGravity(end.systemKind);
  if (end.part && drains && end.direction.z < 0.5) return null;
  if (end.part) return isOutlet(elements, end.part.partId, end.part.connectorId) ? end.part.partId : null;
  const own = elements[end.source.elementId];
  if (own?.kind !== "run_segment" || (drains && !isPumpedSegment(own))) return null;
  return outletAlong(elements, own, end.source.port === "start" ? "end" : "start", true);
}

/** The runs a source tries, nearest first: the one named, or the nearest that take it (read through the run index, never the whole model). */
function runsFor(model: ModelState, end: SourceEnd, into: ConnectInto["into"]): { readonly runs: readonly RunSegment[]; readonly refused: string | null; readonly missing?: string } {
  const elements = model.elements;
  if (into !== "nearest") {
    const seg = elements[into];
    // Not on the model (or not sent to a script's run, which can't tell the two apart): refused as not found, by id.
    if (seg === undefined) return { runs: [], refused: `There is no run ${into} on the model to connect into`, missing: into };
    if (seg.kind !== "run_segment") return { runs: [], refused: `There is no straight run ${into} to connect into` };
    const why = runRefusal(elements, end, seg, true);
    return why ? { runs: [], refused: why } : { runs: plumbRiserChain(elements, seg, end), refused: null };
  }
  // Two outlets that each rise on their own: nearest never puts one into the other's riser. Naming that riser still does.
  const outlet = outletOf(elements, end);
  let others: string | null = null;
  for (const radius of NEAREST_RADII_MM) {
    const near = runsNear(elements, end.levelId, end.position, radius, (seg) => {
      if (runRefusal(elements, end, seg) !== null) return false;
      const theirs = outlet && isPlumbRiserSegment(seg) ? plumbOutlet(elements, seg) : null;
      if (!theirs || theirs === outlet) return true;
      const other = elements[theirs];
      others ??= `${other?.kind === "part" ? partLabelOf(elements, other) : theirs}'s own ${runLabel(elements, seg)} (${seg.id})`;
      return false;
    });
    if (near.length > 0) return { runs: near.slice(0, MAX_RUNS_TRIED), refused: null };
  }
  if (others) return { runs: [], refused: `The nearest run ${end.label} could join is ${others}, and nearest doesn't join one outlet into another's riser. Route a riser or header for ${end.label}, or name that run to join it on purpose` };
  return { runs: [], refused: `No run of the same system is within ${lengthText(NEAREST_RADII_MM[2], unitSystemOf(model))} of ${end.label} on its level; route one, or pick the run to connect into` };
}

const suffix = (id: string) => Number(id.slice(id.lastIndexOf("-") + 2)) || 0;

/** What one source's connection placed, read off the model it left. */
/** The branch's first segment with a free end, by its ids (`<prefix>-s1`, `-s2`, …), not a pass over the model. */
function openSegmentOf(after: ModelState, prefix: string): RunSegment | undefined {
  for (let i = 1; ; i++) {
    const s = after.elements[`${prefix}-s${i}`];
    if (s?.kind !== "run_segment") return undefined;
    if (!s.links.end) return s;
  }
}

function described(after: ModelState, prefix: string): Pick<ConnectIntoSourcePlan, "fittings" | "slope" | "flex"> {
  const fittings: RunFitting[] = [];
  const segments: RunSegment[] = [];
  for (let i = 1; ; i++) {
    const f = after.elements[`${prefix}-f${i}`];
    if (f?.kind !== "run_fitting") break;
    fittings.push(f);
  }
  for (let i = 1; ; i++) {
    const s = after.elements[`${prefix}-s${i}`];
    if (s?.kind !== "run_segment") break;
    segments.push(s);
  }
  fittings.sort((a, b) => suffix(a.id) - suffix(b.id));
  const system = segments[0] ? after.elements[segments[0].systemId] : undefined;
  const pitched = system?.kind === "mep_system" && isGravity(system.systemKind) ? segments.find((s) => !isPumpedSegment(s) && planLength(s) > 1 && Math.abs(s.end.z - s.start.z) > 0.01 && isPitchedOrLevel(s)) : undefined;
  const flexSeg = after.elements[`${prefix}-flex`];
  let flex: ConnectIntoSourcePlan["flex"] = null;
  if (flexSeg?.kind === "run_segment" && flexSeg.flex) {
    flex = { lengthMm: Math.round(segmentAxisLengthMm(flexSeg)) };
  }
  return {
    fittings: fittings.map((f) => ({ partDefinitionId: f.family ?? f.fittingType, label: f.label ?? f.family ?? f.fittingType })),
    slope: pitched ? { ratio: Math.round((Math.abs(pitched.end.z - pitched.start.z) / planLength(pitched)) * 1e6) / 1e6 } : null,
    flex,
  };
}

/** Why drawn points can't be followed as asked, in words; null when they can. */
function drawnRefusal(model: ModelState, request: ConnectInto): string | null {
  const points = request.points ?? [];
  if (request.from.length !== 1) return "A drawn path joins one end: give one end in from for each path";
  if (request.into === "nearest") return "A drawn path joins the run it is drawn to: name that run in into, not nearest";
  if (points.length === 0) return "A drawn path needs at least one point; leave points out to let the connection find its own way";
  if (points.length > MAX_CONNECT_INTO_POINTS) return `A drawn path takes at most ${MAX_CONNECT_INTO_POINTS} points`;
  if (points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || (p.elevationMm !== undefined && !Number.isFinite(p.elevationMm)))) return "Every drawn point needs a finite x and y (and height, when given)";
  // Drawn heights are above the level of the run they join.
  const host = model.elements[request.into];
  return host?.kind === "run_segment" ? runHeightIssue(model, host.levelId, points.map((p) => p.elevationMm)) : null;
}

function planWith(model: ModelState, request: ConnectInto, exec: Execute): { readonly plan: ConnectIntoPlan; readonly chain: Chain } {
  const chain = new Chain(model, exec);
  const sources: ConnectIntoAnswer[] = [];
  const steps: Command[] = [];
  request.from.forEach((source, i) => {
    const prefix = `${request.idPrefix}-${i + 1}`;
    const end = sourceEnd(chain.current.elements, source);
    if (typeof end === "string") {
      sources.push({ source, refused: end });
      return;
    }
    if ("missing" in end) {
      sources.push({ source, refused: end.words, missing: [asElementId(end.missing)] });
      return;
    }
    const drawnWhy = request.points ? drawnRefusal(chain.current, request) : null;
    if (drawnWhy !== null) {
      sources.push({ source, refused: drawnWhy });
      return;
    }
    const { runs, refused, missing } = runsFor(chain.current, end, request.into);
    if (refused !== null) {
      sources.push({ source, refused, ...(missing !== undefined ? { missing: [asElementId(missing)] } : {}) });
      return;
    }
    let why: string | null = null;
    for (const run of runs) {
      for (const attempt of attemptsFor(chain.current, end, run, prefix, request.pumped, request.points?.map((p) => ({ ...p, x: r3(p.x), y: r3(p.y) })))) {
        let commands: readonly Command[] | null;
        try {
          commands = attempt.commands(chain.current);
        } catch (err) {
          if (!(err instanceof KernelError)) throw err;
          why ??= err.message;
          continue;
        }
        const [only, ...more] = commands ?? [];
        if (!only) continue;
        const r = chain.attempt(more.length === 0 ? only : batchOf([only, ...more]));
        if (!r.ok) {
          why ??= r.error.message;
          continue;
        }
        sources.push({ source, intoRunId: run.id, ...described(chain.current, prefix), commands: [only, ...more] });
        steps.push(only, ...more);
        return;
      }
    }
    const first = runs[0];
    const uphill = first && !request.points ? uphillRefusal(chain.current, end, first, request.pumped) : null;
    const reason = uphill ?? why ?? (request.points ? "the drawn path doesn't reach it. Draw the points from the end towards the run" : "no way in fits where it sits (square into its side, with a drop, or into its top). Route the branch from the run by hand");
    sources.push({ source, refused: `${end.label} can't join ${first ? `the ${runLabel(chain.current.elements, first)}` : "a run"}: ${reason}` });
  });
  return { plan: { sources, commands: steps.length > 0 ? [batchOf(steps)] : [] }, chain };
}

/** The plan for a request: each source's fittings, slope and flex, or its refusal in words. Nothing is changed. */
export function planConnectInto(model: ModelState, request: ConnectInto): ConnectIntoPlan {
  return planWith(model, request, executor()).plan;
}

/** Run `connect_into`: every source that can join, as one edit (one undo); the ones that can't are named with the reason. */
export function executeConnectIntoCommand(model: ModelState, command: ConnectIntoCommand, exec: Execute = executor()): ExecuteResult {
  if (!peerReads(ROUTING_CONNECT_INTO_FEATURE)) {
    refuse("unsupported_geometry", "Connect into can't run on this model yet: the model server it is open on is an older version. Route each connection by hand, or try again once the server is updated");
  }
  if (command.points !== undefined && !peerReads(ROUTING_CONNECT_INTO_POINTS_FEATURE)) {
    refuse("unsupported_geometry", "The model server needs an update to follow drawn connection points");
  }
  const { plan, chain } = planWith(model, command, exec);
  const refusals = plan.sources.filter(isConnectIntoRefusal);
  const joined = plan.sources.length - refusals.length;
  if (joined === 0) {
    // Every source refused for a record the model doesn't hold: say so by id (code element_not_found), so a
    // script whose reads left the record out is told what to add instead of "there is no run" (MutinyBench RJ-03).
    const missing = [...new Set(refusals.flatMap((r) => r.missing ?? []))];
    if (missing.length > 0 && refusals.every((r) => r.missing !== undefined)) {
      const reason = refusals.length === 1 ? (refusals[0]?.refused ?? "Nothing could be connected") : `None could be connected. ${refusals.map((r) => r.refused).join(". ")}`;
      refuseMissing(reason, missing.map((id) => command.into !== "nearest" && id === command.into ? { id, kind: "run_segment" } : { id }));
    }
    refuse("unsupported_geometry", refusals.length === 1 ? (refusals[0]?.refused ?? "Nothing could be connected") : `None could be connected. ${refusals.map((r) => r.refused).join(". ")}`);
  }
  const done = chain.result(`Connected ${joined} of ${plan.sources.length}`);
  return { ...done, summary: [`Connected ${joined} of ${plan.sources.length}${refusals.length > 0 ? `; ${refusals.length} not connected` : ""}`, ...refusals.map((r) => r.refused)] };
}

// ------------------------------------------------------------------ the "+" grip on physical networks

/** Connector domains a run is routed in (what the grip can offer runs for). */
const ROUTED_CONNECTOR_DOMAINS: ReadonlySet<string> = new Set(RUN_DOMAINS.filter((domain) => domain !== "profile" && gripRoutesDomain(domain)).map(connectorDomainOf));
/** Runs the grip lists for one end, nearest first. */
const GRIP_CANDIDATES = 5;
export const PHYSICAL_SOURCE_WORD = "run";
export const PHYSICAL_SOURCE_PROMPT = "Needs connecting. Drag to a run of its system";

/** The end the grip serves: the one named, else a part's first open connector a run can take. */
function gripPort(elements: Elements, ref: SourceEndRef): string | null {
  if (ref.end !== undefined) return ref.end;
  const el = elements[ref.elementId];
  if (el?.kind !== "part") return null;
  const type = livePartType(elements, el);
  if (!type) return null;
  for (const c of type.definition.connectors) {
    if (!ROUTED_CONNECTOR_DOMAINS.has(c.domain) || el.links?.[c.id]) continue;
    return c.id;
  }
  return null;
}

/**
 * The "+" grip's sources for a physical network (any service whose runs are
 * routed, an add-on's included): the nearest runs of the end's own system, through the run
 * index. An add-on's network adapter row names it as its `sourcesFor`; null
 * for an end that is served already or that no run takes.
 */
export const physicalSourcesFor: SourcesForFace = (model, ref) => {
  const elements = model.elements;
  const port = gripPort(elements, ref);
  if (port === null) return null;
  const end = sourceEnd(elements, { elementId: ref.elementId, port });
  if (typeof end === "string" || "missing" in end || !ROUTED_CONNECTOR_DOMAINS.has(end.carries)) return null;
  const candidates: SourceCandidate[] = [];
  for (const radius of NEAREST_RADII_MM) {
    for (const seg of runsNear(elements, end.levelId, end.position, radius, (s) => runRefusal(elements, end, s) === null).slice(0, GRIP_CANDIDATES)) {
      const distanceMm = Math.round(planDistanceToRun(end.position, seg));
      candidates.push({ sourceId: seg.id, label: runLabel(elements, seg), distanceMm, note: `${runLabel(elements, seg)}, ${lengthText(distanceMm, unitSystemOf(model))}` });
    }
    if (candidates.length > 0) break;
  }
  return { sourceWord: PHYSICAL_SOURCE_WORD, prompt: PHYSICAL_SOURCE_PROMPT, candidates, refused: [] };
};

/** The grip's drop on a physical network: `connect_into` the run dropped on (one edit), or the reason it can't, in words. */
export const physicalConnect: ConnectFace = (model, ref, source, newId) => {
  const elements = model.elements;
  const port = gripPort(elements, ref);
  const seg = elements[source.sourceId];
  if (port === null || seg?.kind !== "run_segment") return null;
  const from = [{ elementId: ref.elementId, port }];
  const answer = planConnectInto(model, { from, into: seg.id, idPrefix: newId }).sources[0];
  if (!answer) return null;
  if (isConnectIntoRefusal(answer)) return { ok: false, reason: answer.refused };
  const end = sourceEnd(elements, from[0] ?? { elementId: ref.elementId, port });
  const who = typeof end === "string" || "missing" in end ? ref.elementId : end.label;
  return { ok: true, commands: [{ type: "connect_into", from, into: seg.id, idPrefix: newId }], labels: [`Connect ${who} into the ${runLabel(elements, seg)}`] };
};
