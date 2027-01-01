// SPDX-License-Identifier: Apache-2.0
import type { BimElement, Vec2 } from "@permitzip/bim-kernel";
import { ownWeightId } from "../gravity-transfer/steel-on-path";
import { gravityTransferOf, type GravityTransferRead } from "../gravity-transfer/transfer-from-model";
import { continuousShares, addForces, byCase, forceSum, isZero, NO_FORCE, scaleForces, TRANSFER_CASES, type AppliedLoad, type CaseForces, type TransferCase, type WallNode, type WallResult } from "../gravity-transfer/transfer-engine";
import { combine, loadCombinations, type Asce7Edition, type DesignMethod, type LoadCase, type LoadCombination } from "../wood-member/load-combinations";
import type { FramingOpeningInput } from "../wood-framing/wall-framing-members";
import { IN_LINE_IN } from "./cfs-track";
import type { CfsWallMember } from "./cfs-wall-members";
import { cfsWallFramingIndex } from "./cfs-wall-settings";

/**
 * What the gravity path brings to a steel wall, stud by stud. The path gives
 * every load on the wall by case and where it lands. Here each one goes to the
 * stud in line with it, or to the two either side as a simple lever along the
 * top track, which is then checked for bending there. Over an opening the
 * cripples carry it to the header, and the header to the jacks. Nothing is
 * spread along the wall.
 *
 * A wall on a wall is read the same way first, so what reaches the lower one
 * comes down at the upper one's own studs and jacks and not where its rafters
 * happen to be. The sums are the path's: a load moves along the wall by less
 * than a stud space and is never made or lost.
 *
 * Loads stay by case until the last step. There each member takes the worst of
 * the ASCE 7 combinations, down and up.
 */

type Elements = Readonly<Record<string, BimElement>>;
const IN = 25.4;
const LBF = 4.4482216152605;
const CASE: Readonly<Record<TransferCase, LoadCase>> = { dead: "D", floor_live: "L", roof_live: "Lr", snow: "S", wind_down: "W", wind_up: "Wu" };
const PATTERN: readonly TransferCase[] = ["floor_live", "roof_live", "snow"];
/** Nearer than this to its neighbour, a stud holds the track at the same place. */
const SAME_PLACE_MM = 2;
/** A header this close under the top track carries what lands on the track over it. */
const HEADER_AT_TRACK_MM = 3;

export interface WallLaid { readonly members: readonly CfsWallMember[]; readonly openings: readonly FramingOpeningInput[]; readonly complete: boolean }
/** Lays out a steel wall from the model. Passed in, since the wall's own read asks for its loads here. */
export type LayWall = (elements: Elements, set: BimElement) => WallLaid | null;

/** What a load on a wall is from: a floor or roof member (or anything else the path carries), a wall over it, or its own weight. */
export type ArrivalKind = "framing" | "wall_above" | "own_weight" | "live_on_some_spans";
export interface Arrival { readonly from: string; readonly kind: ArrivalKind; readonly mm: number; readonly load: CaseForces }

interface Point { readonly mm: number; readonly load: CaseForces }
export interface Shared {
  /** On each upright that starts at the bottom track, and each cripple over a header. */
  readonly members: ReadonlyMap<string, CaseForces>;
  readonly headers: ReadonlyMap<string, readonly Point[]>;
  /** Where the top track is held up, mm along the wall. */
  readonly held: readonly number[];
  readonly pastEnd: readonly Arrival[];
  /** What the track itself carries: not what goes straight into a header under it. */
  readonly onTrack: readonly Arrival[];
  /** Over an opening whose header is clear of the track and has no cripples between. */
  readonly overGap: readonly { readonly openingId: string; readonly load: CaseForces }[];
  /** What leaves the wall's base: each stud's and jack's own load. */
  readonly base: readonly Point[];
}

const centre = (m: CfsWallMember) => (m.u0 + m.u1) / 2;
const side = (m: CfsWallMember, o: FramingOpeningInput) => (centre(m) < o.centerMm ? 0 : 1);

