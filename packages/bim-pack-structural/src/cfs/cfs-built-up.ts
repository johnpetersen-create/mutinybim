// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { availableStrength, CheckList, type CfsCheck } from "./cfs-check";
import { cfsEditionOf, underEdition } from "./cfs-edition";
import { cfsHoleSchema, cfsMemberSchema, shapeOf } from "./cfs-member";
import { cfsGross, type CfsShape } from "./cfs-section";
import { axialCompression, CFS_E, CFS_G, clearSaid, effectiveArea, effectiveBending, lateralStress, NEAR_WEBS, pressesAcross, serviceInertia, shortColumnCaution, strongAxisBending, webCrippling, webShear, type CfsMaterial, type CfsStrength, type CripplingCase } from "./cfs-strength";

/**
 * Two C-sections fastened into one member: studs back to back as a column, and
 * the two headers of AISI S240-15 B3.3, back to back or boxed in track.
 *
 * A pair acts as one section only where S100 I1.2 is met: fasteners close
 * enough, ends tied, and each fastener strong enough. Miss one and the pair is
 * worth the sum of its two studs (S240-15 B1.3.2), which is what is used.
 * Torsion is taken without counting on the fasteners to carry shear along the
 * member, so it is never overstated.
 */

const plus = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);
const member = cfsMemberSchema.shape;
const steel = { edition: member.edition, designation: member.designation, dimensions: member.dimensions, fyKsi: member.fyKsi, fuKsi: member.fuKsi, materialSource: words, method: member.method, combination: words, loadSource: words };

export const cfsBuiltUpColumnSchema = z.strictObject({
  ...steel,
  heightFt: plus.max(40),
  /** Unbraced lengths of the pair as a whole. */
  lyIn: plus, ltIn: plus, bracingSource: words,
  fasteners: z.strictObject({
    /** Along the member, between places where the webs are tied. */
    spacingIn: plus,
    /** Available shear strength of all the fasteners at one such place, from its own calculation. */
    availableLb: plus,
    source: words,
  }),
  /** How the ends are tied: fasteners within 1.5 widths of each end no more than 4 diameters apart, a weld, or both studs seated tight in track over steel or concrete that keeps them from slipping past each other. */
  ends: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("fastened"), diameterIn: plus, spacingIn: plus, lengthIn: plus }),
    z.strictObject({ kind: z.literal("welded"), lengthIn: plus }),
    z.strictObject({ kind: z.literal("seated"), gapIn: z.number().finite().nonnegative(), source: words }),
    z.strictObject({ kind: z.literal("none") }),
  ]),
  hole: cfsHoleSchema.optional(),
  kPhi: member.kPhi,
  axialLb: plus,
  uniformPlf: z.number().finite().nonnegative().default(0),
});
export type CfsBuiltUpColumnInput = z.input<typeof cfsBuiltUpColumnSchema>;

export interface CfsBuiltUpColumn {
  readonly shape: CfsShape;
  /** Whether the pair counts as one section, and why. */
  readonly acts: "together" | "apart";
  readonly why: readonly string[];
  readonly checks: readonly CfsCheck[];
  readonly passes: boolean; readonly complete: boolean; readonly worst: number | null;
  readonly slendernessTogether: number;
}

/** Whether a finished list is complete and passes, read again after an edition may have opened one of its checks. */
const judged = (checks: readonly CfsCheck[]) => {
  const complete = checks.length > 0 && checks.every((c) => c.status === "ok" || c.status === "over");
  return { checks, complete, passes: complete && checks.every((c) => c.status === "ok") };
};

/** Two C-sections back to back, each about its own web's outer face where they touch. */
export function backToBack(s: CfsShape) {
  const g = cfsGross(s);
  const toContact = g.centroidIn + s.thicknessIn / 2;
  const areaIn2 = 2 * g.areaIn2;
  const iyIn4 = 2 * (g.iyIn4 + g.areaIn2 * toContact ** 2);
  const ixIn4 = 2 * g.ixIn4;
  return {
    areaIn2, ixIn4, iyIn4, rxIn: g.rxIn, ryIn: Math.sqrt(iyIn4 / areaIn2), roIn: Math.sqrt((ixIn4 + iyIn4) / areaIn2), jIn4: 2 * g.jIn4,
    // Each stud turns about the shared line and warps by itself: its own warping, and bending of its shear center's sideways path.
    // The shear center is behind the web, on the other stud's side of the line where they touch, so half a thickness comes off.
    cwIn6: 2 * (g.cwIn6 + g.ixIn4 * (g.mIn - s.thicknessIn / 2) ** 2),
    riIn: Math.min(g.rxIn, g.ryIn),
  };
}

