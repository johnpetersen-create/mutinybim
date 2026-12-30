// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { insidePolygon } from "../wood-floor/floor-framing-members";
import { worstBraceForce } from "./cfs-bracing";
import { sectionFor, selectedProduct } from "./cfs-catalog";
import { productSource } from "./cfs-product-check";
import { underEdition, type CfsFramingEdition } from "./cfs-edition";
import { checkCfsMember, type CfsCheck } from "./cfs-member";
import { checkPairTies, checkStep } from "./cfs-deck-extras";
import { checkCfsConnector } from "./cfs-connector";
import type { DeckArea } from "./cfs-deck-from-model";
import { chords, placeOnMembers, type CfsLoadCase, type CfsOnPlan, type CfsPlacedLoad, type LoadedLine, type LoadedRegion } from "./cfs-deck-loads";
import { unit, type CfsDeckMember, type CfsDeckRole, type CfsDeckSupport } from "./cfs-deck-members";
import type { CfsConnectionKind, CfsDeckDesign, CfsDeckItemKind, CfsDeckSettings } from "./cfs-deck-settings";
import { parseCfsDesignation } from "./cfs-section";
import { checkCfsBeam, placeReactions, type CfsPointLoad, type CfsSpansParsed, type CfsStripLoad } from "./cfs-spans";

/**
 * The strength work of a steel floor or roof: the stated loads on plan, taken
 * down member by member and checked by the steel engine.
 *
 * Each joist or rafter takes the deck from halfway to its neighbours, worked
 * out along its whole length, so the member beside an opening or the end of an
 * L takes what it holds there. Reactions go on to the member they land on, at
 * the place they land: tails to headers, headers to trimmers, jacks to hips,
 * hips to the ridge, joists to girders, girders to posts.
 *
 * A pair of C-sections is worth the sum of the two. A member braces nothing
 * and is braced by nothing until the engineer says so. A bearing is checked for
 * the length it has; a hanger or clip only against a strength somebody states.
 */

const IN = 25.4;
const FT = 304.8;
/** Steel past a support's middle that is the bearing itself, and not an overhang. */
const STUB = 100;
/** Deck past a member's end that is still its own: over a header, a rim or half a ridge. */
const REACH = 300;

export interface CfsDeckRow {
  readonly target: string;
  readonly designation: string;
  readonly members: readonly string[];
  /** The member the numbers are for: the worst of the row. */
  readonly governs: string;
  readonly spansFt: readonly number[];
  readonly checks: readonly CfsCheck[];
  readonly status: "ok" | "over" | "not_checked";
  readonly why: string;
  /** Loads as they arrive at its supports, lb, down. */
  readonly reactions: readonly { readonly id: string; readonly mostLb: number; readonly leastLb: number; readonly upliftLb: number }[];
}
export interface CfsDeckItem { readonly item: CfsDeckItemKind; readonly label: string; readonly status: "stated" | "open" | "worked_out"; readonly why: string; readonly members: readonly string[] }
export interface CfsDeckCoverage { readonly key: string; readonly role: CfsDeckRole; readonly by: "checked" | "item" | "not_structural"; readonly where: string }
/** What the framing brings to a wall, a beam or a post's foot: the most at one place, and all of it. */
export interface CfsDeckSupportLoad { readonly id: string; readonly mostLb: number; readonly upliftLb: number; readonly places: number; /** All that is always there, over every place. Null where a truss supplier gives no dead reaction by itself. */ readonly steadyLb: number | null }
export interface CfsDeckDesignRead {
  readonly rows: readonly CfsDeckRow[];
  readonly items: readonly CfsDeckItem[];
  readonly coverage: readonly CfsDeckCoverage[];
  readonly engineering: "none" | "open" | "over" | "complete";
  readonly orphans: readonly string[];
  readonly supportLoads: readonly CfsDeckSupportLoad[];
  /** What the braces between members have to hold at each flange, the most of any member, for each set of braces the design states a spacing for. */
  readonly braceForces: readonly CfsDeckBraceForce[];
}
export interface CfsDeckBraceForce { readonly of: "bracing" | "carrierBracing"; readonly at: string; readonly lb: number; readonly spacingIn: number; readonly checked: boolean }

const TAKES: ReadonlySet<CfsDeckRole> = new Set(["joist", "tail_joist", "trimmer", "rafter", "jack_rafter", "tail_rafter"]);
const CARRIES: ReadonlySet<CfsDeckRole> = new Set(["header", "girder", "hip_rafter", "valley_rafter", "ridge_beam"]);
/** Where nothing else decides it: a member is worked out after everything that lands on it. */
const ORDER: readonly CfsDeckRole[] = ["tail_joist", "tail_rafter", "header", "jack_rafter", "joist", "trimmer", "rafter", "valley_plate", "hip_rafter", "valley_rafter", "girder", "ridge_beam"];
const NAMES: Partial<Record<CfsDeckRole, string>> = { joist: "Joists", tail_joist: "Tail joists", trimmer: "Trimmers", header: "Headers", girder: "Girder", rafter: "Rafters", jack_rafter: "Jack rafters", tail_rafter: "Tail rafters", hip_rafter: "Hips", valley_rafter: "Valleys", ridge_beam: "Ridge", rafter_tie: "Rafter ties", post: "Posts" };
export const CFS_CONNECTION_NAMES: Readonly<Record<CfsConnectionKind, string>> = {
  seat: "Joist held down at its bearing", joist_beam: "Joist hung on a beam", tail_header: "Tail to header", header_trimmer: "Header to trimmer", girder_seat: "Girder or ridge held at its bearing",
  rafter_wall: "Rafter to wall", rafter_ridge: "Rafter to ridge", rafter_hip: "Jack to hip", hip_wall: "Hip to wall", hip_ridge: "Hip to ridge", rafter_valley: "Jack to valley or its plate", valley_wall: "Valley to wall", valley_ridge: "Valley to ridge", valley_plate: "Valley plate to a rafter under it", ridge_ridge: "Ridge to ridge", tie_rafter: "Tie to rafter", post_ends: "Post ends",
};

/** Lb at one place: always there, live, and each of those in service, down; and off the roof, up. */
type Five = readonly [steady: number, pattern: number, serviceSteady: number, servicePattern: number, up: number];
/** `on`: how long it bears on the top flange, inches, or "web" through a connector. */
interface Landing { readonly atMm: number; readonly lb: Five; readonly on: number | "web"; /** The most a live load elsewhere on the member landing here can lift, lb, zero or less. */ readonly lift: number }
interface Beam { readonly key: string; readonly role: CfsDeckRole; readonly plies: readonly CfsDeckMember[]; readonly a: Vec2; readonly b: Vec2; readonly planMm: number; readonly k: number; readonly supports: readonly CfsDeckSupport[]; readonly first: CfsDeckMember }
/** `openMm` is the part of the width no other roof covers: snow and wind reach only that. */
interface Strip { readonly from: number; readonly to: number; readonly widthMm: number; readonly openMm: number }

function beamsOf(members: readonly CfsDeckMember[]): Beam[] {
  const groups = new Map<string, CfsDeckMember[]>();
  for (const m of members) groups.set(m.beam, [...(groups.get(m.beam) ?? []), m]);
  return [...groups].flatMap(([key, plies]): Beam[] => {
    const [first] = plies;
    if (!first) return [];
    const mean = (of: (m: CfsDeckMember) => number) => plies.reduce((sum, m) => sum + of(m), 0) / plies.length;
    const a = { x: mean((m) => m.a.x), y: mean((m) => m.a.y) };
    const b = { x: mean((m) => m.b.x), y: mean((m) => m.b.y) };
    return [{ key, role: first.role, plies, a, b, planMm: Math.hypot(b.x - a.x, b.y - a.y), k: Math.hypot(1, first.slope), supports: first.supports, first }];
  });
}

const dot = (p: Vec2, d: Vec2): number => p.x * d.x + p.y * d.y;
const ringAt = (ring: readonly Vec2[], d: Vec2, c: Vec2, t: number): number[] => ring.flatMap((p, i) => {
  const q = ring[(i + 1) % ring.length] ?? p;
  const [tp, tq] = [dot(p, d), dot(q, d)];
  return (tp <= t) === (tq <= t) ? [] : [dot(p, c) + ((t - tp) / (tq - tp)) * (dot(q, c) - dot(p, c))];
});

