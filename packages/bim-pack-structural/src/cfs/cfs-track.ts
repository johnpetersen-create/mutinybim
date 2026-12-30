// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CheckList, type CfsCheck } from "./cfs-check";
import { cfsEditionOf, underEdition } from "./cfs-edition";
import { cfsMemberSchema, checkCfsScrews, shapeOf } from "./cfs-member";
import { cfsGross, type CfsShape } from "./cfs-section";
import { CFS_E, type CfsMaterial } from "./cfs-strength";
import { flangeShear, plainShear, plainStrongBending, weakAxisBending, weakSection } from "./cfs-weak-axis";
import { addBeams, solveBeams, type BeamResult } from "./plane-frame";

/**
 * Track in bending, three ways, and the path uplift takes down a wall.
 *
 * - `between_studs`: a load on a top track that lands between two studs. The
 *   track bends about its weak axis, web compressed under the load and leg tips
 *   compressed over the studs.
 * - `between_anchors`: a bottom track pulled up by studs that don't stand at an
 *   anchor.
 * - `across_opening`: a head or sill track spanning an opening under load across
 *   the wall, about its strong axis.
 *
 * A load within 3/4 in of a stud's center is in line (S240 B1.2.3, both editions) and
 * bends nothing.
 */

const plus = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);
const member = cfsMemberSchema.shape;
const steel = { edition: member.edition, designation: member.designation, dimensions: member.dimensions, fyKsi: member.fyKsi, fuKsi: member.fuKsi, materialSource: words, method: member.method, combination: words, loadSource: words };

/** S240-15 Figure B1.2.3-1. */
export const IN_LINE_IN = 0.75;

export const cfsTrackSchema = z.strictObject({
  ...steel,
  use: z.enum(["between_studs", "between_anchors", "across_opening"]),
  /** Between the studs, between the anchors, or between the opening's jacks. */
  spanIn: plus.max(240),
  /** Spans the track runs over without a splice. One unless detailed. */
  spans: z.number().int().min(1).max(6).default(1),
  /** Loads in one span, from its left support. */
  points: z.array(z.strictObject({ atIn: z.number().finite().nonnegative(), loadLb: plus })).max(12).default([]),
  uniformPlf: z.number().finite().nonnegative().default(0),
  /** Between braces of the compressed leg, across an opening. "held" where something holds it all along. */
  bracedIn: z.union([plus, z.literal("held")]).optional(),
  bracingSource: words.optional(),
  /** Across an opening: what each end is fastened with. */
  end: z.strictObject({ availableLb: plus, source: words }).optional(),
  service: z.strictObject({ uniformPlf: z.number().finite().nonnegative(), spanOver: z.number().finite().min(60).max(1200), source: words }).optional(),
});
export type CfsTrackInput = z.input<typeof cfsTrackSchema>;
export interface CfsTrackResult { readonly shape: CfsShape; readonly checks: readonly CfsCheck[]; readonly passes: boolean; readonly complete: boolean; readonly worst: number | null; /** Largest load any one support takes, lb. */ readonly reactionLb: number; readonly momentsLbFt: { readonly underLoad: number; readonly overSupport: number }; readonly inLine: boolean }

interface Loading { readonly at: number; readonly load: number; readonly span: number }
/** Each span loaded alone, and all of them: the worst moment under a load and over a support come from different ones. `load` in kips and kips per in. */
export function trackRuns(breaks: readonly number[], w: readonly number[], points: readonly Loading[]): { readonly runs: readonly BeamResult[]; readonly reaction: number } {
  const n = breaks.length - 1;
  const each = solveBeams(breaks, breaks, Array.from({ length: n }, (_, k) => ({ w: w.map((x, i) => (i === k ? x : 0)), points: points.filter((p) => p.span === k) })), 1) ?? [];
  const runs = each.length > 1 ? [...each, addBeams(each, breaks)] : each;
  return { runs, reaction: Math.max(0, ...runs.flatMap((r) => r.reactions)) };
}
export function envelope(runs: readonly BeamResult[]) {
  const stations = runs.flatMap((r) => r.stations);
  const peak = (of: (x: (typeof stations)[number]) => number) => stations.reduce((big, x) => Math.max(big, of(x)), 0);
  return { stations, peak, under: peak((x) => x.moment), over: peak((x) => -x.moment), V: peak((x) => Math.abs(x.shear)) };
}

