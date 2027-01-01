// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { swayFactor } from "./cfs-sway";
import type { FramingOpeningInput } from "../wood-framing/wall-framing-members";
import { cfsHeaderSchema, checkCfsHeader, type CfsHeaderInput } from "./cfs-built-up";
import { sectionFor, selectedProduct, type CfsProduct } from "./cfs-catalog";
import { CheckList, type CfsCheck } from "./cfs-check";
import { cfsFramingEditionSchema, framingEdition, underEdition, type CfsEditions } from "./cfs-edition";
import { cfsMemberSchema, checkCfsMember } from "./cfs-member";
import { designationKey } from "./cfs-section";
import { pressesAcross } from "./cfs-strength";
import { cfsShearWallSchema, checkCfsShearWall } from "./cfs-shear-wall";
import { cfsStrapWallSchema, checkCfsStrapWall } from "./cfs-strap-wall";
import { bendTrack, cfsUpliftSchema, checkCfsTrack, checkCfsUplift, envelope, flangesNetAreaIn2, trackRuns, IN_LINE_IN } from "./cfs-track";
import type { CfsSeparateItem } from "./cfs-wall-design";
import type { CfsWallDemand } from "./cfs-takedown";
import type { CfsWallMember } from "./cfs-wall-members";
import type { CfsWallDesign, CfsWallSettings } from "./cfs-wall-settings";

/**
 * What a steel wall is beyond its members: the load that lands on its top
 * track, its tracks across openings, its headers as assembled, the path uplift
 * takes, its anchors, and the panels that brace the building.
 *
 * The engineer states the loads, the connection strengths and the tables'
 * figures. Heights, openings, stud places, spacing, sections and their selected
 * products are read from the wall, so moving an opening or changing a stud
 * works all of it out again. An item closes only when its checks are made.
 */

const IN = 25.4;
const FT = 304.8;
const plus = z.number().finite().positive();
const words = z.string().trim().min(3).max(200);
const mm = z.number().finite().nonnegative().max(200_000);
const held = z.union([plus, z.literal("held")]);
const strength = z.strictObject({ availableLb: plus, source: words });
const strap = cfsStrapWallSchema.shape;
const sheet = cfsShearWallSchema.shape;

/** The chord's gravity loads and bracing. Its section and steel are the set's unless given: a selected product stands for its designation. */
const chord = z.strictObject({
  designation: z.string().trim().min(6).max(20).optional(), count: z.union([z.literal(1), z.literal(2)]), gravityLb: strap.chord.shape.gravityLb, leastGravityLb: strap.chord.shape.leastGravityLb,
  lyIn: plus, ltIn: plus, bracingSource: words, end: strap.chord.shape.end,
});
const place = { name: z.string().trim().min(1).max(20), /** Along the wall from its start, to the outsides of its end studs. */ fromMm: mm, toMm: mm, shearLb: plus, combination: words, loadSource: words, basis: z.enum(["seismic", "other"]), chord, holdDown: strap.holdDown, shearAnchorage: strap.shearAnchorage, overstrength: strap.overstrength, drift: strap.drift, above: strap.above, finish: strap.finish, sway: strap.sway };
/** The framed wall is one story, so a panel is as tall as the wall. */
const panel = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("strap"), ...place, strap: strap.strap, strapEnd: strap.strapEnd, frame: strap.frame }),
  z.strictObject({ kind: z.literal("sheathed"), type: z.enum(["I", "II"]).default("I"), ...place, sheathing: sheet.sheathing, collector: sheet.collector, anchorageUplift: sheet.anchorageUplift, measured: sheet.measured }),
]);

export const cfsWallSystemsSchema = z.strictObject({
  /** Joists or trusses on the top track, evenly spaced: the first one's place from the wall's start. */
  landing: z.strictObject({ spacingMm: z.number().finite().min(100).max(3000), firstMm: mm, loadLb: plus, source: words }).optional(),
  /** Tracks over and under openings, under the wall's transverse load. */
  openings: z.strictObject({ bracedIn: held, bracingSource: words, end: strength }).optional(),
  /** Headers as assembled, in place of two halves each on its own. */
  header: z.strictObject({ assembly: cfsHeaderSchema.shape.assembly, detail: words, topTrackFlanges: z.enum(["down_over_header", "up"]).optional(), webShare: cfsHeaderSchema.shape.webShare, fasteners: cfsHeaderSchema.shape.fasteners, ends: strength }).optional(),
  /** Net uplift after the dead load the combination allows. */
  uplift: z.strictObject({
    combination: words, source: words, /** On each common stud. Left out where the loads come from a gravity path (takedown). */ studLb: plus.optional(), /** Along openings. */ headerPlf: z.number().finite().nonnegative().default(0),
    screws: cfsUpliftSchema.shape.screws, /** How far a stud can stand from an anchor. Half the anchor spacing unless each is placed. */ offAnchorIn: z.number().finite().nonnegative().optional(),
    /** A hold-down on every stud, in place of the track carrying the pull to the anchors. netAreaIn2: what is left of the stud where it is fastened. */ holdDown: strength.extend({ netAreaIn2: plus.optional() }).optional(),
    /** At each side of an opening: header to stud, and stud to foundation. */ opening: z.strictObject({ headerTieLb: plus, holdDownLb: plus, /** What is left of the king at its hold-down's fasteners, counted as S100 J6.2 does. */ kingNetAreaIn2: plus.optional(), source: words }).optional(),
  }).optional(),
  /** Bottom track: one anchor's strength across the wall and in tension with its washer, and what one stud can bear on. */
  anchors: z.strictObject({ spacingMm: z.number().finite().min(50).max(3000), shearLb: plus, tensionLb: plus, bearingLb: plus, source: words }).optional(),
  panels: z.array(panel).max(4).default([]),
});
export type CfsWallSystems = z.output<typeof cfsWallSystemsSchema>;

