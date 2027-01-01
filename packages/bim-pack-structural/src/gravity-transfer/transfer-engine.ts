// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { analyseBeam, BeamAnalysisError } from "../wood-member/beam-analysis";

/**
 * Residential gravity load transfer: the pure engine.
 *
 * The graph is spans (joists, rafters, headers, girders, ridge beams: each
 * simply supported between two bearings, or continuous over more, and running
 * past an end bearing where it cantilevers), trusses
 * (with the reactions their supplier states), walls (bearing walls, with their
 * openings), posts and the foundations, steel or concrete members and the
 * nothing that loads end on. Each span carries the load the
 * engineer's stated area loads give it over its own span, and the reactions
 * of whatever bears on it. A wall takes what lands on it at the station it
 * lands, carries what lands over an opening to the opening's two jambs (the
 * header as a simple span), and passes each load straight down to what is
 * under that station. A post passes its load to what is under its base.
 *
 * Loads travel as packets and are added by superposition, so the order nodes
 * are read in does not change the answer, and every newton applied is found
 * again at a foundation, at a member another analysis must carry, or at a
 * missing support: `equilibrium.residual` is zero to rounding.
 *
 * A case keeps its sign: down is positive, and wind that lifts is negative all
 * the way down. A reaction can be negative too, where a load past a support
 * lifts the far end.
 *
 * A member over more than two supports, or past an end, can push hardest on one
 * of them with live load left off another span. `solveTransfer` carries every
 * span loaded, or, asked for the `heaviest`, leaves live load off wherever it
 * would take weight off a support, and half the snow (ASCE 7 4.3.3 and 7.5).
 * Those forces can't all act at once: they don't balance, and are only for
 * sizing what is pushed.
 *
 * It sizes nothing and checks no capacity. Each case is carried on its own;
 * no load combination is formed. Everything here is geometric bearing: a
 * transfer is verified only when an engineer's review says so (the model
 * reader marks it).
 */

/** `wind_down` and `wind_up` are the vertical wind on the roof acting down and lifting, which never act together. */
export const TRANSFER_CASES = ["dead", "floor_live", "roof_live", "snow", "wind_down", "wind_up"] as const;
export type TransferCase = (typeof TRANSFER_CASES)[number];
/** Newtons (or N/mm for a line load) by case. */
export type CaseForces = Readonly<Record<TransferCase, number>>;

export const byCase = (f: (c: TransferCase) => number): CaseForces => ({ dead: f("dead"), floor_live: f("floor_live"), roof_live: f("roof_live"), snow: f("snow"), wind_down: f("wind_down"), wind_up: f("wind_up") });
export const NO_FORCE: CaseForces = byCase(() => 0);
export const addForces = (a: CaseForces, b: CaseForces): CaseForces => byCase((c) => a[c] + b[c]);
export const scaleForces = (a: CaseForces, k: number): CaseForces => byCase((c) => a[c] * k);
/** Every case added, the larger wind once: a size of the load, never a load combination. */
export const forceSum = (a: CaseForces): number => a.dead + a.floor_live + a.roof_live + a.snow + Math.max(Math.abs(a.wind_down), Math.abs(a.wind_up));
/** One patch of load's push on one support, left out where it lifts and may be absent. Snow on the member itself stays at half. */
const heaviestShare = (load: CaseForces, k: number, ownSnow: boolean): CaseForces => byCase((c) => {
  const f = load[c] * k;
  return f >= 0 || c === "dead" || c === "wind_down" || c === "wind_up" ? f : c === "snow" && ownSnow ? f / 2 : 0;
});
export const isZero = (a: CaseForces) => TRANSFER_CASES.every((c) => Math.abs(a[c]) < 1e-9);

/** What a load lands on. */
export type Target =
  | { readonly kind: "node"; readonly id: string }
  | { readonly kind: "foundation"; readonly id: string }
  /** A steel or concrete member, or a column: another analysis must carry it. */
  | { readonly kind: "handoff"; readonly id: string }
  | { readonly kind: "missing"; readonly why: string };

/** How a load got where it went. */
export type TransferVia = "bearing" | "hung" | "header" | "through_floor" | "deck_spread" | "post" | "ridge_board";

export interface SpanNode {
  readonly kind: "span";
  readonly id: string;
  readonly label: string;
  /** The framing set it is part of. */
  readonly setId: string;
  readonly role: string;
  /** Bearing centres in plan: end `a` bears on `supports[0]`. */
  readonly a: Vec2;
  readonly b: Vec2;
  /** World elevations of its underside and top, mm. */
  readonly baseZ: number;
  readonly topZ: number;
  readonly supports: readonly [Target, Target];
  /** How each end is carried: on a seat, or hung in a hanger. */
  readonly vias: readonly [TransferVia, TransferVia];
  /** Actual contact centroids can be off the span axis, and at different heights. */
  readonly seats?: readonly [{ readonly at: Vec2; readonly z: number }, { readonly at: Vec2; readonly z: number }];
  /** Its own load by case, N: the stated area loads (`loadIds`) over its net tributary area. */
  readonly ownLoad: CaseForces;
  /** Where that load's centroid is, mm from `a` along the span (it can be past an end: an overhang). */
  readonly ownAt: number;
  /** The same load as uniform stretches, stations in mm from `a`: where it is along the member. They can run past an end. */
  readonly ownPieces?: readonly { readonly area?: number; readonly from: number; readonly to: number; readonly load: CaseForces }[];
  /** The stretch that load lies on, mm from `a`: from less than 0 where it overhangs. */
  readonly loaded?: readonly [number, number];
  readonly loadIds: readonly string[];
  /** A rafter on a ridge board: its tributary load goes to its low bearing (the ties take the thrust). */
  readonly allToA?: boolean;
  /** Its end reactions are concentrated loads on what carries them (a girder, a header, a ridge beam). */
  readonly concentrated?: boolean;
  /**
   * A member over three or more supports: those between its ends, and its own load as uniform stretches (stations in mm
   * from `a`; they can run past an end). Reactions are then those of a continuous member of one section on supports that
   * don't settle.
   */
  readonly continuous?: {
    readonly between: readonly { readonly station: number; readonly target: Target; readonly via: TransferVia; readonly at?: Vec2; readonly z?: number }[];
    readonly pieces: readonly { readonly from: number; readonly to: number; readonly load: CaseForces }[];
  };
  /** How far the member itself runs past `a` and `b`, mm, where it cantilevers: what lands there acts there, not at the bearing. */
  readonly overhang?: readonly [number, number];
  /** Its plies' framing keys, and their width together, for what connects to it. */
  readonly keys?: readonly string[];
  readonly widthMm?: number;
}

