// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CheckList, type CfsCheck } from "./cfs-check";
import { directBending, directInertia } from "./cfs-direct-strength";
import { cfsHoleSchema, cfsMemberSchema, shapeOf } from "./cfs-member";
import { keptByInputs } from "./cfs-kept";
import type { CfsShape } from "./cfs-section";
import { CFS_E, cripplingCase, NEAR_WEBS, serviceInertia, strongAxisBending, webCrippling, webShear, type CfsMaterial, type CfsStrength } from "./cfs-strength";
import { cfsStiffenerSchema, stiffenedBearing, type CfsStiffener } from "./cfs-stiffener";
import { addBeams, most, solveBeams, type BeamPoint, type BeamResult } from "./plane-frame";

/**
 * A joist, girt, stud or header that runs over more than two supports, or past
 * one: moments both ways, shear, the web at every support, moment with each of
 * them, uplift, and deflection. The web is checked under each load that lands
 * at a place on the flange too, and as pressed from both sides where that load
 * is near a support.
 *
 * Reactions and moments come from a beam of one stiffness on rigid supports.
 * A live load is placed on every combination of spans, so the worst pattern is
 * found and not assumed. Moments are never redistributed.
 */

const plus = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);
const place = { atFt: z.number().finite().nonnegative(), loadLb: z.number().finite() };
const load = { steadyPlf: z.number().finite(), patternPlf: z.number().finite().nonnegative().default(0) };
const member = cfsMemberSchema.shape;

export const cfsSpansSchema = z.strictObject({
  designation: member.designation, dimensions: member.dimensions, count: member.count, fyKsi: member.fyKsi, fuKsi: member.fuKsi, materialSource: words, method: member.method, directStrength: member.directStrength,
  /** Each length between supports, left to right, with a length past the first or last support named as an overhang. */
  spansFt: z.array(plus.max(60)).min(1).max(6),
  leftOverhangFt: plus.max(20).optional(),
  rightOverhangFt: plus.max(20).optional(),
  /** Length of bearing at each support, in order, or one for all. */
  bearingIn: z.union([plus, z.array(plus)]),
  /** Down is positive: load that is always there, load that may sit on any spans, and loads at a place from the left end. */
  ...load,
  points: z.array(z.strictObject({
    ...place,
    /** How long the load bears on the flange, along the member, or "web" where it comes in through a connection to the web. */
    bearingIn: z.union([plus, z.literal("web")]).optional(),
    /** Clear from the nearest web hole to that bearing. */
    holeClearIn: z.number().finite().nonnegative().optional(),
  })).max(20).default([]),
  /** Stiffeners fastened to the web, each where it is: at a support, counted from 1, or under a load at a place. */
  stiffeners: z.array(cfsStiffenerSchema.extend({ support: z.number().int().min(1).max(8).optional(), atFt: z.number().finite().nonnegative().optional() }).refine((x) => (x.support === undefined) !== (x.atFt === undefined), "stands at a support or at a place, one of the two")).max(28).optional(),
  combination: words, loadSource: words,
  service: z.strictObject({ ...load, points: z.array(z.strictObject(place)).max(20).default([]), spanOver: z.number().finite().min(60).max(1200), source: words }).optional(),
  /** Between braces of the top flange and of the bottom one, or "held" where something holds that flange all along. */
  braces: z.strictObject({ topIn: z.union([plus, z.literal("held")]), bottomIn: z.union([plus, z.literal("held")]), source: words }),
  /** Whether the free end of an overhang is held against moving sideways and twisting. */
  freeEndHeld: z.boolean().default(false),
  kPhi: member.kPhi,
  hole: cfsHoleSchema.extend({ /** Clear from any hole to the edge of an interior bearing. */ supportClearIn: z.number().finite().nonnegative() }).optional(),
  /** What holds the member down where a support pulls on it. */
  holdDown: z.strictObject({ availableLb: plus, source: words }).optional(),
});
export type CfsSpansInput = z.input<typeof cfsSpansSchema>;

export interface CfsSpansResult {
  readonly shape: CfsShape;
  readonly checks: readonly CfsCheck[];
  readonly passes: boolean;
  readonly complete: boolean;
  readonly worst: number | null;
  /** Most down and most up at each support over every placing of the load, lb. */
  readonly reactions: readonly { readonly atFt: number; readonly mostLb: number; readonly leastLb: number }[];
  readonly momentsLbFt: { readonly sagging: number; readonly hogging: number };
  readonly deflectionIn: number | null;
  readonly patterns: number;
}

