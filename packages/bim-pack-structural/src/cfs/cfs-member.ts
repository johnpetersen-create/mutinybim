// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { availableStrength, factorText, type CfsCheck } from "./cfs-check";
import { cfsEditionOf, cfsFramingEditionSchema, underEdition } from "./cfs-edition";
import { coldWorkYield } from "./cfs-cold-work";
import { cfsDirectStrengthSchema, directBending, directCompression, directInertia } from "./cfs-direct-strength";
import { canRoll, cfsProductSchema, cfsRollFormerSchema, evidenceOf, type CfsRolling } from "./cfs-catalog";
import { productSource, publishedConflict } from "./cfs-product-check";
import { parseCfsDesignation, cfsGross, designationKey, type CfsShape } from "./cfs-section";
import {
  axialCompression, axialTension, CFS_E, endBearing, screwShear, screwTension, serviceInertia, shortColumnCaution, strongAxisBending, STUD_PAIRS, studEndInTrack, studInSlipTrack, webCrippling, clearSaid, pressesAcross, webShear,
  type CfsHole, type CfsMaterial, type CfsStrength,
} from "./cfs-strength";

import { bimomentStrength, twistDemand } from "./cfs-twist-combined";
import { flangeShear, twistFactor, weakAxisBending, weakSection } from "./cfs-weak-axis";

/**
 * One cold-formed steel member checked against stated loads: a simply
 * supported stud, joist, rafter or header with a uniform load across it and an
 * axial load along it. The demand is worked out here, apart from the strength
 * in cfs-strength, and every load arrives with its source. A check that has no
 * input is reported as not checked. It never counts as passing.
 *
 * A pass is the member's own. How its load leaves each end is checked where a
 * rule covers it and named where it belongs to something else.
 */

const inches = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);

/** How one end is held, and what takes its load. */
export const cfsEndSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("track"), thicknessIn: inches, fuKsi: inches, place: z.enum(["interior", "opening_lips", "opening_web"]).default("interior"),
    /** The track's leg. S240-20 counts all of it under a single stud away from openings. Left out, 1-1/4 in counts. */
    flangeIn: inches.optional(),
    /** Two studs only: how they are put together. Back to back beside an opening they can punch through the track. */
    pair: z.enum(STUD_PAIRS).optional(),
    /** The track's yield strength, and the screws through its legs by number. The tested rule holds from 33 to 50 ksi and for no smaller screw than its table gives. */
    fyKsi: inches.max(80).optional(), screwNo: z.number().int().min(4).max(14).optional(),
    /** "one_flange": the stud is fastened to one of the track's legs, or to neither. */
    fastened: z.enum(["both_flanges", "one_flange"]).optional(),
    /** Under an axial load: the largest gap allowed between the stud's cut end and the track's web, and where that is specified. */
    seat: z.strictObject({ gapIn: z.number().finite().nonnegative().max(0.5), source: words }).optional(),
  }),
  z.strictObject({ kind: z.literal("slip_track"), thicknessIn: inches, fyKsi: inches.max(80), legIn: inches, gapIn: inches, studSpacingIn: inches,
    /** Screws by number, No. 10 or larger, and from the stud's web to where the track ends. */
    screwNo: z.number().int().min(4).max(14).optional(), endClearIn: z.number().finite().nonnegative().optional() }),
  z.strictObject({ kind: z.literal("bearing"), lengthIn: inches }),
  z.strictObject({ kind: z.literal("connector"), source: words }),
]);
export type CfsEnd = z.output<typeof cfsEndSchema>;

export const cfsHoleSchema = z.strictObject({ depthIn: inches, lengthIn: inches, spacingIn: inches, endClearIn: inches });