interface DeckLine extends LoadedLine { readonly b: Beam }
interface Region extends LoadedRegion { readonly rings: readonly (readonly Vec2[])[]; readonly lines: readonly DeckLine[] }
/** The floor, or each roof plane, with the members its deck lies on, in a frame that runs along them. */
function regionsOf(members: readonly CfsDeckMember[], area: DeckArea): Region[] {
  const takers = beamsOf(members).filter((b) => TAKES.has(b.role));
  return area.regions.flatMap((region): Region[] => {
    const own = takers.filter((b) => (b.first.facetId ?? "floor") === region.id);
    const [some] = own;
    if (!some) return [];
    const d = unit(some.a, some.b);
    const c = { x: -d.y, y: d.x };
    const lines = own.map((b) => ({ b, key: b.key, at: dot(b.a, c), t0: Math.min(dot(b.a, d), dot(b.b, d)), t1: Math.max(dot(b.a, d), dot(b.b, d)) }));
    const rings = [region.outline, ...region.openings];
    const inside = (at: number, t: number): boolean => { const p = { x: c.x * at + d.x * t, y: c.y * at + d.y * t }; return insidePolygon(region.outline, p) && !region.openings.some((o) => insidePolygon(o, p)); };
    /** Deck to one side at a place along the member: half way to the next one, or all of it to an edge or an opening. */
    const side = ({ at, key }: LoadedLine, t: number, way: 1 | -1): number => {
      if (!inside(at + way, t)) return 0;
      const edge = Math.min(...rings.flatMap((ring) => ringAt(ring, d, c, t)).map((x) => (x - at) * way).filter((x) => x > 0));
      const next = Math.min(...lines.filter((l) => l.key !== key && t > l.t0 && t < l.t1).map((l) => (l.at - at) * way).filter((x) => x > 1));
      return Math.min(edge, next / 2 < edge && next <= edge + 1 ? next / 2 : edge);
    };
    return [{ outline: region.outline, ...(region.covered ? { covered: region.covered } : {}), d, c, rings, lines, inside, side }];
  });
}

/** The width of deck each member carries, piece by piece along it, and what lies just past its ends. */
export function cfsDeckStrips(members: readonly CfsDeckMember[], area: DeckArea): ReadonlyMap<string, { readonly strips: readonly Strip[]; readonly ends: readonly [Strip | null, Strip | null] }> { return stripsOf(regionsOf(members, area)); }
function stripsOf(regions: readonly Region[]): ReadonlyMap<string, { readonly strips: readonly Strip[]; readonly ends: readonly [Strip | null, Strip | null] }> {
  const out = new Map<string, { strips: Strip[]; ends: [Strip | null, Strip | null] }>();
  for (const { d, c, rings, lines, inside, side, covered = [] } of regions) {
    const marks = [...covered.flat().map((p) => dot(p, d)), ...rings.flatMap((ring) => ring.map((p) => dot(p, d))), ...lines.flatMap((l) => [l.t0, l.t1])];
    const width = (l: DeckLine, t: number) => side(l, t, 1) + side(l, t, -1);
    const under = (l: DeckLine, t: number) => { const [lo, hi] = [l.at - side(l, t, -1), l.at + side(l, t, 1)]; return covered.reduce((sum, ring) => sum + chords(ring, d, c, t).reduce((n, [x0, x1]) => n + Math.max(0, Math.min(hi, x1) - Math.max(lo, x0)), 0), 0); };
    for (const l of lines) {
      const cuts = [...new Set([l.t0, l.t1, ...marks.filter((t) => t > l.t0 + 1 && t < l.t1 - 1)])].sort((a, b) => a - b).filter((t, i, all) => i === 0 || t - (all[i - 1] ?? 0) > 0.5);
      const strips: Strip[] = [];
      // An edge within 1 mm of the member's own end makes no piece of its own, so the width is read further in than that.
      const taper = (t0: number, t1: number) => Math.abs(width(l, t0 + 2) - width(l, t1 - 2)) > 5;
      const fine = cuts.slice(1).flatMap((t1, i): [number, number][] => { const t0 = cuts[i] ?? t1; const n = Math.ceil((t1 - t0) / 300); if (covered.length && n > 1 && Array.from({ length: n + 1 }, (_, j) => under(l, t0 + 2 + ((t1 - t0 - 4) * j) / n)).some((x) => x > 1)) return Array.from({ length: n }, (_, j): [number, number] => [t0 + ((t1 - t0) * j) / n, t0 + ((t1 - t0) * (j + 1)) / n]); return t1 - t0 > 100 && taper(t0, t1) ? [0, 1, 2].map((n) => [t0 + ((t1 - t0) * n) / 3, t0 + ((t1 - t0) * (n + 1)) / 3]) : [[t0, t1]]; });
      fine.forEach(([t0, t1]) => {
        const e = Math.min(2, (t1 - t0) / 4);
        // A width that tapers, as beside a hip, is taken in thirds, each at its wider end.
        const widthMm = Math.max(width(l, t0 + e), width(l, t1 - e));
        const openMm = covered.length ? Math.max(0, ...[t0 + e, t1 - e].map((t) => width(l, t) - under(l, t))) : widthMm;
        const last = strips[strips.length - 1];
        if (last && Math.abs(last.widthMm - widthMm) < 0.5 && Math.abs(last.openMm - openMm) < 0.5) strips[strips.length - 1] = { ...last, to: t1 - l.t0 };
        else strips.push({ from: t0 - l.t0, to: t1 - l.t0, widthMm, openMm });
      });
      const past = (t: number, way: 1 | -1): Strip | null => {
        const beside = lines.filter((x) => x !== l && Math.abs(x.at - l.at) < 5).map((x) => (way > 0 ? x.t0 - t : t - x.t1)).filter((g) => g > -1);
        const rim = rings.flatMap((ring) => ringAt(ring, c, d, l.at)).map((x) => (x - t) * way).filter((g) => g > 0.5);
        const [half, all] = [Math.min(...beside) / 2, Math.min(...rim)];
        const gap = Math.min(half, all);
        if (gap > REACH || gap < 0.5 || !inside(l.at, t + (way * gap) / 2)) return null;
        return { from: 0, to: gap, ...((x) => ({ widthMm: x?.widthMm ?? 0, openMm: x?.openMm ?? 0 }))(way > 0 ? strips[strips.length - 1] : strips[0]) };
      };
      const flip = dot(l.b.a, d) > dot(l.b.b, d);
      const ends: [Strip | null, Strip | null] = [past(l.t0, -1), past(l.t1, 1)];
      const length = l.t1 - l.t0;
      out.set(l.b.key, flip ? { strips: strips.map((s) => ({ ...s, from: length - s.to, to: length - s.from })).reverse(), ends: [ends[1], ends[0]] } : { strips, ends });
    }
  }
  return out;
}

const FIVE: Five = [0, 0, 0, 0, 0];
const plus = (a: Five, b: Five): Five => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3], a[4] + b[4]];
const by = (a: Five, f: number): Five => [a[0] * f, a[1] * f, a[2] * f, a[3] * f, a[4] * f];
const round = (v: number): number => Math.round(v * 1e4) / 1e4;