export interface WallNode {
  readonly kind: "wall";
  readonly id: string;
  readonly label: string;
  readonly levelId: string;
  /** Its centreline. */
  readonly a: Vec2;
  readonly b: Vec2;
  readonly baseZ: number;
  readonly topZ: number;
  readonly thicknessMm: number;
  /** How far its plates run on past `a` and `b`, mm: to the other wall's outside face at a corner. */
  readonly reach?: readonly [number, number];
  /** Openings along it, mm from `a`, each spanned by a header from jamb to jamb. */
  readonly openings: readonly { readonly id: string; readonly label: string; readonly u0: number; readonly u1: number }[];
  readonly packs?: readonly WallPack[];
}

/** A stud pack in a wall, put there to carry a concentrated load. */
export interface WallPack { readonly id: string; readonly label: string; readonly u0: number; readonly u1: number }

/** A truss with the reactions its supplier states: nothing about it is worked out here. */
export interface TrussNode {
  readonly kind: "truss";
  readonly id: string;
  readonly label: string;
  readonly setId: string;
  readonly topZ: number;
  readonly concentrated: boolean;
  readonly bearings: readonly { readonly id: string; readonly at: Vec2; readonly z: number; readonly target: Target; readonly load: CaseForces; readonly horizontal: CaseForces }[];
}

export interface PostNode {
  /** Its size as the framing states it, and the dressed dimensions, mm. */
  readonly size?: string;
  readonly widthMm?: number;
  readonly depthMm?: number;
  readonly kind: "post";
  readonly id: string;
  readonly label: string;
  readonly setId: string;
  readonly at: Vec2;
  readonly baseZ: number;
  readonly topZ: number;
}

export type TransferNode = SpanNode | WallNode | PostNode | TrussNode;

/** A load the engineer adds by hand: a wall's own weight, a rim, a chimney. */
export interface AddedLoad { readonly id: string; readonly label: string; readonly at: Vec2; readonly z: number; readonly target: Target; readonly load: CaseForces; readonly concentrated: boolean }

/** What carries a load leaving a wall or post at a point: one target, or a few sharing it (shares add to 1). */
export type BelowResolver = (node: WallNode | PostNode, at: Vec2) => readonly { readonly at?: Vec2; readonly target: Target; readonly share: number; readonly via: TransferVia }[];

/** A load put straight onto a wall, post or member where it stands, not worked out from a member's area: a truss supplier's reaction, or a wall's own weight. */
export interface AppliedLoad {
  /** What it is from, for the schedule: a truss, or a wall's weight. */
  readonly from: string;
  readonly to: Target;
  readonly at: Vec2;
  readonly z: number;
  readonly load: CaseForces;
}

export interface TransferGraph {
  readonly nodes: readonly TransferNode[];
  readonly foundations: ReadonlyMap<string, string>;
  readonly handoffs: ReadonlyMap<string, string>;
  readonly below: BelowResolver;
  /** A wall a load reaches that is not in `nodes`: made when first reached. */
  readonly wall?: (id: string) => WallNode | null;
  /** Zero-own-load members first discovered beneath a wall or post. */
  readonly member?: (id: string) => SpanNode | PostNode | undefined;
  readonly added?: readonly AddedLoad[];
}

export interface TransferFormat {
  readonly force: (n: number) => string;
  readonly length: (mm: number) => string;
}

export interface PointLoadIn {
  /** Lower bound of an incoming reaction in the patterned pass, including any uplift. */
  readonly least?: CaseForces;
  readonly from: string;
  /** Along the member or wall from its `a`, mm. */
  readonly station: number;
  readonly load: CaseForces;
  readonly via: TransferVia;
}

export interface SpanResult {
  readonly id: string;
  readonly label: string;
  readonly setId: string;
  readonly role: string;
  readonly spanMm: number;
  /** Its own load by case, and the line load that is over the span (for a schedule). */
  readonly applied: CaseForces;
  readonly uniform: CaseForces;
  readonly pointLoads: readonly PointLoadIn[];
  readonly reactionA: CaseForces;
  readonly reactionB: CaseForces;
  readonly supports: readonly [Target, Target];
  /** A continuous member's supports between its ends. */
  readonly between: readonly { readonly station: number; readonly target: Target; readonly reaction: CaseForces }[];
}

/** What a stud pack receives. */
export interface PackResult {
  readonly wallId: string;
  readonly packId: string;
  readonly label: string;
  readonly load: CaseForces;
  readonly from: readonly string[];
  /** How far the load's line is from the pack's centre along the wall, mm: the largest of the loads on it. */
  readonly offsetMm: number;
  /** The narrowest thing bearing on it, mm along the wall, when known. */
  readonly bearingWidthMm: number | null;
}

export interface HeaderResult {
  readonly openingId: string;
  readonly label: string;
  readonly spanMm: number;
  readonly pointLoads: readonly PointLoadIn[];
  /** At the jamb at u0 and the jamb at u1. */
  readonly reactions: readonly [CaseForces, CaseForces];
}

/** Where a load passed down out of a wall: under itself, or at an opening's jamb when it landed over the opening. */
export interface WallPass {
  readonly wallId: string;
  /** Along the wall from its `a`, mm. */
  readonly station: number;
}

/** A load leaving a wall's base, and every wall it came down through before, highest first. */
export interface WallLeaving {
  readonly station: number;
  readonly load: CaseForces;
  readonly through: readonly WallPass[];
}