export const cfsMemberSchema = z.strictObject({
  /** The edition of S240 its ends, sheathing and framing rules come from. Left out: 2015. S100 is the same for both. */
  edition: cfsFramingEditionSchema.optional(),
  designation: z.string().trim().min(6).max(20),
  /** From the maker's own literature, where they differ from the trade's usual ones. */
  dimensions: z.strictObject({ webIn: inches.optional(), flangeIn: inches.optional(), lipIn: inches.optional(), radiusIn: inches.optional(), thicknessIn: inches.optional(), source: words }).optional(),
  /** Two members side by side, webs carrying their own loads: a box or back-to-back header. */
  count: z.union([z.literal(1), z.literal(2)]).default(1),
  fyKsi: inches.max(80),
  fuKsi: inches.max(100),
  materialSource: words,
  method: z.enum(["ASD", "LRFD"]),
  /** Work out compression, strong-axis bending and deflection by the Direct Strength Method. Left out: the Effective Width Method. S100 B4 takes either. */
  directStrength: cfsDirectStrengthSchema.optional(),
  lengthFt: z.number().finite().positive().max(60),
  /** Between braces against weak-axis buckling, and against twist. */
  lyIn: inches,
  ltIn: inches,
  bracingSource: words,
  /** True only where the compression flange is held along its length for every load here. */
  flangeBraced: z.boolean().default(false),
  /** Rotational restraint of the flange, kip-in per radian per inch. Zero unless there is evidence. */
  kPhi: z.strictObject({ value: z.number().finite().nonnegative(), source: words }).optional(),
  hole: cfsHoleSchema.optional(),
  /** Demands at the stated method's own load combination. Compression is positive. */
  axialLb: z.number().finite(),
  uniformPlf: z.number().finite().nonnegative(),
  combination: words,
  loadSource: words,
  /** Service load for deflection, and the limit as span over this number. */
  service: z.strictObject({ uniformPlf: z.number().finite().nonnegative(), spanOver: z.number().finite().min(60).max(1200), source: words }).optional(),
  /** Net area for a member in tension, square inches. */
  netAreaIn2: inches.optional(),
  /** A moment held along the member besides the uniform load's, such as an axial load off the centroid. */
  momentLbFt: z.number().finite().nonnegative().default(0),
  /** The largest load that arrives at one place on the flange, such as a cripple's on a header, and the length it bears over. Its bending is already in the uniform load. */
  concentrated: z.strictObject({
    loadLb: z.number().finite().positive(), lengthIn: inches,
    /** Clear along the member from the nearest such load to the edge of an end bearing. Under 1.5 webs the two press on one piece of web. Left out, it is taken as farther. */
    clearIn: z.number().finite().min(-60).optional(),
    /** Clear from such a load to the nearest hole in the web. */
    holeClearIn: z.number().finite().nonnegative().optional(),
  }).optional(),
  /** How each end is held, or the bottom one where the top differs. */
  end: cfsEndSchema.optional(),
  top: cfsEndSchema.optional(),
  /** Load across the flanges, as on a girt or a wall stud racked along the wall. Supported every `spanIn`. */
  weakAxis: z.strictObject({
    uniformPlf: z.number().finite().nonnegative().default(0), spanIn: inches,
    /** A moment besides the uniform load's, such as a frame's at a joint. */
    momentLbFt: z.number().finite().nonnegative().default(0),
    /** What the moment between supports compresses: the web, or the flanges' lipped edges. */
    compresses: z.enum(["web", "lips"]),
    /** Lips compressed: the elastic stress at which they buckle with their flanges, from an analysis. Left out, a lower bound stands in. */
    fcrdKsi: inches.optional(), servicePlf: z.number().finite().nonnegative().optional(), source: words,
  }).optional(),
  /** Where the uniform load lands on the flange, from the middle of the web, positive toward the lips. It twists the member between the braces against twist. */
  twist: z.strictObject({
    offsetIn: z.number().finite().min(-6).max(6), source: words,
    /** Section H4 stops at bending with twist. With this, twist with compression or with bending both ways is analyzed under Section A1.2(c); `source` says who chose that. */
    combined: z.strictObject({ source: words }).optional(),
  }).optional(),
  /** Count the yield strength the bends gain in rolling, S100 A3.3.2, where the section is eligible. */
  coldWork: z.strictObject({ source: words }).optional(),
  /** Sheathing on both flanges as the brace, S240-15 B1.2.2: the same on both, or design for the weaker. */
  sheathing: z.strictObject({
    fastenerSpacingIn: inches.max(12),
    /** The most axial load the sheathing's fasteners can brace, S240-15 Table B3.2-1 or their own calculation. */
    maxAxialLb: z.number().finite().positive(), source: words,
    /** The stud without its sheathing under 1.2D + (0.5L or 0.2S) + 0.2W, braced as `lyIn` and `ltIn` say. */
    bare: z.strictObject({ axialLb: z.number().finite().nonnegative(), uniformPlf: z.number().finite().nonnegative(), source: words }).optional(),
  }).optional(),
});
export type CfsMemberInput = z.input<typeof cfsMemberSchema>;
export type CfsMemberParsed = z.output<typeof cfsMemberSchema>;

export { availableStrength, type CfsCheck, type CfsCheckStatus } from "./cfs-check";
export interface CfsMemberResult {
  shape: CfsShape;
  checks: CfsCheck[];
  /** Every check that applies was made and is within its limit. */
  passes: boolean;
  complete: boolean;
  worst: number | null;
  /** End loads that leave through something checked elsewhere. A pass does not cover these. */
  external: string[];
}

export function shapeOf(input: Pick<CfsMemberParsed, "designation" | "dimensions">) {
  const { source: _source, ...entered } = input.dimensions ?? { source: "" };
  return parseCfsDesignation(input.designation, entered);
}

export function checkCfsMember(input: CfsMemberParsed): CfsMemberResult | { refused: string } {
  const r = memberChecks(input);
  if ("refused" in r || cfsEditionOf(input) === "2015") return r;
  const checks = underEdition(r.checks, cfsEditionOf(input));
  const lost = checks.some((c, k) => c.status !== r.checks[k]?.status);
  return { ...r, checks, ...(lost ? { complete: false, passes: false } : {}) };
}