export function designCfsDeck(s: CfsDeckSettings, members: readonly CfsDeckMember[], area: DeckArea | null, codeReason: string | null, s240: CfsFramingEdition = "2015"): CfsDeckDesignRead {
  const d = s.design;
  const beams = beamsOf(members);
  const items = itemsOf(s, d, members);
  if (!d || !members.length || !area) {
    return { rows: [], items: members.length ? items : [], coverage: members.map((m) => ({ key: m.key, role: m.role, by: "item" as const, where: "no loads are stated" })), engineering: "none", orphans: [], supportLoads: [], braceForces: [] };
  }
  const orphans = [...new Set([...Object.keys(d.members), ...Object.keys(d.stiffeners ?? {})])].filter((k) => !beams.some((b) => b.key === k));
  const regions = regionsOf(members, area);
  const strips = stripsOf(regions);
  const checked = new Map<string, Pick<CfsDeckRow, "checks" | "status" | "why">>();
  const strength = (designation: string) => { const p = selectedProduct(s.products, designation); return { designation, ...(d.directStrength ? { directStrength: d.directStrength } : {}), fyKsi: p?.fyKsi ?? d.fyKsi, fuKsi: p?.fuKsi ?? d.fuKsi, ...(p?.dimensions ? { dimensions: { ...p.dimensions, source: p.source } } : {}), materialSource: p ? productSource(p) : d.materialSource }; };
  const braceForces = new Map<CfsDeckBraceForce["of"], CfsDeckBraceForce>();
  const placed = (d.placed ?? []).map((load) => ({ load, ...placeOnMembers(load, regions) }));

  const carrierOf = carrierAmong(beams);

  const tied = new Set(beams.flatMap((b) => b.first.ties?.rafters ?? []));
  // Each after everything that lands on it: a small ridge hung on a larger one, a roof built over another before the rafters under it.
  const queue = beams.filter((b) => ORDER.includes(b.role)).sort((x, y) => ORDER.indexOf(x.role) - ORDER.indexOf(y.role));
  const onto = new Map(queue.map((b) => [b, [...new Set(b.supports.map((x) => carrierOf(x.id, at_(b, x.atMm))))].filter((c): c is Beam => c !== null && c !== b && ORDER.includes(c.role))] as const));
  const waits = new Map<Beam, number>();
  for (const list of onto.values()) for (const c of list) waits.set(c, (waits.get(c) ?? 0) + 1);
  const order: Beam[] = [];
  const ready = queue.filter((b) => !waits.get(b));
  for (let b = ready.shift(); b; b = ready.shift()) {
    order.push(b);
    for (const c of onto.get(b) ?? []) { const n = (waits.get(c) ?? 0) - 1; waits.set(c, n); if (n === 0) ready.push(c); }
  }
  order.push(...queue.filter((b) => !order.includes(b)));

  /** The whole framing under one set of loads: the first ones, or a load case. */
  const pass = (given: CfsLoadCase | null): Pass => {
    const landed = new Map<string, Landing[]>();
    const land = (key: string, x: Landing) => void landed.set(key, [...(landed.get(key) ?? []), x]);
    const below = new Map<string, { most: number; up: number; places: number; steady: number }>();
    const joints = new Map<CfsConnectionKind, { most: number; up: number; keys: Set<string>; at: string }>();
    const everywhere: CfsOnPlan = given?.everywhere ?? d;
    // Wind lifts it the same way in each, so it is worked out once, with the first loads.
    const up = given ? 0 : (d.uplift?.netPsf ?? 0);
    const psfOf = (b: Beam): Five => { const x = given?.planes[b.first.facetId ?? ""] ?? everywhere; return [x.steadyPsf, x.patternPsf, x.service?.steadyPsf ?? 0, x.service?.patternPsf ?? 0, up]; };
    const acting = placed.filter(({ load }) => !load.cases || (given !== null && load.cases.includes(given.id)));
    const single: Single[] = [];
    /** What a member sitting across another bears over along it, inches: its flanges, side by side, or a flat plate's whole width. */
    const bears = (b: Beam): number => { const p = sectionFor(s.products, b.first.designation); return p.ok ? (b.role === "valley_plate" ? p.shape.depthIn : p.shape.flangeIn * b.plies.length) : 0; };

    /** A plate laid flat: each thing on it goes to the rafters either side, by its place between them. */
    const spread = (b: Beam): void => {
      const rest = [...b.supports].sort((x, y) => x.atMm - y.atMm);
      const [first, last] = [rest[0], rest[rest.length - 1]];
      if (!first || !last || first === last) return;
      const got = new Map<string, { at: number; lb: Five; lift: number }>();
      const give = (x: CfsDeckSupport, on: Landing, f: number) => { const g = got.get(x.id) ?? { at: x.atMm, lb: FIVE, lift: 0 }; got.set(x.id, { ...g, lb: plus(g.lb, by(on.lb, f)), lift: g.lift + on.lift * f }); };
      for (const on of landed.get(b.key) ?? []) {
        const i = Math.max(1, rest.findIndex((x, n) => n > 0 && x.atMm >= on.atMm) < 0 ? rest.length - 1 : rest.findIndex((x, n) => n > 0 && x.atMm >= on.atMm));
        const [lo, hi] = [rest[i - 1] ?? first, rest[i] ?? last];
        const f = (on.atMm - lo.atMm) / Math.max(1, hi.atMm - lo.atMm);
        // Past its last rafter the plate levers on it, and what that lifts off the one before is not counted.
        if (f > 0) give(hi, on, f);
        if (f < 1) give(lo, on, 1 - f);
      }
      for (const [id, g] of got) {
        const p = at_(b, g.at);
        const carrier = carrierOf(id, p);
        if (carrier) land(carrier.key, { atMm: dot({ x: p.x - carrier.a.x, y: p.y - carrier.a.y }, unit(carrier.a, carrier.b)), lb: g.lb, on: bears(b), lift: g.lift });
        const [most, up] = [g.lb[0] + g.lb[1], Math.max(0, g.lb[4], -(g.lb[0] + g.lift))];
        const j = joints.get("valley_plate") ?? { most: 0, up: 0, keys: new Set<string>(), at: b.key };
        joints.set("valley_plate", { most: Math.max(j.most, most), up: Math.max(j.up, up), keys: j.keys.add(b.key), at: most > j.most ? b.key : j.at });
      }
    };

    /** Rafters that lean on each other: worked out in pairs, after both. */
    const leaning = new Map<string, Leaning>();
    const work = (b: Beam): void => {
      const u = unit(b.a, b.b);
      const own = strips.get(b.key);
      const psf = psfOf(b);
      const extra = d.members[b.key];
      const base = { target: b.key, designation: b.first.designation, members: b.plies.map((m) => m.key), governs: b.key };
      const open = (why: string, reactions: CfsDeckRow["reactions"] = [], idle = false): void => void single.push({ ...base, spansFt: [], checks: [], status: "not_checked", why, reactions, idle });
      // Two walls that meet under a hip are one place it bears.
      const rest = [...b.supports].sort((x, y) => x.atMm - y.atMm).reduce<CfsDeckSupport[]>((all, x) => {
        const last = all[all.length - 1];
        return last && x.atMm - last.atMm < IN ? [...all.slice(0, -1), { ...last, id: `${last.id} + ${x.id}` }] : [...all, x];
      }, []);
      const [lowest, highest] = [rest[0], rest[rest.length - 1]];
      if (!lowest || !highest || rest.length < 2 || highest.atMm - lowest.atMm < 1) return open("It is not carried at both ends.");
      // Along the member itself, feet, from its first stretch past a support or from the support.
      const over = (x: CfsDeckSupport, past: number) => past > x.bearingMm / 2 + STUB;
      const [stub0, stub1] = [over(lowest, lowest.atMm), over(highest, b.planMm - highest.atMm)];
      const [from, to] = [stub0 ? 0 : lowest.atMm, stub1 ? b.planMm : highest.atMm];
      const ft = (mm: number) => round(((Math.max(from, Math.min(to, mm)) - from) * b.k) / FT);
      const at = rest.map((x) => ft(x.atMm));
      const snap = (mm: number) => { const x = ft(mm); return at.find((y) => Math.abs(y - x) < 0.02) ?? x; };
      const points: { atFt: number; lb: Five; on: number | "web" | "deck" | undefined }[] = [];
      // Vertical loads: what is square to the member bends it. Wind is square to the roof already.
      const down = (v: Five, f: number): Five => [v[0] * f, v[1] * f, v[2] * f, v[3] * f, v[4]];
      const add = (mm: number, lb: Five, on: number | "web" | "deck" | undefined) => void points.push({ atFt: snap(mm), lb: down(lb, 1 / b.k), on });
      const lifted: CfsPointLoad[] = [];
      for (const x of landed.get(b.key) ?? []) { add(x.atMm, x.lb, x.on); if (x.lift < -0.5) lifted.push({ atFt: snap(x.atMm), loadLb: x.lift / b.k }); }
      for (const x of extra?.points ?? []) add(x.atMm, [x.loadLb, 0, x.loadLb, 0, 0], x.bearingIn);
      const lines: { from: number; to: number; plf: Five }[] = [];
      /** What a width of deck brings, lb a foot along the plan: what is always there on all of it, the rest where no other roof covers it. */
      const on1 = (x: Strip): Five => [(psf[0] * x.widthMm) / FT, (psf[1] * x.openMm) / FT, (psf[2] * x.widthMm) / FT, (psf[3] * x.openMm) / FT, (psf[4] * x.openMm) / FT];
      const share = (x: Strip): Five => { const g = on1(x); return [g[0] / b.k ** 2, g[1] / b.k ** 2, g[2] / b.k ** 2, g[3] / b.k ** 2, g[4]]; };
      const area_ = (x: Strip, mm: number) => add(mm, by(on1(x), (x.to - x.from) / FT), "deck");
      for (const x of own?.strips ?? []) {
        const [f0, f1] = [ft(x.from), ft(x.to)];
        if (f1 - f0 > 0.005) lines.push({ from: f0, to: f1, plf: share(x) });
        // Deck over the bearing itself goes straight down.
        if (x.from < from) area_({ ...x, to: Math.min(from, x.to) }, from);
        if (x.to > to) area_({ ...x, from: Math.max(to, x.from) }, to);
      }
      if (own?.ends[0]) area_(own.ends[0], from);
      if (own?.ends[1]) area_(own.ends[1], to);
      for (const { on } of acting) {
        const mine = on.get(b.key);
        // Measured from the member's low end across the deck's own frame, which may be either end of it.
        const flip = regionDir(regions, b) < 0;
        const from0 = (mm: number) => (flip ? b.planMm - mm : mm);
        for (const x of mine?.points ?? []) add(from0(x.atMm), [...x.lb, 0], "deck");
        for (const x of mine?.strips ?? []) {
          const [m0, m1] = [Math.min(from0(x.from), from0(x.to)), Math.max(from0(x.from), from0(x.to))];
          const [f0, f1] = [ft(m0), ft(m1)];
          if (f1 - f0 > 0.005) lines.push({ from: f0, to: f1, plf: by([...x.plf, 0], 1 / b.k ** 2) });
          // On the bearing itself, straight down.
          if (m0 < from) add(from, by([...x.plf, 0], (Math.min(from, m1) - m0) / FT), "deck");
          if (m1 > to) add(to, by([...x.plf, 0], (m1 - Math.max(to, m0)) / FT), "deck");
        }
      }
      const uniform = extra?.uniformPlf ?? 0;
      if (uniform) lines.push({ from: 0, to: ft(to), plf: [uniform / b.k ** 2, 0, uniform / b.k ** 2, 0, 0] });

      // The reactions, case by case: what goes on to the members and walls below.
      const breaks = [...(stub0 ? [0] : []), ...at, ...(stub1 ? [ft(to)] : [])].map((x) => x * 12);
      const spots = at.map((x) => x * 12);
      if (breaks.length > 7) return open("It runs over more than six spans. Cut it, or check it apart.");
      const case_ = (n: 0 | 1 | 2 | 3 | 4) => ({ steadyPlf: 0, patternPlf: 0, points: points.map((p) => ({ atFt: p.atFt, loadLb: p.lb[n], ...(p.on === undefined ? {} : { bearingIn: p.on }) })).filter((p) => p.loadLb !== 0), strips: lines.map((x) => ({ fromFt: x.from, toFt: x.to, steadyPlf: x.plf[n], patternPlf: 0 })) });
      const reach = (n: 0 | 2 | 4) => placeReactions(breaks, spots, case_(n), 1).map((x) => x.most);
      const live = (n: 1 | 3) => { const c = case_(n); return placeReactions(breaks, spots, { ...c, points: [], patternPoints: c.points, strips: c.strips.map((x) => ({ ...x, steadyPlf: 0, patternPlf: x.steadyPlf })) }, 1); };
      const [r0, r1, r2, r3, r4] = [reach(0), live(1), reach(2), live(3), reach(4)];
      const rLift = lifted.length ? placeReactions(breaks, spots, { steadyPlf: 0, patternPlf: 0, points: lifted }, 1).map((x) => x.most) : [];
      // Square to the member, over its cosine, is the load that goes down.
      const reactions = rest.map((x, i) => {
        const lb: Five = [(r0[i] ?? 0) * 1000 * b.k, (r1[i]?.most ?? 0) * 1000 * b.k, (r2[i] ?? 0) * 1000 * b.k, (r3[i]?.most ?? 0) * 1000 * b.k, (r4[i] ?? 0) * 1000];
        const lift = ((r1[i]?.least ?? 0) + Math.min(0, rLift[i] ?? 0)) * 1000 * b.k;
        const least = lb[0] + lift;
        const pull = Math.max(0, lb[4], -least);
        const p = { x: b.a.x + u.x * x.atMm, y: b.a.y + u.y * x.atMm };
        const carrier = carrierOf(x.id, p);
        if (tied.has(b.key)) return { id: x.id, mostLb: lb[0] + lb[1], leastLb: least, upliftLb: pull };
        if (carrier && carrier.role !== "post") land(carrier.key, { atMm: dot({ x: p.x - carrier.a.x, y: p.y - carrier.a.y }, unit(carrier.a, carrier.b)), lb, on: x.end === "seat" ? bears(b) : "web", lift });
        else if (carrier) land(carrier.key, { atMm: 0, lb, on: "web", lift });
        else { const w = below.get(x.id); below.set(x.id, { most: Math.max(w?.most ?? 0, lb[0] + lb[1]), up: Math.max(w?.up ?? 0, pull), places: (w?.places ?? 0) + 1, steady: (w?.steady ?? 0) + lb[0] }); }
        const kind = connectionOf(b, x, carrier);
        if (kind && (x.end !== "seat" || pull > 0.5)) {
          const j = joints.get(kind) ?? { most: 0, up: 0, keys: new Set<string>(), at: b.key };
          const most = x.end === "seat" ? 0 : lb[0] + lb[1];
          joints.set(kind, { most: Math.max(j.most, most), up: Math.max(j.up, pull), keys: j.keys.add(b.key), at: most > j.most ? b.key : j.at });
        }
        return { id: x.id, mostLb: lb[0] + lb[1], leastLb: least, upliftLb: pull };
      });

      if (tied.has(b.key)) {
        if (rest.length !== 2) return open("It leans on the rafter across from it, and also runs over a wall in between. Work it out as a frame, or carry it on a ridge.", reactions);
        const [heel, apex] = [0, 1].map((i): Five => [(r0[i] ?? 0) * 1000, (r1[i]?.most ?? 0) * 1000, 0, 0, (r4[i] ?? 0) * 1000]);
        if (heel && apex) leaning.set(b.key, { heel, apex, k: b.k, wall: rest[0]?.id ?? "", least: [((r0[0] ?? 0) + (r1[0]?.least ?? 0)) * 1000 * b.k], push: null });
      }
      const loaded = reactions.some((r) => r.mostLb > 0.5 || r.upliftLb > 0.5);
      if (codeReason) return open(codeReason, reactions);
      if (!loaded) return open("No member and no load lands on it. State what it carries, or that it carries nothing, in the design's own loads.", reactions, true);
      if (rest.some((x) => x.end === "unstated")) return open("The length it bears on is not known.", reactions);
      const spansFt = at.slice(1).map((x, i) => round(x - (at[i] ?? 0)));
      const bracing = CARRIES.has(b.role) ? d.carrierBracing : d.bracing;
      const whole = Math.max(...breaks.slice(1).map((x, i) => x - (breaks[i] ?? 0)));
      const [top, bottom] = [bracing?.topIn ?? whole, bracing?.bottomIn ?? whole];
      const hole = webHole(b, rest, s.floor?.punchouts);
      const input: CfsSpansParsed = {
        ...strength(b.first.designation), count: b.plies.length === 2 ? 2 : 1, method: d.method, spansFt, ...(stub0 ? { leftOverhangFt: at[0] } : {}), ...(stub1 ? { rightOverhangFt: round(ft(to) - (at[at.length - 1] ?? 0)) } : {}),
        bearingIn: rest.map((x) => Math.max(x.bearingMm, 1) / IN), steadyPlf: 0, patternPlf: 0, points: [], combination: d.combination, loadSource: d.loadSource,
        ...(d.service ? { service: { steadyPlf: 0, patternPlf: 0, points: case_(2).points.map(({ atFt, loadLb }) => ({ atFt, loadLb })), spanOver: d.service.spanOver, source: d.service.source } } : {}),
        braces: { topIn: top, bottomIn: bottom, source: bracing?.source ?? "none counted: the whole member" }, freeEndHeld: bracing?.freeEndHeld ?? false, ...(hole ? { hole } : {}),
      };
      const stiffener = d.stiffeners?.[b.key];
      const strip = (n: 0 | 2): CfsStripLoad[] => lines.map((x) => ({ fromFt: x.from, toFt: x.to, steadyPlf: x.plf[n], patternPlf: x.plf[n === 0 ? 1 : 3] }));
      const hung = rest.map((x) => x.end === "hung");
      const lowLb = Math.max(...reactions.slice(0, -1).map((r) => r.mostLb), 0);
      const live0: CfsPointLoad[] = case_(1).points;
      const ask = { input: { ...input, points: case_(0).points }, framed: { hung, upliftElsewhere: true, patternPoints: live0, servicePatternPoints: case_(3).points, strips: strip(0), serviceStrips: strip(2), ...(stiffener ? { stiffener } : {}) }, up: d.uplift && !given ? case_(4) : null, lifted, lowLb, k: b.k, holds: bracing?.holds };
      const memoKey = JSON.stringify(ask, (_k, v: unknown) => (typeof v === "number" ? Math.round(v * 100) / 100 : v));
      const known = tied.has(b.key) ? undefined : checked.get(memoKey);
      if (known) return void single.push({ ...base, spansFt, reactions, ...known });
      const r = checkCfsBeam(ask.input, ask.framed);
      if ("refused" in r) return open(r.refused, reactions);
      const checks: CfsCheck[] = [...r.checks];
      // Two that face apart twist against each other, so S100 C2.2.1's force is for a member that stands alone.
      const apart = Math.max(0, ...[bracing?.topIn, bracing?.bottomIn].flatMap((v) => (typeof v === "number" && v < whole - 1e-6 ? [v] : [])));
      if (bracing && apart > 0 && input.count === 1) {
        const over = Math.max(0, ...lines.map((x) => lines.filter((y) => y.from < x.to && y.to > x.from).reduce((sum, y) => sum + y.plf[0] + y.plf[1], 0)));
        const lb = worstBraceForce(r.shape, over, points.map((p) => ({ atFt: p.atFt, lb: p.lb[0] + p.lb[1] })), apart);
        const of = bracing === d.carrierBracing && CARRIES.has(b.role) ? "carrierBracing" : "bracing";
        const h = bracing.holds;
        if (lb > (braceForces.get(of)?.lb ?? 0)) braceForces.set(of, { of, at: b.key, lb, spacingIn: apart, checked: h !== undefined });
        if (h) {
          const row = (key: string, label: string, demand: number, capacity: number): CfsCheck => ({ key, label, status: demand <= capacity ? "ok" : "over", demand, capacity, unit: "lbf", ratio: capacity > 0 ? demand / capacity : null, clause: "C2.2.1", how: `strength as stated by ${h.source}` });
          checks.push(row("brace", `Brace at a flange, every ${Math.round(apart)} in`, lb, h.strengthLb), row("brace_connection", "Brace force through its connection", lb, h.connectionLb), row("brace_anchor", `Brace force of ${h.membersPerAnchor} members at the anchorage`, lb * h.membersPerAnchor, h.anchorLb));
        }
      }
      const back = b.plies.length === 2 && (s.floor ?? s.roof)?.pairs === "back_to_back";
      if (back && d.pairTies) {
        const line = Math.max(0, ...lines.map((x) => { const on = lines.filter((y) => y.from < x.to && y.to > x.from); return on.reduce((sum, y) => sum + y.plf[0] + y.plf[1], 0); }));
        const together = new Map<number, number>();
        for (const p of points) together.set(p.atFt, (together.get(p.atFt) ?? 0) + p.lb[0] + p.lb[1]);
        checks.push(...checkPairTies(r.shape, d.pairTies, { spanIn: Math.min(...spansFt) * 12, uniformPlf: line, atOnePlaceLb: Math.max(0, ...together.values(), ...reactions.map((x) => x.mostLb / b.k)) }, d.method));
      }
      if (s.kind === "floor" && d.vibration && (b.role === "joist" || b.role === "tail_joist")) {
        const widthFt = Math.max(0, ...(own?.strips ?? []).map((x) => x.widthMm)) / FT;
        checks.push(...checkStep(r.shape, d.vibration, { spansFt, leftFt: input.leftOverhangFt ?? 0, rightFt: input.rightOverhangFt ?? 0, count: input.count, widthFt, ...(hole ? { hole } : {}), onBeams: rest.some((x) => x.end === "hung" || area.beams?.includes(x.id) || carrierOf(x.id, at_(b, x.atMm)) !== null) }, d.method));
      }
      const lean = leaning.get(b.key);
      if (lean) leaning.set(b.key, { ...lean, push: (axialLb, offMm, tieLb) => alongSlope(input, Math.max(...spansFt), top, bottom, whole, axialLb, Math.max(r.momentsLbFt.sagging, r.momentsLbFt.hogging) + (tieLb * offMm) / FT) });
      else if (b.k > 1 + 1e-6 && lowLb > 0) checks.push(...alongSlope(input, Math.max(...spansFt), top, bottom, whole, lowLb * (Math.sqrt(b.k ** 2 - 1) / b.k), Math.max(r.momentsLbFt.sagging, r.momentsLbFt.hogging)));
      if (ask.up && d.uplift && d.uplift.netPsf > 0) {
        const { service: _service, ...bare } = input;
        const lift = checkCfsBeam({ ...bare, points: ask.up.points.map((p) => ({ ...p, loadLb: -p.loadLb })), combination: d.uplift.combination, loadSource: d.uplift.source }, { hung: rest.map(() => true), upliftElsewhere: true, strips: ask.up.strips.map((x) => ({ ...x, steadyPlf: -x.steadyPlf })) });
        if ("refused" in lift) checks.push({ key: "uplift", label: "Net uplift", status: "unsupported", demand: null, capacity: null, unit: "1", ratio: null, clause: "-", how: lift.refused });
        else checks.push(...lift.checks.filter((c) => c.key !== "deflection").map((c) => ({ ...c, key: `uplift_${c.key}`, label: `${c.label}, net uplift` })));
      }
      if (lifted.length && rest.length > 2) checks.push({ key: "lifts", label: "Lift from the members on it", status: "not_checked", demand: null, capacity: null, unit: "lbf", ratio: null, clause: "-", how: "With only some spans loaded, a member that lands on it lifts it, and this runs over more than two supports. Cut that member at its inner support, or check this one apart." });
      else if (lifted.length) {
        // On two supports the worst is every lift at once or none: the member is checked both ways.
        const lift = checkCfsBeam({ ...ask.input, points: [...ask.input.points, ...lifted] }, ask.framed);
        if (!("refused" in lift)) for (const c of lift.checks) {
          const was = checks.findIndex((x) => x.key === c.key);
          if (was < 0 || (c.ratio ?? 0) > (checks[was]?.ratio ?? 0)) checks.splice(was < 0 ? checks.length : was, was < 0 ? 0 : 1, { ...c, label: `${c.label}, with members on it lifting` });
        }
      }
      const result = { checks, ...verdict(checks) };
      checked.set(memoKey, result);
      single.push({ ...base, spansFt, reactions, ...result });
    };
    for (const b of order) if (b.role === "valley_plate") spread(b); else work(b);

    for (const b of beams) {
      const t = b.first.ties;
      const [x, y] = t ? t.rafters.map((key) => leaning.get(key)) : [];
      const base = { target: b.key, designation: b.first.designation, members: b.plies.map((m) => m.key), governs: b.key, spansFt: [round(b.planMm / FT)] };
      if (!t) continue;
      if (!x || !y) { single.push({ ...base, checks: [], reactions: [], status: "not_checked", why: "The rafters it joins are not worked out." }); continue; }
      // What hangs on the tie itself goes to the walls.
      const own = d.members[b.key];
      if (own?.points.length) { single.push({ ...base, checks: [], reactions: [], status: "not_checked", why: "Only an even load along a tie is taken here. Work out the one with loads at places apart." }); continue; }
      const hangs = ((own?.uniformPlf ?? 0) * b.planMm) / FT / 2;
      const h = Math.max(1, t.riseMm - t.offMm) / Math.max(1, t.riseMm);
      const down = ([[1, 1], [1, 0], [0, 1], [0, 0]] as const).map(([p, q]) => lean(x, y, p, q));
      const up = d.uplift && !given ? lift(x, y) : null;
      const pull = Math.max(0, ...down.map((f) => f.tie)) / h;
      const push = up ? Math.max(0, -up.tie) / h : 0;
      const long = b.first.lengthMm / IN;
      const area = s.roof?.ties?.netAreaIn2;
      const ask = (axialLb: number, combination: string) => checkCfsMember({ ...strength(b.first.designation), count: 1, method: d.method, lengthFt: long / 12, lyIn: long, ltIn: long, bracingSource: "none counted: the whole tie", flangeBraced: false, axialLb, uniformPlf: axialLb < 0 ? (own?.uniformPlf ?? 0) : 0, momentLbFt: 0, ...(area ? { netAreaIn2: area } : {}), combination, loadSource: d.loadSource });
      const mine = (r: ReturnType<typeof ask>, keys: readonly string[]): CfsCheck[] => ("refused" in r ? [{ key: "tie", label: "Tie", status: "unsupported", demand: null, capacity: null, unit: "1", ratio: null, clause: "-", how: r.refused }] : r.checks.filter((c) => keys.includes(c.key)));
      const checks = codeReason ? [] : [...(pull > 0.5 ? mine(ask(-pull, d.combination), ["tie", "tension", ...(own?.uniformPlf ? ["bending", "shear", "tension_bending", "bending_shear"] : [])]) : []), ...(push > 0.5 && d.uplift ? mine(ask(push, d.uplift.combination), ["tie", "compression"]).map((c) => ({ ...c, key: `uplift_${c.key}`, label: `${c.label}, net uplift` })) : [])];
      single.push({ ...base, checks, reactions: [], ...(codeReason ? { status: "not_checked" as const, why: codeReason } : pull <= 0.5 && push <= 0.5 ? { status: "not_checked" as const, why: "No load pulls on it.", idle: true } : verdict(checks)) });
      [x, y].forEach((r, i) => {
        const key = t.rafters[i] ?? "";
        const feet = down.map((f) => f.feet[i] ?? 0);
        const pushed = Math.max(...down.map((f) => f.along[i] ?? 0));
        const [most, off] = [Math.max(...feet) + hangs, Math.max(0, -Math.min(...feet), up ? -(up.feet[i] ?? 0) : 0)];
        const w = below.get(r.wall);
        below.set(r.wall, { most: Math.max(w?.most ?? 0, most), up: Math.max(w?.up ?? 0, off), places: (w?.places ?? 0) + 1, steady: (w?.steady ?? 0) + (down[3]?.feet[i] ?? 0) + hangs });
        const at = single.findIndex((z) => z.target === key);
        const row = single[at];
        if (row?.checks.length) { const all = [...row.checks, ...(r.push?.(pushed / h, t.offMm, pull) ?? [])]; single[at] = { ...row, checks: all, reactions: row.reactions.map((z, n) => (n === 0 ? { ...z, mostLb: most, upliftLb: off } : z)), ...verdict(all) }; }
        if (off > 0.5) { const j = joints.get("rafter_wall"); joints.set("rafter_wall", { most: j?.most ?? 0, up: Math.max(j?.up ?? 0, off), keys: (j?.keys ?? new Set<string>()).add(key), at: j?.at ?? key }); }
      });
      for (const [kind, most, off] of [["tie_rafter", Math.max(pull, push), 0], ["rafter_ridge", Math.max(...down.map((f) => f.ridge)), up?.ridge ?? 0]] as const) {
        const j = joints.get(kind);
        joints.set(kind, { most: Math.max(j?.most ?? 0, most), up: Math.max(j?.up ?? 0, off), keys: t.rafters.reduce((all, key) => all.add(key), j?.keys ?? new Set<string>()), at: !j || most > j.most ? b.key : j.at });
      }
    }

    for (const b of beams.filter((x) => x.role === "post")) {
      const total = (landed.get(b.key) ?? []).reduce((sum, x) => plus(sum, x.lb), FIVE);
      const lb = total[0] + total[1];
      const base = { target: b.key, designation: b.first.designation, members: b.plies.map((m) => m.key), governs: b.key, spansFt: [round(b.first.lengthMm / FT)], reactions: [{ id: "foot", mostLb: lb, leastLb: total[0], upliftLb: total[4] }] };
      below.set(b.key, { most: lb, up: total[4], places: 1, steady: total[0] });
      joints.set("post_ends", { most: Math.max(joints.get("post_ends")?.most ?? 0, lb), up: Math.max(joints.get("post_ends")?.up ?? 0, total[4]), keys: (joints.get("post_ends")?.keys ?? new Set<string>()).add(b.key), at: b.key });
      if (codeReason || lb <= 0) { single.push({ ...base, checks: [], status: "not_checked", why: codeReason ?? "No load lands on it.", idle: !codeReason }); continue; }
      const long = b.first.lengthMm / IN;
      const stated = d.connections.post_ends;
      // A pair is worth its two halves, each braced by nothing: S240 B1.3.2, both editions.
      const r = checkCfsMember({ ...strength(b.first.designation), count: b.plies.length === 2 ? 2 : 1, method: d.method, lengthFt: long / 12, lyIn: long, ltIn: long, bracingSource: "none counted: the whole height", flangeBraced: false, axialLb: lb, uniformPlf: 0, momentLbFt: 0, combination: d.combination, loadSource: "taken down from the members on it", end: { kind: "connector", source: (stated && "product" in stated ? stated.product.document : stated?.source) ?? "stated apart" } });
      if ("refused" in r) { single.push({ ...base, checks: [], status: "not_checked", why: r.refused }); continue; }
      // Its ends are a connection of their own, below.
      const checks = r.checks.filter((c) => c.key !== "end" && c.key !== "end_axial" && c.key !== "top");
      single.push({ ...base, checks, ...verdict(checks) });
    }

    return { given, single, below, joints };
  };
  const { single, below, joints } = together([pass(null), ...(d.cases ?? []).map(pass)]);

  const rows = grouped(single, beams);
  rows.push(...loadRows(d, placed, area));
  // The thinnest and weakest steel among the members each kind of joint holds.
  const steelIn = (keys: ReadonlySet<string>) => {
    const used = [...new Set(beams.filter((b) => keys.has(b.key)).map((b) => b.first.designation))];
    const mils = used.map((x) => { const s = parseCfsDesignation(x); return s.ok ? s.shape.mils : 0; });
    return used.length ? { memberMils: Math.min(...mils), memberFuKsi: Math.min(...used.map((x) => strength(x).fuKsi)) } : {};
  };
  for (const [kind, j] of joints) rows.push(connectionRow(kind, j, d, codeReason, steelIn(j.keys)));
  const inRow = new Map(rows.filter((r) => !r.target.startsWith("Connection: ")).flatMap((r) => r.members.map((k): [string, string] => [k, r.target])));
  const coverage = members.map((m): CfsDeckCoverage => {
    const target = inRow.get(m.key);
    if (target) return { key: m.key, role: m.role, by: "checked", where: target };
    if (m.role === "strap" || m.role === "blocking") return { key: m.key, role: m.role, by: "not_structural", where: "Drawn, and counted as bracing nothing by itself" };
    return { key: m.key, role: m.role, by: "item", where: items.find((i) => i.members.includes(m.key))?.label ?? "Not checked" };
  });
  const supportLoads = [...below].map(([id, w]) => ({ id, mostLb: w.most, upliftLb: w.up, places: w.places, steadyLb: w.steady })).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const engineering = rows.some((r) => r.status === "over") ? "over" : !rows.length || rows.some((r) => r.status !== "ok") || items.some((i) => i.status === "open") ? "open" : "complete";
  return { rows: s240 === "2015" ? rows : rows.map((r) => ({ ...r, checks: underEdition(r.checks, s240) })), items, coverage, engineering, orphans, supportLoads, braceForces: [...braceForces.values()] };
}

