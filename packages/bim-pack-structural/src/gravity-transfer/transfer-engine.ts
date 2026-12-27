// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";

/**
 * Residential gravity load transfer: the pure engine.
 *
 * The graph is spans (joists, rafters, headers, girders, ridge beams: each
 * simply supported between two bearings), walls (bearing walls, with their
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
 * It sizes nothing and checks no capacity. Each case is carried on its own;
 * no load combination is formed. Everything here is geometric bearing: a
 * transfer is verified only when an engineer's review says so (the model
 * reader marks it).
 */

export const TRANSFER_CASES = ["dead", "floor_live", "roof_live", "snow"] as const;
export type TransferCase = (typeof TRANSFER_CASES)[number];
/** Newtons (or N/mm for a line load) by case. */
export type CaseForces = Readonly<Record<TransferCase, number>>;

export const NO_FORCE: CaseForces = { dead: 0, floor_live: 0, roof_live: 0, snow: 0 };
export const addForces = (a: CaseForces, b: CaseForces): CaseForces => ({ dead: a.dead + b.dead, floor_live: a.floor_live + b.floor_live, roof_live: a.roof_live + b.roof_live, snow: a.snow + b.snow });
export const scaleForces = (a: CaseForces, k: number): CaseForces => ({ dead: a.dead * k, floor_live: a.floor_live * k, roof_live: a.roof_live * k, snow: a.snow * k });
/** Every case added: a size of the load, never a load combination. */
export const forceSum = (a: CaseForces): number => a.dead + a.floor_live + a.roof_live + a.snow;
const isZero = (a: CaseForces) => TRANSFER_CASES.every((c) => Math.abs(a[c]) < 1e-9);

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
  /** Its own load by case, N: the stated area loads (`loadIds`) over its net tributary area. */
  readonly ownLoad: CaseForces;
  /** Where that load's centroid is, mm from `a` along the span (it can be past an end: an overhang). */
  readonly ownAt: number;
  readonly loadIds: readonly string[];
  /** A rafter on a ridge board: its tributary load goes to its low bearing (the ties take the thrust). */
  readonly allToA?: boolean;
  /** Its end reactions are concentrated loads on what carries them (a girder, a header, a ridge beam). */
  readonly concentrated?: boolean;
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
}

export interface PostNode {
  readonly kind: "post";
  readonly id: string;
  readonly label: string;
  readonly setId: string;
  readonly at: Vec2;
  readonly baseZ: number;
  readonly topZ: number;
}

export type TransferNode = SpanNode | WallNode | PostNode;

/** What carries a load leaving a wall or post at a point: one target, or a few sharing it (shares add to 1). */
export type BelowResolver = (node: WallNode | PostNode, at: Vec2) => readonly { readonly target: Target; readonly share: number; readonly via: TransferVia }[];

export interface TransferGraph {
  readonly nodes: readonly TransferNode[];
  readonly foundations: ReadonlyMap<string, string>;
  readonly handoffs: ReadonlyMap<string, string>;
  readonly below: BelowResolver;
  /** A wall a load reaches that is not in `nodes`: made when first reached. */
  readonly wall?: (id: string) => WallNode | null;
}

export interface TransferFormat {
  readonly force: (n: number) => string;
  readonly length: (mm: number) => string;
}

export interface PointLoadIn {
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
  readonly kind: "post" | "header" | "support";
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
  readonly to: Target;
  readonly from: string;
  readonly at: Vec2;
  readonly z: number;
  readonly load: CaseForces;
  readonly via: TransferVia;
  /** Concentrated where it lands: a girder's, header's or ridge beam's reaction, a post's load, or a jamb's. */
  readonly concentrated: boolean;
  readonly hops: number;
  /** The walls it came down through, highest first: a load passed on by a wall, floor member or post keeps them. */
  readonly through: readonly WallPass[];
}

/** More hops than this is a loop in the supports (A on B on A). */
const MAX_HOPS = 64;
/** A post this close to a member's bearing stands on the support, not on the member's span. */
const SUPPORT_SLACK_MM = 150;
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

const kindOfNode = (n: TransferNode): "span" | "wall" | "post" => n.kind;