export function checkBuiltUpColumn(i: z.output<typeof cfsBuiltUpColumnSchema>): CfsBuiltUpColumn | { refused: string } {
  const r = pairChecks(i);
  return "refused" in r ? r : { ...r, ...judged(underEdition(r.checks, cfsEditionOf(i))) };
}

function pairChecks(i: z.output<typeof cfsBuiltUpColumnSchema>): CfsBuiltUpColumn | { refused: string } {
  const p = shapeOf(i);
  if (!p.ok) return { refused: p.reason };
  const s = p.shape;
  if (s.kind !== "stud") return { refused: `${s.designation} has no lips. This pairs lipped C-sections.` };
  if (i.fuKsi < i.fyKsi) return { refused: "Fu is less than Fy." };
  const m: CfsMaterial = { fyKsi: i.fyKsi, fuKsi: i.fuKsi };
  const L = i.heightFt * 12;
  const o = { ...(i.hole ? { hole: i.hole } : {}), ...(i.kPhi ? { kPhi: i.kPhi.value } : {}) };
  const lengths = { lxIn: L, lyIn: i.lyIn, ltIn: i.ltIn };
  const one = axialCompression(s, m, lengths, o);
  const oneBends = strongAxisBending(s, m, lengths, o);
  if (!one.ok) return { refused: one.reason };
  if (!oneBends.ok) return { refused: oneBends.reason };

  const pair = backToBack(s);
  const a = i.fasteners.spacingIn;
  const [slenderX, slenderY] = [L / pair.rxIn, Math.hypot(i.lyIn / pair.ryIn, a / pair.riIn)];
  const ex = (Math.PI ** 2 * CFS_E) / slenderX ** 2;
  const ey = (Math.PI ** 2 * CFS_E) / slenderY ** 2;
  const et = (CFS_G * pair.jIn4 + (Math.PI ** 2 * CFS_E * pair.cwIn6) / i.ltIn ** 2) / (pair.areaIn2 * pair.roIn ** 2);
  const fcre = Math.min(ex, ey, et);
  const slender = Math.sqrt(i.fyKsi / fcre);
  const fn = slender <= 1.5 ? 0.658 ** (slender ** 2) * i.fyKsi : (0.877 / slender ** 2) * i.fyKsi;
  // Local and distortional buckling are each stud's own.
  const local = 2 * effectiveArea(s, fn, i.hole) * fn;
  const short = axialCompression(s, m, { lxIn: 1, lyIn: 1, ltIn: 1 }, o);
  const cap = short.ok ? 2 * short.nominal : 0;
  const together: CfsStrength = { ok: true, nominal: Math.min(local, cap), safety: 1.8, phi: 0.85, mode: cap < local ? "distortional or local buckling of each stud" : fcre === et ? "torsional buckling with local buckling" : fcre === ey ? "weak-axis buckling of the pair with local buckling" : "strong-axis buckling with local buckling", clause: "I1.2, E2, E3.1", notes: [`modified KL/r ${slenderY.toFixed(1)}, Fcre ${fcre.toFixed(2)} ksi`] };

  const governing = Math.max(slenderX, slenderY);
  const width = Math.max(s.depthIn, 2 * s.flangeIn);
  const need = 0.025 * availableStrength(together, i.method) * 1000;
  const missed: string[] = [];
  if (a / pair.riIn > governing / 2 + 1e-9) missed.push(`the fasteners are ${a} in apart, over half the pair's slenderness (${((governing / 2) * pair.riIn).toFixed(1)} in at most, I1.2(a))`);
  const e = i.ends;
  if (e.kind === "none") missed.push("the ends are not tied (I1.2(b))");
  else if (e.kind === "fastened" && (e.spacingIn > 4 * e.diameterIn + 1e-9 || e.lengthIn < 1.5 * width - 1e-9)) missed.push(`the end fasteners need to be within ${(4 * e.diameterIn).toFixed(2)} in of each other for ${(1.5 * width).toFixed(1)} in (I1.2(b))`);
  else if (e.kind === "welded" && e.lengthIn < width - 1e-9) missed.push(`the end welds are shorter than ${width.toFixed(2)} in (I1.2(b))`);
  else if (e.kind === "seated" && e.gapIn > 0.125 + 1e-9) missed.push(`the studs aren't seated within 1/8 in (S240-${cfsEditionOf(i).slice(2)} B1.3.1, C3.4.3)`);
  if (i.fasteners.availableLb < need) missed.push(`a fastener place carries ${Math.round(i.fasteners.availableLb)} lb and ${Math.round(need)} lb is needed (I1.2(c))`);

  const list = new CheckList(i.method);
  const apart = missed.length > 0;
  const axial = i.axialLb / 1000;
  const twice = (x: Extract<CfsStrength, { ok: true }>, clause: string): CfsStrength => ({ ...x, nominal: 2 * x.nominal, clause: `${clause}, ${x.clause}`, notes: ["the sum of the two studs", ...x.notes] });
  const pa = list.strength("compression", "Axial compression of the pair", "lbf", axial, apart ? twice(one, "S240-15 B1.3.2") : together);
  // Counted as two studs, each is one of the single sections that were compared. Counted as a pair, it is not.
  const caution = apart ? shortColumnCaution(s, lengths) : null;
  const last = list.checks.at(-1);
  if (caution && last) last.caution = caution;
  const w = i.uniformPlf / 12000;
  const M = (w * L * L) / 8;
  if (M > 0) {
    let bends: CfsStrength = twice(oneBends, "S240-15 B1.3.2");
    if (!apart) {
      const fb = lateralStress(i.fyKsi, (pair.roIn * pair.areaIn2 * Math.sqrt(ey * et)) / (pair.ixIn4 / (s.depthIn / 2)));
      const own = effectiveBending(s, fb, i.hole);
      const f4 = strongAxisBending(s, m, { lyIn: 1, ltIn: 1 }, { ...o, braced: true });
      const n = Math.min(2 * Math.min(own.sCompressionIn3 * fb, own.sTensionIn3 * i.fyKsi), f4.ok ? 2 * f4.nominal : 0);
      bends = { ok: true, nominal: n, safety: 1.67, phi: 0.9, mode: "lateral-torsional, local or distortional buckling of the pair", clause: "F2.1.1, F3.1, F4", notes: [`Fn ${fb.toFixed(2)} ksi`] };
    }
    const ma = list.strength("bending", "Strong-axis bending of the pair", "lbf.ft", M, bends);
    const V = (w * L) / 2;
    list.strength("shear", "Shear", "lbf", V / 2, webShear(s, m, i.hole), 2);
    if (pa !== null && ma !== null) {
      const pe = (Math.PI ** 2 * CFS_E * pair.ixIn4) / L ** 2;
      const left = 1 - ((i.method === "ASD" ? 1.6 : 1) * axial) / pe;
      list.sum("axial_bending", "Compression with bending", left > 0 ? axial / pa + M / left / ma : Infinity, 1, "H1.2, C1.2.1.1", "moment grown for the axial load on the bowed pair");
    }
  }
  return { shape: s, acts: apart ? "apart" : "together", why: apart ? missed : [`fasteners at ${a} in, ends ${e.kind}, each place carrying ${Math.round(i.fasteners.availableLb)} lb against ${Math.round(need)} lb`], checks: list.checks, passes: list.passes, complete: list.complete, worst: list.worst, slendernessTogether: governing };
}