type Single = CfsDeckRow & { readonly idle?: boolean };
interface Below { readonly most: number; readonly up: number; readonly places: number; readonly steady: number }
interface Joint { readonly most: number; readonly up: number; readonly keys: Set<string>; readonly at: string }
interface Pass { readonly given: CfsLoadCase | null; readonly single: readonly Single[]; readonly below: ReadonlyMap<string, Below>; readonly joints: ReadonlyMap<CfsConnectionKind, Joint> }

const regionDir = (regions: readonly Region[], b: Beam): number => { const r = regions.find((x) => x.lines.some((l) => l.key === b.key)); return r ? dot({ x: b.b.x - b.a.x, y: b.b.y - b.a.y }, r.d) : 1; };
const RANK = { over: 3, not_checked: 2, unsupported: 2, ok: 1 } as const;

/** Every load case at once: each check, reaction and connection from the case that is worst for it. */
function together(passes: readonly Pass[]): Pass {
  const [first, ...rest] = passes;
  if (!first || !rest.length) return first ?? { given: null, single: [], below: new Map(), joints: new Map() };
  const rows = new Map<string, Single>();
  const below = new Map<string, Below>();
  const joints = new Map<CfsConnectionKind, Joint>();
  for (const p of passes) {
    for (const own of p.single) {
      const named: Single = p.given ? { ...own, checks: own.checks.map((c) => ({ ...c, label: `${c.label} (${p.given?.label ?? ""})` })) } : own;
      const had = rows.get(own.target);
      // A member a case puts nothing on is judged by the others.
      if (!had || (had.idle && !own.idle)) { rows.set(own.target, named); continue; }
      if (own.idle) continue;
      const checks = [...had.checks];
      for (const c of named.checks) {
        const i = checks.findIndex((x) => x.key === c.key);
        const was = checks[i];
        if (!was) checks.push(c);
        else if (RANK[c.status] > RANK[was.status] || (RANK[c.status] === RANK[was.status] && (c.ratio ?? 0) > (was.ratio ?? 0))) checks[i] = c;
      }
      const reactions = had.reactions.map((x, i) => { const y = own.reactions[i]; return y ? { ...x, mostLb: Math.max(x.mostLb, y.mostLb), leastLb: Math.min(x.leastLb, y.leastLb), upliftLb: Math.max(x.upliftLb, y.upliftLb) } : x; });
      // One that a case leaves unchecked altogether is unchecked.
      const bare = [had, named].find((x) => x.status === "not_checked" && !x.checks.length);
      rows.set(own.target, { ...had, checks: bare ? [] : checks, reactions, ...(bare ? { status: bare.status, why: bare.why } : verdict(checks)) });
    }
    for (const [id, x] of p.below) { const y = below.get(id); below.set(id, { most: Math.max(x.most, y?.most ?? 0), up: Math.max(x.up, y?.up ?? 0), places: Math.max(x.places, y?.places ?? 0), steady: Math.max(x.steady, y?.steady ?? 0) }); }
    for (const [kind, x] of p.joints) { const y = joints.get(kind); joints.set(kind, { most: Math.max(x.most, y?.most ?? 0), up: Math.max(x.up, y?.up ?? 0), keys: new Set([...(y?.keys ?? []), ...x.keys]), at: !y || x.most > y.most ? x.at : y.at }); }
  }
  return { given: null, single: [...rows.values()], below, joints };
}