export interface WallResult {
  readonly id: string;
  readonly label: string;
  /** What it received, where it leaves: the header reactions at the jambs, the rest straight down. Adds up to `received`. */
  readonly leaving: readonly WallLeaving[];
  readonly received: CaseForces;
  readonly pointLoads: readonly PointLoadIn[];
  readonly headers: readonly HeaderResult[];
  readonly packs: readonly PackResult[];
}

export interface TerminalResult {
  readonly id: string;
  readonly label: string;
  readonly load: CaseForces;
  readonly from: readonly string[];
}

export interface MissingResult {
  readonly from: string;
  readonly at: Vec2;
  readonly z: number;
  readonly load: CaseForces;
  readonly why: string;
}

export interface TransferEdge {
  readonly from: string;
  readonly to: string;
  readonly toKind: "span" | "wall" | "post" | "foundation" | "handoff" | "missing";
  readonly at: Vec2;
  readonly z: number;
  readonly load: CaseForces;
  readonly via: TransferVia;
}

export type TransferFindingCode =
  | "missing-support"
  | "discontinuous-wall"
  | "handoff-not-carried"
  | "concentrated-on-wall"
  | "concentrated-over-opening"
  | "wall-on-span"
  | "post-on-span"
  | "off-wall-end"
  | "concentrated-from-above"
  | "off-pack"
  | "end-lifts"
  | "continuous-not-solved"
  | "transfer-cycle";

export interface TransferFinding {
  readonly code: TransferFindingCode;
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly ids: readonly string[];
  readonly at?: Vec2;
  readonly z?: number;
}

/** A framing change the path needs, for an engineer to review. Nothing here is applied. */
export interface TransferProposal {
  readonly kind: "post" | "header" | "support" | "blocking";
  /** The wall or member it is in, or where the load is left. */
  readonly in: string;
  readonly at: Vec2;
  readonly z: number;
  readonly load: CaseForces;
  readonly reason: string;
}

export interface Equilibrium {
  /** Every stated load applied to the spans. */
  readonly applied: CaseForces;
  readonly atFoundations: CaseForces;
  readonly handedOff: CaseForces;
  readonly missing: CaseForces;
  /** applied less the three: zero to rounding. */
  readonly residual: CaseForces;
}

export interface TransferResult {
  readonly spans: readonly SpanResult[];
  readonly walls: readonly WallResult[];
  readonly posts: readonly TerminalResult[];
  readonly trusses: readonly TrussNode[];
  readonly foundations: readonly TerminalResult[];
  readonly handoffs: readonly TerminalResult[];
  readonly missing: readonly MissingResult[];
  readonly edges: readonly TransferEdge[];
  readonly findings: readonly TransferFinding[];
  readonly proposals: readonly TransferProposal[];
  readonly equilibrium: Equilibrium;
}

/** A load moving down the path. */
interface Packet {
  /** In the pattern pass, load carries the upper end of the reaction
   * interval. Keep the lower end too. A second negative influence factor
   * can turn an upstream lift into the largest downstream compression. */
  readonly least?: CaseForces | undefined;
  readonly to: Target;
  readonly from: string;
  readonly at: Vec2;
  readonly z: number;
  readonly load: CaseForces;
  readonly via: TransferVia;
  /** Concentrated where it lands: a girder's, header's or ridge beam's reaction, a post's load, or a jamb's. */
  readonly concentrated: boolean;
  readonly hops: number;
  readonly route?: readonly string[];
  /** The walls it came down through, highest first: a load passed on by a wall, floor member or post keeps them. */
  readonly through: readonly WallPass[];
}

interface PendingLoad {
  readonly packet: Packet;
  readonly arrival: number;
  readonly elevation: number;
}

/** Max heap by receiving elevation, FIFO at a tie. Only the first packet for
 * an unresolved wall competes until it lands. That landing may discover the
 * wall and give its remaining packets a higher priority. */
class LoadQueue {
  private readonly heap: PendingLoad[] = [];
  private readonly waiting = new Map<string, { entries: PendingLoad[]; next: number }>();
  private arrival = 0;

  constructor(private readonly nodes: ReadonlyMap<string, TransferNode>) {}

  push(packet: Packet): void {
    if (isZero(packet.load) && (!packet.least || isZero(packet.least))) return;
    const to = packet.to;
    const node = to.kind === "node" ? this.nodes.get(to.id) : undefined;
    const entry = { packet, arrival: this.arrival++, elevation: node?.topZ ?? -Infinity };
    if (to.kind === "node" && !node) {
      const held = this.waiting.get(to.id);
      if (held) { held.entries.push(entry); return; }
      this.waiting.set(to.id, { entries: [], next: 0 });
    }
    this.insert(entry);
  }

  private first(a: PendingLoad, b: PendingLoad): boolean {
    return a.elevation > b.elevation || (a.elevation === b.elevation && a.arrival < b.arrival);
  }

  private insert(item: PendingLoad): void {
    let i = this.heap.length;
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      const above = this.heap[parent];
      if (!above || !this.first(item, above)) break;
      this.heap[i] = above;
      i = parent;
    }
    this.heap[i] = item;
  }

  take(): Packet | undefined {
    const top = this.heap[0];
    const last = this.heap.pop();
    if (!top || !last) return undefined;
    if (this.heap.length) {
      let i = 0;
      while (2 * i + 1 < this.heap.length) {
        let child = 2 * i + 1;
        let next = this.heap[child];
        if (!next) break;
        const right = this.heap[child + 1];
        if (right && this.first(right, next)) {
          child++;
          next = right;
        }
        if (!this.first(next, last)) break;
        this.heap[i] = next;
        i = child;
      }
      this.heap[i] = last;
    }
    return top.packet;
  }

  landed(to: Target): void {
    if (to.kind !== "node") return;
    const held = this.waiting.get(to.id);
    if (!held) return;
    const node = this.nodes.get(to.id);
    if (!node) {
      // A cycle cutoff or an unresolved landing may leave the wall
      // unknown. The next arrival can still be the one that resolves it.
      const next = held.entries[held.next++];
      if (next) { this.insert(next); return; }
    } else {
      for (let i = held.next; i < held.entries.length; i++) {
        const item = held.entries[i];
        if (item) this.insert({ ...item, elevation: node.topZ });
      }
    }
    this.waiting.delete(to.id);
  }
}