/** `bearingIn`: along the flange, or "web" through a connection, or "deck" spread by the deck it stands on. */
export interface CfsPointLoad { readonly atFt: number; readonly loadLb: number; readonly bearingIn?: number | "web" | "deck" | undefined; readonly holeClearIn?: number | undefined }
export interface CfsStripLoad { readonly fromFt: number; readonly toFt: number; readonly steadyPlf: number; readonly patternPlf: number }
export type CfsSpansParsed = z.output<typeof cfsSpansSchema>;
/** The same for a framing system, whose loads can also come spread through the deck. */
export type CfsBeamInput = Omit<CfsSpansParsed, "points"> & { readonly points: readonly CfsPointLoad[] };
/**
 * The same beam as a floor or roof lays it: on one span or more, with loads that arrive at a place from the members
 * hung on it (a live part, that may be there or not), and with ends that hang in a connector, whose web bears on nothing.
 */
export interface CfsFramedBeam {
  readonly patternPoints?: readonly CfsPointLoad[];
  readonly servicePatternPoints?: readonly CfsPointLoad[];
  /** Loads along part of the member, from its left end, on top of the uniform ones. */
  readonly strips?: readonly CfsStripLoad[];
  readonly serviceStrips?: readonly CfsStripLoad[];
  /** The caller holds the member down, and checks it: this says how hard it pulls and no more. */
  readonly upliftElsewhere?: boolean;
  /** Per support: true where a connector takes the reaction out of the web, so its crippling is not a check of this member. */
  readonly hung?: readonly boolean[];
  /** One stiffener that stands at every support the member bears on and under every load on its flange. */
  readonly stiffener?: CfsStiffener | undefined;
}

export function checkCfsSpans(i: CfsSpansParsed): CfsSpansResult | { refused: string } {
  if (i.spansFt.length < 2 && !i.leftOverhangFt && !i.rightOverhangFt) return { refused: "One span on two supports is struct.cfs_member. This is for more spans or an overhang." };
  return checkCfsBeam(i);
}

/** One load at each place: solveBeam puts a node at every one. */
function gather(points: readonly BeamPoint[]): BeamPoint[] {
  // The first load's own place is kept: rounding it would put a node a hair off its support.
  const by = new Map<number, BeamPoint>();
  for (const p of points) { const key = Math.round(p.at * 1000); const was = by.get(key); by.set(key, { at: was?.at ?? p.at, load: (was?.load ?? 0) + p.load }); }
  return [...by.values()];
}

export interface CfsPlacedLoad { readonly steadyPlf: number; readonly patternPlf: number; readonly points: readonly CfsPointLoad[]; readonly patternPoints?: readonly CfsPointLoad[] | undefined; readonly strips?: readonly CfsStripLoad[] | undefined }

/** Loads that press on the top flange at one place, most of them at once: kips on one member, how long they bear, and the hole nearest. */
interface Pressed { readonly at: number; readonly load: number; readonly bearing: number | undefined; readonly holeClear: number | undefined }
function pressing(points: readonly CfsPointLoad[], live: readonly CfsPointLoad[], count: number): Pressed[] {
  const on = [...points, ...live].filter((p) => p.loadLb > 0 && p.bearingIn !== "web" && p.bearingIn !== "deck");
  const least = (list: readonly (number | undefined)[]) => (list.some((x) => x === undefined) ? undefined : Math.min(...list.flatMap((x) => (x === undefined ? [] : [x]))));
  const places = [...new Set(on.map((p) => Math.round(p.atFt * 1200)))].sort((a, b) => a - b);
  return places.map((key) => {
    const here = on.filter((p) => Math.round(p.atFt * 1200) === key);
    return { at: key / 100, load: here.reduce((sum, p) => sum + p.loadLb, 0) / 1000 / count, bearing: least(here.map((p) => (typeof p.bearingIn === "number" ? p.bearingIn : undefined))), holeClear: least(here.map((p) => p.holeClearIn)) };
  });
}