/** Loads and cases that don't fit this framing: a load off the deck, a roof plane it doesn't have. */
function loadRows(d: CfsDeckDesign, placed: readonly { readonly load: CfsPlacedLoad; readonly placedLb: number; readonly missedLb: number }[], area: DeckArea): CfsDeckRow[] {
  const row = (target: string, why: string): CfsDeckRow => ({ target, designation: "-", members: [], governs: target, spansFt: [], checks: [], status: "not_checked", why, reactions: [] });
  const planes = new Set(area.regions.map((r) => r.id));
  return [
    ...placed.filter((p) => p.missedLb > Math.max(1, 0.02 * (p.placedLb + p.missedLb))).map((p) => row(`Load ${p.load.id}`, `${Math.round(p.missedLb)} lb of its ${Math.round(p.placedLb + p.missedLb)} lb lies off the deck, over an opening or past every member, and is on nothing. Move it, or say where that part goes.`)),
    ...(d.cases ?? []).flatMap((c) => Object.keys(c.planes).filter((k) => !planes.has(k)).map((k) => row(`Load case ${c.id}`, `It names roof plane ${k}, and this has ${[...planes].join(", ")}.`))),
  ];
}

function verdict(checks: readonly CfsCheck[]): Pick<CfsDeckRow, "status" | "why"> {
  const over = checks.filter((c) => c.status === "over");
  if (over.length) return { status: "over", why: over.map((c) => `${c.label.toLowerCase()} at ${(c.ratio ?? 0).toFixed(2)}`).join(", ") };
  const left = checks.find((c) => c.status === "unsupported" || c.status === "not_checked");
  if (left || !checks.length) return { status: "not_checked", why: `${left?.label ?? "A check"}: ${left?.how ?? "not made"}` };
  return { status: "ok", why: `worst ratio ${Math.max(...checks.map((c) => c.ratio ?? 0)).toFixed(2)}` };
}