/** Put loads on a wall's own members by position. */
export function shareAlongWall(wall: Pick<WallLaid, "members" | "openings">, arrivals: readonly Arrival[]): Shared {
  const { members, openings } = wall;
  const FULL = ["stud", "end_stud", "corner_stud", "tee_backing", "king_stud"];
  const top = Math.max(0, ...members.filter((m) => FULL.includes(m.role)).map((m) => m.z1));
  const holding = members.filter((m) => FULL.includes(m.role) || (m.role === "cripple" && m.key.includes("-cripple-t"))).sort((a, b) => centre(a) - centre(b));
  const places: { mm: number; keys: string[] }[] = [];
  for (const m of holding) {
    const last = places[places.length - 1];
    if (last && centre(m) - last.mm <= SAME_PLACE_MM) last.keys.push(m.key);
    else places.push({ mm: centre(m), keys: [m.key] });
  }
  const on = new Map<string, CaseForces>();
  const add = (key: string, load: CaseForces) => on.set(key, addForces(on.get(key) ?? NO_FORCE, load));
  const direct = new Map<string, Point[]>();
  const pastEnd: Arrival[] = [];
  const onTrack: Arrival[] = [];
  const overGap: { openingId: string; load: CaseForces }[] = [];
  const headed = openings.flatMap((o) => { const h = members.find((m) => m.openingId === o.id && m.role === "header"); return h ? [{ o, h, cripples: holding.some((m) => m.role === "cripple" && m.openingId === o.id) }] : []; });
  const [first, final] = [places[0], places[places.length - 1]];
  const place = (at: { readonly mm: number; readonly keys: readonly string[] }, load: CaseForces) => { for (const k of at.keys) add(k, scaleForces(load, 1 / at.keys.length)); };
  for (const x of arrivals) {
    if (!first || !final) { pastEnd.push(x); continue; }
    const over = headed.find(({ h, cripples }) => !cripples && x.mm > h.u0 && x.mm < h.u1);
    if (over && top - over.h.z1 <= HEADER_AT_TRACK_MM) { direct.set(over.o.id, [...(direct.get(over.o.id) ?? []), { mm: x.mm, load: x.load }]); continue; }
    onTrack.push(x);
    if (over) overGap.push({ openingId: over.o.id, load: x.load });
    const near = places.reduce((best, p) => (Math.abs(p.mm - x.mm) < Math.abs(best.mm - x.mm) ? p : best), first);
    if (Math.abs(near.mm - x.mm) <= IN_LINE_IN * IN + 1e-6) { place(near, x.load); continue; }
    if (x.mm < first.mm || x.mm > final.mm) { pastEnd.push(x); place(near, x.load); continue; }
    const k = places.findIndex((p) => p.mm > x.mm);
    const [p, q] = [places[k - 1] ?? first, places[k] ?? final];
    const toQ = q.mm - p.mm > 0 ? (x.mm - p.mm) / (q.mm - p.mm) : 0;
    place(p, scaleForces(x.load, 1 - toQ));
    place(q, scaleForces(x.load, toQ));
  }
  const headers = new Map<string, readonly Point[]>();
  for (const { o, h } of headed) {
    const points = [...(direct.get(o.id) ?? []), ...members.filter((m) => m.role === "cripple" && m.openingId === o.id && m.key.includes("-cripple-t")).map((m) => ({ mm: centre(m), load: on.get(m.key) ?? NO_FORCE }))].filter((p) => !isZero(p.load)).sort((a, b) => a.mm - b.mm);
    headers.set(o.id, points);
    const jacks = [0, 1].map((s) => members.filter((m) => m.role === "jack_stud" && m.openingId === o.id && side(m, o) === s));
    const [j0 = [], j1 = []] = jacks;
    const at = (list: readonly CfsWallMember[], otherwise: number) => (list.length ? list.reduce((sum, m) => sum + centre(m), 0) / list.length : otherwise);
    const [c0, c1] = [at(j0, h.u0), at(j1, h.u1)];
    for (const p of points) {
      const to1 = c1 > c0 ? Math.min(1, Math.max(0, (p.mm - c0) / (c1 - c0))) : 0;
      for (const m of j0) add(m.key, scaleForces(p.load, (1 - to1) / j0.length));
      for (const m of j1) add(m.key, scaleForces(p.load, to1 / j1.length));
    }
  }
  const base = members.filter((m) => FULL.includes(m.role) || m.role === "jack_stud").flatMap((m): Point[] => { const load = on.get(m.key); return load && !isZero(load) ? [{ mm: centre(m), load }] : []; });
  return { members: on, headers, held: places.map((p) => p.mm), pastEnd, onTrack, overGap, base };
}