/** What is always on the beam, then each loaded span's live load by itself: they add up to every placing, for the beam is linear. */
function separately(breaks: readonly number[], supports: readonly number[], l: CfsPlacedLoad, ei: number, count: number, per?: number): { readonly always: BeamResult; readonly spans: readonly BeamResult[] } | null {
  const spans = breaks.length - 1;
  const strips = (l.strips ?? []).map((x) => ({ ...x, a: x.fromFt * 12, b: x.toFt * 12 }));
  const cuts = strips.length ? strips.flatMap((x) => [x.a, x.b]).reduce<number[]>((all, x) => (all.some((m) => Math.abs(m - x) < 0.01) ? all : [...all, x]), [...breaks]).sort((a, b) => a - b) : breaks;
  const spanAt = (x: number): number => { const n = breaks.findIndex((b, k) => k > 0 && x <= b + 1e-9); return n < 1 ? spans - 1 : n - 1; };
  // A load a hair away from a support or a load's end is at it: two nodes that close leave the solver nothing to divide by.
  const onto = (x: number, marks: readonly number[]): number => marks.find((m) => Math.abs(m - x) < 0.01) ?? x;
  const inches = (p: CfsPointLoad): BeamPoint => ({ at: strips.length || l.patternPoints?.length ? onto(p.atFt * 12, cuts) : p.atFt * 12, load: p.loadLb / 1000 / count });
  const steady = l.points.map(inches);
  const live = (l.patternPoints ?? []).map((p) => ({ ...inches(p), span: spanAt(p.atFt * 12) }));
  const segments = cuts.slice(1).map((b, n) => {
    const mid = (b + (cuts[n] ?? 0)) / 2;
    const on = strips.filter((x) => mid > x.a && mid < x.b);
    return { span: spanAt(mid), steady: l.steadyPlf + on.reduce((sum, x) => sum + x.steadyPlf, 0), pattern: l.patternPlf + on.reduce((sum, x) => sum + x.patternPlf, 0) };
  });
  const own = Array.from({ length: spans }, (_, span) => span).filter((span) => live.some((p) => p.span === span) || segments.some((x) => x.span === span && x.pattern > 0));
  const [always, ...each] = solveBeams(cuts, supports, [
    { w: segments.map((x) => x.steady / 12000 / count), points: gather(steady) },
    ...own.map((span) => ({ w: segments.map((x) => (x.span === span ? x.pattern : 0) / 12000 / count), points: gather(live.filter((p) => p.span === span)) })),
  ], ei, per) ?? [];
  return always ? { always, spans: each } : null;
}

/** The beam under every placing of its live load, each span with it or without: kips and inches, for one of `count` members. */
export function placeLoads(breaks: readonly number[], supports: readonly number[], l: CfsPlacedLoad, ei: number, count: number): BeamResult[] {
  const r = separately(breaks, supports, l, ei, count);
  return r ? Array.from({ length: 2 ** r.spans.length }, (_, bits) => addBeams([r.always, ...r.spans.filter((_r, n) => ((bits >> n) & 1) === 1)], supports)) : [];
}

/** The most and least each support carries over every placing, kips. The worst placing for a support is every span that adds to it. */
export const placeReactions = keptByInputs(reactionsOf);
function reactionsOf(breaks: readonly number[], supports: readonly number[], l: CfsPlacedLoad, count: number): readonly { readonly most: number; readonly least: number }[] {
  const r = separately(breaks, supports, l, 1, count, 0);
  if (!r) return [];
  const of = (n: number, side: 1 | -1): number => r.spans.reduce((sum, x) => sum + side * Math.max(0, side * (x.reactions[n] ?? 0)), r.always.reactions[n] ?? 0);
  return supports.map((_, n) => ({ most: of(n, 1), least: of(n, -1) }));
}

