// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { availableStrength, CheckList, type CfsCheck, type CfsMethod } from "./cfs-check";
import { cfsEditionOf, cfsFramingEditionSchema, underEdition } from "./cfs-edition";
import { cfsMemberSchema, shapeOf } from "./cfs-member";
import { cfsFlats, cfsGross, parseCfsDesignation, type CfsShape } from "./cfs-section";
import { CFS_E, columnStress, cripplingCase, effectiveArea, effectiveWidth, webCrippling, type CfsMaterial, type CfsStrength, type CripplingCase } from "./cfs-strength";

/**
 * A piece of stud, track or angle fastened to a web where it bears, so that the
 * load goes down the piece and not through the web alone. Three rules, each for
 * its own arrangement:
 *
 * S100 F5.1: any stiffener thick enough to reach its yield strength, bearing on
 * the flange, with the strip of web it holds.
 * S100 F5.2: a stud or track too thin for that, where loads press on both
 * flanges.
 * S240 B2.5.1: a clip angle between a floor joist and its rim track.
 */

const plus = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);

export const cfsStiffenerSchema = z.strictObject({
  /** The stud or track cut to stand against the web, fastened through its own web. */
  designation: z.string().trim().min(6).max(20),
  fyKsi: plus.max(80),
  lengthIn: plus,
  /** Screws or bolts to the member's web, and from its flange to the nearest of them. */
  fasteners: z.number().int().min(1).max(40),
  firstFastenerIn: plus,
  /** The bearing is as wide as the stiffener, so both its flanges stand on it. */
  fullBearing: z.boolean(),
  /** For S100 F5.1: it is cut to bear tightly on the flat of the flange. */
  fitted: z.boolean().default(false),
  source: words,
});
export type CfsStiffener = z.output<typeof cfsStiffenerSchema>;

const twoFlange = (at: CripplingCase) => at === "end-two-flange" || at === "interior-two-flange";
const atEnd = (at: CripplingCase) => at === "end-one-flange" || at === "end-two-flange";
const no = (clause: string, reason: string, open = false): CfsStrength => ({ ok: false, clause, reason, ...(open ? { open: true as const } : {}) });

/** S100 F5.2's limits: the least web, steel, fasteners and bearing it was tested with. */
const THIN = { webIn: 3.5, thicknessIn: 0.0329, fasteners: 3, shortIn: 3 / 8, bearingIn: 1.5, edge: 1 / 8, share: 0.7, unsupported: 0.5 } as const;

/** A track's effective area under one stress all over it: Appendix 1, its flanges held along one edge only. */
function plainArea(s: CfsShape, stress: number): number {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  return t * (effectiveWidth(f.web, t, 4, stress) + 2 * effectiveWidth(f.flange, t, 0.43, stress) + f.corners * f.arc);
}

/** S100 F5.2, for loads on both flanges. */
export function thinStiffener(s: CfsShape, m: CfsMaterial, bearingIn: number, at: CripplingCase, x: CfsStiffener): CfsStrength {
  const clause = "F5.2";
  const p = parseCfsDesignation(x.designation, {});
  if (!p.ok) return no(clause, p.reason);
  const piece = p.shape;
  if (!twoFlange(at)) return no(clause, "This rule is for loads on both flanges, one across from the other.");
  if (piece.depthIn < THIN.webIn || piece.thicknessIn < THIN.thicknessIn) return no(clause, `A stiffener under ${THIN.webIn} in deep or ${THIN.thicknessIn} in thick is not covered.`);
  if (x.fasteners < THIN.fasteners) return no(clause, `It needs at least ${THIN.fasteners} fasteners to the web.`);
  if (x.firstFastenerIn < s.depthIn * THIN.edge - 1e-9) return no(clause, "The first fastener is nearer the flange than an eighth of the member's depth.");
  if (x.lengthIn < s.depthIn - THIN.shortIn - 1e-9) return no(clause, "It is more than 3/8 in shorter than the member is deep.");
  if (bearingIn < THIN.bearingIn - 1e-9) return no(clause, `The bearing is under ${THIN.bearingIn} in.`);
  const web = webCrippling(s, m, bearingIn, at);
  if (!web.ok) return web;
  const area = piece.kind === "stud" ? effectiveArea(piece, x.fyKsi) : plainArea(piece, x.fyKsi);
  const raw = THIN.share * (web.nominal + area * x.fyKsi) * (x.fullBearing ? 1 : THIN.unsupported);
  // The bare web's own strength is a floor under the first, not under a stiffener half off its bearing.
  const nominal = x.fullBearing ? Math.max(web.nominal, raw) : raw;
  return { ok: true, nominal, safety: 1.7, phi: 0.9, mode: nominal > raw ? "the web alone, which its stiffener adds nothing to" : "web and stiffener together", clause: "F5.2, G5", notes: [`${piece.designation} stiffener, effective area ${area.toFixed(3)} in2`, ...(x.fullBearing ? [] : ["halved: one of its flanges is off the bearing"])] };
}