/** A continuous member's supports with live load on the spans that press each hardest, over what loading every span gives. */
function liveOnSomeSpans(read: GravityTransferRead): AppliedLoad[] {
  return read.nodes.flatMap((n): AppliedLoad[] => {
    if (n.kind !== "span" || !n.continuous?.between.length || !n.continuous.pieces.length) return [];
    const length = Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y);
    const stations = [0, ...n.continuous.between.map((b) => b.station), length];
    const targets = [n.supports[0], ...n.continuous.between.map((b) => b.target), n.supports[1]];
    // Each stretch cut at the supports, so that a span is loaded or not as a whole.
    const cuts = [-Infinity, ...stations, Infinity];
    const parts = n.continuous.pieces.flatMap((p) => cuts.slice(1).flatMap((hi, bay) => {
      const [from, to] = [Math.max(p.from, cuts[bay] ?? -Infinity), Math.min(p.to, hi)];
      return to - from > 1e-6 ? [{ bay, from, to, load: scaleForces(p.load, (to - from) / (p.to - p.from)) }] : [];
    }));
    const shares = continuousShares(stations, parts);
    if (!shares) return [];
    return targets.flatMap((to, i): AppliedLoad[] => {
      const load = byCase((c) => {
        if (!PATTERN.includes(c)) return 0;
        const bays = new Map<number, number>();
        parts.forEach((p, k) => bays.set(p.bay, (bays.get(p.bay) ?? 0) + (shares[k]?.[i] ?? 0) * p.load[c]));
        const all = [...bays.values()].reduce((a, b) => a + b, 0);
        return [...bays.values()].reduce((a, b) => a + Math.max(0, b), 0) - Math.max(0, all);
      });
      const t = length > 0 ? (stations[i] ?? 0) / length : 0;
      return isZero(load) ? [] : [{ from: n.id, to, at: { x: n.a.x + (n.b.x - n.a.x) * t, y: n.a.y + (n.b.y - n.a.y) * t }, z: n.baseZ, load }];
    });
  });
}

/** One gravity path read for the steel walls on it. */
export interface Takedown {
  readonly read: GravityTransferRead;
  /** What lands on a wall, and what couldn't be followed to it. */
  readonly arrivals: (wallId: string) => { readonly list: readonly Arrival[]; readonly open: readonly string[] };
  /** The model's own framing of a wall on the path, with its loads on it. */
  readonly shared: (wallId: string) => Shared | null;
}

const cache = new WeakMap<object, Map<string, Takedown | null>>();

/** The path as the steel walls read it. One for each model, whatever number of walls ask. */
export function takedownOf(elements: Elements, pathId: string, lay: LayWall): Takedown | null {
  const by = cache.get(elements) ?? new Map<string, Takedown | null>();
  cache.set(elements, by);
  const had = by.get(pathId);
  if (had !== undefined) return had;
  const el = elements[pathId];
  const read = el ? gravityTransferOf(elements, el) : null;
  const made = read ? follow(elements, read, lay) : null;
  by.set(pathId, made);
  return made;
}