export const cfsHeaderSchema = z.strictObject({
  ...steel,
  /** Webs touching, or webs at the wall's faces with a track on the top and bottom of both. */
  assembly: z.enum(["back_to_back", "box"]),
  /** Where the assembly is detailed as S240-15 Figure C3.4.4-1 or -2 shows it. */
  detail: words,
  spanFt: plus.max(40),
  uniformPlf: plus,
  /** Length of bearing on the jacks at each end. */
  bearingIn: plus,
  /** The largest load arriving at one place, such as a cripple's, and its length along the header. */
  concentrated: z.strictObject({
    loadLb: plus, lengthIn: plus,
    /** Clear along the header from the nearest such load to the edge of a jack. Under 1.5 webs the two press on one piece of web. Left out, it is taken as farther. */
    clearIn: z.number().finite().min(-60).optional(),
  }).optional(),
  /** Box: the track that load comes through, and which way its flanges point. Only flanges lapping the header's own webs help it. */
  topTrack: z.strictObject({ thicknessIn: plus, flangeIn: plus, flanges: z.enum(["down_over_header", "up"]) }).optional(),
  /**
   * Back to back, with a load across from a jack: what shows that each web takes half of the load and of the reaction, and that both
   * flanges of both sections are fastened to the track above and below. Each is then checked as a web by itself. Left out, that check stays open.
   */
  webShare: z.strictObject({ each: z.literal("half"), flanges: z.literal("fastened"), source: words }).optional(),
  /** Back to back: rows of fasteners through both webs. */
  fasteners: z.strictObject({ spacingIn: plus, /** Between the row nearest the top flange and the one nearest the bottom. */ gaugeIn: plus, /** Available tension strength of one fastener. */ tensionLb: plus, source: words }).optional(),
  service: z.strictObject({ uniformPlf: plus, spanOver: z.number().finite().min(60).max(1200), source: words }).optional(),
});
export type CfsHeaderInput = z.input<typeof cfsHeaderSchema>;
export interface CfsHeader { readonly shape: CfsShape; readonly checks: readonly CfsCheck[]; readonly passes: boolean; readonly complete: boolean; readonly worst: number | null; readonly endReactionLb: number }