/** S100 F5.1's limits on how thin a flat part of the stiffener may be, times the root of E over Fy: a part held at both edges, and at one. */
const [HELD, FREE] = [1.28, 0.42];

/** S100 F5.1, with the strip of web beside the stiffener. It stands on its own as a short column. */
export function fullStiffener(s: CfsShape, m: CfsMaterial, at: CripplingCase, x: CfsStiffener): CfsStrength {
  const clause = "F5.1";
  const p = parseCfsDesignation(x.designation, {});
  if (!p.ok) return no(clause, p.reason);
  const piece = p.shape;
  if (!x.fitted) return no(clause, "Say that it is cut to bear tightly on the flat of the flange (fitted). This rule has the load go straight into it.", true);
  if (!x.fullBearing) return no(clause, "One of its flanges is off the bearing, so the load does not go straight into it.");
  const [f, ts] = [cfsFlats(piece), piece.thicknessIn];
  const root = Math.sqrt(CFS_E / x.fyKsi);
  const lipped = piece.lipIn > 0;
  if (f.web / ts > HELD * root || f.flange / ts > (lipped ? HELD : FREE) * root || (lipped && f.lip / ts > FREE * root)) return no(clause, `${piece.designation} is too thin at ${x.fyKsi} ksi to reach its yield strength as this rule needs.`);
  const t = s.thicknessIn;
  const g = cfsGross(piece);
  const [flat, end] = [Math.min(m.fyKsi, x.fyKsi), atEnd(at)];
  const strong = flat * ((end ? 10 : 18) * t ** 2 + g.areaIn2);
  const strip = end ? 12 * t * Math.min(1, 0.0044 * (x.lengthIn / t) + 0.83) : 25 * t * Math.min(1, 0.0024 * (x.lengthIn / t) + 0.72);
  // The strip and the stiffener bend about one line, off the web.
  const [aw, off] = [strip * t, (t + ts) / 2 + g.centroidIn];
  const area = aw + g.areaIn2;
  const own = g.iyIn4 + (g.areaIn2 * aw * off ** 2) / area;
  const fn = columnStress(flat, (Math.PI ** 2 * CFS_E * (own / area)) / x.lengthIn ** 2);
  const column = fn * area;
  return { ok: true, nominal: Math.min(strong, column), safety: 2, phi: 0.85, mode: column < strong ? "the stiffener and its strip of web as a short column" : "the stiffener and its strip of web crushing", clause, notes: [`${piece.designation} stiffener, ${g.areaIn2.toFixed(3)} in2 with ${strip.toFixed(2)} in of web`] };
}

/** A bearing with a stiffener: the best of the rules that cover it and of the web alone, in the method asked for. */
export function stiffenedBearing(s: CfsShape, m: CfsMaterial, bearingIn: number, at: CripplingCase, x: CfsStiffener, bare: CfsStrength, method: CfsMethod): CfsStrength {
  const ways = [fullStiffener(s, m, at, x), thinStiffener(s, m, bearingIn, at, x), bare];
  const good = ways.flatMap((w) => (w.ok ? [w] : []));
  const best = good.reduce<Extract<CfsStrength, { ok: true }> | null>((a, b) => (a && availableStrength(a, method) >= availableStrength(b, method) ? a : b), null);
  const why = ways.slice(0, 2).flatMap((w) => (w.ok ? [] : [`${w.clause}: ${w.reason}`]));
  if (!best) return no("F5", `The stiffener does not help here. ${why.join(" ")}`);
  return best === bare && why.length ? { ...best, notes: [...best.notes, `the stiffener is not counted. ${why.join(" ")}`] } : best;
}

