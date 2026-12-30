// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CFS_BUCKLING, CFS_BUCKLING_SOURCE } from "./cfs-buckling-catalog.generated";
import { cfsFlats, cfsGross, type CfsGross, type CfsShape } from "./cfs-section";
import {
  beamDistortional, columnDistortional, columnStress, distortionalStress, globalBeamStress, globalColumnStress, holeLimit, lateralStress, netModulus, PLATE,
  type CfsHole, type CfsLengths, type CfsMaterial, type CfsStrength,
} from "./cfs-strength";

/**
 * The Direct Strength Method of AISI S100-16 (reaffirmed 2020) with Supplement
 * 2: Sections E2, E3.2 and E4 in compression, F2, F3.2 and F4 in strong-axis
 * bending, and L2 for deflection. S100 B4 lets either this or the Effective
 * Width Method stand for local buckling. The two share E2, E4, F2 and F4.
 *
 * It needs the stress at which the section buckles locally, on its own. That is
 * read from a catalog worked out beforehand (cfs-buckling-catalog.generated.ts)
 * or stated with its source. No solver runs here. A value is used for the
 * section and the hole it was worked out for and for nothing else: without one
 * the check stays open. Inelastic reserve (F2.4.2, F3.2.3) is not counted.
 */

const inches = z.number().finite().positive();
const words = z.string().trim().min(3).max(300);

/** One elastic buckling analysis someone ran, with the section it is for. Stress is the buckling load over the gross area, or the moment over the gross modulus. */
export const cfsBucklingSchema = z.strictObject({
  action: z.enum(["compression", "bending"]),
  section: z.strictObject({ webIn: inches, flangeIn: inches, lipIn: inches, thicknessIn: inches, radiusIn: inches }),
  /** The web hole the stresses allow for. Left out, they are for a plain web. */
  hole: z.strictObject({ depthIn: inches, lengthIn: inches }).optional(),
  localKsi: inches,
  localHalfWaveIn: inches,
  /** Left out, S100 Appendix 2 works it out. */
  distortionalKsi: inches.optional(),
  distortionalHalfWaveIn: inches.optional(),
  /** The program and its version, and the day it was run. */
  program: words,
  date: z.iso.date(),
  source: words,
});
export type CfsBucklingValue = z.output<typeof cfsBucklingSchema>;

/** Asks for the Direct Strength Method. Left out of an input, the Effective Width Method is used. */
export const cfsDirectStrengthSchema = z.strictObject({
  /** Buckling stresses for sections the catalog doesn't have, or to use in place of its own. */
  stated: z.array(cfsBucklingSchema).max(12).optional(),
});
export type CfsDirectStrength = z.output<typeof cfsDirectStrengthSchema>;

export interface CfsElasticBuckling { readonly localKsi: number; readonly halfWaveIn: number; readonly distortionalKsi?: number; readonly source: string }

/** Two dimensions are the same within what a drawing rounds off. */
const SAME = { thicknessIn: 0.00011, other: 0.0006 } as const;
const near = (a: number, b: number, within: number = SAME.other) => Math.abs(a - b) <= within;
const sameSection = (s: CfsShape, d: CfsBucklingValue["section"]) =>
  near(s.depthIn, d.webIn) && near(s.flangeIn, d.flangeIn) && near(s.lipIn, d.lipIn) && near(s.radiusIn, d.radiusIn) && near(s.thicknessIn, d.thicknessIn, SAME.thicknessIn);
const sameHole = (a: { depthIn: number; lengthIn: number } | undefined, b: { depthIn: number; lengthIn: number } | undefined) =>
  a === b || (!!a && !!b && near(a.depthIn, b.depthIn) && near(a.lengthIn, b.lengthIn));

type Action = CfsBucklingValue["action"];

/** Local buckling can't take more than its flattest plate would with both edges clamped. More than that is another unit or another section. */
function mostLocal(s: CfsShape, action: Action): number {
  const f = cfsFlats(s);
  const web = (action === "compression" ? 6.97 : 39.6) * PLATE * (s.thicknessIn / f.web) ** 2;
  return Math.min(web, 6.97 * PLATE * (s.thicknessIn / f.flange) ** 2);
}