function follow(elements: Elements, read: GravityTransferRead, lay: LayWall): Takedown {
  const walls = new Map(read.result.walls.map((w) => [w.id, w]));
  const extra = liveOnSomeSpans(read);
  const extras = new Map(extra.length ? read.path.solve(() => NO_FORCE, extra).walls.map((w) => [w.id, w]) : []);
  const laid = new Map<string, WallLaid | null>();
  const steel = cfsWallFramingIndex(elements);
  const layoutOf = (wallId: string): WallLaid | null => {
    const known = laid.get(wallId);
    if (known !== undefined) return known;
    const set = elements[steel.get(wallId)?.setIds[0] ?? ""];
    const made = set ? lay(elements, set) : null;
    laid.set(wallId, made);
    return made;
  };
  const over = new Map<string, Set<string>>();
  for (const e of read.edges) if (walls.has(e.from) && walls.has(e.to)) (over.get(e.to) ?? over.set(e.to, new Set()).get(e.to))?.add(e.from);

  const seen = new Map<string, ReturnType<Takedown["arrivals"]>>();
  const arrivals: Takedown["arrivals"] = (wallId) => {
    const known = seen.get(wallId);
    if (known) return known;
    const node = read.path.wall(wallId);
    const res = walls.get(wallId);
    const list: Arrival[] = [];
    const open: string[] = [];
    const above = [...(over.get(wallId) ?? [])].filter((id) => layoutOf(id)?.members.length).sort();
    const take = (r: WallResult | undefined, kind?: ArrivalKind) => {
      for (const p of r?.pointLoads ?? []) {
        if (above.includes(p.from)) continue;
        list.push({ from: p.from, mm: p.station, load: p.load, kind: kind ?? (p.from === ownWeightId(wallId) ? "own_weight" : walls.has(p.from) ? "wall_above" : "framing") });
      }
    };
    take(res);
    take(extras.get(wallId), "live_on_some_spans");
    if (node) for (const id of above) {
      const upper = read.path.wall(id);
      const base = shared(id)?.base ?? [];
      if (!upper) continue;
      let landed = NO_FORCE;
      for (const p of base) {
        const at = along(upper, p.mm);
        for (const b of read.path.below(upper, at)) {
          if (b.target.kind !== "node" || b.target.id !== wallId) continue;
          const load = scaleForces(p.load, b.share);
          landed = addForces(landed, load);
          list.push({ from: id, kind: "wall_above", mm: station(node, at), load });
        }
      }
      // The path took the same wall's loads down where they landed on it. Near an end the two can differ.
      const said = [res, extras.get(wallId)].reduce((sum, r) => (r?.pointLoads ?? []).filter((p) => p.from === id).reduce((s, p) => addForces(s, p.load), sum), NO_FORCE);
      const off = Math.max(...TRANSFER_CASES.map((c) => Math.abs(said[c] - landed[c])));
      if (off > Math.max(5 * LBF, 0.01 * forceSum(said))) open.push(`Wall ${id} brings it ${pounds(forceSum(said))} by the path and ${pounds(forceSum(landed))} by its own studs: part of its framing stands past this wall`);
    }
    const out = { list, open };
    seen.set(wallId, out);
    return out;
  };
  const spread = new Map<string, Shared | null>();
  const shared = (wallId: string): Shared | null => {
    const known = spread.get(wallId);
    if (known !== undefined) return known;
    const framed = layoutOf(wallId);
    const made = framed?.members.length ? shareAlongWall(framed, arrivals(wallId).list) : null;
    spread.set(wallId, made);
    return made;
  };
  return { read, arrivals, shared };
}

const along = (w: WallNode, mm: number): Vec2 => { const long = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1; return { x: w.a.x + ((w.b.x - w.a.x) * mm) / long, y: w.a.y + ((w.b.y - w.a.y) * mm) / long }; };
const station = (w: WallNode, p: Vec2): number => { const long = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1; return ((p.x - w.a.x) * (w.b.x - w.a.x) + (p.y - w.a.y) * (w.b.y - w.a.y)) / long; };
const pounds = (n: number) => `${Math.round(n / LBF).toLocaleString("en-US")} lb`;