export interface CfsPanel { readonly name: string; readonly kind: "strap" | "sheathed"; readonly type: "I" | "II"; readonly fromMm: number; readonly toMm: number; readonly status: "ok" | "over" | "not_checked"; /** What it was checked for, a stated B2 included. */ readonly shearLb: number; readonly holdDownLb: number | null; readonly made: string; readonly faces: 1 | 2 }
/** Flat straps across a bay, as they are drawn. Nothing about what they hold. */
export const cfsDrawnStrapSchema = z.strictObject({ fromMm: mm, toMm: mm, widthIn: plus.max(24), thicknessIn: plus.max(0.25), faces: z.union([z.literal(1), z.literal(2)]) });
export type CfsDrawnStrap = z.output<typeof cfsDrawnStrapSchema>;
export const drawnStraps = (s: CfsWallSystems | null): readonly CfsDrawnStrap[] =>
  (s?.panels ?? []).flatMap((p) => (p.kind === "strap" ? [{ fromMm: p.fromMm, toMm: p.toMm, widthIn: p.strap.widthIn, thicknessIn: p.strap.thicknessIn, faces: p.strap.faces }] : []));

export interface CfsSystemRow { readonly target: string; readonly designation: string; readonly members: readonly string[]; readonly checks: readonly CfsCheck[]; readonly status: "ok" | "over" | "not_checked"; readonly why: string }
/** A header checked as assembled, with what its check was given: enough to say how its load is split, and to work its web out by the other method. */
export interface CfsAssembledHeader { readonly target: string; readonly input: CfsHeaderInput; /** Its nearest load presses the same piece of web as the jack does. */ readonly pressed: boolean; readonly checks: readonly CfsCheck[] }
export interface CfsSystemsRead {
  readonly rows: readonly CfsSystemRow[];
  /** Items whose checks were all made here, and where to read them. */
  readonly worked: ReadonlyMap<CfsSeparateItem, string>;
  /** Openings whose header is checked as assembled. */
  readonly headers: ReadonlySet<string>;
  readonly assembled: readonly CfsAssembledHeader[];
  readonly panels: readonly CfsPanel[];
}

export interface CfsSystemsInput {
  readonly settings: CfsWallSettings;
  readonly design: CfsWallDesign;
  readonly members: readonly CfsWallMember[];
  readonly openings: readonly FramingOpeningInput[];
  readonly lengthMm: number;
  readonly heightMm: number;
  /** Each full-height stud with the wall it holds. */
  readonly uprights: readonly { readonly m: CfsWallMember; readonly tributaryMm: number; readonly axialLb: number; readonly plf: number }[];
  readonly unbracedMm: (m: CfsWallMember) => number;
  /** What a gravity path brings it, in place of loads stated by hand. */
  readonly demand: CfsWallDemand | null;
  readonly codeReason: string | null;
  /** The same for panels that resist earthquakes. */
  readonly seismicReason: string | null;
  /** The recorded editions its panels are worked out under. */
  readonly editions: CfsEditions;
}

const steelOf = (products: readonly CfsProduct[], d: CfsWallDesign, designation: string, track = false) => {
  const p = selectedProduct(products, designation);
  return {
    designation, fyKsi: p?.fyKsi ?? (track ? d.trackFyKsi ?? d.fyKsi : d.fyKsi), fuKsi: p?.fuKsi ?? (track ? d.trackFuKsi : d.fuKsi), ...(p?.dimensions ? { dimensions: { ...p.dimensions, source: p.source } } : {}),
    materialSource: p ? `${p.maker}${p.productId ? ` ${p.productId}` : ""}, ${p.source}`.slice(0, 200) : d.materialSource,
  };
};

/** Clear along a header from the cripple nearest a jack to the edge of that jack, inches. Under zero, the cripple stands over it. */
export function clearOfJacks(header: CfsWallMember, cripples: readonly CfsWallMember[], openingMm: number): number {
  const jack = (header.lengthMm - openingMm) / 2;
  return Math.min(...cripples.map((c) => Math.min(c.u0 - (header.u0 + jack), header.u1 - jack - c.u1))) / IN;
}

/** The shortest bearing the web crippling check takes, S100 G5. */
const LEAST_BEARING_IN = 0.75;
/** The load at one place on a header's web: a cripple's, or a member's that comes through the track with no cripple between. */
export function headerPoint(demand: CfsWallDemand | null, o: FramingOpeningInput, header: CfsWallMember, cripples: readonly CfsWallMember[], plf: number | undefined, spacingMm: number, flangeIn: number | null): { readonly loadLb: number; readonly lengthIn: number; readonly clearIn: number } | null {
  const over = cripples.filter((m) => m.key.includes("-cripple-t"));
  const brought = demand?.headers[o.id];
  if (over.length) {
    const loadLb = demand ? brought?.pointLb ?? 0 : ((plf ?? 0) * spacingMm) / FT;
    return loadLb > 0 && flangeIn !== null ? { loadLb, lengthIn: flangeIn, clearIn: clearOfJacks(header, over, o.widthMm) } : null;
  }
  // How wide the member over it bears isn't known here, so the least S100 G5 covers is taken.
  return brought && brought.directIn !== null && brought.pointLb > 0 ? { loadLb: brought.pointLb, lengthIn: LEAST_BEARING_IN, clearIn: brought.directIn - (header.lengthMm - o.widthMm) / 2 / IN - LEAST_BEARING_IN / 2 } : null;
}