export function solveTransfer(graph: TransferGraph, fmt: TransferFormat): TransferResult {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const spanIn = new Map<string, PointLoadIn[]>();
  const spanR = new Map<string, { a: CaseForces; b: CaseForces }>();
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

  const labelOf = (id: string) => byId.get(id)?.label ?? graph.foundations.get(id) ?? graph.handoffs.get(id) ?? id;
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
  const queue: Packet[] = [];
  const push = (p: Packet) => { if (!isZero(p.load)) queue.push(p); };

  for (const n of graph.nodes) {
    if (n.kind !== "span") continue;
    const length = Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y);
    const total = n.ownLoad;
    applied = addForces(applied, total);
    spanIn.set(n.id, []);
    spanR.set(n.id, { a: NO_FORCE, b: NO_FORCE });
    if (isZero(total)) continue;
    // Statics: the end b takes the load's moment about a over the span; a takes the rest.
    const toB = n.allToA || length < 1e-9 ? NO_FORCE : scaleForces(total, n.ownAt / length);
    const toA = addForces(total, scaleForces(toB, -1));
    const r = spanR.get(n.id) as { a: CaseForces; b: CaseForces };
    r.a = addForces(r.a, toA);
    r.b = addForces(r.b, toB);
    send(n, 0, toA, 0, []);
    send(n, 1, toB, 0, []);
  }

  function send(n: SpanNode, end: 0 | 1, load: CaseForces, hops: number, through: readonly WallPass[]) {
    const to = n.allToA && end === 1 ? n.supports[0] : n.supports[end];
    const at = end === 0 ? n.a : n.b;
    push({ to, from: n.id, at, z: n.baseZ, load, via: n.allToA ? "ridge_board" : n.vias[end], concentrated: !!n.concentrated, hops: hops + 1, through });
  }

  const order = (p: Packet) => {
    if (p.to.kind !== "node") return -Infinity;
    const n = byId.get(p.to.id);
    return n ? n.topZ : -Infinity;
  };

  while (queue.length > 0) {
    // The packet bound for the highest node next.
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (order(queue[i] as Packet) > order(queue[best] as Packet)) best = i;
    const p = queue.splice(best, 1)[0] as Packet;
    if (p.hops > MAX_HOPS) {
      find(`cycle:${p.from}`, { code: "transfer-cycle", severity: "error", ids: [p.from], at: p.at, z: p.z, message: `The supports loop (${labelOf(p.from)} is carried, through others, by itself): its load reaches no foundation. Check what each member bears on.` });
      land({ ...p, to: { kind: "missing", why: "the supports loop" } });
      continue;
    }
    land(p);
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
      const w = graph.wall?.(t.id);
      if (w) byId.set(w.id, (n = w));
    }
    if (!n) {
      land({ ...p, to: { kind: "missing", why: `it names ${t.id}, which the transfer does not include` } });
      return;
    }
    edge(p.from, n.id, kindOfNode(n), p.at, p.z, p.load, p.via);
    if (n.kind === "span") landOnSpan(n, p);
    else if (n.kind === "wall") landOnWall(n, p);
    else landOnPost(n, p);
  }

  function landOnSpan(n: SpanNode, p: Packet) {
    const { s, length } = stationOn(n.a, n.b, p.at);
    const station = Math.min(Math.max(s, 0), length);
    (spanIn.get(n.id) as PointLoadIn[]).push({ from: p.from, station, load: p.load, via: p.via });
    const r = spanR.get(n.id) as { a: CaseForces; b: CaseForces };
    if (n.allToA || length < 1e-9) {
      r.a = addForces(r.a, p.load);
      send(n, 0, p.load, p.hops, p.through);
      return;
    }
    const toB = scaleForces(p.load, station / length);
    const toA = scaleForces(p.load, 1 - station / length);
    r.a = addForces(r.a, toA);
    r.b = addForces(r.b, toB);
    send(n, 0, toA, p.hops, p.through);
    send(n, 1, toB, p.hops, p.through);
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
    if (p.concentrated && !opening && fromNode?.kind !== "wall") {
      find(`conc:${n.id}:${p.from}`, { code: "concentrated-on-wall", severity: "warning", ids: [n.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} puts a concentrated load on wall ${n.label} at ${fmt.length(station)} from its start: it needs a post or stud pack under it, carried down to the foundation. Not checked here.` });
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
        find(`over:${n.id}:${opening.id}:${p.from}`, { code: "concentrated-over-opening", severity: "warning", ids: [n.id, opening.id, p.from], at: p.at, z: p.z, message: `${labelOf(p.from)} puts a concentrated load over opening ${opening.label} in wall ${n.label}: its header must be designed for the point load, or a post added. Not checked here.` });
        propose(`header:${n.id}:${opening.id}`, { kind: "header", in: n.id, at: p.at, z: n.baseZ, load: p.load, reason: `design the header over ${opening.label} for the point load from ${labelOf(p.from)}, or add a post` });
      }
      down(n, lerp(n.a, n.b, length > 0 ? opening.u0 / length : 0), r0, p, true, "header", leave(n, opening.u0, r0, p));
      down(n, lerp(n.a, n.b, length > 0 ? opening.u1 / length : 0), r1, p, true, "header", leave(n, opening.u1, r1, p));
      return;
    }
    down(n, lerp(n.a, n.b, length > 0 ? station / length : 0), p.load, p, p.concentrated && fromNode?.kind !== "wall", "bearing", leave(n, station, p.load, p));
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

  function down(n: WallNode | PostNode, at: Vec2, load: CaseForces, p: Packet, concentrated: boolean, via: TransferVia, through: readonly WallPass[]) {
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
        find(`onspan:${n.id}:${below.setId}`, { code: "wall-on-span", severity: "warning", ids: [n.id, below.id], at, z: n.baseZ, message: `Bearing wall ${n.label} stands on the floor framing between its supports (${below.label} and others carry it as point loads): check those members for the wall's load, or put the wall over a wall or beam.` });
      }
      if (n.kind === "post" && below?.kind === "span" && Math.min(Math.hypot(at.x - below.a.x, at.y - below.a.y), Math.hypot(at.x - below.b.x, at.y - below.b.y)) > SUPPORT_SLACK_MM) {
        find(`postonspan:${n.id}`, { code: "post-on-span", severity: "warning", ids: [n.id, below.id], at, z: n.baseZ, message: `Post ${n.label} stands on ${below.label} between its supports: a concentrated load on a floor member. Carry the post down to a wall, beam or footing (blocking under it), or design ${below.label} for it.` });
        propose(`post:${n.id}`, { kind: "post", in: below.id, at, z: n.baseZ, load: part, reason: `carry post ${n.label} down through the floor to a support` });
      }
      push({ to: target, from: n.id, at, z: n.baseZ, load: part, via: sh.via, concentrated, hops: p.hops + 1, through });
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
      spans.push({ id: n.id, label: n.label, setId: n.setId, role: n.role, spanMm: length, applied: n.ownLoad, uniform: length > 0 ? scaleForces(n.ownLoad, 1 / length) : NO_FORCE, pointLoads: spanIn.get(n.id) ?? [], reactionA: r.a, reactionB: r.b, supports: n.supports });
    } else if (n.kind === "wall") {
      const hs = [...(headers.get(n.id) ?? new Map<string, { label: string; spanMm: number; loads: PointLoadIn[]; r0: CaseForces; r1: CaseForces }>())].map(([openingId, h]): HeaderResult => ({ openingId, label: h.label, spanMm: h.spanMm, pointLoads: h.loads, reactions: [h.r0, h.r1] }));
      walls.push({ id: n.id, label: n.label, received: wallReceived.get(n.id) ?? NO_FORCE, leaving: wallLeaving.get(n.id) ?? [], pointLoads: wallIn.get(n.id) ?? [], headers: hs });
    } else {
      posts.push({ id: n.id, label: n.label, load: postLoad.get(n.id) ?? NO_FORCE, from: [] });
    }
  }
  const residual = addForces(applied, scaleForces(addForces(addForces(atFoundations, handedOff), missed), -1));
  const severity = (f: TransferFinding) => (f.severity === "error" ? 0 : 1);
  return {
    spans, walls, posts, foundations, handoffs, missing,
    edges: [...edges.values()],
    findings: [...findings.values()].sort((a, b) => severity(a) - severity(b) || a.code.localeCompare(b.code) || a.message.localeCompare(b.message)),
    proposals: [...proposals.values()],
    equilibrium: { applied, atFoundations, handedOff, missing: missed, residual },
  };
}