/** Weak-axis checks of a track bent between its supports. */
export function bendTrack(list: CheckList, s: CfsShape, m: CfsMaterial, spanIn: number, e: ReturnType<typeof envelope>): void {
  const lengths = { lxIn: spanIn, ltIn: spanIn };
  const ma = e.under > 1e-9 ? list.strength("under_load", "Bending at the load, web compressed", "lbf.ft", e.under, weakAxisBending(s, m, { side: "web", ...lengths })) : null;
  const mb = e.over > 1e-9 ? list.strength("over_support", "Bending over a support, leg tips compressed", "lbf.ft", e.over, weakAxisBending(s, m, { side: "tips", ...lengths })) : null;
  const va = list.strength("shear", "Shear across the legs", "lbf", e.V, flangeShear(s, m));
  if (va !== null) list.sum("bending_shear", "Bending with shear", e.peak((x) => Math.hypot(x.moment > 0 ? x.moment / (ma ?? Infinity) : -x.moment / (mb ?? Infinity), x.shear / va)), 1, "A1.2(c), H2", "the worst place along the track");
}

export function checkCfsTrack(i: z.output<typeof cfsTrackSchema>): CfsTrackResult | { refused: string } {
  const p = shapeOf(i);
  if (!p.ok) return { refused: p.reason };
  const s = p.shape;
  if (s.kind !== "track") return { refused: `${s.designation} is not a track.` };
  if (i.fuKsi < i.fyKsi) return { refused: "Fu is less than Fy." };
  if (i.points.some((x) => x.atIn > i.spanIn)) return { refused: "A load is past the end of its span." };
  if (!i.points.length && !i.uniformPlf) return { refused: "There is no load to check." };
  const m: CfsMaterial = { fyKsi: i.fyKsi, fuKsi: i.fuKsi };
  const list = new CheckList(i.method);
  const across = i.use === "across_opening";
  const away = across ? i.points : i.points.filter((x) => Math.min(x.atIn, i.spanIn - x.atIn) > IN_LINE_IN + 1e-9);
  const n = across ? 1 : i.spans;
  const breaks = Array.from({ length: n + 1 }, (_, k) => k * i.spanIn);
  const w = i.uniformPlf / 12000;
  const at = (points: typeof i.points, span: number) => points.map((x) => ({ at: span * i.spanIn + x.atIn, load: x.loadLb / 1000 }));
  const { runs, reaction } = trackRuns(breaks, breaks.slice(1).map(() => w), breaks.slice(1).flatMap((_, k) => at(away, k).map((p) => ({ ...p, span: k }))));
  const direct = i.points.filter((x) => !away.includes(x)).reduce((big, x) => Math.max(big, x.loadLb / 1000), 0);
  const { stations: all, peak, under, over, V } = envelope(runs);
  const g = cfsGross(s);

  if (across) {
    if (i.bracedIn === undefined) list.open("bending", "Bending across the wall", "State what holds the compressed leg, and how far apart (bracedIn).", "F2", (under * 1000) / 12, "lbf.ft");
    else {
      const held = i.bracedIn === "held" ? "braced" as const : { lyIn: Math.min(i.bracedIn, i.spanIn), ltIn: Math.min(i.bracedIn, i.spanIn) };
      const ma = list.strength("bending", "Bending across the wall", "lbf.ft", under, plainStrongBending(s, m, held));
      const local = plainStrongBending(s, m, "braced");
      const va = list.strength("shear", "Shear", "lbf", V, plainShear(s, m));
      if (ma !== null && va !== null && local.ok) {
        const mao = i.method === "ASD" ? local.nominal / local.safety : local.nominal * local.phi;
        list.sum("bending_shear", "Bending with shear", peak((x) => Math.hypot(x.moment / mao, x.shear / va)), 1, "H2", "the worst place along the track");
      }
    }
    if (i.end) list.sum("ends", "Track's end fastening", reaction * 1000, i.end.availableLb, "J4", `as stated by ${i.end.source}`, "lbf");
    else list.open("ends", "Track's end fastening", "State what fastens the track to the jacks, and its strength.", "J4", reaction * 1000);
    if (i.service) {
      const ws = i.service.uniformPlf / 12000;
      list.sum("deflection", "Deflection", (5 * ws * i.spanIn ** 4) / (384 * CFS_E * g.ixIn4), i.spanIn / i.service.spanOver, "L2", `span over ${i.service.spanOver}, gross section`, "in");
    } else list.open("deflection", "Deflection", "State the service load and the limit.", "L2", null, "in");
  } else if (under > 1e-9 || over > 1e-9) {
    // Pulled up from below, a bottom track is a top track upside down: the load compresses the web either way.
    bendTrack(list, s, m, i.spanIn, { stations: all, peak, under, over, V });
  } else list.sum("in_line", "Loads in line with their supports, distance off center", i.points.reduce((big, x) => Math.max(big, Math.min(x.atIn, i.spanIn - x.atIn)), 0), IN_LINE_IN, "S240-15 B1.2.3", "no track bending", "in");
  return { shape: s, checks: underEdition(list.checks, cfsEditionOf(i)), passes: list.passes, complete: list.complete, worst: list.worst, reactionLb: (reaction + direct) * 1000, momentsLbFt: { underLoad: (under * 1000) / 12, overSupport: (over * 1000) / 12 }, inLine: !across && !(under > 1e-9 || over > 1e-9) };
}