/** One rafter of a pair that leans together: what bears square to it at its foot and at the ridge, lb, down in the first two and off the roof in the last. */
interface Leaning { readonly heel: Five; readonly apex: Five; readonly k: number; readonly wall: string; readonly least: readonly [number]; readonly push: ((axialLb: number, offMm: number, tieLb: number) => CfsCheck[]) | null }
/** The pull in the tie (a push below zero), the load down on each wall, the push along each rafter at its foot, and the force between them at the ridge. */
interface Leant { readonly tie: number; readonly feet: readonly [number, number]; readonly along: readonly [number, number]; readonly ridge: number }

/**
 * Two straight rafters pinned at the ridge, their feet held by a tie. What runs along a straight rafter doesn't bend it,
 * so each bends as a beam from wall to ridge, and what bears square to it at the ridge is what the other has to give.
 * That is two equations for the force between them: Y c - X s = the left one's share, and -X s - Y c = the right one's.
 */
function pinned(x: { readonly apex: number; readonly wx: number; readonly wy: number; readonly k: number }, y: { readonly apex: number; readonly wx: number; readonly wy: number; readonly k: number }): Leant {
  const [c1, c2] = [1 / x.k, 1 / y.k];
  const [s1, s2] = [Math.sqrt(1 - c1 ** 2), Math.sqrt(1 - c2 ** 2)];
  // The force the right rafter puts on the left one at the ridge: X to the right, Y up.
  const X = -(x.apex * c2 + y.apex * c1) / (s1 * c2 + s2 * c1);
  const Y = (x.apex + X * s1) / c1;
  const ties = [-(X + x.wx), -X + y.wx] as const;
  const tie = Math.abs(ties[0]) > Math.abs(ties[1]) ? ties[0] : ties[1];
  const feet = [-(Y + x.wy), Y - y.wy] as const;
  return { tie, feet, along: [Math.max(0, ties[0] * c1 + feet[0] * s1), Math.max(0, ties[1] * c2 + feet[1] * s2)], ridge: Math.hypot(X, Y) };
}
/** Loads down, with the live load on neither, either or both. */
const lean = (x: Leaning, y: Leaning, p: 0 | 1, q: 0 | 1): Leant => { const one = (r: Leaning, on: 0 | 1) => { const [heel, apex] = [r.heel[0] + on * r.heel[1], r.apex[0] + on * r.apex[1]]; return { apex, wx: 0, wy: -(heel + apex) * r.k, k: r.k }; }; return pinned(one(x, p), one(y, q)); };
/** Net uplift, square to each slope. */
const lift = (x: Leaning, y: Leaning): Leant => { const one = (r: Leaning, way: 1 | -1) => { const n = r.heel[4] + r.apex[4]; return { apex: -r.apex[4], wx: -way * n * Math.sqrt(1 - 1 / r.k ** 2), wy: n / r.k, k: r.k }; }; return pinned(one(x, 1), one(y, -1)); };