/** More hops than this is a loop in the supports (A on B on A). */
const MAX_HOPS = 64;
/** A post this close to a member's bearing stands on the support, not on the member's span. */
const SUPPORT_SLACK_MM = 150;
/** A stud pack whose edge is within this of a concentrated load was meant for it. */
const PACK_REACH_MM = 150;
/** A wall load this far past an end of the wall is reported. */
const WALL_END_SLACK_MM = 50;

const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function stationOn(a: Vec2, b: Vec2, p: Vec2): { readonly s: number; readonly length: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return { s: 0, length: 0 };
  return { s: ((p.x - a.x) * dx + (p.y - a.y) * dy) / length, length };
}

/**
 * How a load at a station shares out among a continuous member's supports: the influence of a unit load, by the
 * stiffness method, for a member of one section on supports that don't settle.
 */
export function continuousShares(stations: readonly number[], loads: readonly ({ readonly at: number } | { readonly from: number; readonly to: number })[]): readonly (readonly number[])[] | null {
  const xs = [...stations, ...loads.flatMap((l) => ("at" in l ? [l.at] : [l.from, l.to]))];
  const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
  try {
    return analyseBeam({ lengthIn: hi - lo, ei: 1, supports: stations.map((s) => ({ atIn: s - lo })) }, loads.map((l) => ["at" in l ? { kind: "point" as const, atIn: l.at - lo, lb: 1 } : { kind: "line" as const, fromIn: l.from - lo, toIn: l.to - lo, startPli: 1 / (l.to - l.from), endPli: 1 / (l.to - l.from) }])).map((r) => r.reactions);
  } catch (e) {
    if (e instanceof BeamAnalysisError) return null;
    throw e;
  }
}

/** True where leaving live load off a span can make a support's load heavier. */
export const takesPatterns = (nodes: readonly TransferNode[]): boolean => nodes.some((n) => n.kind === "span" && !!n.continuous && (!!n.overhang || n.continuous.between.length > 0));