/** Movement of a track bent about its weak axis under one load, for a designer who wants it: gross section, one span. */
export const trackSag = (s: CfsShape, loadLb: number, spanIn: number): number => ((loadLb / 1000) * spanIn ** 3) / (48 * CFS_E * weakSection(s, 0, "web").iyIn4);

const part = z.strictObject({ designation: member.designation, dimensions: member.dimensions, fyKsi: member.fyKsi, fuKsi: member.fuKsi });
export const cfsUpliftSchema = z.strictObject({
  method: member.method, combination: words, loadSource: words, materialSource: words,
  /** Net uplift on one stud, after the dead load the combination allows. */
  upliftLb: plus,
  stud: part, track: part,
  /** Screws through the track's legs into the stud's flanges at one end, both legs together. */
  screws: z.strictObject({
    size: z.string().trim().min(1).max(40), diameterIn: plus.max(0.25), nominalShearLb: plus, count: z.number().int().min(2).max(40), source: words,
    /** From the screw's center to the stud's cut end and to the track leg's edge, whichever is less. */
    edgeIn: plus, spacingIn: plus.optional(),
  }),
  /** At the base: anchors along the bottom track, or a hold-down on this stud that leaves the track out of it. */
  base: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("track"), anchorSpacingIn: plus.max(120), studSpacingIn: plus.max(48), spans: z.number().int().min(1).max(6).default(1),
      /** Farthest a stud stands from its nearest anchor. Half the anchor spacing unless each stud is placed. */
      offAnchorIn: z.number().finite().nonnegative().optional(),
      /** One anchor with its washer: the least of steel, concrete or masonry, and the washer pulling through the track. */
      anchorLb: plus, source: words,
    }),
    z.strictObject({ kind: z.literal("hold_down"), availableLb: plus, source: words }),
  ]),
});
export type CfsUpliftInput = z.input<typeof cfsUpliftSchema>;
export interface CfsUplift { readonly checks: readonly CfsCheck[]; readonly passes: boolean; readonly complete: boolean; readonly worst: number | null; readonly anchorLb: number }

/** Uplift from the top track through one stud to what anchors the wall. */
/** What is left of a stud held by screws through its two flanges alone, half of them in each, counting the flanges alone. */
export const flangesNetAreaIn2 = (s: CfsShape, screws: { readonly count: number; readonly diameterIn: number }): number => Math.max(0, 2 * (s.flangeIn - Math.ceil(screws.count / 2) * screws.diameterIn) * s.thicknessIn);