/** The openings whose loaded header has a cripple within 1.5 webs of a jack, so that the two press on one piece of its web (S100 G5). */
export function headersPressedAcross(settings: CfsWallSettings, members: readonly CfsWallMember[], openings: readonly FramingOpeningInput[]): string[] {
  return openings.filter((o) => {
    const header = members.find((m) => m.openingId === o.id && m.role === "header");
    const cripples = members.filter((m) => m.openingId === o.id && m.key.includes("-cripple-t"));
    const section = header && sectionFor(settings.products, header.designation);
    return !!header && !!section?.ok && cripples.length > 0 && (settings.design?.headerPlf[o.id] ?? settings.design?.headerPlf["*"] ?? 0) > 0 && pressesAcross(section.shape, clearOfJacks(header, cripples, o.widthMm));
  }).map((o) => o.mark || o.id);
}

/** What one jack of an opening is checked for where its loads are stated by hand. Null where no load along the opening is stated. */
export const statedJackLb = (plf: number | undefined, headerMm: number, jacks: number): number | null => (plf === undefined ? null : (plf * headerMm) / FT / jacks);

/** The jacks of each opening with a header, and what each presses on the bottom track with. */
export function jacksBearing(d: CfsWallDesign, members: readonly CfsWallMember[], openings: readonly FramingOpeningInput[], demand: CfsWallDemand | null): { readonly name: string; readonly lb: number | null }[] {
  return openings.flatMap((o) => {
    const header = members.find((m) => m.openingId === o.id && m.role === "header");
    const jacks = members.filter((m) => m.openingId === o.id && m.role === "jack_stud");
    if (!header || !jacks.length) return [];
    const stated = statedJackLb(d.headerPlf[o.id] ?? d.headerPlf["*"], header.lengthMm, jacks.length);
    // A jack with loads of its own is checked for those: on top of a path's, and in place of the opening's.
    const each = jacks.map((m) => { const own = d.members[m.key]?.axialLb; return demand ? (demand.members[m.key]?.downLb ?? 0) + (own ?? 0) : own ?? stated; });
    return [{ name: o.mark || o.id, lb: each.some((x) => x === null) ? null : Math.max(0, ...each.map((x) => x ?? 0)) }];
  });
}

/**
 * The openings whose jacks press harder on what they bear on than any full-height stud does, or whose load nobody stated.
 * Until 2026-12-31 a wall with loads stated by hand was checked there for its studs alone (CFS-P6-12).
 */
export function jacksBearMore(settings: CfsWallSettings, members: readonly CfsWallMember[], openings: readonly FramingOpeningInput[], studLb: number): string[] {
  const d = settings.design;
  if (!d || d.takedown || !settings.systems?.anchors) return [];
  return jacksBearing(d, members, openings, null).filter((x) => x.lb === null || x.lb > studLb).map((x) => x.name);
}

type Upright = CfsSystemsInput["uprights"][number];
/** The studs and sill cripples someone gave loads of their own, with what each is checked for: on top of a path's share, and in place of the wall's. */
function ownBearing(d: CfsWallDesign, members: readonly CfsWallMember[], uprights: readonly Upright[], demand: CfsWallDemand | null): Map<string, number> {
  const stands = members.filter((m) => d.members[m.key] && (uprights.some((x) => x.m.key === m.key) || m.key.includes("-cripple-b")));
  return new Map(stands.map((m) => [m.key, Math.max(0, (d.members[m.key]?.axialLb ?? 0) + (demand?.members[m.key]?.downLb ?? 0))]));
}

/** What presses hardest on the bottom track: a stud's share of the wall, a jack, or a member with loads of its own. */
export function hardestOnTrack(d: CfsWallDesign, members: readonly CfsWallMember[], openings: readonly FramingOpeningInput[], uprights: readonly Upright[], demand: CfsWallDemand | null): { readonly lb: number; readonly what: string; readonly unsaid: readonly string[] } {
  const own = ownBearing(d, members, uprights, demand);
  const jacks = jacksBearing(d, members, openings, demand);
  const all = [
    { lb: Math.max(0, ...uprights.filter((x) => !own.has(x.m.key)).map((x) => x.axialLb)), what: "a stud" },
    ...[...own].map(([key, lb]) => ({ lb, what: key })), ...jacks.map((x) => ({ lb: x.lb ?? 0, what: `a jack at ${x.name}` })),
  ];
  return { ...all.reduce((most, x) => (x.lb > most.lb ? x : most)), unsaid: jacks.filter((x) => x.lb === null).map((x) => x.name) };
}

/** The members with loads of their own that change what the bottom track is checked for. Until 2026-12-31 each counted only for its share of the wall there (CFS-P6-13). */
export function ownLoadsBear(settings: CfsWallSettings, members: readonly CfsWallMember[], openings: readonly FramingOpeningInput[], uprights: readonly Upright[], demand: CfsWallDemand | null): string[] {
  const d = settings.design;
  if (!d || !settings.systems?.anchors) return [];
  const own = ownBearing(d, members, uprights, demand);
  const was = Math.max(0, ...uprights.map((x) => x.axialLb), ...jacksBearing(d, members, openings, demand).map((x) => x.lb ?? 0));
  return own.size && Math.abs(hardestOnTrack(d, members, openings, uprights, demand).lb - was) > 1e-6 ? [...own.keys()] : [];
}