/** The elastic buckling stresses for exactly this section and hole: stated ones first, then the catalog. */
export function elasticBuckling(s: CfsShape, action: Action, hole: CfsHole | undefined, direct: CfsDirectStrength): CfsElasticBuckling | { readonly missing: string } {
  const matches = direct.stated?.filter((v) => v.action === action && sameSection(s, v.section) && sameHole(hole, v.hole));
  const given = matches?.[0];
  if (given) {
    if (matches?.some(v => v.localKsi !== given.localKsi || v.distortionalKsi !== given.distortionalKsi || v.localHalfWaveIn !== given.localHalfWaveIn || v.distortionalHalfWaveIn !== given.distortionalHalfWaveIn)) {
      return { missing: `More than one buckling result is stated for ${s.designation} in ${action} with this web. Choose the analysis to use in directStrength.stated.` };
    }
    const most = mostLocal(s, action);
    if (given.localKsi > most) return { missing: `The stated local buckling stress of ${given.localKsi} ksi is more than this section's plates could have with their edges clamped, ${most.toFixed(1)} ksi. Check its units and its section.` };
    return { localKsi: given.localKsi, halfWaveIn: given.localHalfWaveIn, ...(given.distortionalKsi ? { distortionalKsi: given.distortionalKsi } : {}), source: `stated: ${given.program}, ${given.date}, ${given.source}` };
  }
  const row = CFS_BUCKLING[s.designation];
  const [webIn = 0, flangeIn = 0, lipIn = 0, thicknessIn = 0, radiusIn = 0, ...v] = row ?? [];
  if (row && sameSection(s, { webIn, flangeIn, lipIn, thicknessIn, radiusIn })) {
    const from = action === "compression" ? 0 : 2;
    if (!hole || sameHole(hole, { depthIn: v[4] ?? 0, lengthIn: v[5] ?? 0 })) {
      const at = from + (hole ? 6 : 0);
      return { localKsi: v[at] ?? 0, halfWaveIn: v[at + 1] ?? 0, source: `catalog, ${CFS_BUCKLING_SOURCE.made}` };
    }
    return { missing: `The buckling catalog has ${s.designation} plain or with a ${v[4]} by ${v[5]} in web hole, not ${hole.depthIn} by ${hole.lengthIn} in. State its elastic buckling stress in ${action} (directStrength.stated), or leave directStrength out.` };
  }
  return { missing: `The buckling catalog has no ${s.designation} ${row ? "with these dimensions" : "at all"}. State its elastic buckling stress in ${action} (directStrength.stated), or leave directStrength out.` };
}

/** Table B4.1-1, the Direct Strength Method's column. */
export function directLimit(s: CfsShape, m: CfsMaterial | undefined, action: Action, hole?: CfsHole): string | null {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  if (s.kind !== "stud") return `${s.designation} has no lips. Strength here covers lipped C-sections only.`;
  if (m && (m.fyKsi < 25 || m.fyKsi > 80)) return `Fy of ${m.fyKsi} ksi is outside 25 to 80 ksi.`;
  const web = action === "compression" ? 500 : 300;
  if (f.web / t > web) return `The web's h/t of ${(f.web / t).toFixed(0)} is over ${web}, the most Table B4.1-1 covers in ${action}.`;
  if (f.flange / t > 160) return `The flange's b/t of ${(f.flange / t).toFixed(0)} is over 160.`;
  if (f.lip / t > 60) return `The lip's d/t of ${(f.lip / t).toFixed(0)} is over 60.`;
  if (s.radiusIn / t > 20) return `The bend's R/t of ${(s.radiusIn / t).toFixed(1)} is over 20.`;
  if (s.lipIn / s.flangeIn > 0.7) return "The lip is over 0.7 of its flange.";
  return hole ? holeLimit(s, hole) : null;
}

/**
 * The gross section with the stiffness its web holes take from it, for buckling of the whole member: Appendix 2 Table
 * 2.3.2-1, and warping with no steel in the hole. S100 E2.5 excuses only the Effective Width Method from this. The holes
 * are taken at least as closely spaced as they are along any length between braces.
 */