/** A wall's loads in pounds, by case, for saying where its demand came from. */
export type CaseLb = Readonly<Partial<Record<LoadCase, number>>>;
export interface CfsMemberDemand { readonly downLb: number; /** The combination that gives it. */ readonly by: string; readonly upLb: number; readonly upBy: string }
export interface CfsHeaderDemand {
  /** The even load that bends, shears and reacts at least as much as the real ones do, and the combination. */
  readonly plf: number; readonly by: string; readonly servicePlf: number;
  /** The most any one cripple or member puts on it. */
  readonly pointLb: number;
  /** Loads that come straight into it through the track, with no cripple between: the nearest one's distance from an end, inches. */
  readonly directIn: number | null;
  readonly upPlf: number; readonly points: number;
}
/** Plain values only: a wall's read keeps it to compare. */
export interface CfsWallDemand {
  readonly path: string;
  readonly said: string;
  readonly members: Readonly<Record<string, CfsMemberDemand>>;
  readonly headers: Readonly<Record<string, CfsHeaderDemand>>;
  /** On the top track, inches along the wall, each with its own worst combination. */
  readonly track: { readonly heldIn: readonly number[]; readonly points: readonly { readonly atIn: number; readonly lb: number }[]; readonly pastEnd: number };
  readonly sources: readonly { readonly from: string; readonly kind: ArrivalKind; readonly count: number; readonly lb: CaseLb }[];
  readonly total: CaseLb;
  readonly windUpStated: boolean;
  /** From walls over it, through the floor between: the most at one stud, down and up. */
  readonly throughFloor: { readonly downLb: number; readonly upLb: number; readonly walls: readonly string[] } | null;
  readonly below: readonly string[];
  readonly open: readonly string[];
}

const tenth = (n: number) => Math.round(n * 10) / 10 || 0;
const lbOf = (f: CaseForces): Partial<Record<LoadCase, number>> => Object.fromEntries(TRANSFER_CASES.map((c) => [CASE[c], f[c] / LBF]));
const shown = (f: CaseForces): CaseLb => Object.fromEntries(TRANSFER_CASES.filter((c) => Math.abs(f[c]) > 0.5 * LBF).map((c) => [CASE[c], tenth(f[c] / LBF)]));

export interface TakedownAsk { readonly path: string; readonly edition: Asce7Edition; readonly method: DesignMethod; readonly ownWeight: boolean; readonly bearing: boolean; /** The share of dead load stated as surely there. Null counts none of it against uplift. */ readonly leastDead: number | null }