function memberChecks(input: CfsMemberParsed): CfsMemberResult | { refused: string } {
  const parsed = shapeOf(input);
  if (!parsed.ok) return { refused: parsed.reason };
  const { shape } = parsed;
  if (shape.kind !== "stud") return { refused: `${shape.designation} is a ${shape.kind}. This checks lipped C-sections only: track strength is not worked out here.` };
  if (input.axialLb === 0 && input.uniformPlf === 0 && input.momentLbFt === 0 && !input.weakAxis) return { refused: "There is no load to check for strength. A member with no stated load is not a member that passes." };
  if (input.fuKsi < input.fyKsi) return { refused: "Fu is less than Fy." };
  const m: CfsMaterial = { fyKsi: input.fyKsi, fuKsi: input.fuKsi };
  const { method, count } = input;
  const hole: CfsHole | undefined = input.hole;
  const L = input.lengthFt * 12;
  const g = cfsGross(shape);
  const checks: CfsCheck[] = [];
  const kPhi = input.kPhi?.value;
  const direct = input.directStrength;

  // Demand on one of the members, kips and inches.
  const w = input.uniformPlf / 12000 / count;
  const axial = input.axialLb / 1000 / count;
  const steady = (input.momentLbFt * 12) / 1000 / count;
  const moment = (w * L ** 2) / 8 + steady;
  const shear = (w * L) / 2 + steady / L;
  const external: string[] = [];

  const add = (
    key: string, label: string, unit: CfsCheck["unit"], demand: number, s: CfsStrength, scale = 1000,
  ): number | null => {
    if (!s.ok) {
      checks.push({ key, label, status: s.open ? "not_checked" : "unsupported", demand: demand * scale * count, capacity: null, unit, ratio: null, clause: s.clause, how: s.reason });
      return null;
    }
    const capacity = availableStrength(s, method);
    const ratio = demand / capacity;
    checks.push({
      key, label, status: ratio <= 1 ? "ok" : "over", demand: demand * scale * count, capacity: capacity * scale * count, unit, ratio, clause: s.clause,
      how: [`${s.mode}, ${factorText(s, method)}`, ...s.notes].join(". "),
    });
    return capacity;
  };

  // Sheathing braces the stud at every second fastener, in case one is missing.
  const sheet = input.sheathing;
  const [lyIn, ltIn] = sheet ? [2 * sheet.fastenerSpacingIn, 2 * sheet.fastenerSpacingIn] : [input.lyIn, input.ltIn];
  const cold = (use: "compression" | "bending"): { m: CfsMaterial; note: string[] } => {
    if (!input.coldWork) return { m, note: [] };
    if (direct) return { m, note: ["cold work is not counted with the Direct Strength Method"] };
    const c = hole ? { refused: "a punched web is always reduced" } : coldWorkYield(shape, m, use);
    return "refused" in c ? { m, note: [`cold work adds nothing: ${c.refused}`] } : { m: { ...m, fyKsi: c.fyaKsi }, note: [`Fya ${c.fyaKsi.toFixed(1)} ksi with cold work (A3.3.2)`] };
  };
  const noted = (s: CfsStrength, note: string[]): CfsStrength => (s.ok && note.length ? { ...s, notes: [...s.notes, ...note] } : s);
  const [forBending, forAxial] = [cold("bending"), cold("compression")];
  const flangeHeld = input.flangeBraced || !!sheet;
  const bending = noted(direct ? directBending(shape, m, { lyIn, ltIn }, { hole, kPhi, direct, braced: flangeHeld }) : strongAxisBending(shape, forBending.m, { lyIn, ltIn }, { hole, kPhi, braced: flangeHeld }), forBending.note);
  const bracedLocal = direct ? directBending(shape, m, { lyIn, ltIn }, { hole, direct, localOnly: true }) : strongAxisBending(shape, m, { lyIn: 1, ltIn: 1 }, { hole, kPhi: 1e6, braced: true });
  const pressed = (): CfsStrength => noted(direct ? directCompression(shape, m, { lxIn: L, lyIn, ltIn }, { hole, kPhi, direct }) : axialCompression(shape, forAxial.m, { lxIn: L, lyIn, ltIn }, { hole, kPhi }), forAxial.note);
  const shearStrength = webShear(shape, m, hole);
  const ma = moment > 0 ? add("bending", "Strong-axis bending", "lbf.ft", moment, bending, 1000 / 12) : null;
  const va = shear > 0 ? add("shear", "Shear", "lbf", shear, shearStrength) : null;
  let twistWithMore: string | null = null;
  if (input.twist && w > 0) {
    const label = "Bending with twist";
    const open = (reason: string): CfsStrength => ({ ok: false, clause: "H4", reason });
    const more = input.twist.combined;
    if (direct && more && axial >= 0 && (axial > 0 || input.weakAxis)) add("twist", label, "lbf.ft", moment, { ok: false, clause: "A1.2(c)", reason: "Twist with an axial load or with bending both ways is analyzed with the Effective Width Method's strengths. Leave directStrength out, or load the member through its shear center." }, 1000 / 12);
    else if (more && axial >= 0 && (axial > 0 || input.weakAxis)) twistWithMore = more.source;
    else if (input.weakAxis) add("twist", label, "lbf.ft", moment, open("Section H4 does not cover twist with bending both ways. Load the member through its shear center, or analyze it."), 1000 / 12);
    else if (axial !== 0) add("twist", label, "lbf.ft", moment, open("Section H4 does not cover twist with an axial load. Load the member through its shear center, or analyze it."), 1000 / 12);
    else if (!bracedLocal.ok) add("twist", label, "lbf.ft", moment, bracedLocal, 1000 / 12);
    else {
      const at = twistFactor(shape, { momentKipIn: moment, perIn: w, offsetIn: input.twist.offsetIn, lengthIn: input.ltIn });
      add("twist", label, "lbf.ft", moment, { ...bracedLocal, nominal: bracedLocal.nominal * at.factor, clause: "H4", mode: "bending with the stress twist adds", notes: [`strength times ${at.factor.toFixed(3)}, warping ${at.warpingKsi.toFixed(1)} ksi, held against twist every ${input.ltIn} in`] }, 1000 / 12);
    }
  }
  // Across the flanges. Its own amplification, and a third term with the axial load and the strong axis.
  const side = input.weakAxis;
  let weak: { moment: number; ma: number | null; pe: number } | null = null;
  if (side) {
    const wy = side.uniformPlf / 12000 / count;
    const held = (side.momentLbFt * 12) / 1000 / count;
    const my = (wy * side.spanIn ** 2) / 8 + held;
    const may = add("weak_bending", "Weak-axis bending", "lbf.ft", my, weakAxisBending(shape, m, { side: side.compresses === "web" ? "web" : "tips", lxIn: L, ltIn, ...(hole ? { hole } : {}), ...(side.fcrdKsi ? { fcrdKsi: side.fcrdKsi } : {}) }), 1000 / 12);
    add("weak_shear", "Shear across the flanges", "lbf", (wy * side.spanIn) / 2 + held / side.spanIn, flangeShear(shape, m));
    weak = { moment: my, ma: may, pe: (Math.PI ** 2 * CFS_E * g.iyIn4) / side.spanIn ** 2 };
    if (side.servicePlf !== undefined && input.service) {
      const ws = side.servicePlf / 12000 / count;
      const Ms = (ws * side.spanIn ** 2) / 8;
      const which = side.compresses === "web" ? "web" as const : "tips" as const;
      const sy = weakSection(shape, 0, which, hole).sCompressionIn3;
      const inertia = weakSection(shape, Ms / sy, which, hole).iyIn4;
      const moved = (5 * ws * side.spanIn ** 4) / (384 * CFS_E * inertia);
      const limit = side.spanIn / input.service.spanOver;
      checks.push({ key: "weak_deflection", label: "Deflection across the flanges", status: moved <= limit ? "ok" : "over", demand: moved, capacity: limit, unit: "in", ratio: moved / limit, clause: "L2", how: `span over ${input.service.spanOver}` });
    } else if (wy > 0) checks.push({ key: "weak_deflection", label: "Deflection across the flanges", status: "not_checked", demand: null, capacity: null, unit: "in", ratio: null, clause: "L2", how: "State the service load across the flanges, and the limit." });
  }

  if (axial > 0) {
    const pa = add("compression", "Axial compression", "lbf", axial, pressed());
    // Sheathing holds a stud all along, which is not what the comparison behind this looked at.
    const caution = sheet || pa === null ? null : shortColumnCaution(shape, { lyIn, ltIn });
    const last = checks.at(-1);
    if (caution && last) last.caution = caution;
    if (sheet) checks.push({ key: "sheathing_fasteners", label: "Axial load the sheathing's fasteners can brace", status: input.axialLb / count <= sheet.maxAxialLb ? "ok" : "over", demand: input.axialLb / count, capacity: sheet.maxAxialLb, unit: "lbf", ratio: input.axialLb / count / sheet.maxAxialLb, clause: "S240-15 B3.2.1.1(b)", how: `as stated by ${sheet.source}` });
    if (pa !== null && weak) {
      const alpha = method === "ASD" ? 1.6 : 1;
      const grown = (M: number, pe: number) => { const left = 1 - (alpha * axial) / pe; return left > 0 ? M / left : Infinity; };
      if (weak.ma !== null && (moment === 0 || ma !== null)) {
        const strong = moment > 0 ? grown(moment, (Math.PI ** 2 * CFS_E * g.ixIn4) / L ** 2) / (ma ?? 1) : 0;
        const ratio = axial / pa + strong + grown(weak.moment, weak.pe) / weak.ma;
        checks.push({ key: "axial_bending", label: "Compression with bending both ways", status: ratio <= 1 ? "ok" : "over", demand: ratio, capacity: 1, unit: "1", ratio, clause: "H1.2, C1.2.1.1", how: "each moment grown for the axial load on the bowed member" });
      }
    } else if (pa !== null && ma !== null) {
      const pe = (Math.PI ** 2 * CFS_E * g.ixIn4) / L ** 2;
      const alpha = method === "ASD" ? 1.6 : 1;
      const left = 1 - (alpha * axial) / pe;
      const grow = left > 0 ? 1 / left : Infinity;
      const ratio = axial / pa + (grow * moment) / ma;
      checks.push({
        key: "axial_bending", label: "Compression with bending", status: ratio <= 1 ? "ok" : "over", demand: ratio, capacity: 1, unit: "1", ratio,
        clause: "H1.2, C1.2.1.1", how: `moment grown by ${Number.isFinite(grow) ? grow.toFixed(3) : "no limit"} for the axial load on the bowed member`,
      });
    }
  } else if (axial < 0) {
    const tension: CfsStrength = input.netAreaIn2 === undefined
      ? { ok: false, clause: "D3", reason: "State the net area at the connection." }
      : axialTension(shape, m, input.netAreaIn2, method);
    const ta = add("tension", "Axial tension", "lbf", -axial, tension);
    if (ta !== null && ma !== null && (!weak || weak.ma !== null)) {
      const yields = m.fyKsi * (method === "ASD" ? 1 / 1.67 : 0.9);
      const yieldMoment = g.sxIn3 * yields;
      // The moment held along the member can turn either way, so the weaker edge in tension stands.
      const across = weak && weak.ma !== null ? { pulled: weak.moment / (Math.min(...(["web", "tips"] as const).map((face) => weakSection(shape, 0, face).sTensionIn3)) * yields), pressed: weak.moment / weak.ma } : { pulled: 0, pressed: 0 };
      const ratio = Math.max(moment / yieldMoment + across.pulled - axial / ta, moment / ma + across.pressed + axial / ta);
      checks.push({ key: "tension_bending", label: weak ? "Tension with bending both ways" : "Tension with bending", status: ratio <= 1 ? "ok" : "over", demand: ratio, capacity: 1, unit: "1", ratio, clause: "H1.1", how: "the larger of the tension-side and compression-side sums" });
    }
  }
  if (axial === 0 && weak && weak.ma !== null && ma !== null) {
    const ratio = moment / ma + weak.moment / weak.ma;
    checks.push({ key: "both_ways", label: "Bending both ways", status: ratio <= 1 ? "ok" : "over", demand: ratio, capacity: 1, unit: "1", ratio, clause: "H1.2", how: "the sum of the two, with no axial load" });
  }
  if (twistWithMore !== null && input.twist) {
    const label = axial > 0 ? "Compression and bending with twist" : "Bending both ways with twist";
    const strong = bending.ok ? availableStrength(bending, method) : null;
    const column = axial > 0 ? pressed() : null;
    // The twist can press either edge, so the weaker way stands.
    const ways = (["web", "tips"] as const).map((face) => weakAxisBending(shape, m, { side: face, lxIn: L, ltIn, ...(hole ? { hole } : {}), ...(side?.fcrdKsi ? { fcrdKsi: side.fcrdKsi } : {}) }));
    const warping = bimomentStrength(shape, m, hole);
    const reason = [bending, column, ...ways, warping].flatMap((x) => (x && !x.ok ? [x.reason] : []))[0];
    if (reason !== undefined || strong === null || !warping.ok) checks.push({ key: "twist", label, status: "unsupported", demand: null, capacity: null, unit: "1", ratio: null, clause: "A1.2(c)", how: reason ?? "A strength it needs isn't known." });
    else {
      const d = twistDemand(shape, { alpha: method === "ASD" ? 1.6 : 1, axial, moment, perIn: w, offsetIn: input.twist.offsetIn, weakMoment: weak?.moment ?? 0, weakSpanIn: side?.spanIn ?? 0, lxIn: L, lyIn, ltIn, ...(hole ? { hole } : {}) });
      const across = Math.min(...ways.map((x) => (x.ok ? availableStrength(x, method) : 0)));
      const twisting = method === "ASD" ? warping.nominal / 2 : warping.nominal * 0.8;
      const parts = d && [column?.ok ? axial / availableStrength(column, method) : 0, d.strong / strong, d.weak / across, d.bimoment / twisting];
      const ratio = parts ? parts.reduce((a, b) => a + b, 0) : Infinity;
      checks.push({
        key: "twist", label, status: ratio <= 1 ? "ok" : "over", demand: ratio, capacity: 1, unit: "1", ratio, clause: "A1.2(c)",
        how: `a second-order analysis, not a provision of S100: Section H4 stops at bending with twist. Chosen by ${twistWithMore}. ${d && parts ? `Compression ${parts[0]?.toFixed(2)}, strong axis ${parts[1]?.toFixed(2)}, weak axis ${parts[2]?.toFixed(2)}, warping ${parts[3]?.toFixed(2)}. Twist ${((d.twistRad * 180) / Math.PI).toFixed(1)} degrees, grown ${d.grown.toFixed(2)} times` : "The member buckles before it carries this"}`,
      });
    }
  }
  if (va !== null && bracedLocal.ok) {
    const mao = availableStrength(bracedLocal, method);
    let worst = 0;
    for (let i = 0; i <= 50; i++) {
      const x = (i / 100) * L;
      worst = Math.max(worst, Math.hypot(((w * x * (L - x)) / 2 + steady) / mao, (w * (L / 2 - x) + steady / L) / va));
    }
    checks.push({ key: "bending_shear", label: "Bending with shear", status: worst <= 1 ? "ok" : "over", demand: worst, capacity: 1, unit: "1", ratio: worst, clause: "H2", how: "the worst station along the span" });
  }
  const crossed = pressesAcross(shape, input.concentrated?.clearIn);
  if (input.concentrated) {
    const { loadLb, lengthIn, clearIn, holeClearIn } = input.concentrated;
    const P = loadLb / 1000 / count;
    const away: CfsStrength = hole && holeClearIn === undefined ? { ok: false, open: true, clause: "G6", reason: "State how far the nearest hole is from this load (concentrated.holeClearIn)." } : webCrippling(shape, m, lengthIn, "interior-one-flange", { ...(hole ? { hole } : {}), ...(holeClearIn === undefined ? {} : { holeClearIn }) });
    const near = crossed ? webCrippling(shape, m, lengthIn, "end-two-flange", { hole }) : null;
    add("concentrated", "Load at one place on the web", "lbf", P, clearSaid(near ?? away, clearIn, crossed));
    if (away.ok && (!near || near.ok) && bracedLocal.ok && moment > 0) {
      const most = method === "ASD" ? 1.33 / 1.7 : 1.33 * 0.9;
      const mid = (0.91 * P) / away.nominal + moment / bracedLocal.nominal;
      const x = Math.min(L / 2, (input.end?.kind === "bearing" ? input.end.lengthIn : 0) + Math.max(0, clearIn ?? 0) + lengthIn / 2);
      const beside = near?.ok ? (0.91 * P) / near.nominal + ((w * x * (L - x)) / 2 + steady) / bracedLocal.nominal : 0;
      const sum = Math.max(mid, beside);
      checks.push({ key: "bending_crippling", label: "Bending with web crippling", status: sum <= most ? "ok" : "over", demand: sum, capacity: most, unit: "1", ratio: sum / most, clause: "H3", how: beside > mid ? "the load nearest an end, with the moment there" : "the load taken at the place of largest moment" });
    }
  }
  const ends: [string, string, CfsEnd | undefined][] = input.top ? [["end", "bottom end", input.end], ["top", "top end", input.top]] : [["end", "each end", input.end]];
  for (const [key, where, end] of ends) {
    const open = (suffix: string, label: string, demand: number, clause: string, how: string) =>
      checks.push({ key: `${key}${suffix}`, label, status: "not_checked", demand: demand * 1000 * count, capacity: null, unit: "lbf", ratio: null, clause, how });
    if (shear > 0) {
      const label = `Reaction on the web, ${where}`;
      if (!end) open("", label, shear, "G5", "State how the ends are held: in track, on a bearing or by a connector.");
      else if (end.kind === "connector") { external.push(`${label}: ${end.source}`); open("", label, shear, "-", `The reaction leaves through a connector: ${end.source}. Check it there.`); }
      else if (end.kind === "track") add(key, label, "lbf", shear, studEndInTrack(shape, m, { ...end, studs: count }, end.place, Math.max(0, axial), hole, cfsEditionOf(input), method));
      else if (end.kind === "slip_track") add(key, label, "lbf", shear, studInSlipTrack(shape, m, end, Math.max(0, axial), method));
      else add(key, label, "lbf", shear, clearSaid(webCrippling(shape, m, end.lengthIn, crossed ? "end-two-flange" : "end-one-flange", { hole }), input.concentrated?.clearIn, crossed));
    }
    if (axial !== 0) {
      const label = `Axial load through ${where.startsWith("each") ? where : `the ${where}`}`;
      const suffix = "_axial";
      if (!end) open(suffix, label, Math.abs(axial), "S240-15 C3.4.3", "State how the axial load leaves the ends.");
      else if (end.kind === "connector") { external.push(`${label}: ${end.source}`); open(suffix, label, Math.abs(axial), "-", `The load leaves through a connector: ${end.source}. Check it there.`); }
      else if (axial < 0) open(suffix, label, -axial, "J4", "Uplift leaves a track through its screws and anchors. Give the end as a connector, with where it is checked.");
      else if (end.kind === "slip_track") add(`${key}${suffix}`, label, "lbf", axial, studInSlipTrack(shape, m, end, axial, method));
      else if (end.kind === "bearing") open(suffix, label, axial, "-", "An axial load does not leave through a web bearing. Say what takes it.");
      else if (!end.seat) open(suffix, label, axial, "S240-15 C3.4.3", "State the largest gap allowed between the stud and the track's web, and where it is specified.");
      else if (shape.mils <= 54 && end.seat.gapIn > 0.125 + 1e-9) checks.push({ key: `${key}${suffix}`, label, status: "over", demand: end.seat.gapIn, capacity: 0.125, unit: "in", ratio: end.seat.gapIn / 0.125, clause: "S240-15 C3.4.3", how: "the gap at the seat is more than the 1/8 in an axially loaded stud may have" });
      else add(`${key}${suffix}`, label, "lbf", axial, endBearing(shape, m));
    }
  }
  if (input.service && input.service.uniformPlf > 0) {
    const ws = input.service.uniformPlf / 12000 / count;
    const inertia = direct ? directInertia(shape, (ws * L ** 2) / 8, { lyIn, ltIn }, { hole, kPhi, direct, material: m, braced: flangeHeld }) : { ixIn4: serviceInertia(shape, (ws * L ** 2) / 8, hole) };
    const limit = L / input.service.spanOver;
    if ("missing" in inertia) checks.push({ key: "deflection", label: "Deflection", status: "not_checked", demand: null, capacity: limit, unit: "in", ratio: null, clause: "L2", how: inertia.missing });
    else {
      const deflection = (5 * ws * L ** 4) / (384 * CFS_E * inertia.ixIn4);
      checks.push({ key: "deflection", label: "Deflection", status: deflection <= limit ? "ok" : "over", demand: deflection, capacity: limit, unit: "in", ratio: deflection / limit, clause: "L2", how: `span over ${input.service.spanOver}, ${direct ? "Direct Strength Method stiffness" : "effective section"} at the service moment` });
    }
  } else if (w > 0) {
    checks.push({ key: "deflection", label: "Deflection", status: "not_checked", demand: null, capacity: null, unit: "in", ratio: null, clause: "L2", how: "State the service load and the limit." });
  }
  if (sheet) {
    if (!sheet.bare) checks.push({ key: "bare", label: "The stud with its sheathing gone", status: "not_checked", demand: null, capacity: null, unit: "1", ratio: null, clause: "S240-15 B1.2.2.4", how: "State the loads of 1.2D + (0.5L or 0.2S) + 0.2W." });
    else if (sheet.bare.axialLb > 0 || sheet.bare.uniformPlf > 0) {
      const { sheathing: _s, service: _v, twist: _t, weakAxis: _w, concentrated: _c, coldWork: _k, ...rest } = input;
      const bare = memberChecks({ ...rest, method: "LRFD", axialLb: sheet.bare.axialLb, uniformPlf: sheet.bare.uniformPlf, momentLbFt: 0, flangeBraced: false, loadSource: sheet.bare.source });
      if ("refused" in bare) checks.push({ key: "bare", label: "The stud with its sheathing gone", status: "unsupported", demand: null, capacity: null, unit: "1", ratio: null, clause: "S240-15 B1.2.2.4", how: bare.refused });
      else for (const c of bare.checks) if (["bending", "compression", "axial_bending"].includes(c.key)) checks.push({ ...c, key: `bare_${c.key}`, label: `Without its sheathing: ${c.label.toLowerCase()}`, clause: `S240-15 B1.2.2.4, S100 ${c.clause}` });
    }
  }
  const ratios = checks.flatMap((c) => (c.ratio === null ? [] : [c.ratio]));
  // A connector's own check belongs to the connector: it doesn't hold this member open, and `external` names it.
  const elsewhere = (c: CfsCheck) => c.status === "not_checked" && ends.some(([key, , end]) => end?.kind === "connector" && (c.key === key || c.key === `${key}_axial`));
  const complete = checks.every((c) => c.status === "ok" || c.status === "over" || elsewhere(c));
  return { shape, checks, complete, passes: complete && checks.every((c) => c.status !== "over"), worst: ratios.length ? Math.max(...ratios) : null, external };
}