export function averagedForHoles(s: CfsShape, hole: CfsHole): CfsGross {
  const g = cfsGross(s);
  const t = s.thicknessIn;
  const share = Math.min(1, hole.lengthIn / Math.min(hole.spacingIn, 2 * hole.endClearIn + hole.lengthIn));
  const mean = (whole: number, cut: number) => whole + share * (cut - whole);
  const gone = hole.depthIn * t;
  const area = g.areaIn2 - gone;
  const centroid = (g.centroidIn * g.areaIn2) / area;
  const ix = g.ixIn4 - (t * hole.depthIn ** 3) / 12;
  const iy = g.iyIn4 + g.areaIn2 * g.centroidIn ** 2 - area * centroid ** 2 - (hole.depthIn * t ** 3) / 12;
  // Square corners, as the gross section's own shear center and warping constant. The web has no warping about its own line, so a hole there changes only Ix.
  const [a, b, c] = [s.depthIn - t, s.flangeIn - t, s.lipIn - t / 2];
  const line = t * ((a ** 3 - hole.depthIn ** 3) / 12 + (a * a * b) / 2 + c ** 3 / 6 + 2 * c * ((a - c) / 2) ** 2);
  const mixed = 2 * t * ((a * a * b * b) / 8 + (a * a * b * c) / 4 - (b * c ** 3) / 3);
  const swept = 2 * t * ((a * a * b ** 3) / 12 + (b * b * ((a / 2 + c) ** 3 - (a / 2) ** 3)) / 3);
  const m = mixed / line;
  const xo = mean(g.xoIn, -(centroid + m));
  const [ixAll, iyAll] = [mean(g.ixIn4, ix), mean(g.iyIn4, iy)];
  const ro = Math.sqrt(xo ** 2 + (ixAll + iyAll) / mean(g.areaIn2, area));
  return {
    ...g, ixIn4: ixAll, iyIn4: iyAll, rxIn: Math.sqrt(ixAll / g.areaIn2), ryIn: Math.sqrt(iyAll / g.areaIn2), xoIn: xo, roIn: ro, beta: 1 - (xo / ro) ** 2,
    jIn4: mean(g.jIn4, g.jIn4 - (hole.depthIn * t ** 3) / 3), cwIn6: swept - mixed ** 2 / line,
  };
}

/** Local buckling with the whole member's, Eq. E3.2.1-1 to -3 and F3.2.1-1 to -3. Any unit, the same for both. */
export function directLocal(global: number, critical: number): number {
  if (Math.sqrt(global / critical) <= 0.776) return global;
  const x = (critical / global) ** 0.4;
  return (1 - 0.15 * x) * x * global;
}

export interface DirectOptions { readonly hole?: CfsHole | undefined; readonly kPhi?: number | undefined; readonly direct: CfsDirectStrength }

const describe = (b: CfsElasticBuckling) => `${b.localKsi} ksi, ${b.halfWaveIn} in half wave (${b.source})`;

/** Compression: the least of E2 with E3.2, and E4. */
export function directCompression(s: CfsShape, m: CfsMaterial, l: CfsLengths, { hole, kPhi, direct }: DirectOptions): CfsStrength {
  const limit = directLimit(s, m, "compression", hole);
  if (limit) return { ok: false, reason: limit, clause: "B4.1" };
  const b = elasticBuckling(s, "compression", hole, direct);
  if ("missing" in b) return { ok: false, open: true, reason: b.missing, clause: "E3.2" };
  const g = cfsGross(s);
  const { fcreKsi, mode } = globalColumnStress(hole ? averagedForHoles(s, hole) : g, l);
  const pne = g.areaIn2 * columnStress(m.fyKsi, fcreKsi);
  const net = hole ? (g.areaIn2 - hole.depthIn * s.thicknessIn) * m.fyKsi : Infinity;
  const curve = directLocal(pne, g.areaIn2 * b.localKsi);
  const local = Math.min(curve, net);
  const fcrd = b.distortionalKsi ?? distortionalStress(s, "compression", { kPhi, hole }).fcrdKsi;
  const distortional = columnDistortional(s, m.fyKsi, fcrd, hole);
  const governs = distortional < local;
  return {
    ok: true, nominal: Math.min(local, distortional), safety: 1.8, phi: 0.85,
    mode: governs ? "distortional buckling" : net < curve ? "yielding of the net section" : curve < pne ? `${mode} with local buckling` : mode,
    clause: governs ? "E4" : "E2, E3.2",
    notes: [`Direct Strength Method, Fcre ${fcreKsi.toFixed(2)} ksi, Pne ${pne.toFixed(3)} kip, Pnl ${local.toFixed(3)} kip, Pnd ${distortional.toFixed(3)} kip`, `Local buckling at ${describe(b)}`],
  };
}