export function checkCfsUplift(i: z.output<typeof cfsUpliftSchema>): CfsUplift | { refused: string } {
  const [stud, track] = [shapeOf(i.stud), shapeOf(i.track)];
  if (!stud.ok) return { refused: stud.reason };
  if (!track.ok) return { refused: track.reason };
  if (stud.shape.kind !== "stud" || track.shape.kind !== "track") return { refused: "Give a stud and the track it stands in." };
  const list = new CheckList(i.method);
  const T = i.upliftLb / 1000;
  const c = i.screws;
  const joint = checkCfsScrews({
    head: { thicknessIn: track.shape.thicknessIn, fuKsi: i.track.fuKsi }, far: { thicknessIn: stud.shape.thicknessIn, fuKsi: i.stud.fuKsi, fyKsi: i.stud.fyKsi },
    screw: { size: c.size, diameterIn: c.diameterIn, nominalShearLb: c.nominalShearLb, source: c.source }, count: c.count, shearLb: i.upliftLb, tensionLb: 0, edgeIn: c.edgeIn, loadSource: i.loadSource, method: i.method, spacingRule: "s100", ...(c.count > 2 ? { spacingIn: c.spacingIn } : { spacingIn: stud.shape.depthIn }),
  });
  // Tearing out is below, under its own name.
  for (const x of joint.joint) if (x.key !== "tear_out") list.checks.push({ ...x, key: `screws_${x.key}`, label: `Stud to track: ${x.label.toLowerCase()}` });
  const clear = Math.max(0, c.edgeIn - c.diameterIn / 2);
  const tear = Math.min(stud.shape.thicknessIn * i.stud.fuKsi, track.shape.thicknessIn * i.track.fuKsi) * 0.6 * 2 * c.count * clear;
  list.strength("tear", "Steel tearing out at the screws", "lbf", T, { ok: true, nominal: tear, safety: 3, phi: 0.5, mode: "shear rupture", clause: "J6.1", notes: [`${clear.toFixed(2)} in clear past each screw`] });
  // Only the two flanges are held, so only they count at the screws: no shear lag factor is needed for the rest.
  const net = flangesNetAreaIn2(stud.shape, c);
  list.strength("rupture", "Stud rupture at the screws", "lbf", T, net > 0 ? { ok: true, nominal: net * i.stud.fuKsi, safety: 3, phi: 0.5, mode: "tension rupture", clause: "J6.2", notes: [`the two flanges only, ${net.toFixed(3)} sq in net`] } : { ok: false, clause: "J6.2", reason: "The screws leave no flange." });
  list.strength("stud", "Stud in tension", "lbf", T, { ok: true, nominal: cfsGross(stud.shape).areaIn2 * i.stud.fyKsi, safety: 1.67, phi: 0.9, mode: "yielding", clause: "D2", notes: [] });
  const b = i.base;
  let anchorLb = i.upliftLb;
  if (b.kind === "hold_down") list.sum("hold_down", "Hold-down", i.upliftLb, b.availableLb, "J4", `as stated by ${b.source}`, "lbf");
  else {
    const off = Math.min(b.offAnchorIn ?? b.anchorSpacingIn / 2, b.anchorSpacingIn / 2);
    const points: { atIn: number; loadLb: number }[] = [];
    for (let x = off; x <= b.anchorSpacingIn + 1e-9; x += b.studSpacingIn) points.push({ atIn: x, loadLb: i.upliftLb });
    for (let x = off - b.studSpacingIn; x >= -1e-9; x -= b.studSpacingIn) points.unshift({ atIn: Math.max(0, x), loadLb: i.upliftLb });
    const bent = checkCfsTrack({ ...i.track, use: "between_anchors", spanIn: b.anchorSpacingIn, spans: b.spans, points, uniformPlf: 0, materialSource: i.materialSource, method: i.method, combination: i.combination, loadSource: i.loadSource });
    if ("refused" in bent) return bent;
    for (const x of bent.checks) list.checks.push({ ...x, key: `track_${x.key}`, label: `Bottom track: ${x.label.toLowerCase()}` });
    // An anchor holds a full spacing's worth of studs, or its share as the track spans, whichever is more.
    anchorLb = Math.max(bent.reactionLb, (i.upliftLb * b.anchorSpacingIn) / b.studSpacingIn, i.upliftLb);
    list.sum("anchor", "Anchor in tension", anchorLb, b.anchorLb, "J6", `as stated by ${b.source}`, "lbf");
  }
  return { checks: list.checks, passes: list.passes, complete: list.complete, worst: list.worst, anchorLb };
}