export function designCfsSystems(i: CfsSystemsInput): CfsSystemsRead {
  const { settings: s, design: d, members, openings } = i;
  const l = s.layout;
  // A path's loads land on the track and lift the studs whether or not anything more is stated.
  const sys: CfsWallSystems | null = s.systems ?? (i.demand ? { panels: [] } : null);
  const rows: CfsSystemRow[] = [];
  const worked = new Map<CfsSeparateItem, string>();
  const headers = new Set<string>();
  const assembled: CfsAssembledHeader[] = [];
  const panels: CfsPanel[] = [];
  if (!sys || !l) return { rows, worked, headers, assembled, panels };
  const track = sectionFor(s.products, l.track);
  const stud = sectionFor(s.products, l.stud);
  if (!track.ok || !stud.ok) return { rows, worked, headers, assembled, panels };
  const [trackSteel, studSteel] = [steelOf(s.products, d, l.track, true), steelOf(s.products, d, l.stud)];
  const s240 = framingEdition(i.editions);
  const { demand } = i;
  const by = (name: string | undefined) => (demand && name ? { combination: `${name}, with ${d.combination}`.slice(0, 200), loadSource: demand.said } : {});
  const said = { ...(s240 === "2020" ? { edition: s240 } : {}), method: d.method, combination: d.combination, loadSource: d.loadSource };
  const keys = (...roles: CfsWallMember["role"][]) => members.filter((m) => roles.includes(m.role)).map((m) => m.key);
  const nameOf = (o: FramingOpeningInput) => o.mark || o.id;

  const row = (target: string, designation: string, on: readonly string[], raw: { readonly checks: readonly CfsCheck[]; /** Checks someone else makes, by key. */ readonly elsewhere?: ReadonlySet<string> } | { readonly refused: string }): CfsSystemRow["status"] => {
    const r = "refused" in raw ? raw : { ...raw, checks: underEdition(raw.checks, s240) };
    const base = { target, designation, members: on };
    if (i.codeReason ?? ("refused" in r)) { rows.push({ ...base, checks: [], status: "not_checked", why: i.codeReason ?? ("refused" in r ? r.refused : "") }); return "not_checked"; }
    if ("refused" in r) return "not_checked";
    const over = r.checks.filter((c) => c.status === "over");
    const left = r.checks.find((c) => (c.status === "unsupported" || c.status === "not_checked") && !r.elsewhere?.has(c.key));
    const worst = r.checks.reduce((big, c) => Math.max(big, c.ratio ?? 0), 0);
    const status = over.length ? "over" : left || !r.checks.length ? "not_checked" : "ok";
    rows.push({ ...base, checks: r.checks, status, why: over.length ? over.map((c) => `${c.label.toLowerCase()} at ${(c.ratio ?? 0).toFixed(2)}`).join(", ") : left ? `${left.label}: ${left.how}` : `worst ratio ${worst.toFixed(2)}` });
    return status;
  };
  const close = (item: CfsSeparateItem, statuses: readonly CfsSystemRow["status"][], where: string) => { if (statuses.length && statuses.every((x) => x !== "not_checked")) worked.set(item, where); };

  // Load that lands on the top track. What reaches it is a stud, a king or a cripple, wherever the wall put them.
  const land = sys.landing;
  if (land || demand?.track.points.length) {
    const under = members.filter((m) => ["stud", "end_stud", "corner_stud", "tee_backing", "king_stud", "cripple"].includes(m.role) && (m.role !== "cripple" || m.key.includes("-cripple-t"))).map((m) => (m.u0 + m.u1) / 2).sort((a, b) => a - b);
    // Two studs nailed face to face hold the track at one place as far as a span goes.
    const supports = demand ? demand.track.heldIn : under.filter((u, k) => k === 0 || u - (under[k - 1] ?? 0) > 2).map((u) => u / IN);
    const [first, last] = [supports[0] ?? 0, supports[supports.length - 1] ?? 0];
    const marks: { readonly at: number; readonly lb: number }[] = demand ? demand.track.points.map((p) => ({ at: p.atIn, lb: p.lb })) : [];
    if (!demand && land) for (let u = land.firstMm; u <= i.lengthMm + 1; u += land.spacingMm) marks.push({ at: u / IN, lb: land.loadLb });
    const heaviest = Math.max(...marks.map((x) => x.lb));
    const list = new CheckList(d.method);
    const off = marks.map((u) => Math.min(...supports.map((x) => Math.abs(x - u.at))));
    const loose = marks.filter((_, k) => (off[k] ?? 0) > IN_LINE_IN + 1e-9);
    const outside = loose.filter((u) => u.at < first || u.at > last);
    if (l.slipGapMm > 0) list.open("slip", "Load on a slip track", "This track slips over its studs, so it passes no load down to them.", "S240-15 B1.2.3", heaviest);
    if (outside.length) list.open("past_end", "Load past the last stud", `${outside.length} land past the last stud of the wall. Put a stud under them.`, "S240-15 B1.2.3", heaviest);
    const points = loose.filter((u) => u.at >= first && u.at <= last).map((u) => ({ at: u.at, load: u.lb / 1000, span: Math.max(0, supports.findIndex((x) => x > u.at) - 1) }));
    const m = { fyKsi: trackSteel.fyKsi, fuKsi: trackSteel.fuKsi };
    if (points.length && supports.length > 1) {
      // Run over every stud and cut at every stud: a splice can fall anywhere, so the worse of the two counts.
      const zero = supports.slice(1).map(() => 0);
      const whole = trackRuns(supports, zero, points);
      const cut = points.map((p) => p.span).filter((x, k, a) => a.indexOf(x) === k).map((k) => trackRuns([supports[k] ?? 0, supports[k + 1] ?? 0], [0], points.filter((p) => p.span === k).map((p) => ({ ...p, span: 0 }))));
      const span = Math.max(...points.map((p) => (supports[p.span + 1] ?? 0) - (supports[p.span] ?? 0)));
      bendTrack(list, track.shape, m, span, envelope([...whole.runs, ...cut.flatMap((c) => c.runs)]));
    } else if (!outside.length) list.sum("in_line", "Farthest a load lands from a stud", Math.max(0, ...off), IN_LINE_IN, "S240-15 B1.2.3", "in line, so the track doesn't bend", "in");
    // Each load on the stud beneath it, or shared as the lever between two. A path's loads are already on their own studs.
    if (!demand && land) {
    const onto = supports.map((x, k) => marks.reduce((a, { at: u }) => {
      const near = Math.abs(u - x);
      if (near <= IN_LINE_IN + 1e-9) return a + land.loadLb;
      const [p, q] = [supports[k - 1], supports[k + 1]];
      const reach = u < x ? (p !== undefined && u > p + IN_LINE_IN ? x - p : 0) : q !== undefined && u < q - IN_LINE_IN ? q - x : 0;
      return reach > 0 ? a + land.loadLb * (1 - near / reach) : a;
    }, 0));
    const overOpening = (u: number) => openings.some((o) => Math.abs(u * IN - o.centerMm) <= o.widthMm / 2);
    const most = Math.max(0, ...onto.filter((_, k) => !overOpening(supports[k] ?? 0)));
    list.sum("stud_load", "Most it brings to a stud, against the stated stud load", most, Math.max(d.studAxialLb, 1e-9), "-", "the studs are checked for the stated load", "lbf");
    }
    close("top_track", [row("Top track under its loads", track.shape.designation, keys("top_track"), list)], "the top track's checks");
  }

  // Head and sill track across openings.
  const spanned = openings.filter((o) => members.some((m) => m.openingId === o.id && (m.role === "head_track" || m.role === "sill_track")));
  if (sys.openings && spanned.length) {
    const { bracedIn, bracingSource, end } = sys.openings;
    const got = spanned.flatMap((o) => (["head_track", "sill_track"] as const).flatMap((role) => {
      const on = members.filter((m) => m.openingId === o.id && m.role === role);
      const bar = on[0];
      if (!bar) return [];
      // Half of the opening and half of the wall past it.
      const past = role === "head_track" ? i.heightMm - bar.z1 : bar.z0;
      const reachMm = (o.heightMm + Math.max(0, past)) / 2;
      const w = (d.transversePsf * reachMm) / FT;
      if (!(w > 0)) return [row(`${role === "head_track" ? "Head" : "Sill"} track at ${nameOf(o)}`, track.shape.designation, on.map((m) => m.key), { refused: "State the load across the wall (transversePsf)." })];
      return [row(`${role === "head_track" ? "Head" : "Sill"} track at ${nameOf(o)}`, track.shape.designation, on.map((m) => m.key), checkCfsTrack({
        ...trackSteel, ...said, use: "across_opening", spanIn: o.widthMm / IN, spans: 1, points: [], uniformPlf: w, bracedIn, bracingSource, end,
        ...(d.servicePsf !== undefined && d.spanOver ? { service: { uniformPlf: (d.servicePsf * reachMm) / FT, spanOver: d.spanOver, source: d.loadSource } } : {}),
      }))];
    }));
    close("opening_track", got, "the head and sill track checks");
  }

  // Headers as they are put together.
  if (sys.header) {
    const h = sys.header;
    const got = openings.flatMap((o) => {
      const on = members.filter((m) => m.openingId === o.id && m.role === "header");
      const one = on[0];
      if (!one) return [];
      headers.add(o.id);
      const brought = demand?.headers[o.id];
      const plf = demand ? brought?.plf : d.headerPlf[o.id] ?? d.headerPlf["*"];
      const target = `Header at ${nameOf(o)}, as assembled`;
      if (!plf) return [row(target, one.designation, on.map((m) => m.key), { refused: demand ? "The gravity path brings it no load." : "State the load along the wall over this opening." })];
      const served = demand ? brought?.servicePlf : d.headerServicePlf[o.id] ?? d.headerServicePlf["*"];
      const pressing = headerPoint(demand, o, one, members.filter((m) => m.openingId === o.id && m.role === "cripple"), plf, l.spacingMm, stud.shape.flangeIn);
      const input: z.output<typeof cfsHeaderSchema> = {
        ...steelOf(s.products, d, one.designation), ...said, ...by(brought?.by), assembly: h.assembly, detail: h.detail, spanFt: one.lengthMm / FT, uniformPlf: plf, bearingIn: (one.lengthMm - o.widthMm) / 2 / IN,
        ...(pressing ? { concentrated: pressing } : {}),
        ...(h.topTrackFlanges ? { topTrack: { thicknessIn: track.shape.thicknessIn, flangeIn: track.shape.flangeIn, flanges: h.topTrackFlanges } } : {}), ...(h.webShare ? { webShare: h.webShare } : {}), ...(h.fasteners ? { fasteners: h.fasteners } : {}),
        ...(served && d.spanOver ? { service: { uniformPlf: served, spanOver: d.spanOver, source: d.loadSource } } : {}),
      };
      const r = checkCfsHeader(input);
      if ("refused" in r) return [row(target, one.designation, on.map((m) => m.key), r)];
      assembled.push({ target, input, pressed: pressesAcross(r.shape, input.concentrated?.clearIn), checks: r.checks });
      const list = new CheckList(d.method);
      list.checks.push(...r.checks);
      list.sum("ends", "Header's end connection to its king and jack", r.endReactionLb, h.ends.availableLb, "J4", `as stated by ${h.ends.source}`, "lbf");
      return [row(target, one.designation, on.map((m) => m.key), list)];
    });
    close("header_ends", got, "each header as assembled");
  }

  // Uplift, stud by stud and at each side of an opening.
  const common = i.uprights.filter((x) => x.m.role !== "king_stud");
  let pull = 0;
  // A path that states lifting wind settles it: what each stud is pulled by, or that nothing lifts.
  const pulled = demand ? Object.values(demand.members).reduce((big, x) => (x.upLb > big.upLb ? x : big), { upLb: 0, upBy: "" }) : null;
  const lifts = !!pulled && (pulled.upLb > 0 || Object.values(demand?.headers ?? {}).some((h) => h.upPlf > 0));
  if (demand?.windUpStated && !lifts) worked.set("uplift", `path ${demand.path}: its dead load holds the wall down in every combination with wind`);
  else if (demand?.windUpStated && !sys.uplift) row("Uplift through the studs", stud.shape.designation, keys("bottom_track"), { checks: [{ key: "path_uplift", label: "Uplift the path leaves on one stud", status: "not_checked", demand: pulled?.upLb ?? 0, capacity: null, unit: "lbf", ratio: null, clause: "J6", how: `${Math.round(pulled?.upLb ?? 0).toLocaleString("en-US")} lb by ${pulled?.upBy ?? ""}. State its screws, ties and hold-downs (systems.uplift).` }] });
  if (sys.uplift && (!demand || lifts)) {
    const u = sys.uplift;
    const upOf = (list: readonly { readonly m: CfsWallMember }[]) => Math.max(0, ...list.map((x) => demand?.members[x.m.key]?.upLb ?? 0));
    const lift = { method: d.method, combination: demand && pulled?.upBy ? pulled.upBy.padEnd(3) : u.combination, loadSource: demand ? demand.said : u.source };
    const reach = Math.max(1, ...common.map((x) => x.tributaryMm / l.spacingMm));
    const T = demand ? upOf(common) : (u.studLb ?? 0) * reach;
    const net = (netAreaIn2: number | undefined) => (netAreaIn2 ? { netAreaIn2 } : {});
    const got: CfsSystemRow["status"][] = [];
    const { materialSource: _a, ...trackPart } = trackSteel;
    const { materialSource: _b, ...studPart } = studSteel;
    if (!demand && !u.studLb) got.push(row("Uplift through the studs", stud.shape.designation, keys("bottom_track"), { refused: "State each common stud's uplift (uplift.studLb), or take it from a gravity path (takedown)." }));
    else if (!(T > 0)) { /* Only its openings are lifted. */ }
    else if (!u.holdDown && !sys.anchors) got.push(row("Uplift through the studs", stud.shape.designation, keys("bottom_track"), { refused: "State the bottom track's anchors (anchors), or a hold-down on each stud." }));
    else {
      const r = checkCfsUplift({
        ...lift, materialSource: d.materialSource, upliftLb: T, stud: studPart, track: trackPart, screws: u.screws,
        base: u.holdDown ? { kind: "hold_down", availableLb: u.holdDown.availableLb, source: u.holdDown.source } : { kind: "track", anchorSpacingIn: (sys.anchors?.spacingMm ?? 0) / IN, studSpacingIn: Math.min(l.spacingMm / IN, 48), spans: 1, anchorLb: sys.anchors?.tensionLb ?? 1, source: sys.anchors?.source ?? "", ...(u.offAnchorIn !== undefined ? { offAnchorIn: u.offAnchorIn } : {}) },
      });
      if (!("refused" in r) && !u.holdDown) pull = r.anchorLb;
      got.push(row("Uplift through the studs", stud.shape.designation, keys("bottom_track"), r));
      const worst = [...common].sort((a, b) => b.plf - a.plf)[0];
      if (worst) {
        const un = i.unbracedMm(worst.m) / IN;
        got.push(row("Studs pulled and bent together", stud.shape.designation, common.map((x) => x.m.key), liftedMember({ ...studSteel, ...lift, lengthFt: worst.m.lengthMm / FT, lyIn: un, ltIn: un, bracingSource: "the drawn bridging that counts", flangeBraced: false, axialLb: -T, uniformPlf: worst.plf, momentLbFt: 0, count: 1, ...net(u.holdDown ? u.holdDown.netAreaIn2 : flangesNetAreaIn2(stud.shape, u.screws)) })));
      }
    }
    const headed = openings.filter((o) => members.some((m) => m.openingId === o.id && m.role === "header"));
    for (const o of headed) {
      const on = members.filter((m) => m.openingId === o.id && m.role === "header");
      const one = on[0];
      if (!one) continue;
      const list = new CheckList(d.method);
      const upPlf = demand ? demand.headers[o.id]?.upPlf ?? 0 : u.headerPlf;
      const end = (upPlf * one.lengthMm) / FT / 2;
      const kings = i.uprights.filter((x) => x.m.role === "king_stud" && x.m.openingId === o.id);
      const beside = demand ? upOf(kings) * (kings.length / 2 || 1) : u.studLb ?? 0;
      if (demand && !(end > 0) && !(beside > 0)) continue;
      const each = kings.length / 2 || 1;
      if (end > 0 || (demand && beside > 0)) {
        if (!u.opening) list.open("tie", "Header tied down to its studs", "State the tie and the hold-down beside openings (uplift.opening).", "J4", end);
        else {
          list.sum("tie", "Header tied down to its studs", end, u.opening.headerTieLb, "J4", `as stated by ${u.opening.source}`, "lbf");
          list.sum("hold_down", "Hold-down beside the opening", end + beside, u.opening.holdDownLb, "J6", `the header's end and a common stud's uplift, as stated by ${u.opening.source}`, "lbf");
        }
        const span = one.lengthMm / IN;
        const bent = checkCfsMember({ ...steelOf(s.products, d, one.designation), ...lift, count: 2, lengthFt: one.lengthMm / FT, lyIn: span, ltIn: span, bracingSource: "none counted", flangeBraced: false, axialLb: 0, momentLbFt: 0, uniformPlf: upPlf });
        if ("refused" in bent) list.open("header", "Header bent upward", bent.refused, "F3");
        else for (const c of bent.checks) if (["bending", "shear", "bending_shear"].includes(c.key)) list.checks.push({ ...c, key: `header_${c.key}`, label: `Header bent upward: ${c.label.toLowerCase()}` });
        const king = kings[0];
        if (king) {
          const un = i.unbracedMm(king.m) / IN;
          const r = liftedMember({ ...steelOf(s.products, d, king.m.designation), ...lift, lengthFt: king.m.lengthMm / FT, lyIn: un, ltIn: un, bracingSource: "the drawn bridging that counts", flangeBraced: false, axialLb: -(end + beside) / each, uniformPlf: king.plf, momentLbFt: 0, count: 1, ...net(u.opening?.kingNetAreaIn2) });
          if ("refused" in r) list.open("king", "King pulled and bent", r.refused, "H1"); else for (const c of r.checks) list.checks.push({ ...c, key: `king_${c.key}`, label: `King: ${c.label.toLowerCase()}` });
        }
      } else list.open("none", "Uplift along this opening", "State the uplift along openings (headerPlf).", "-");
      got.push(row(`Uplift at ${nameOf(o)}`, one.designation, [], list));
    }
    close("uplift", got, "the uplift checks");
  }

  // The bottom track's anchors.
  if (sys.anchors) {
    const a = sys.anchors;
    const list = new CheckList(d.method);
    // The wall's lower half pushes on the bottom track. The studs share it evenly, so an anchor holds its spacing's worth, and more beside an opening.
    const beside = i.uprights.reduce((big, x) => Math.max(big, x.tributaryMm * (x.m.role === "king_stud" ? 1 : 0)), 0);
    const V = ((d.transversePsf * i.heightMm) / 2 / FT) * (Math.max(a.spacingMm, beside, l.spacingMm) / FT);
    if (d.transversePsf > 0) list.sum("shear", "Anchor in shear across the wall", V, a.shearLb, "J6", `as stated by ${a.source}`, "lbf");
    if (pull > 0) {
      list.sum("tension", "Anchor in tension", pull, a.tensionLb, "J6", `as stated by ${a.source}`, "lbf");
      list.sum("both", "Anchor in shear and tension", V / a.shearLb + pull / a.tensionLb, 1, "-", "added straight, which is never less strict than a curve");
    }
    // Studs, jacks and members with loads of their own stand on the same track.
    const { lb: down, what, unsaid } = hardestOnTrack(d, members, openings, i.uprights, demand);
    if (down > 0) list.sum("bearing", `What ${what} bears on`, down, a.bearingLb, "S240-15 B1.2.2", `as stated by ${a.source}`, "lbf");
    if (unsaid.length) list.open("bearing_jacks", `What the jacks at ${unsaid.join(", ")} bear on`, "State the load along the wall over the opening (headerPlf).", "S240-15 B1.2.2");
    close("anchorage", [row("Bottom track's anchors", track.shape.designation, keys("bottom_track"), list)], "the anchor checks");
  }

  // Panels that brace the building.
  const got = sys.panels.map((p) => {
    const lengthMm = p.toMm - p.fromMm;
    const target = `${p.kind === "strap" ? "Strapped" : p.type === "II" ? "Sheathed, with openings," : "Sheathed"} panel ${p.name}`;
    const inside = openings.filter((o) => o.centerMm + o.widthMm / 2 > p.fromMm + 1 && o.centerMm - o.widthMm / 2 < p.toMm - 1);
    const named = designationKey(p.chord.designation ?? l.stud);
    const full = members.filter((m) => ["stud", "end_stud", "corner_stud", "tee_backing", "king_stud"].includes(m.role) && m.designation === named);
    const at = (u: number, inward: 1 | -1) => full.filter((m) => { const x = inward === 1 ? m.u0 - u : u - m.u1; return x > -26 && x < stud.shape.flangeIn * IN * p.chord.count + 26; });
    const ends = [at(p.fromMm, 1), at(p.toMm, -1)];
    const make = (): { readonly checks: readonly CfsCheck[]; readonly elsewhere?: ReadonlySet<string>; readonly upliftLb?: number } | { readonly refused: string } => {
      if (p.basis === "seismic" && i.seismicReason) return { refused: i.seismicReason };
      if (!(lengthMm > 0) || p.toMm > i.lengthMm + 1) return { refused: "The panel's ends are not in the wall." };
      if (l.slipGapMm > 0) return { refused: "The top track slips over the studs, so it passes no shear to this panel." };
      if (inside.length && (p.kind === "strap" || p.type === "I")) return { refused: `${inside.map(nameOf).join(", ")} is inside it. End the panel at the opening${p.kind === "sheathed" ? ", or use type II" : ""}.` };
      if (ends.some((e) => e.length < p.chord.count)) return { refused: `The wall draws ${Math.min(...ends.map((e) => e.length))} full-height ${named} at an end of it, not ${p.chord.count}. Move the panel's ends or add studs.` };
      const end = p.chord.end;
      if (end?.kind === "track" && end.place === "interior" && end.pair && end.pair !== "back_to_back_jamb" && ends.some((e) => e.some((m) => m.role === "king_stud"))) {
        return { refused: `Its chords at an end are an opening's king studs, and its chord's end says two studs away from openings. Say ${end.pair === "toe_to_toe" ? 'where they are (place: "opening_web")' : 'pair: "back_to_back_jamb"'}.` };
      }
      const steel = steelOf(s.products, d, named);
      const { designation: _d, ...own } = p.chord;
      const edition = cfsFramingEditionSchema.safeParse(p.basis === "seismic" ? i.editions.s400 : i.editions.s240).data;
      const it = { ...(edition ? { edition } : {}), basis: p.basis, method: d.method, heightFt: i.heightMm / FT, lengthFt: lengthMm / FT, shearLb: p.shearLb, combination: p.combination, loadSource: p.loadSource, chord: { ...own, ...(p.chord.end?.kind === "track" && p.chord.end.flangeIn === undefined && (edition === "2020" || p.chord.end.pair) ? { end: { ...p.chord.end, flangeIn: track.shape.flangeIn } } : {}), ...steel }, ...(p.holdDown ? { holdDown: p.holdDown } : {}), ...(p.shearAnchorage ? { shearAnchorage: p.shearAnchorage } : {}), ...(p.overstrength ? { overstrength: p.overstrength } : {}), ...(p.drift ? { drift: p.drift } : {}), ...(p.above ? { above: p.above } : {}), ...(p.finish ? { finish: p.finish } : {}), ...(p.sway ? { sway: p.sway } : {}) };
      const elsewhere = new Set(p.chord.end?.kind === "connector" ? ["chord_end", "chord_end_axial"] : []);
      if (p.kind === "strap") {
        const r = checkCfsStrapWall({ ...it, strap: p.strap, ...(p.strapEnd ? { strapEnd: p.strapEnd } : {}), ...(p.frame ? { frame: p.frame } : {}) });
        return "refused" in r ? r : { checks: r.checks, elsewhere, upliftLb: r.upliftLb };
      }
      // Board stated for the wall has to be fastened as closely as the strength was read for.
      const layers = s.fasteners?.layers ?? [];
      if (layers.length && !layers.some((x) => x.edgeIn <= p.sheathing.edgeScrewIn + 1e-9)) return { refused: `No layer of the wall has edge screws ${p.sheathing.edgeScrewIn} in apart or closer, as this panel's strength is read for.` };
      const holes = [...inside].sort((a, b) => a.centerMm - b.centerMm);
      const edges = [p.fromMm, ...holes.flatMap((o) => [o.centerMm - o.widthMm / 2, o.centerMm + o.widthMm / 2]), p.toMm];
      const segments: number[] = [];
      for (let k = 0; k < edges.length; k += 2) segments.push(((edges[k + 1] ?? 0) - (edges[k] ?? 0)) / FT);
      if (p.type === "II" && (!holes.length || segments.some((x) => x <= 0))) return { refused: "A Type II panel has an opening, and full-height sheathing at both its ends." };
      const r = checkCfsShearWall({
        ...it, type: p.type, sheathing: p.sheathing, framing: { stud: l.stud, track: l.track, fyKsi: Math.min(studSteel.fyKsi, trackSteel.fyKsi), spacingIn: l.spacingMm / IN, ...("dimensions" in studSteel ? { studDimensions: studSteel.dimensions } : {}), ...("dimensions" in trackSteel ? { trackDimensions: trackSteel.dimensions } : {}) },
        ...(p.type === "II" ? { segmentsFt: segments, openingHeightFt: Math.max(...holes.map((o) => o.heightMm)) / FT } : {}), ...(p.collector ? { collector: p.collector } : {}), ...(p.anchorageUplift ? { anchorageUplift: p.anchorageUplift } : {}), ...(p.measured ? { measured: p.measured } : {}),
      });
      return "refused" in r ? r : { checks: r.checks, elsewhere, upliftLb: r.upliftLb };
    };
    const r = make();
    const status = row(target, named, ends.flat().map((m) => m.key), r);
    const made = p.kind === "strap" ? `${p.strap.faces === 2 ? "2 straps" : "strap"} ${p.strap.widthIn} x ${p.strap.thicknessIn} in` : `${p.sheathing.faces === 2 ? "both faces " : ""}${p.sheathing.material}, screws at ${p.sheathing.edgeScrewIn} in edges`;
    panels.push({ name: p.name, kind: p.kind, type: p.kind === "sheathed" ? p.type : "I", fromMm: p.fromMm, toMm: p.toMm, status, shearLb: p.shearLb * ("refused" in r ? 1 : swayFactor(p.sway)), holdDownLb: "refused" in r ? null : r.upliftLb ?? null, made, faces: p.kind === "strap" ? p.strap.faces : p.sheathing.faces });
    return status;
  });
  close("lateral", got, "each panel's checks, for the shear stated on it");
  return { rows, worked, headers, assembled, panels };
}

/** A stud pulled and bent at once. Its ends' connections are the uplift path's own checks, and bending without the pull is the stud's own row. */
function liftedMember(input: z.output<typeof cfsMemberSchema>): { readonly checks: readonly CfsCheck[] } | { readonly refused: string } {
  const r = checkCfsMember(input);
  if ("refused" in r) return r;
  return { checks: r.checks.filter((c) => !c.key.startsWith("end") && !c.key.startsWith("web") && c.key !== "deflection") };
}