/** A back-to-back or box header to S240-15 B3.3.1 and B3.3.2: no lateral buckling once it is assembled as the standard's figures show. */
export function checkCfsHeader(i: z.output<typeof cfsHeaderSchema>): CfsHeader | { refused: string } {
  const r = headerChecks(i);
  return "refused" in r ? r : { ...r, ...judged(underEdition(r.checks, cfsEditionOf(i))) };
}

function headerChecks(i: z.output<typeof cfsHeaderSchema>): CfsHeader | { refused: string } {
  const p = shapeOf(i);
  if (!p.ok) return { refused: p.reason };
  const s = p.shape;
  if (s.kind !== "stud") return { refused: `${s.designation} has no lips. A header is two lipped C-sections here.` };
  if (i.fuKsi < i.fyKsi) return { refused: "Fu is less than Fy." };
  const m: CfsMaterial = { fyKsi: i.fyKsi, fuKsi: i.fuKsi };
  const L = i.spanFt * 12;
  const box = i.assembly === "box";
  const figure = box ? "C3.4.4-2" : "C3.4.4-1";
  const w = i.uniformPlf / 12000 / 2;
  const list = new CheckList(i.method);
  const e = effectiveBending(s, i.fyKsi);
  const limit = strongAxisBending(s, m, { lyIn: 1, ltIn: 1 }, { braced: true });
  if (!limit.ok) return { refused: limit.reason };
  const bends: CfsStrength = { ok: true, nominal: Math.min(e.sCompressionIn3, e.sTensionIn3) * i.fyKsi, safety: 1.67, phi: 0.9, mode: "local buckling and yielding", clause: `S240-15 B3.3.${box ? 2 : 1}.1, S100 F3.1`, notes: [`assembled as Figure ${figure} (${i.detail}), so it does not buckle sideways`] };
  const M = (w * L * L) / 8;
  const V = (w * L) / 2;
  const ma = list.strength("bending", "Bending", "lbf.ft", M, bends, 2);
  const va = list.strength("shear", "Shear", "lbf", V, webShear(s, m), 2);
  if (ma !== null && va !== null) list.sum("bending_shear", "Bending with shear", Array.from({ length: 51 }, (_, n) => (n / 100) * L).reduce((big, x) => Math.max(big, Math.hypot((w * x * (L - x)) / 2 / ma, (w * (L / 2 - x)) / va)), 0), 1, "H2", "the worst place along the header");
  const share = i.webShare;
  // Table G5-1 has no row for a pair with fastened flanges pressed from both sides, so it is two single webs, or nothing (CFS-P4-03).
  const web = (at: CripplingCase, N: number): CfsStrength => {
    if (box || !at.endsWith("two-flange")) return webCrippling(s, m, N, at, { builtUp: !box });
    if (!share) return { ok: false, open: true, clause: "G5", reason: `A load across is under ${NEAR_WEBS} webs from the jack, and S100 gives no strength for two webs back to back with fastened flanges there. State what shows each web takes half, with both flanges fastened (webShare), to check them as two single webs.` };
    const one = webCrippling(s, m, N, at);
    return one.ok ? { ...one, notes: [...one.notes, `two single webs by Table G5-2, each taking half as stated by ${share.source}. No test of the pair is behind it`] } : one;
  };
  const clear = i.concentrated?.clearIn;
  const crossed = pressesAcross(s, clear);
  list.strength("end", "Reaction on the webs at each jack", "lbf", V, clearSaid(web(crossed ? "end-two-flange" : "end-one-flange", i.bearingIn), clear, crossed), 2);
  if (i.concentrated) {
    const P = i.concentrated.loadLb / 1000 / 2;
    let crip = web("interior-one-flange", i.concentrated.lengthIn);
    const t = i.topTrack;
    // S240-15 B3.3.2.3, with the 0.0346 in it prints for the track whatever the track is.
    const laps = box && t?.flanges === "down_over_header" && t.thicknessIn >= 0.0346 - 1e-9 && t.flangeIn >= 1 && s.depthIn <= 12 && s.thicknessIn >= 0.0346 - 1e-9;
    if (crip.ok && laps) { const alpha = Math.max(1, (2.3 * 0.0346) / s.thicknessIn); crip = { ...crip, nominal: crip.nominal * alpha, safety: 1.8, phi: 0.85, clause: `S240-15 B3.3.2.3, S100 ${crip.clause}`, notes: [`alpha ${alpha.toFixed(3)} for the track over it`] }; }
    const near = crossed ? web("end-two-flange", i.concentrated.lengthIn) : null;
    list.strength("concentrated", "Load at one place on the webs", "lbf", P, clearSaid(near ?? crip, clear, crossed), 2);
    if (crip.ok) {
      const asd = i.method === "ASD";
      const [k, most, clause] = laps ? [1, asd ? 1.5 / 1.85 : 1.5 * 0.85, "S240-15 B3.3.2.5"] : box ? [0.91, asd ? 1.33 / 1.7 : 1.33 * 0.9, "H3(a)"] : [0.88, asd ? 1.46 / 1.7 : 1.46 * 0.9, "S240-15 B3.3.1.5, S100 H3(b)"];
      const mid = (k * P) / crip.nominal + M / bends.nominal;
      // The box header's own sum, and the pair's, are for a load away from the jacks. Beside one, a single web's stands.
      const [kn, mostNear] = [0.91, asd ? 1.33 / 1.7 : 1.33 * 0.9];
      const x = Math.min(L / 2, i.bearingIn + Math.max(0, clear ?? 0) + i.concentrated.lengthIn / 2);
      const beside = near?.ok ? (kn * P) / near.nominal + (w * x * (L - x)) / 2 / bends.nominal : 0;
      // Where the one beside a jack can't be worked out, only a failure elsewhere can be reported.
      if (near && !near.ok && mid <= most) list.open("bending_crippling", "Bending with web crippling", near.reason, near.clause, null, "1");
      else if (beside / mostNear > mid / most) list.sum("bending_crippling", "Bending with web crippling", beside, mostNear, "H3(a)", "the load nearest a jack, with the moment there");
      else list.sum("bending_crippling", "Bending with web crippling", mid, most, clause, "the load taken at the place of largest moment");
    }
  }
  if (!box) {
    const f = i.fasteners;
    if (!f) list.open("fasteners", "Fasteners between the webs", "State their spacing, gauge and tension strength.", "I1.1", null, "in");
    else {
      const q = Math.max((3 * i.uniformPlf) / 12, i.concentrated ? i.concentrated.loadLb / i.concentrated.lengthIn : 0, (V * 2000) / i.bearingIn) / 1000;
      const mm = cfsGross(s).mIn;
      list.sum("fasteners", "Fastener spacing between the webs", f.spacingIn, Math.min(L / 6, (2 * f.gaugeIn * f.tensionLb) / 1000 / (mm * q)), "I1.1", `the lesser of a sixth of the span and what the largest load along it allows, with strength from ${f.source}`, "in");
    }
  }
  if (i.service) {
    const ws = i.service.uniformPlf / 12000 / 2;
    list.sum("deflection", "Deflection", (5 * ws * L ** 4) / (384 * CFS_E * serviceInertia(s, (ws * L * L) / 8)), L / i.service.spanOver, "S240-15 B3.5", `span over ${i.service.spanOver}, the two C-sections alone`, "in");
  } else list.open("deflection", "Deflection", "State the service load and the limit.", "S240-15 B3.5", null, "in");
  return { shape: s, checks: list.checks, passes: list.passes, complete: list.complete, worst: list.worst, endReactionLb: (i.uniformPlf * i.spanFt) / 2 };
}