/**
 * A sloped member carried straight up at both ends is pushed along itself by its low reaction. All of that push is taken
 * with the largest moment, though they are at different places. The pull in its upper half is less, and its connection's.
 */
function alongSlope(i: CfsSpansParsed, longestFt: number, top: number | "held", bottom: number | "held", wholeIn: number, axialLb: number, momentLbFt: number): CfsCheck[] {
  // Weak-axis buckling moves both flanges, so the farther apart of the two sets of braces is the length.
  const free = Math.min(wholeIn, Math.max(top === "held" ? 1 : top, bottom === "held" ? 1 : bottom));
  const r = checkCfsMember({
    designation: i.designation, ...(i.dimensions ? { dimensions: i.dimensions } : {}), count: i.count, fyKsi: i.fyKsi, fuKsi: i.fuKsi, materialSource: i.materialSource, method: i.method, ...(i.directStrength ? { directStrength: i.directStrength } : {}), lengthFt: longestFt, lyIn: free, ltIn: free,
    bracingSource: i.braces.source, flangeBraced: top === "held" && bottom === "held", axialLb, uniformPlf: 0, momentLbFt, combination: i.combination, loadSource: i.loadSource,
  });
  if ("refused" in r) return [{ key: "compression", label: "Push along the slope", status: "unsupported", demand: axialLb, capacity: null, unit: "lbf", ratio: null, clause: "H1.2", how: r.refused }];
  return r.checks.filter((c) => c.key === "compression" || c.key === "axial_bending").map((c) => (c.key === "compression" ? { ...c, label: "Push along the slope" } : { ...c, label: "Push along the slope with bending" }));
}

const at_ = (b: Beam, mm: number): Vec2 => { const u = unit(b.a, b.b); return { x: b.a.x + u.x * mm, y: b.a.y + u.y * mm }; };
/** Which member of the set carries what lands at a place on plan: the nearest of those the id can mean. */
const carrierAmong = (beams: readonly Beam[]) => (id: string, p: Vec2): Beam | null => {
  const near = beams.filter((b) => (b.role === "header" && (id === `H-${b.first.openingId}` || id.startsWith(`${b.first.openingId}-header`))) || (b.role === "trimmer" && b.key.startsWith(id)) || (b.role === "girder" && b.first.carrierId === id) || b.key === id || (CARRIES.has(b.role) && ( b.key.replace(/-\d+$/, "") === id)) || (b.role === "post" && (b.key === id || `${b.first.carrierId}:post` === id)))
    .map((b) => { const u = unit(b.a, b.b); const t = Math.max(0, Math.min(b.planMm, dot({ x: p.x - b.a.x, y: p.y - b.a.y }, u))); return { b, off: Math.hypot(b.a.x + u.x * t - p.x, b.a.y + u.y * t - p.y) }; })
    .sort((x, y) => x.off - y.off);
  return near[0]?.b ?? null;
};

function connectionOf(b: Beam, x: CfsDeckSupport, on: Beam | null): CfsConnectionKind | null {
  const { role, first: { facetId } } = b;
  const carrier = on?.role ?? null;
  switch (role) {
    case "joist": return x.end === "seat" ? "seat" : "joist_beam";
    case "tail_joist": case "tail_rafter": case "trimmer": case "rafter": case "jack_rafter":
      if (carrier === "header") return "tail_header";
      if (carrier === "ridge_beam" || carrier === "ridge_board") return "rafter_ridge";
      if (carrier === "hip_rafter") return "rafter_hip";
      if (carrier === "valley_rafter" || carrier === "valley_plate") return "rafter_valley";
      if (facetId) return "rafter_wall";
      return x.end === "seat" ? "seat" : "joist_beam";
    case "header": return "header_trimmer";
    case "hip_rafter": return carrier === "ridge_beam" ? "hip_ridge" : "hip_wall";
    case "valley_rafter": return carrier === "ridge_beam" ? "valley_ridge" : "valley_wall";
    case "ridge_beam": return carrier === "ridge_beam" ? "ridge_ridge" : "girder_seat";
    case "girder": return "girder_seat";
    default: return null;
  }
}

/** The holes a member is checked with, as near its ends and its bearings as the nearest one drawn. */
function webHole(b: Beam, supports: readonly CfsDeckSupport[], p: NonNullable<CfsDeckSettings["floor"]>["punchouts"]): CfsSpansParsed["hole"] {
  const at = b.first.punchoutsMm;
  if (!p || !at?.length) return undefined;
  const half = (p.lengthIn * IN) / 2;
  const clear = (of: (x: number) => number) => Math.max(0, Math.min(...at.map(of)) - half) / IN;
  return {
    depthIn: p.widthIn, lengthIn: p.lengthIn, spacingIn: p.spacingIn, endClearIn: clear((x) => Math.min(x, b.planMm - x)),
    supportClearIn: Math.min(...supports.map((s) => clear((x) => Math.abs(x - s.atMm) - s.bearingMm / 2))),
  };
}