export const cfsSelectSchema = z.strictObject({
  member: cfsMemberSchema.omit({ designation: true, dimensions: true }),
  candidates: z.array(z.strictObject({
    designation: z.string().trim().min(6).max(20),
    /** Whether someone confirmed this product can be had, and from what. */
    availability: z.enum(["verified", "unverified"]).default("unverified"),
    source: words.optional(),
    fyKsi: inches.max(80).optional(),
    /** A maker's product of that designation: its own sizes, strength, status and source are used, and none of the three above. */
    product: cfsProductSchema.optional(),
  }).refine((c) => !c.product || designationKey(c.product.designation) === designationKey(c.designation), "the product is another designation")
    .refine((c) => !c.product || (c.availability === "unverified" && c.source === undefined && c.fyKsi === undefined), "a product brings its own status, source and yield strength")).min(1).max(60),
  /** A machine the section has to come off: one it can't roll is rejected, and anything unknown is said. */
  rollFormer: cfsRollFormerSchema.optional(),
  /** Leave unverified products out of the choice, and say so. */
  verifiedOnly: z.boolean().default(false),
});
export type CfsSelectInput = z.input<typeof cfsSelectSchema>;

export interface CfsCandidate {
  designation: string;
  /** The maker's product, and how far its record can be relied on. */
  product?: string;
  evidence?: string;
  /** What the stated roll former says of it. */
  rolling?: CfsRolling;
  weightLbPerFt: number | null;
  worst: number | null;
  governs: string | null;
  /** What to compare before relying on it, where a check says so. */
  caution?: string;
  verdict: "fits" | "rejected";
  reason: string;
}