/** S240 Table B2.5.1-1, the same in both editions. */
const CLIP = { t: [0.0451, 0.1017], fy: [33, 50], depth: [8, 12], bearing: 1.5, legIn: 1.5, clipT: [0.0312, 0.0713], shortIn: 3 / 8, screwChange: 0.0566, screws: 3 } as const;
const within = (v: number, [lo, hi]: readonly [number, number]) => v >= lo - 1e-9 && v <= hi + 1e-9;

const memberShape = cfsMemberSchema.shape;
export const cfsClipAngleSchema = z.strictObject({
  legIn: plus, thicknessIn: plus, fyKsi: plus.max(80), lengthIn: plus,
  /** Screw number, such as 8 or 10, and how many through each leg: into the joist's web and into the rim track's. */
  screwNo: z.number().int().min(4).max(14), screwsPerLeg: z.number().int().min(1).max(20),
  rim: z.strictObject({ designation: memberShape.designation, fyKsi: plus.max(80), source: words }),
  source: words,
});

export function clipAngleStiffener(s: CfsShape, m: CfsMaterial, bearingIn: number, c: z.output<typeof cfsClipAngleSchema>): CfsStrength {
  const clause = "S240-15 B2.5.1";
  const r = parseCfsDesignation(c.rim.designation, {});
  if (!r.ok) return no(clause, r.reason);
  const rim = r.shape;
  if (rim.kind !== "track") return no(clause, "The rim is a track here.");
  const out = [
    !within(s.thicknessIn, CLIP.t) && `a ${s.thicknessIn} in joist`, !within(rim.thicknessIn, CLIP.t) && `a ${rim.thicknessIn} in rim track`,
    !within(m.fyKsi, CLIP.fy) && `a ${m.fyKsi} ksi joist`, !within(c.rim.fyKsi, CLIP.fy) && `a ${c.rim.fyKsi} ksi rim track`,
    !within(s.depthIn, CLIP.depth) && `a ${s.depthIn} in joist`, bearingIn < CLIP.bearing - 1e-9 && `a ${bearingIn} in bearing`,
    Math.abs(c.legIn - CLIP.legIn) > 1e-6 && `a ${c.legIn} in leg`, !within(c.thicknessIn, CLIP.clipT) && `a ${c.thicknessIn} in angle`, !within(c.fyKsi, CLIP.fy) && `a ${c.fyKsi} ksi angle`,
    c.lengthIn < s.depthIn - CLIP.shortIn - 1e-9 && "an angle more than 3/8 in shorter than the joist is deep", c.screwNo < (c.thicknessIn > CLIP.screwChange + 1e-9 ? 10 : 8) && `No. ${c.screwNo} screws`,
    c.screwsPerLeg !== CLIP.screws && `${c.screwsPerLeg} screws in each leg`,
  ].filter((x): x is string => typeof x === "string");
  if (out.length) return no(clause, `Outside the tested range: ${out.join(", ")}. It covers 43 to 97 mil joists 8 to 12 in deep, 1-1/2 in bearing or more, and a 1-1/2 in angle 30 to 68 mils thick with three screws in each leg.`);
  const joist = webCrippling(s, m, bearingIn, "end-two-flange");
  if (!joist.ok) return joist;
  const t = rim.thicknessIn;
  // Table G5-2, plain flanges with loads on both, away from an end. Its bends may be no larger than the steel is thick, which few tracks meet.
  const sharp = rim.radiusIn / t <= 1 && bearingIn / t <= 210 && bearingIn / cfsFlats(rim).web <= 2;
  const web = sharp ? 13 * t ** 2 * c.rim.fyKsi * (1 - 0.47 * Math.sqrt(rim.radiusIn / t)) * (1 + 0.25 * Math.sqrt(bearingIn / t)) * Math.max(0, 1 - 0.04 * Math.sqrt(cfsFlats(rim).web / t)) : 0;
  // Two legs with a bend whose middle line is as wide as the legs less half a thickness.
  const area = c.thicknessIn * (2 * c.legIn - c.thicknessIn);
  return { ok: true, nominal: 0.9 * (joist.nominal + web + 0.5 * area * c.fyKsi), safety: 1.8, phi: 0.85, mode: "joist, rim track and clip angle together", clause: `${clause}, S100 G5`, notes: [`joist ${joist.nominal.toFixed(2)} kips, ${sharp ? `rim ${web.toFixed(2)} kips` : "rim not counted, because its bends are larger than Table G5-2 covers for plain flanges"}, angle ${area.toFixed(3)} in2`] };
}