/** Every joint of the framing by the connection that makes it. A valley plate's are along its length, and not listed. */
export function cfsDeckJoints(members: readonly CfsDeckMember[]): readonly CfsConnectionKind[] {
  const beams = beamsOf(members);
  const carrierOf = carrierAmong(beams);
  return beams.flatMap((b): CfsConnectionKind[] => (b.role === "post" ? ["post_ends", "post_ends"] : b.role === "rafter_tie" ? ["tie_rafter", "tie_rafter"]
    : b.role === "valley_plate" ? [] : b.supports.flatMap((x) => connectionOf(b, x, carrierOf(x.id, at_(b, x.atMm))) ?? [])));
}

function connectionRow(kind: CfsConnectionKind, j: { readonly most: number; readonly up: number; readonly keys: ReadonlySet<string>; readonly at: string }, d: CfsDeckDesign, codeReason: string | null, steel: { readonly memberMils?: number; readonly memberFuKsi?: number }): CfsDeckRow {
  const stated = d.connections[kind];
  const checks: CfsCheck[] = [];
  const c = stated && "product" in stated ? undefined : stated;
  if (stated && "product" in stated && (j.most > 0.5 || j.up > 0.5)) {
    const r = checkCfsConnector({ product: stated.product, installed: { ...stated.installed, ...steel }, method: d.method, combination: d.combination, loadSource: d.loadSource, demand: { downLb: j.most > 0.5 ? j.most : 0, upLb: j.up > 0.5 ? j.up : 0, alongLb: 0, outLb: 0 } });
    const rows: readonly CfsCheck[] = "refused" in r ? [{ key: "product", label: stated.product.name, status: "not_checked", demand: null, capacity: null, unit: "lbf", ratio: null, clause: "J", how: r.refused }] : r.checks;
    const v = codeReason ? { status: "not_checked" as const, why: codeReason } : verdict(rows);
    return { target: `Connection: ${CFS_CONNECTION_NAMES[kind]}`, designation: "-", members: [...j.keys], governs: j.at, spansFt: [], checks: [...rows], reactions: [], ...v };
  }
  const one = (key: string, label: string, demand: number, capacity: number | undefined, missing: string) => {
    if (demand <= 0.5) return;
    checks.push(capacity === undefined
      ? { key, label, status: "not_checked", demand, capacity: null, unit: "lbf", ratio: null, clause: "J", how: `${Math.round(demand)} lb. ${missing}` }
      : { key, label, status: demand <= capacity ? "ok" : "over", demand, capacity, unit: "lbf", ratio: demand / capacity, clause: "J", how: `strength as stated by ${c?.source ?? ""}` });
  };
  one("down", "Load down", j.most, c?.availableLb, `State this connection's strength and where it comes from (connections.${kind}).`);
  one("up", "Pull up", j.up, c?.upliftLb, `State its strength against uplift (connections.${kind}.upliftLb).`);
  // Down and up are two things to state, so both are said.
  const missing = checks.filter((x) => x.status === "not_checked");
  const v = codeReason ? { status: "not_checked" as const, why: codeReason } : missing.length && !checks.some((x) => x.status === "over") ? { status: "not_checked" as const, why: missing.map((x) => `${x.label}: ${x.how}`).join(" ") } : checks.length ? verdict(checks) : { status: "ok" as const, why: "no load" };
  return { target: `Connection: ${CFS_CONNECTION_NAMES[kind]}`, designation: "-", members: [...j.keys], governs: j.at, spansFt: [], checks, reactions: [], ...v };
}

/** One row for the members that are alike, showing the worst of them. */
function grouped(single: readonly CfsDeckRow[], beams: readonly Beam[]): CfsDeckRow[] {
  const by = new Map(beams.map((b) => [b.key, b]));
  const groups = new Map<string, CfsDeckRow[]>();
  for (const r of single) {
    const b = by.get(r.target);
    if (!b) continue;
    const name = NAMES[b.role] ?? b.role;
    const target = b.role === "girder" ? `${name} ${b.first.carrierId ?? b.key}` : b.role === "post" ? `${name} under ${b.first.carrierId ?? ""}` : `${name}${b.first.openingId ? ` at ${b.first.openingId}` : ""}${b.plies.length === 2 && !CARRIES.has(b.role) && b.role !== "trimmer" ? ", doubled" : ""}`;
    groups.set(target, [...(groups.get(target) ?? []), r]);
  }
  const rank = { over: 2, not_checked: 1, ok: 0 } as const;
  const ratio = (r: CfsDeckRow) => Math.max(0, ...r.checks.map((c) => c.ratio ?? 0));
  return [...groups].flatMap(([target, list]) => {
    const [worst] = [...list].sort((a, b) => rank[b.status] - rank[a.status] || ratio(b) - ratio(a));
    return worst ? [{ ...worst, target, members: list.flatMap((r) => r.members) }] : [];
  });
}

function itemsOf(s: CfsDeckSettings, d: CfsDeckDesign | null, members: readonly CfsDeckMember[]): CfsDeckItem[] {
  const floor = s.kind === "floor";
  const keys = (...roles: CfsDeckRole[]) => members.filter((m) => roles.includes(m.role)).map((m) => m.key);
  const pairs = (s.floor ?? s.roof)?.pairs;
  const tiedPairs = pairs === "back_to_back" && d?.pairTies !== undefined;
  const list: [CfsDeckItemKind, string, string, readonly string[]][] = [
    ["edges", floor ? "Rim and band track, and members held upright at their bearings" : "Members held upright at their bearings, and the eave", floor ? "track bending, walls standing on it, and what keeps the joists from rolling are not worked out" : "what keeps the rafters from rolling is not worked out", keys("rim_track", "band_track")],
    ["supports", "Walls, beams and footings underneath", "the loads that arrive are given, and what takes them is not worked out", []],
    ["diaphragm", floor ? "The deck, and the floor as a diaphragm" : "The deck, and the roof as a diaphragm", "the deck's span, its screws, chords and collectors are not worked out", []],
    tiedPairs ? ["built_up", "Twist of single members loaded off their shear center", "the pairs' fasteners are checked, and twist of single members is not worked out", []]
      : ["built_up", "Twist of members loaded off their shear center, and ties between pairs", `a pair counts only while its two halves share the load${pairs === "back_to_back" ? " (design.pairTies)" : ""}, and twist is not worked out`, []],
    ...(floor ? [["vibration", "Floor vibration", "state the limits a joist must meet (vibration), or where it is worked out", []] as [CfsDeckItemKind, string, string, string[]]] : [["uplift", "Net uplift", "state the net uplift (uplift), or where it is worked out", []] as [CfsDeckItemKind, string, string, string[]]]),
    ["other_loads", floor ? "Walls, equipment and other loads on the floor" : "Drift, unbalanced snow, ponding and equipment", `${d?.placed?.length || d?.cases?.length ? `${d.placed?.length ?? 0} placed loads and ${d.cases?.length ?? 0} load cases are taken. Say in separately.other_loads that nothing else acts, or where it is worked out` : "only the loads stated here are taken: place others on plan (placed, cases)"}`, []],
  ];
  const tied = keys("rafter_tie");
  if (tied.length) list.push(["ties", "Sway of the tied rafters, and their ridge", "wind along the slopes, the ridge's sag as the ties stretch, and what holds the ties level are not worked out", keys("ridge_board")]);
  const plates = keys("valley_plate");
  if (plates.length) list.push(["valley_plates", "Plates along the valleys of the roof built over", "each spreads what stands on it to the rafters it crosses, and its own bending between them is not worked out", plates]);
  return list.map(([item, label, open, own]): CfsDeckItem => {
    if (item === "uplift" && d?.uplift) return { item, label, status: "worked_out", why: `${d.uplift.netPsf} psf square to the roof, ${d.uplift.source}, to each wall`, members: own };
    if (item === "vibration" && d?.vibration) {
      const v = d.vibration;
      const limits = [v.deflection && `${v.deflection.mostIn} in under ${v.deflection.pointLb} lb`, v.frequency && `at least ${v.frequency.leastHz} Hz with ${v.frequency.weightPsf} psf`].filter(Boolean).join(" and ");
      return { item, label, status: "worked_out", why: `each joist alone, against ${limits}, ${v.source}`, members: own };
    }
    const where = (d?.separately as Partial<Record<CfsDeckItemKind, string>> | undefined)?.[item];
    return { item, label, status: where ? "stated" : "open", why: where ?? open, members: own };
  });
}