/** Every candidate with its verdict, lightest that fits first. A list to choose from: it changes nothing. */
export function selectCfsSection(input: z.output<typeof cfsSelectSchema>): CfsCandidate[] {
  const rows = input.candidates.map((c): CfsCandidate => {
    const p = c.product;
    const blank = { designation: c.designation, ...(p ? { product: `${p.maker}${p.productId ? ` ${p.productId}` : ""}`, evidence: evidenceOf(p) } : {}), weightLbPerFt: null, worst: null, governs: null };
    const r = checkCfsMember({
      ...input.member, designation: c.designation, fyKsi: p?.fyKsi ?? c.fyKsi ?? input.member.fyKsi,
      ...(p ? { fuKsi: p.fuKsi ?? input.member.fuKsi, materialSource: productSource(p), ...(p.dimensions ? { dimensions: { ...p.dimensions, source: p.source } } : {}) } : {}),
    });
    if ("refused" in r) return { ...blank, verdict: "rejected", reason: r.refused };
    const worst = [...r.checks].sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1))[0];
    const rolling = input.rollFormer ? canRoll(c.designation, c.fyKsi ?? input.member.fyKsi, input.rollFormer, p ? [{ ...p, selected: true }] : []) : null;
    const caution = r.checks.find((k) => k.caution)?.caution;
    const row = { ...blank, ...(caution ? { caution } : {}), ...(rolling ? { rolling } : {}), weightLbPerFt: cfsGross(r.shape).weightLbPerFt, worst: r.worst, governs: worst?.label ?? null };
    const over = r.checks.filter((k) => k.status === "over");
    if (over.length) return { ...row, verdict: "rejected", reason: over.map((k) => `${k.label} at ${(k.ratio ?? 0).toFixed(2)}`).join(", ") };
    const open = r.checks.find((k) => k.status === "unsupported" || k.status === "not_checked");
    if (!r.complete && open) return { ...row, verdict: "rejected", reason: `${open.label} not checked: ${open.how}` };
    const off = p ? publishedConflict(p) : null;
    if (off) return { ...row, verdict: "rejected", reason: off };
    if (rolling?.answer === "cannot") return { ...row, verdict: "rejected", reason: `The roll former can't make it: ${rolling.reasons.join("; ")}` };
    if (input.verifiedOnly && (p ? p.status : c.availability) !== "verified") return { ...row, verdict: "rejected", reason: p ? "The product is not verified against its maker's document." : "Its availability is not verified." };
    const machine = rolling && rolling.answer !== "can" ? ` Whether the machine makes it is ${rolling.answer}: ${rolling.reasons.join("; ")}.` : "";
    return { ...row, verdict: "fits", reason: (p ? `${blank.product}, ${evidenceOf(p)}, per ${p.source}.` : c.availability === "verified" ? `Available per ${c.source ?? "a source not stated"}` : "Works by calculation. Confirm a supplier rolls it.") + machine };
  });
  return rows.sort((a, b) =>
    (a.verdict === "fits" ? 0 : 1) - (b.verdict === "fits" ? 0 : 1) ||
    (a.weightLbPerFt ?? Infinity) - (b.weightLbPerFt ?? Infinity) || (a.designation < b.designation ? -1 : 1));
}