/** One bearing on its own, as struct.cfs_bearing works it out. */
export const cfsBearingSchema = z.strictObject({
  edition: cfsFramingEditionSchema.optional(),
  designation: memberShape.designation, dimensions: memberShape.dimensions, fyKsi: memberShape.fyKsi, fuKsi: memberShape.fuKsi, materialSource: words, method: memberShape.method,
  /** Two back to back count together, each carrying half. */
  count: z.union([z.literal(1), z.literal(2)]).default(1),
  loadLb: plus, combination: words, loadSource: words,
  bearingIn: plus,
  /** Clear from the bearing's edge to the member's nearer end. */
  endIn: z.number().finite().nonnegative(),
  /** Clear along the member to the nearest load or reaction on the other flange: 0 where one is straight across, "none" where there is none within 1.5 webs. */
  oppositeIn: z.union([z.number().finite().min(-60), z.literal("none")]),
  hole: memberShape.hole,
  holeClearIn: z.number().finite().nonnegative().optional(),
  stiffener: cfsStiffenerSchema.optional(),
  clipAngle: cfsClipAngleSchema.optional(),
}).refine((x) => !(x.stiffener && x.clipAngle), "has a stiffener or a clip angle, not both");
export type CfsBearingInput = z.input<typeof cfsBearingSchema>;
export interface CfsBearingResult { readonly shape: CfsShape; readonly at: CripplingCase; readonly checks: readonly CfsCheck[]; readonly passes: boolean; readonly complete: boolean; readonly worst: number | null; /** Nominal strength of the bare web, lb, or none where no rule covers it. */ readonly bareLb: number | null }

export function checkCfsBearing(i: z.output<typeof cfsBearingSchema>): CfsBearingResult | { refused: string } {
  const p = shapeOf(i);
  if (!p.ok) return { refused: p.reason };
  const s = p.shape;
  if (s.kind !== "stud") return { refused: `${s.designation} has no lips. This covers lipped C-sections.` };
  if (i.fuKsi < i.fyKsi) return { refused: "Fu is less than Fy." };
  const m: CfsMaterial = { fyKsi: i.fyKsi, fuKsi: i.fuKsi };
  const at = cripplingCase(s, { endIn: i.endIn, ...(i.oppositeIn === "none" ? {} : { oppositeIn: i.oppositeIn }) });
  const interior = !atEnd(at);
  const bare: CfsStrength = i.hole && interior && i.holeClearIn === undefined ? no("G6", "State how far the nearest hole is from the bearing (holeClearIn).", true) : webCrippling(s, m, i.bearingIn, at, { ...(i.hole ? { hole: i.hole } : {}), ...(i.holeClearIn === undefined ? {} : { holeClearIn: i.holeClearIn }) });
  const list = new CheckList(i.method);
  const P = i.loadLb / 1000 / i.count;
  const what = { "end-one-flange": "an end, nothing across", "interior-one-flange": "away from the ends, nothing across", "end-two-flange": "an end, a load across", "interior-two-flange": "away from the ends, a load across" }[at];
  if (i.clipAngle) {
    list.strength("bearing", "Bearing with a clip angle", "lbf", P, at === "end-two-flange" ? clipAngleStiffener(s, m, i.bearingIn, i.clipAngle) : no("S240-15 B2.5.1", "The rule is for the end of a joist at its rim track with a load across from the bearing."), i.count);
  } else list.strength("bearing", `Bearing on the web, ${what}`, "lbf", P, i.stiffener ? stiffenedBearing(s, m, i.bearingIn, at, i.stiffener, bare, i.method) : bare, i.count);
  const checks = underEdition(list.checks, cfsEditionOf(i));
  const complete = checks.every((c) => c.status === "ok" || c.status === "over");
  return { shape: s, at, checks, complete, passes: complete && checks.every((c) => c.status === "ok"), worst: complete ? list.worst : null, bareLb: bare.ok ? bare.nominal * 1000 * i.count : null };
}