/** What a path brings to one steel wall with these members, by the worst of its combinations. */
export function cfsWallDemand(elements: Elements, wallId: string, wall: WallLaid, ask: TakedownAsk, lay: LayWall): CfsWallDemand | { readonly refused: string } {
  const down = takedownOf(elements, ask.path, lay);
  if (!down) return { refused: `${ask.path} is not a gravity transfer set in the model.` };
  const { read } = down;
  const { list, open: lost } = down.arrivals(wallId);
  const present = new Set<LoadCase>([...read.loads.map((l) => CASE[l.loadCase]), ...read.settings.added.map((l) => CASE[l.case]), ...list.flatMap((a) => TRANSFER_CASES.filter((c) => Math.abs(a.load[c]) > 1e-6).map((c) => CASE[c]))]);
  const combos = loadCombinations({ method: ask.method, edition: ask.edition, present });
  const service = loadCombinations({ method: "ASD", edition: ask.edition, present: [...present].filter((c) => c !== "W" && c !== "Wu") });
  const worst = (values: (c: LoadCombination) => number) => combos.reduce((best, c) => { const v = values(c); return { down: v > best.down.v ? { v, by: c.name } : best.down, up: -v > best.up.v ? { v: -v, by: c.name } : best.up }; }, { down: { v: 0, by: "" }, up: { v: 0, by: "" } });
  const all = shareAlongWall(wall, list);
  // Its own weight is lower down than the top of its studs, so it holds nothing down there.
  // Dead load counts against uplift only as far as someone has said it is surely there. What it lifts by itself, at a cantilever's back end, stays whole.
  const holding = (a: Arrival): CaseForces => ({ ...a.load, dead: a.load.dead > 0 ? a.load.dead * (ask.leastDead ?? 0) : a.load.dead });
  const lifted = shareAlongWall(wall, list.filter((a) => a.kind !== "own_weight").map((a) => ({ ...a, load: holding(a) })));
  const members: Record<string, CfsMemberDemand> = {};
  for (const [key, load] of all.members) {
    const [d, u] = [worst((c) => combine(c.factors, lbOf(load))).down, worst((c) => combine(c.factors, lbOf(lifted.members.get(key) ?? NO_FORCE))).up];
    members[key] = { downLb: tenth(d.v), by: d.by, upLb: tenth(u.v), upBy: u.by };
  }
  const headers: Record<string, CfsHeaderDemand> = {};
  const crippled = (id: string) => wall.members.some((m) => m.openingId === id && m.key.includes("-cripple-t"));
  for (const [id, points] of all.headers) {
    const h = wall.members.find((m) => m.openingId === id && m.role === "header");
    if (!h) continue;
    const L = h.lengthMm / 304.8;
    const under = (from: readonly Point[], c: LoadCombination, sign: 1 | -1) => from.map((p) => ({ x: (p.mm - h.u0) / 304.8, lb: Math.max(0, sign * combine(c.factors, lbOf(p.load))) }));
    const [d, u] = [worst((c) => evenLoad(under(points, c, 1), L)).down, worst((c) => evenLoad(under(lifted.headers.get(id) ?? [], c, -1), L)).down];
    headers[id] = { plf: tenth(d.v), by: d.by, servicePlf: tenth(Math.max(0, ...service.map((c) => evenSag(under(points, c, 1), L)))), pointLb: tenth(Math.max(0, ...points.map((p) => worst((c) => combine(c.factors, lbOf(p.load))).down.v))), directIn: points.length && !crippled(id) ? tenth2(Math.min(...points.map((p) => Math.min(p.mm - h.u0, h.u1 - p.mm))) / IN) : null, upPlf: tenth(u.v), points: points.length };
  }
  const sources = new Map<string, { from: string; kind: ArrivalKind; count: number; load: CaseForces }>();
  for (const a of list) {
    // One line for each wall over it, and one for each kind of anything else.
    const key = a.kind === "wall_above" ? `w:${a.from}` : a.kind;
    const s = sources.get(key) ?? { from: a.kind === "wall_above" ? a.from : "", kind: a.kind, count: 0, load: NO_FORCE };
    s.count += 1;
    s.load = addForces(s.load, a.load);
    sources.set(key, s);
  }
  const above = [...new Set(list.filter((a) => a.kind === "wall_above").map((a) => a.from))].sort();
  // Studs a hair apart in plan still bear on the floor one by one.
  const spots = above.length ? list.filter((a) => a.kind === "wall_above").map((a) => ({ down: worst((c) => combine(c.factors, lbOf(a.load))).down, up: worst((c) => combine(c.factors, lbOf(holding(a)))).up })) : [];
  const upward = Object.values(members).some((m) => m.upLb > 0) || Object.values(headers).some((h) => h.upPlf > 0) || spots.some((s) => s.up.v > 0);
  const name = (id: string) => read.result.walls.find((w) => w.id === id)?.label ?? id;
  const total = list.reduce((s, a) => addForces(s, a.load), NO_FORCE);
  const dropped = read.result.missing.filter((m) => m.from === wallId);
  const upstream = read.findings.filter((f) => (f.severity === "error" || f.code === "framing-incomplete") && f.code !== "missing-support" && f.code !== "discontinuous-wall" && f.code !== "handoff-not-carried");
  const most = Math.max(0, ...combos.map((c) => combine(c.factors, lbOf(total))));
  const open = [
    ...(wall.complete ? [] : ["the wall is not wholly framed, so its loads are shared among the members it has"]),
    ...upstream.slice(0, 3).map((f) => f.message), ...(upstream.length > 3 ? [`${upstream.length - 3} more errors on path ${ask.path}`] : []),
    ...(!list.length ? [`Path ${ask.path} brings nothing to this wall. List the floor and roof framing that bears on it, or take the path off it`] : []),
    ...(!ask.bearing && most > 1 ? [`The wall is stated as non-bearing, and the path brings it ${Math.round(most).toLocaleString("en-US")} lb`] : []),
    ...(ask.ownWeight ? [] : ["The wall's own weight is not stated (takedown.ownWeight)"]),
    ...(ask.leastDead === null && upward ? ["It is lifted, and nothing says how much of the dead load over it is surely there, so none is counted against that (takedown.leastDead)"] : []),
    ...all.overGap.slice(0, 1).map((g) => `Load over opening ${g.openingId} lands on track with a gap under it and no cripples down to the header`),
    ...lost,
    ...(dropped.length ? [`Under it, ${dropped.length} of its loads reach nothing: ${dropped[0]?.why ?? ""}`] : []),
  ];
  return {
    path: ask.path, said: `ASCE 7-${ask.edition === "2016" ? "16" : "22"} ${ask.method} combinations of path ${ask.path}`, members, headers,
    track: { heldIn: all.held.map((u) => tenth2(u / IN)), points: all.onTrack.filter((a) => a.kind !== "own_weight").map((a) => ({ atIn: tenth2(a.mm / IN), lb: tenth(worst((c) => combine(c.factors, lbOf(a.load))).down.v) })).filter((p) => p.lb > 0).sort((a, b) => a.atIn - b.atIn), pastEnd: all.pastEnd.filter((a) => a.kind !== "own_weight").length },
    sources: [...sources.values()].map((s) => ({ from: s.kind === "wall_above" ? name(s.from) : s.from, kind: s.kind, count: s.count, lb: shown(s.load) })),
    total: shown(total), windUpStated: present.has("Wu"),
    throughFloor: spots.length ? { downLb: tenth(Math.max(...spots.map((s) => s.down.v))), upLb: tenth(Math.max(...spots.map((s) => s.up.v))), walls: above } : null,
    below: [...new Set(read.edges.filter((e) => e.from === wallId).map((e) => (e.toKind === "missing" ? "nothing" : e.to)))].sort(),
    open,
  };
}
const tenth2 = (n: number) => Math.round(n * 1000) / 1000;