const sheet = z.strictObject({ thicknessIn: inches, fyKsi: inches.optional(), fuKsi: inches });
export const cfsScrewSchema = z.strictObject({
  /** The member in contact with the screw head. */
  head: sheet,
  far: sheet,
  screw: z.strictObject({
    size: z.string().trim().min(1).max(40), diameterIn: inches, nominalShearLb: inches, source: words,
    /** For tension: the head or washer across, and the screw's own strength from its maker. */
    headIn: inches.optional(), nominalTensionLb: inches.optional(),
  }),
  count: z.number().int().positive().max(200),
  shearLb: z.number().finite().nonnegative(),
  tensionLb: z.number().finite().nonnegative().default(0),
  /** Center to center, and center to the nearest edge or end, as detailed. */
  spacingIn: inches.optional(),
  edgeIn: inches.optional(),
  /** Center to the end the shear pushes each sheet's screws toward. Left out, `edgeIn`, which is no farther. */
  endIn: inches.optional(),
  /** "framing": S240 B1.5.1.3, for the screws of light framing. It counts 80% of screws 2 to 3 diameters apart, and asks for 3 diameters toward the end the load pushes to. */
  spacingRule: z.enum(["s100", "framing"]).default("s100"),
  /** A flat strap or sheet pulled by the shear, as narrow as it gets at the screws: its yielding, and its rupture at the holes. */
  strap: z.strictObject({
    of: z.enum(["head", "far"]), widthIn: inches, across: z.number().int().positive().max(40),
    /** The rupture path steps between rows: how many steps, and each one's length along the strap and across it. */
    staggered: z.strictObject({ steps: z.number().int().positive().max(40), alongIn: inches, acrossIn: inches }).optional(),
  }).optional(),
  loadSource: words,
  method: z.enum(["ASD", "LRFD"]),
});