/** Strong-axis bending: the least of F2 with F3.2, and F4. `localOnly` leaves F4 out and takes Fn as Fy, as Sections H2 to H4 ask. */
export function directBending(
  s: CfsShape, m: CfsMaterial, l: Pick<CfsLengths, "lyIn" | "ltIn">, { hole, kPhi, direct, braced, localOnly }: DirectOptions & { readonly braced?: boolean; readonly localOnly?: boolean },
): CfsStrength {
  const limit = directLimit(s, m, "bending", hole);
  if (limit) return { ok: false, reason: limit, clause: "B4.1" };
  const b = elasticBuckling(s, "bending", hole, direct);
  if ("missing" in b) return { ok: false, open: true, reason: b.missing, clause: "F3.2" };
  const g = cfsGross(s);
  const fn = braced || localOnly ? m.fyKsi : lateralStress(m.fyKsi, globalBeamStress(hole ? averagedForHoles(s, hole) : g, l));
  const mne = g.sxIn3 * fn;
  const net = hole ? netModulus(s, hole) * m.fyKsi : Infinity;
  const curve = directLocal(mne, g.sxIn3 * b.localKsi);
  const local = Math.min(curve, net);
  const fcrd = b.distortionalKsi ?? distortionalStress(s, "bending", { kPhi, hole }).fcrdKsi;
  const distortional = localOnly ? Infinity : beamDistortional(s, m.fyKsi, fcrd, hole);
  const governs = distortional < local;
  const whole = fn < m.fyKsi ? "lateral-torsional buckling" : "yielding";
  return {
    ok: true, nominal: Math.min(local, distortional), safety: 1.67, phi: 0.9,
    mode: governs ? "distortional buckling" : net < curve ? "yielding of the net section" : curve < mne ? `${whole} with local buckling` : whole,
    clause: governs ? "F4" : "F2, F3.2",
    notes: [`Direct Strength Method, Fn ${fn.toFixed(2)} ksi, Mne ${mne.toFixed(3)} kip-in, Mnl ${local.toFixed(3)} kip-in${localOnly ? "" : `, Mnd ${distortional.toFixed(3)} kip-in`}`, `Local buckling at ${describe(b)}`],
  };
}

/** Deflection stiffness at a service moment, Section L2: Chapter F's strength with the moment itself in place of the yield moment. */
export function directInertia(s: CfsShape, momentKipIn: number, l: Pick<CfsLengths, "lyIn" | "ltIn">, o: DirectOptions & { readonly braced?: boolean; readonly material?: CfsMaterial }): { readonly ixIn4: number } | { readonly missing: string } {
  const limit = directLimit(s, o.material, "bending", o.hole);
  if (limit) return { missing: limit };
  const g = cfsGross(s);
  if (momentKipIn <= 0) return { ixIn4: g.ixIn4 };
  const b = elasticBuckling(s, "bending", o.hole, o.direct);
  if ("missing" in b) return b;
  const stress = momentKipIn / g.sxIn3;
  const fn = o.braced ? stress : lateralStress(stress, globalBeamStress(o.hole ? averagedForHoles(s, o.hole) : g, l));
  const local = Math.min(directLocal(g.sxIn3 * fn, g.sxIn3 * b.localKsi), o.hole ? netModulus(s, o.hole) * stress : Infinity);
  const distortional = beamDistortional(s, stress, b.distortionalKsi ?? distortionalStress(s, "bending", { kPhi: o.kPhi, hole: o.hole }).fcrdKsi, o.hole);
  return { ixIn4: g.ixIn4 * Math.min(1, Math.min(local, distortional) / momentKipIn) };
}