/** Every input of the check is in `i` and `framed`: its section, steel, holes, braces, loads, method and design method. */
export const checkCfsBeam = (i: CfsBeamInput, framed: CfsFramedBeam = {}): CfsSpansResult | { refused: string } => keptBeam(i, framed);
const keptBeam = keptByInputs(beamOf);
function beamOf(i: CfsBeamInput, framed: CfsFramedBeam): CfsSpansResult | { refused: string } {
  const parsed = shapeOf(i);
  if (!parsed.ok) return { refused: parsed.reason };
  const { shape } = parsed;
  if (shape.kind !== "stud") return { refused: `${shape.designation} has no lips. This checks lipped C-sections; a track is struct.cfs_track.` };
  if (i.fuKsi < i.fyKsi) return { refused: "Fu is less than Fy." };
  const [left, right] = [i.leftOverhangFt ?? 0, i.rightOverhangFt ?? 0];
  const lengths = [...(left ? [left] : []), ...i.spansFt, ...(right ? [right] : [])];
  const breaks = lengths.reduce<number[]>((at, l) => [...at, (at[at.length - 1] ?? 0) + l * 12], [0]);
  const end = breaks[breaks.length - 1] ?? 0;
  const supports = breaks.slice(left ? 1 : 0, right ? -1 : undefined);
  const bearing = typeof i.bearingIn === "number" ? supports.map(() => i.bearingIn as number) : i.bearingIn;
  if (bearing.length !== supports.length) return { refused: `There are ${supports.length} supports. State a bearing length for each, or one for all.` };
  if ([...i.points, ...(i.service?.points ?? [])].some((p) => p.atFt * 12 > end + 1e-6)) return { refused: "A load is past the member's end." };
  if (!i.steadyPlf && !i.patternPlf && !i.points.length && !framed.patternPoints?.length && !framed.strips?.length) return { refused: "There is no load to check." };

  const m: CfsMaterial = { fyKsi: i.fyKsi, fuKsi: i.fuKsi };
  const { count } = i;
  const list = new CheckList(i.method);
  const placings = (l: CfsPlacedLoad): BeamResult[] => placeLoads(breaks, supports, l, 1, count);
  const runs = placings({ ...i, patternPoints: framed.patternPoints, strips: framed.strips });
  if (!runs.length) return { refused: "The member can move freely as described." };
  const stations = runs.flatMap((r) => r.stations);
  const sag = most(stations, (s) => s.moment);
  const hog = most(stations, (s) => -s.moment);
  const V = most(stations, (s) => Math.abs(s.shear));

  // Strength each way, by the flange that way compresses. No help is taken from the moment's shape (Cb is 1).
  const kPhi = i.kPhi?.value;
  const hole = i.hole;
  const direct = i.directStrength;
  const between = (flange: number | "held", length: number) => (flange === "held" ? { lyIn: 1, ltIn: 1 } : { lyIn: Math.min(flange, length), ltIn: Math.min(flange, length) });
  const bend = (flange: number | "held", length: number) => (direct
    ? directBending(shape, m, between(flange, length), { hole, kPhi, direct, braced: flange === "held" })
    : strongAxisBending(shape, m, between(flange, length), { ...(hole ? { hole } : {}), ...(kPhi !== undefined ? { kPhi } : {}), braced: flange === "held" }));
  const longest = Math.max(...lengths) * 12;
  if (sag > 0) list.strength("sagging", "Bending that compresses the top flange", "lbf.ft", sag, bend(i.braces.topIn, longest), count);
  if (hog > 0) list.strength("hogging", "Bending that compresses the bottom flange", "lbf.ft", hog, bend(i.braces.bottomIn, longest), count);
  // A free end that can sway and twist buckles at a longer length than its own.
  const loose = (left || right) && !i.freeEndHeld && (i.braces.bottomIn !== "held" || i.braces.topIn !== "held");
  if (loose) list.open("free_end", "Free end of the overhang", "Hold the free end against moving sideways and twisting, and say so (freeEndHeld). Without that the overhang's buckling length is longer than the braces give, and S100 gives no factor for it.", "F2", null, "1", "unsupported");
  const va = list.strength("shear", "Shear", "lbf", V, webShear(shape, m, hole), count);
  const local = direct
    ? directBending(shape, m, { lyIn: 1, ltIn: 1 }, { hole, direct, localOnly: true })
    : strongAxisBending(shape, m, { lyIn: 1, ltIn: 1 }, { ...(hole ? { hole } : {}), kPhi: 1e6, braced: true });
  if (va !== null && local.ok) {
    const mao = i.method === "ASD" ? local.nominal / local.safety : local.nominal * local.phi;
    list.sum("bending_shear", "Bending with shear", most(stations, (s) => Math.hypot(s.moment / mao, s.shear / va)), 1, "H2", "the worst place over every placing of the load");
  }

  const pressed = pressing(i.points, framed.patternPoints ?? [], count);
  /** Where a stiffener stands, inches from the left end. One under a load straight over a support serves both. */
  const stands = (k: { readonly support?: number | undefined; readonly atFt?: number | undefined }) => (k.support === undefined ? (k.atFt ?? 0) * 12 : supports[k.support - 1] ?? NaN);
  const stiffenerAt = (x: number): CfsStiffener | undefined => (i.stiffeners ?? []).find((k) => Math.abs(stands(k) - x) < 0.5) ?? framed.stiffener;
  const astray = (i.stiffeners ?? []).find((k) => ![...supports, ...pressed.map((p) => p.at)].some((x) => Math.abs(stands(k) - x) < 0.5));
  if (astray) return { refused: `A stiffener stands ${astray.support !== undefined ? `at support ${astray.support}, and there are ${supports.length}` : `at ${astray.atFt} ft, where no load lands on the flange`}.` };
  /** Moment and web crippling of the same placing, H3. A web with a stiffener that counts is not the bare web that rule is for. */
  const withMoment = (key: string, label: string, web: CfsStrength, sum: number, how: string) => {
    if (!web.ok || !local.ok || web.clause.startsWith("F5") || !(sum > 0)) return;
    list.sum(key, label, sum, i.method === "ASD" ? 1.33 / 1.7 : 1.33 * 0.9, "H3", how);
  };
  const near = (clear: number) => `a load across from it is ${Math.max(0, clear).toFixed(1)} in clear, under ${NEAR_WEBS} webs`;
  const reactions = supports.map((x, n) => {
    const each = runs.map((r) => r.reactions[n] ?? 0);
    return { atFt: x / 12, mostLb: Math.max(...each) * 1000 * count, leastLb: Math.min(...each) * 1000 * count };
  });
  supports.forEach((x, n) => {
    const N = bearing[n] ?? 0;
    const name = `support ${n + 1}`;
    const P = Math.max(0, ...runs.map((r) => r.reactions[n] ?? 0));
    if (P > 0 && !framed.hung?.[n]) {
      // An end within 1.5 of the flat web counts as an end, whatever hangs past it (G5).
      const across = pressed.length ? Math.min(...pressed.map((p) => Math.abs(p.at - x) - (N + (p.bearing ?? 0)) / 2)) : undefined;
      const at = cripplingCase(shape, { endIn: Math.min(x, end - x) - N / 2, oppositeIn: across });
      const interior = at === "interior-one-flange";
      const bare = webCrippling(shape, m, N, at, hole ? { hole, ...(interior ? { holeClearIn: hole.supportClearIn } : {}) } : {});
      const told: CfsStrength = bare.ok && across !== undefined && at.endsWith("two-flange") ? { ...bare, notes: [...bare.notes, near(across)] } : bare;
      const stiff = stiffenerAt(x);
      const web = stiff ? stiffenedBearing(shape, m, N, at, stiff, told, i.method) : told;
      list.strength(`support_${n + 1}`, `Reaction on the web, ${name}`, "lbf", P, web, count);
      if (web.ok && local.ok) withMoment(`support_${n + 1}_bending`, `Bending with web crippling, ${name}`, web, Math.max(...runs.map((r) => { const M = Math.max(0, -(r.atSupports[n]?.moment ?? 0)); return M > 0 ? (0.91 * Math.max(0, r.reactions[n] ?? 0)) / web.nominal + M / local.nominal : 0; })), "the moment and reaction of the same placing of the load");
    }
    const up = Math.max(0, ...runs.map((r) => -(r.reactions[n] ?? 0))) * 1000 * count;
    if (up > 0.5 && !framed.upliftElsewhere) {
      if (i.holdDown) list.sum(`support_${n + 1}_uplift`, `Uplift, ${name}`, up, i.holdDown.availableLb, "J4", `as stated by ${i.holdDown.source}`, "lbf");
      else list.open(`support_${n + 1}_uplift`, `Uplift, ${name}`, "The member pulls up here. State what holds it down.", "J4", up);
    }
  });

  pressed.forEach((p, n) => {
    const key = `load_${n + 1}`;
    const name = `load at ${(p.at / 12).toFixed(1)} ft`;
    const label = `Load on the web, ${name}`;
    if (p.bearing === undefined) return list.open(key, label, 'State how long it bears on the flange (bearingIn on the load), or "web" where it comes in through a connection to the web.', "G5", p.load * 1000 * count);
    const N = p.bearing;
    // A support that hangs in a connector presses on no flange.
    const clears = supports.flatMap((x, k) => (framed.hung?.[k] || !runs.some((r) => (r.reactions[k] ?? 0) > 0) ? [] : [Math.abs(p.at - x) - (N + (bearing[k] ?? 0)) / 2]));
    const across = clears.length ? Math.min(...clears) : undefined;
    const at = cripplingCase(shape, { endIn: Math.min(p.at, end - p.at) - N / 2, oppositeIn: across });
    const bare: CfsStrength = hole && at === "interior-one-flange" && p.holeClear === undefined ? { ok: false, open: true, clause: "G6", reason: "State how far the nearest hole is from this load (holeClearIn on the load)." } : webCrippling(shape, m, N, at, hole ? { hole, ...(p.holeClear === undefined ? {} : { holeClearIn: p.holeClear }) } : {});
    const told: CfsStrength = bare.ok && across !== undefined && at.endsWith("two-flange") ? { ...bare, notes: [...bare.notes, near(across)] } : bare;
    const stiff = stiffenerAt(p.at);
    const web = stiff ? stiffenedBearing(shape, m, N, at, stiff, told, i.method) : told;
    list.strength(key, label, "lbf", p.load, web, count);
    if (web.ok && local.ok) {
      const M = most(stations.filter((s) => Math.abs(s.x - p.at) < 0.02), (s) => Math.abs(s.moment));
      withMoment(`${key}_bending`, `Bending with web crippling, ${name}`, web, M > 0 ? (0.91 * p.load) / web.nominal + M / local.nominal : 0, "all of the load, with the largest moment there under any placing");
    }
  });

  let deflectionIn: number | null = null;
  if (i.service) {
    const s = i.service;
    const served = { ...s, patternPoints: framed.servicePatternPoints, strips: framed.serviceStrips };
    const moved = placings(served);
    // The least effective section anywhere serves for the whole length, which overstates the movement.
    const servedMoment = most(moved.flatMap((r) => r.stations), (p) => Math.abs(p.moment));
    const stiff = direct ? [i.braces.topIn, i.braces.bottomIn].map((flange) => directInertia(shape, servedMoment, between(flange, longest), { hole, kPhi, direct, material: m, braced: flange === "held" })) : [{ ixIn4: serviceInertia(shape, servedMoment, hole) }];
    const inertia = Math.min(...stiff.map((x) => ("missing" in x ? NaN : x.ixIn4)));
    const lacking = stiff.find((x) => "missing" in x);
    let worst = { ratio: 0, sag: 0, limit: 1 };
    lengths.forEach((l, n) => {
      const [a, b] = [breaks[n] ?? 0, breaks[n + 1] ?? 0];
      // An overhang's limit is read on twice its length, as IBC Table 1604.3 does.
      const limit = ((a < (supports[0] ?? 0) || b > (supports[supports.length - 1] ?? 0) ? 2 : 1) * l * 12) / s.spanOver;
      const moves = most(moved.flatMap((r) => r.stations.filter((p) => p.x >= a - 1e-9 && p.x <= b + 1e-9)), (p) => Math.abs(p.sag)) / (CFS_E * inertia);
      if (moves / limit > worst.ratio) worst = { ratio: moves / limit, sag: moves, limit };
    });
    if (lacking && "missing" in lacking) list.open("deflection", "Deflection", lacking.missing, "L2", null, "in");
    else {
      deflectionIn = worst.sag;
      list.sum("deflection", "Deflection", worst.sag, worst.limit, "L2", `length over ${s.spanOver}, twice the length for an overhang, with the least ${direct ? "Direct Strength Method stiffness" : "effective section"} all along`, "in");
    }
  } else list.open("deflection", "Deflection", "State the service load and the limit.", "L2", null, "in");
  return { shape, checks: list.checks, passes: list.passes, complete: list.complete, worst: list.worst, reactions, momentsLbFt: { sagging: (sag * 1000 * count) / 12, hogging: (hog * 1000 * count) / 12 }, deflectionIn, patterns: runs.length };
}