/** The even load on a simple span that gives at least the moment and the larger end reaction of these point loads. */
export function evenLoad(points: readonly { readonly x: number; readonly lb: number }[], L: number): number {
  if (!(L > 0) || !points.length) return 0;
  const r0 = points.reduce((s, p) => s + p.lb * (1 - p.x / L), 0);
  const r1 = points.reduce((s, p) => s + (p.lb * p.x) / L, 0);
  const M = Math.max(...points.map((at) => r0 * at.x - points.reduce((s, p) => s + p.lb * Math.max(0, at.x - p.x), 0)));
  return Math.max((8 * M) / L ** 2, (2 * Math.max(r0, r1)) / L);
}
/** The even load that sags a simple span at least as far as these point loads do. */
export function evenSag(points: readonly { readonly x: number; readonly lb: number }[], L: number): number {
  if (!(L > 0) || !points.length) return 0;
  // EI times the deflection at x from a load at a, by the textbook formula, over a fine set of places.
  const sag = (x: number) => points.reduce((s, p) => { const [a, at] = p.x >= x ? [L - p.x, x] : [p.x, L - x]; return s + (p.lb * a * at * (L * L - a * a - at * at)) / (6 * L); }, 0);
  const worst = Math.max(...Array.from({ length: 41 }, (_, i) => sag((L * i) / 40)));
  return (384 * worst) / (5 * L ** 4);
}