export type CfsScrewInput = z.input<typeof cfsScrewSchema>;

/** The shear check, with every other check the joint needs beside it. */
export interface CfsScrewResult extends CfsCheck {
  readonly joint: readonly CfsCheck[];
  /** Every check the joint needs was made. Shear alone is not a joint. */
  readonly complete: boolean;
  readonly passes: boolean;
}

/** S240 B1.5.1.3.2: the part of the screws that counts where they are 2 to 3 diameters apart. */
const CLOSE_SCREWS = 0.8;

/** A screwed joint, AISI S100-16 J4: shear, tearing out at the end, tension, the two together, spacing and edge distance. What has no input is named and left open. */
export function checkCfsScrews(input: z.output<typeof cfsScrewSchema>): CfsScrewResult {
  const { head, far, screw, method } = input;
  const d = screw.diameterIn;
  const framing = input.spacingRule === "framing";
  // Close screws in light framing count for less.
  const close = framing && input.count > 1 && input.spacingIn !== undefined && input.spacingIn < 3 * d - 1e-9;
  const count = close ? CLOSE_SCREWS * input.count : input.count;
  const joint: CfsCheck[] = [];
  const add = (key: string, label: string, demand: number, s: CfsStrength): CfsCheck => {
    const base = { key, label, unit: "lbf" as const, demand, clause: s.clause };
    let c: CfsCheck;
    if (!s.ok) c = { ...base, status: "unsupported", capacity: null, ratio: null, how: s.reason };
    else {
      const capacity = availableStrength(s, method) * 1000 * count;
      c = { ...base, status: demand <= capacity ? "ok" : "over", capacity, ratio: demand / capacity, how: `${s.mode}, ${factorText(s, method)}, ${input.count} screws${close ? ", 80% of them counted" : ""}` };
    }
    joint.push(c);
    return c;
  };
  const v = screwShear(head, far, { diameterIn: screw.diameterIn, nominalShearKip: screw.nominalShearLb / 1000 });
  const shear = add("screws", "Screws in shear", input.shearLb, v);
  const end = input.endIn ?? input.edgeIn;
  if (input.shearLb > 0 && end !== undefined) {
    // Every screw is taken as the last before the end. Two shear planes from each hole, in the weaker sheet.
    const clear = Math.max(0, end - screw.diameterIn / 2);
    const nominal = 0.6 * 2 * clear * Math.min(head.thicknessIn * head.fuKsi, far.thicknessIn * far.fuKsi);
    add("tear_out", "Steel tearing out past the screws", input.shearLb, { ok: true, nominal, safety: 3, phi: 0.5, mode: `shear rupture, ${clear.toFixed(2)} in clear`, clause: "J6.1", notes: [] });
  }
  const T = input.tensionLb;
  if (T > 0) {
    const pull = screwTension(head, far, { diameterIn: screw.diameterIn, headIn: screw.headIn ?? 0, nominalTensionKip: (screw.nominalTensionLb ?? 0) / 1000 });
    add("pull_out", "Pull-out", T, pull.pullOut);
    add("pull_over", "Pull-over", T, pull.pullOver);
    add("screw_tension", "Screws in tension", T, pull.screw);
    if (input.shearLb > 0) {
      const [V1, T1] = [input.shearLb / 1000 / count, T / 1000 / count];
      const both = (key: string, label: string, clause: string, sum: number, most: number, limit: string | null) =>
        joint.push(limit
          ? { key, label, status: "unsupported", demand: null, capacity: null, unit: "1", ratio: null, clause, how: limit }
          : { key, label, status: sum <= most ? "ok" : "over", demand: sum, capacity: most, unit: "1", ratio: sum / most, clause, how: "shear and tension together" });
      const pick = (asd: number, lrfd: number, k: number) => (method === "ASD" ? k / asd : k * lrfd);
      const size = Number(/(\d+)/.exec(screw.size)?.[1] ?? 0);
      const [t1, t2] = [head.thicknessIn, far.thicknessIn];
      const wide = Math.min(screw.headIn ?? 0, 0.75);
      const over = !(t1 >= 0.0285 && t1 <= 0.0445 && [12, 14].includes(size) && head.fuKsi <= 70 && t2 / t1 >= 2.5 && (screw.headIn ?? 0) <= 0.75) ? "Outside J4.5.1's tested range: a 0.0285 to 0.0445 in sheet under a No. 12 or 14 screw head, on steel at least 2.5 times as thick." : null;
      both("shear_pull_over", "Shear with pull-over", "J4.5.1", V1 / (2.7 * t1 * screw.diameterIn * head.fuKsi) + (0.71 * T1) / (1.5 * t1 * wide * head.fuKsi), pick(2.35, 0.65, 1.1), pull.pullOver.ok ? over : pull.pullOver.reason);
      const grade = far.fyKsi === undefined ? null : far.fuKsi / far.fyKsi;
      const out = grade === null ? "State the far sheet's Fy." : !(t2 >= 0.0297 && t2 <= 0.0724 && [8, 10, 12, 14].includes(size) && far.fuKsi <= 121 && grade >= 1 && grade <= 1.62) ? "Outside J4.5.2's tested range: a 0.0297 to 0.0724 in far sheet, No. 8 to 14 screws, Fu over Fy from 1 to 1.62." : null;
      both("shear_pull_out", "Shear with pull-out", "J4.5.2", V1 / (4.2 * Math.sqrt(t2 ** 3 * screw.diameterIn) * far.fuKsi) + T1 / (0.85 * t2 * screw.diameterIn * far.fuKsi), pick(2.55, 0.6, 1.15), out);
      both("shear_tension", "Shear with tension in the screw", "J4.5.3", V1 / (screw.nominalShearLb / 1000) + T1 / ((screw.nominalTensionLb ?? 0) / 1000), pick(3, 0.5, 1.3), pull.screw.ok ? null : pull.screw.reason);
    }
  }
  const room = (key: string, label: string, have: number | undefined, times: number, clause: string) => {
    const least = times * screw.diameterIn;
    joint.push(have === undefined
      ? { key, label, status: "not_checked", demand: null, capacity: least, unit: "in", ratio: null, clause, how: `State it: at least ${least.toFixed(2)} in.` }
      : { key, label, status: have >= least - 1e-9 ? "ok" : "over", demand: have, capacity: least, unit: "in", ratio: least / have, clause, how: `at least ${times} screw diameters` });
  };
  if (input.strap && input.shearLb > 0) {
    const x = input.strap;
    const steel = x.of === "head" ? head : far;
    const P = input.shearLb;
    const push = (key: string, label: string, s: CfsStrength) => { const capacity = s.ok ? availableStrength(s, method) * 1000 : null; joint.push(s.ok && capacity !== null ? { key, label, unit: "lbf", demand: P, clause: s.clause, capacity, status: P <= capacity ? "ok" : "over", ratio: P / capacity, how: `${s.mode}, ${factorText(s, method)}` } : { key, label, unit: "lbf", demand: P, clause: s.clause, capacity: null, status: s.ok || !s.open ? "unsupported" : "not_checked", ratio: null, how: s.ok ? "" : s.reason }); };
    push("strap_yield", "Strap yielding across its width", steel.fyKsi === undefined ? { ok: false, open: true, clause: "D2", reason: "State the strap's Fy." } : { ok: true, nominal: x.widthIn * steel.thicknessIn * steel.fyKsi, safety: 1.67, phi: 0.9, mode: "yielding of the gross section", clause: "D2", notes: [] });
    const g = x.staggered;
    const net = steel.thicknessIn * (x.widthIn - x.across * d + (g ? (g.steps * g.alongIn ** 2) / (4 * g.acrossIn + 2 * d) : 0));
    const lag = g ? 1 : Math.min(1, 0.9 + (0.1 * d * x.across) / x.widthIn);
    push("strap_rupture", "Strap rupture at the screws", net > 0 ? { ok: true, nominal: lag * Math.min(net, x.widthIn * steel.thicknessIn) * steel.fuKsi, safety: 3, phi: 0.5, mode: `rupture, ${net.toFixed(4)} in2 net, shear lag ${lag.toFixed(3)}`, clause: "J6.2", notes: [] } : { ok: false, clause: "J6.2", reason: "The screws take up the whole width." });
  }
  if (input.count > 1) room("spacing", "Screw spacing", input.spacingIn, framing ? 2 : 3, framing ? "S240-15 B1.5.1.3.2" : "J4.1");
  if (framing && input.shearLb > 0) room("end", "Distance to the end the load pushes to", end, 3, "S240-15 B1.5.1.3.1");
  room("edge", "Edge distance", input.edgeIn, 1.5, framing ? "S240-15 B1.5.1.3.1" : "J4.2");
  const complete = joint.every((c) => c.status === "ok" || c.status === "over");
  return { ...shear, joint, complete, passes: complete && joint.every((c) => c.status === "ok") };
}