export function solveTransfer(graph: TransferGraph, fmt: TransferFormat, heaviest = false): TransferResult {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const spanIn = new Map<string, PointLoadIn[]>();
  const spanR = new Map<string, { a: CaseForces; b: CaseForces }>();
  const betweenR = new Map<string, CaseForces[]>();
  /** Lightest reaction at each support, respecting the same partial snow limit as the heaviest one. */
  const liftR = new Map<string, CaseForces[]>();
  type PackLoad = { pack: WallPack; load: CaseForces; from: Set<string>; offset: number; width: number | null };
  const packsByWall = new Map<string, Map<string, PackLoad>>();
  const addedLabels = new Map<string, string>();
  const wallIn = new Map<string, PointLoadIn[]>();
  const wallReceived = new Map<string, CaseForces>();
  const wallLeaving = new Map<string, WallLeaving[]>();
  const headers = new Map<string, Map<string, { label: string; spanMm: number; loads: PointLoadIn[]; r0: CaseForces; r1: CaseForces }>>();
  const postLoad = new Map<string, CaseForces>();
  const terminal = { foundation: new Map<string, { load: CaseForces; from: Set<string> }>(), handoff: new Map<string, { load: CaseForces; from: Set<string> }>() };
  const missing: { from: string; at: Vec2; z: number; load: CaseForces; why: string }[] = [];
  const missingAt = new Map<string, { from: string; at: Vec2; z: number; load: CaseForces; why: string }>();
  const edges = new Map<string, { -readonly [K in keyof TransferEdge]: TransferEdge[K] }>();
  const findings = new Map<string, TransferFinding>();
  const proposals = new Map<string, { -readonly [K in keyof TransferProposal]: TransferProposal[K] }>();
  let applied: CaseForces = NO_FORCE;

  const labelOf = (id: string) => byId.get(id)?.label ?? addedLabels.get(id) ?? graph.foundations.get(id) ?? graph.handoffs.get(id) ?? id;
  const where = (p: Vec2) => `(${fmt.length(p.x)}, ${fmt.length(p.y)})`;
  const find = (key: string, f: TransferFinding) => { if (!findings.has(key)) findings.set(key, f); };
  const propose = (key: string, p: TransferProposal) => {
    const had = proposals.get(key);
    if (had) had.load = addForces(had.load, p.load);
    else proposals.set(key, { ...p });
  };
  const edge = (from: string, to: string, toKind: TransferEdge["toKind"], at: Vec2, z: number, load: CaseForces, via: TransferVia) => {
    const key = `${from}>${to}@${Math.round(at.x)},${Math.round(at.y)}:${via}`;
    const had = edges.get(key);
    if (had) had.load = addForces(had.load, load);
    else edges.set(key, { from, to, toKind, at, z, load, via });
  };

  // Highest first, so most nodes have all their loads when they are read (fewer, larger packets); the answer is the same either way.
  const queue = new LoadQueue(byId);
  // Cut a repeated node on this packet's route before a split cycle can multiply or decay away.
  let route: readonly string[] = [];
  const push = (p: Packet) => queue.push({ ...p, route });
  function initSpan(n: SpanNode) {
    spanIn.set(n.id, []);
    spanR.set(n.id, { a: NO_FORCE, b: NO_FORCE });
    if (n.continuous) betweenR.set(n.id, n.continuous.between.map(() => NO_FORCE));
  }

  for (const a of graph.added ?? []) {
    if (!addedLabels.has(a.id)) addedLabels.set(a.id, a.label);
    applied = addForces(applied, a.load);
    push({ to: a.target, from: a.id, at: a.at, z: a.z, load: a.load, via: "bearing", concentrated: a.concentrated, hops: 1, through: [] });
  }
  for (const n of graph.nodes) {
    if (n.kind === "truss") {
      for (const b of n.bearings) {
        applied = addForces(applied, b.load);
        push({ to: b.target, from: n.id, at: b.at, z: b.z, load: b.load, via: "bearing", concentrated: n.concentrated, hops: 1, through: [] });
      }
      continue;
    }
    if (n.kind !== "span") continue;
    const length = Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y);
    const total = n.ownLoad;
    applied = addForces(applied, total);
    initSpan(n);
    if (isZero(total)) continue;
    if (n.continuous && n.continuous.pieces.length > 0) {
      const pieces = n.continuous.pieces.filter((x) => x.to - x.from > 1e-6);
      // Each stretch in parts between supports, so a part that lifts a support can be told from one that loads it.
      const stations = [0, ...n.continuous.between.map((b) => b.station), length];
      const parts = pieces.map((x) => {
        const cuts = [x.from, ...stations.filter((s) => s > x.from + 1e-6 && s < x.to - 1e-6), x.to];
        return cuts.slice(1).map((to, i) => ({ from: cuts[i] as number, to, load: scaleForces(x.load, (to - (cuts[i] as number)) / (x.to - x.from)) }));
      });
      const shares = continuousShares(stations, parts.flat());
      if (shares) {
        let at = 0;
        for (const own of parts) share(n, own.map((x) => ({ k: shares[at++] as readonly number[], load: x.load })), true, 0, []);
        continue;
      }
      find(`cont:${n.id}`, { code: "continuous-not-solved", severity: "error", ids: [n.id], at: n.a, z: n.baseZ, message: `${n.label} is continuous, and its reactions can't be worked out from its supports: it is carried as a simple span between its ends. Check its bearings.` });
    }
    // Statics: the end b takes the load's moment about a over the span; a takes the rest.
    const toB = n.allToA || length < 1e-9 ? NO_FORCE : scaleForces(total, n.ownAt / length);
    const toA = addForces(total, scaleForces(toB, -1));
    const r = spanR.get(n.id) as { a: CaseForces; b: CaseForces };
    r.a = addForces(r.a, toA);
    r.b = addForces(r.b, toB);
    send(n, 0, toA, 0, []);
    send(n, 1, toB, 0, []);
  }


  function send(n: SpanNode, end: 0 | 1, load: CaseForces, hops: number, through: readonly WallPass[], least?: CaseForces) {
    const to = n.allToA && end === 1 ? n.supports[0] : n.supports[end];
    const at = n.seats?.[end].at ?? (end === 0 ? n.a : n.b);
    push({ to, from: n.id, at, z: n.seats?.[end].z ?? n.baseZ, load, least, via: n.allToA ? "ridge_board" : n.vias[end], concentrated: !!n.concentrated, hops: hops + 1, through });
  }

  /** Put a load on a continuous member's supports by their shares of it. */
  function share(n: SpanNode, parts: readonly { readonly k: readonly number[]; readonly load: CaseForces; readonly least?: CaseForces | undefined }[], own: boolean, hops: number, through: readonly WallPass[]) {
    const r = spanR.get(n.id) as { a: CaseForces; b: CaseForces };
    const between = n.continuous?.between ?? [];
    const first = parts[0]?.k ?? [];
    const lift = liftR.get(n.id) ?? first.map(() => NO_FORCE);
    liftR.set(n.id, lift);
    first.forEach((_, i) => {
      // A restraint can reverse the sign of an incoming load. Maximise
      // and minimise each original patch before adding up its reactions.
      const extreme = (upper: boolean) => parts.reduce((sum, x) => {
        const k = x.k[i] as number;
        if (x.least) return addForces(sum, scaleForces((k >= 0) === upper ? x.load : x.least, k));
        const share = upper ? heaviestShare(x.load, k, own) : scaleForces(heaviestShare(x.load, -k, own), -1);
        return addForces(sum, share);
      }, NO_FORCE);
      const minimum = extreme(false);
      lift[i] = addForces(lift[i] as CaseForces, minimum);
      const part = heaviest ? extreme(true) : parts.reduce((sum, x) => addForces(sum, scaleForces(x.load, x.k[i] as number)), NO_FORCE);
      const least = heaviest ? minimum : undefined;
      if (i === 0) { r.a = addForces(r.a, part); send(n, 0, part, hops, through, least); return; }
      const mid = between[i - 1];
      if (!mid) { r.b = addForces(r.b, part); send(n, 1, part, hops, through, least); return; }
      const had = betweenR.get(n.id) as CaseForces[];
      had[i - 1] = addForces(had[i - 1] as CaseForces, part);
      const t = mid.station / (Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y) || 1);
      push({ to: mid.target, from: n.id, at: mid.at ?? lerp(n.a, n.b, t), z: mid.z ?? n.baseZ, load: part, least, via: mid.via, concentrated: !!n.concentrated, hops: hops + 1, through });
    });
  }

  for (let p = queue.take(); p; p = queue.take()) {
    const prior = p.route ?? [];
    const loop = p.to.kind === "node" && prior.includes(p.to.id);
    route = p.to.kind === "node" ? [...prior, p.to.id] : prior;
    if (loop || p.hops > MAX_HOPS) {
      find(`cycle:${p.from}`, { code: "transfer-cycle", severity: "error", ids: [p.from], at: p.at, z: p.z, message: `The supports loop (${labelOf(p.from)} is carried, through others, by itself): its load reaches no foundation. Check what each member bears on.` });
      land({ ...p, to: { kind: "missing", why: "the supports loop" } });
    } else land(p);
    queue.landed(p.to);
  }

  function land(p: Packet) {
    const t = p.to;
    if (t.kind === "foundation") {
      const had = terminal.foundation.get(t.id) ?? { load: NO_FORCE, from: new Set<string>() };
      had.load = addForces(had.load, p.load);
      had.from.add(p.from);
      terminal.foundation.set(t.id, had);
      edge(p.from, t.id, "foundation", p.at, p.z, p.load, p.via);
      return;
    }
    if (t.kind === "handoff") {
      const had = terminal.handoff.get(t.id) ?? { load: NO_FORCE, from: new Set<string>() };
      had.load = addForces(had.load, p.load);
      had.from.add(p.from);
      terminal.handoff.set(t.id, had);
      edge(p.from, t.id, "handoff", p.at, p.z, p.load, p.via);
      find(`handoff:${t.id}`, { code: "handoff-not-carried", severity: "warning", ids: [t.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} bears on ${labelOf(t.id)}, which this transfer does not carry further: carry its reaction in that member's own analysis (struct.load_path does not take wood reactions).` });
      return;
    }
    if (t.kind === "missing") {
      // One row per place a member or wall loses its load, however many loads arrive there.
      const key = `${p.from}|${t.why}|${Math.round(p.at.x)}|${Math.round(p.at.y)}`;
      const had = missingAt.get(key);
      if (had) had.load = addForces(had.load, p.load);
      else {
        const row = { from: p.from, at: p.at, z: p.z, load: p.load, why: t.why };
        missingAt.set(key, row);
        missing.push(row);
      }
      edge(p.from, "nothing", "missing", p.at, p.z, p.load, p.via);
      const fromWall = byId.get(p.from)?.kind === "wall";
      find(`missing:${p.from}:${t.why}`, {
        code: fromWall ? "discontinuous-wall" : "missing-support", severity: "error", ids: [p.from], at: p.at, z: p.z,
        message: fromWall
          ? `Bearing wall ${labelOf(p.from)} has nothing under it at ${where(p.at)}: ${t.why}. Its load stops there; add a wall, beam or footing under it, or stop carrying load on it.`
          : `${labelOf(p.from)} delivers its load at ${where(p.at)} to no support: ${t.why}.`,
      });
      propose(`support:${p.from}:${Math.round(p.at.x / 100)},${Math.round(p.at.y / 100)}`, { kind: "support", in: p.from, at: p.at, z: p.z, load: p.load, reason: `nothing carries ${labelOf(p.from)} here: ${t.why}` });
      return;
    }
    let n = byId.get(t.id);
    if (!n) {
      n = graph.member?.(t.id) ?? graph.wall?.(t.id) ?? undefined;
      if (n) byId.set(n.id, n);
      if (n?.kind === "span") initSpan(n);
    }
    if (!n || n.kind === "truss") {
      land({ ...p, to: { kind: "missing", why: n ? `it is truss ${n.label}, which carries only what its supplier designed it for` : `it names ${t.id}, which the transfer does not include` } });
      return;
    }
    edge(p.from, n.id, n.kind, p.at, p.z, p.load, p.via);
    if (n.kind === "span") landOnSpan(n, p);
    else if (n.kind === "wall") landOnWall(n, p);
    else landOnPost(n, p);
  }

  function landOnSpan(n: SpanNode, p: Packet) {
    const { s, length } = stationOn(n.a, n.b, p.at);
    const [before, past] = n.overhang ?? [0, 0];
    const station = Math.min(Math.max(s, -before), length + past);
    (spanIn.get(n.id) as PointLoadIn[]).push({ from: p.from, station, load: p.load, via: p.via, ...(p.least && { least: p.least }) });
    const r = spanR.get(n.id) as { a: CaseForces; b: CaseForces };
    if (n.allToA || length < 1e-9) {
      r.a = addForces(r.a, p.load);
      send(n, 0, p.load, p.hops, p.through, p.least);
      return;
    }
    const shares = n.continuous ? continuousShares([0, ...n.continuous.between.map((b) => b.station), length], [{ at: station }]) : null;
    if (shares) {
      share(n, [{ k: shares[0] as readonly number[], load: p.load, least: p.least }], false, p.hops, p.through);
      return;
    }
    if (n.continuous) find(`cont:${n.id}`, { code: "continuous-not-solved", severity: "error", ids: [n.id], at: n.a, z: n.baseZ, message: `Check the supports of ${n.label}. Its point loads could only be carried as a simple span.` });
    const toB = scaleForces(p.load, station / length);
    const toA = scaleForces(p.load, 1 - station / length);
    r.a = addForces(r.a, toA);
    r.b = addForces(r.b, toB);
    send(n, 0, toA, p.hops, p.through, p.least && scaleForces(p.least, 1 - station / length));
    send(n, 1, toB, p.hops, p.through, p.least && scaleForces(p.least, station / length));
  }

  function landOnWall(n: WallNode, p: Packet) {
    const { s, length } = stationOn(n.a, n.b, p.at);
    const [before, past] = n.reach ?? [0, 0];
    if (s < -before - WALL_END_SLACK_MM || s > length + past + WALL_END_SLACK_MM) {
      find(`end:${n.id}:${p.from}`, { code: "off-wall-end", severity: "warning", ids: [n.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} lands ${fmt.length(s < 0 ? -s : s - length)} past the end of wall ${n.label}: check that it bears on the wall.` });
    }
    const station = Math.min(Math.max(s, 0), length);
    (wallIn.get(n.id) ?? wallIn.set(n.id, []).get(n.id) as PointLoadIn[]).push({ from: p.from, station, load: p.load, via: p.via });
    wallReceived.set(n.id, addForces(wallReceived.get(n.id) ?? NO_FORCE, p.load));
    const fromNode = byId.get(p.from);
    const opening = n.openings.find((o) => station > o.u0 + 1e-6 && station < o.u1 - 1e-6);
    // A stud pack under it: within the pack's width, or close enough that the pack was meant for it.
    let near: { k: WallPack; off: number } | undefined;
    if (p.concentrated && !opening) {
      for (const k of n.packs ?? []) {
        const off = Math.abs(station - (k.u0 + k.u1) / 2);
        if (off <= (k.u1 - k.u0) / 2 + PACK_REACH_MM && (!near || off < near.off)) near = { k, off };
      }
    }
    if (near) {
      const key = `${n.id}/${near.k.id}`;
      let packIn = packsByWall.get(n.id);
      if (!packIn) {
        packIn = new Map<string, PackLoad>();
        packsByWall.set(n.id, packIn);
      }
      const had = packIn.get(near.k.id) ?? { pack: near.k, load: NO_FORCE, from: new Set<string>(), offset: 0, width: null };
      had.load = addForces(had.load, p.load);
      had.from.add(p.from);
      had.offset = Math.max(had.offset, near.off);
      if (fromNode?.kind === "span" && fromNode.widthMm) had.width = Math.min(had.width ?? Infinity, fromNode.widthMm);
      packIn.set(near.k.id, had);
      const half = (near.k.u1 - near.k.u0) / 2;
      if (near.off > half + 1e-6) find(`offpack:${key}:${p.from}`, { code: "off-pack", severity: "error", ids: [n.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} lands ${fmt.length(near.off - half)} beyond the edge of stud pack ${near.k.label} in wall ${n.label}: move the pack to ${fmt.length(station)} from the wall's start.` });
      else if (near.off > half / 3) find(`offpack:${key}:${p.from}`, { code: "off-pack", severity: "warning", ids: [n.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} lands ${fmt.length(near.off)} off the centre of stud pack ${near.k.label} in wall ${n.label}: its plies don't share the load evenly. Centre the pack at ${fmt.length(station)} from the wall's start.` });
    } else if (p.concentrated && !opening && fromNode?.kind === "wall") {
      find(`above:${n.id}:${p.from}`, { code: "concentrated-from-above", severity: "warning", ids: [n.id, p.from], at: p.at, z: p.z, message: `Wall ${labelOf(p.from)} puts concentrated loads (its stud packs' and its headers' jambs) on wall ${n.label} with no stud pack under them: carry each one down, with solid blocking through the floor.` });
      propose(`post:${n.id}:${Math.round(station)}`, { kind: "post", in: n.id, at: p.at, z: n.baseZ, load: p.load, reason: `a concentrated load carried down from wall ${labelOf(p.from)} on wall ${n.label}` });
    }
    if (p.concentrated && !opening && fromNode?.kind !== "wall" && !near) {
      find(`conc:${n.id}:${p.from}`, { code: "concentrated-on-wall", severity: "warning", ids: [n.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} puts a concentrated load on wall ${n.label} at ${fmt.length(station)} from its start: it needs a post or stud pack under it, carried down to the foundation.` });
      propose(`post:${n.id}:${Math.round(station)}`, { kind: "post", in: n.id, at: p.at, z: n.baseZ, load: p.load, reason: `a concentrated load from ${labelOf(p.from)} on wall ${n.label}` });
    }
    if (opening) {
      // The header spans jamb to jamb: lever rule.
      const span = opening.u1 - opening.u0;
      const k = (station - opening.u0) / span;
      const r0 = scaleForces(p.load, 1 - k);
      const r1 = scaleForces(p.load, k);
      const byWall = headers.get(n.id) ?? headers.set(n.id, new Map()).get(n.id) as Map<string, { label: string; spanMm: number; loads: PointLoadIn[]; r0: CaseForces; r1: CaseForces }>;
      const h = byWall.get(opening.id) ?? { label: opening.label, spanMm: span, loads: [], r0: NO_FORCE, r1: NO_FORCE };
      h.loads.push({ from: p.from, station: station - opening.u0, load: p.load, via: p.via });
      h.r0 = addForces(h.r0, r0);
      h.r1 = addForces(h.r1, r1);
      byWall.set(opening.id, h);
      if (p.concentrated) {
        find(`over:${n.id}:${opening.id}:${p.from}`, { code: "concentrated-over-opening", severity: "warning", ids: [n.id, opening.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} puts a concentrated load over opening ${opening.label} in wall ${n.label}: its header must be designed for the point load, or a post added.` });
        propose(`header:${n.id}:${opening.id}`, { kind: "header", in: n.id, at: p.at, z: n.baseZ, load: p.load, reason: `design the header over ${opening.label} for the point load from ${labelOf(p.from)}, or add a post` });
      }
      down(n, lerp(n.a, n.b, length > 0 ? opening.u0 / length : 0), r0, p, true, "header", leave(n, opening.u0, r0, p), p.least && scaleForces(p.least, 1 - k));
      down(n, lerp(n.a, n.b, length > 0 ? opening.u1 / length : 0), r1, p, true, "header", leave(n, opening.u1, r1, p), p.least && scaleForces(p.least, k));
      return;
    }
    down(n, lerp(n.a, n.b, length > 0 ? station / length : 0), p.load, p, p.concentrated, "bearing", leave(n, station, p.load, p));
  }

  /** Record a load leaving a wall at `station`, and give back the walls it has now come through. */
  function leave(n: WallNode, station: number, load: CaseForces, p: Packet): readonly WallPass[] {
    (wallLeaving.get(n.id) ?? wallLeaving.set(n.id, []).get(n.id) as WallLeaving[]).push({ station, load, through: p.through });
    return [...p.through, { wallId: n.id, station }];
  }

  function landOnPost(n: PostNode, p: Packet) {
    postLoad.set(n.id, addForces(postLoad.get(n.id) ?? NO_FORCE, p.load));
    down(n, n.at, p.load, p, true, "post", p.through);
  }

  function down(n: WallNode | PostNode, at: Vec2, load: CaseForces, p: Packet, concentrated: boolean, via: TransferVia, through: readonly WallPass[], least = p.least) {
    const shares = graph.below(n, at);
    if (shares.length === 0) {
      push({ to: { kind: "missing", why: "nothing is under it" }, from: n.id, at, z: n.baseZ, load, via, concentrated, hops: p.hops + 1, through });
      return;
    }
    for (const sh of shares) {
      const part = scaleForces(load, sh.share);
      const target = sh.target;
      const below = target.kind === "node" ? byId.get(target.id) : undefined;
      if (n.kind === "wall" && below?.kind === "span") {
        find(`onspan:${n.id}:${below.setId}`, { code: "wall-on-span", severity: "warning", ids: [n.id, below.id], at, z: n.baseZ, message: `Bearing wall ${n.label} stands on framing between that framing's supports (${below.label} and others carry it as point loads): check those members for the wall's load, or put the wall over a wall or beam.` });
      }
      if (n.kind === "post" && below?.kind === "span" && Math.min(Math.hypot(at.x - below.a.x, at.y - below.a.y), Math.hypot(at.x - below.b.x, at.y - below.b.y)) > SUPPORT_SLACK_MM) {
        find(`postonspan:${n.id}`, { code: "post-on-span", severity: "warning", ids: [n.id, below.id], at, z: n.baseZ, message: `Post ${n.label} stands on ${below.label} between its supports: a concentrated load on a floor member. Carry the post down to a wall, beam or footing (blocking under it), or design ${below.label} for it.` });
        propose(`post:${n.id}`, { kind: "post", in: below.id, at, z: n.baseZ, load: part, reason: `carry post ${n.label} down through the floor to a support` });
      }
      if (concentrated && sh.via === "through_floor") propose(`blocking:${n.id}:${Math.round(at.x)},${Math.round(at.y)}`, { kind: "blocking", in: n.id, at, z: n.baseZ, load: part, reason: `solid blocking or squash blocks through the floor under ${n.label}, so its concentrated load doesn't bear on the rim or sheathing alone` });
      push({ to: target, from: n.id, at: sh.at ?? at, z: n.baseZ, load: part, least: least && scaleForces(least, sh.share), via: sh.via, concentrated, hops: p.hops + 1, through });
    }
  }

  const result = (m: Map<string, { load: CaseForces; from: Set<string> }>): TerminalResult[] =>
    [...m].map(([id, v]) => ({ id, label: labelOf(id), load: v.load, from: [...v.from].sort() })).sort((a, b) => a.id.localeCompare(b.id));
  const sum = (xs: readonly CaseForces[]) => xs.reduce(addForces, NO_FORCE);
  const foundations = result(terminal.foundation);
  const handoffs = result(terminal.handoff);
  const atFoundations = sum(foundations.map((f) => f.load));
  const handedOff = sum(handoffs.map((f) => f.load));
  const missed = sum(missing.map((f) => f.load));
  const spans: SpanResult[] = [];
  const walls: WallResult[] = [];
  const posts: TerminalResult[] = [];
  for (const n of byId.values()) {
    if (n.kind === "span") {
      const length = Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y);
      const r = spanR.get(n.id) as { a: CaseForces; b: CaseForces };
      spans.push({ id: n.id, label: n.label, setId: n.setId, role: n.role, spanMm: length, applied: n.ownLoad, uniform: length > 0 ? scaleForces(n.ownLoad, 1 / length) : NO_FORCE, pointLoads: spanIn.get(n.id) ?? [], reactionA: r.a, reactionB: r.b, supports: n.supports, between: (n.continuous?.between ?? []).map((b, i) => ({ station: b.station, target: b.target, reaction: betweenR.get(n.id)?.[i] ?? NO_FORCE })) });
      const lifts = liftR.get(n.id);
      if (lifts) {
        const at = (i: number) => (i === 0 ? 0 : i === lifts.length - 1 ? length : (n.continuous?.between[i - 1]?.station ?? 0));
        const total = [r.a, ...(betweenR.get(n.id) ?? []), r.b];
        lifts.forEach((up, i) => {
          const net = (total[i] as CaseForces).dead + up.floor_live + Math.min(up.roof_live, up.snow);
          const target = i === 0 ? n.supports[0] : i === lifts.length - 1 ? n.supports[1] : n.continuous?.between[i - 1]?.target;
          const pattern = up.snow < up.roof_live
            ? `under partial snow load${up.floor_live < 0 ? " and floor live load" : ""}`
            : `when live load is on ${n.overhang ? "its cantilever" : "another span"} only`;
          if (net < -1) find(`lift:${n.id}:${i}`, { code: "end-lifts", severity: "warning", ids: [n.id], at: lerp(n.a, n.b, length > 0 ? at(i) / length : 0), z: n.baseZ, message: `${n.label} lifts off ${target && target.kind !== "missing" ? labelOf(target.id) : "its support"} ${pattern} (${fmt.force(-net)} net, with its dead load on): it needs a connection there that holds it down, and what is under it must have that weight.` });
        });
      }
      const ends: readonly (readonly [string, CaseForces])[] = lifts ? [] : [["start", r.a], ["end", r.b], ...(betweenR.get(n.id) ?? []).map((x, i) => [`interior support ${i + 1}`, x] as const)];
      for (const [which, x] of ends) {
        const live = Math.min(x.floor_live, 0) + Math.min(x.roof_live, x.snow, 0);
        if (x.dead + live < -1) find(`lift:${n.id}:${which}`, { code: "end-lifts", severity: "warning", ids: [n.id], at: which === "end" ? n.b : n.a, z: n.baseZ, message: `${n.label} lifts at its ${which} under its stated loads (${fmt.force(-(x.dead + live))} net): it needs a connection that holds it down, and what is under it must have that weight.` });
      }
    } else if (n.kind === "wall") {
      const hs = [...(headers.get(n.id) ?? new Map<string, { label: string; spanMm: number; loads: PointLoadIn[]; r0: CaseForces; r1: CaseForces }>())].map(([openingId, h]): HeaderResult => ({ openingId, label: h.label, spanMm: h.spanMm, pointLoads: h.loads, reactions: [h.r0, h.r1] }));
      walls.push({ id: n.id, label: n.label, received: wallReceived.get(n.id) ?? NO_FORCE, packs: [...packsByWall.get(n.id)?.values() ?? []].map((x) => ({ wallId: n.id, packId: x.pack.id, label: x.pack.label, load: x.load, from: [...x.from].sort(), offsetMm: x.offset, bearingWidthMm: x.width })), leaving: wallLeaving.get(n.id) ?? [], pointLoads: wallIn.get(n.id) ?? [], headers: hs });
    } else if (n.kind === "post") {
      posts.push({ id: n.id, label: n.label, load: postLoad.get(n.id) ?? NO_FORCE, from: [] });
    }
  }
  const residual = byCase(c => {
    const delta = applied[c] - (atFoundations[c] + handedOff[c] + missed[c]);
    return Math.abs(delta) < 1e-8 ? 0 : delta;
  });
  const severity = (f: TransferFinding) => (f.severity === "error" ? 0 : 1);
  return {
    spans, walls, posts, trusses: graph.nodes.filter((n): n is TrussNode => n.kind === "truss"), foundations, handoffs, missing,
    edges: [...edges.values()],
    findings: [...findings.values()].sort((a, b) => severity(a) - severity(b) || a.code.localeCompare(b.code) || a.message.localeCompare(b.message)),
    proposals: [...proposals.values()],
    equilibrium: { applied, atFoundations, handedOff, missing: missed, residual },
  };
}
