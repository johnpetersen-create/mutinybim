// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { EDITION_RULES, editionOf, inEdition, masonryEditionSchema } from "./masonry-edition";
import { done, f2, f0, non, open, pos, upTo, words, type MasonryCheck, type MasonryResult } from "./masonry-strength";

/**
 * One headed or bent-bar anchor bolt standing in the grouted top of a wall, to
 * TMS 402 9.1.6.3 (strength) or 8.1.3.3 (allowable stress), with the projected
 * areas of 6.3. A bolt whose cone the method can't measure is refused: one that
 * isn't in grout, or whose end hangs under it.
 *
 * Projected areas. The bolt is on the wall's centre line, so its tension cone
 * is a circle cut by both faces and the ends of the masonry. Where two cones
 * overlap each bolt keeps the half nearer to it, so no masonry counts twice.
 * Across the wall the shear cone is a half circle on the face, cut by the
 * grout's depth. Along it, a bolt with another ahead keeps the masonry up to
 * that bolt and the last one keeps it to the end of the wall.
 */

/** Threads per inch of the coarse series, for the sizes the 2022 edition's Section 6.3.8 areas were compared at. */
const THREADS: Readonly<Record<string, number>> = { "0.5": 13, "0.625": 11, "0.75": 10, "0.875": 9, "1": 8 };
/** Effective tensile stress area, 6.3.8 of the 2022 edition; the 2016 commentary asks for the same area. */
export function boltAreaIn2(diameterIn: number, threadsPerIn = THREADS[String(diameterIn)]): number | null {
  return threadsPerIn === undefined ? null : (Math.PI / 4) * (diameterIn - 0.9743 / threadsPerIn) ** 2;
}

/** Area of a circle of radius r about the origin, between x of -left and right and within `half` of the axis. */
export function cutCircle(r: number, left: number, right: number, half: number): number {
  const F = (x: number) => { const c = Math.min(r, Math.max(0, x)); return c * Math.sqrt(Math.max(0, r * r - c * c)) + r * r * Math.asin(Math.min(1, c / r)); };
  /** Twice the lesser of the chord's half and `half`, from 0 to x. */
  const side = (x: number) => { const end = Math.min(r, Math.max(0, x)); if (half >= r) return F(end); const flat = Math.min(end, Math.sqrt(r * r - half * half)); return 2 * half * flat + F(end) - F(flat); };
  return side(left) + side(right);
}

export const masonryAnchorSchema = z.strictObject({
  edition: masonryEditionSchema.optional(),
  /** Factored loads against design strengths, or service loads against allowable ones. */
  method: z.enum(["strength", "allowable"]),
  loads: z.enum(["factored", "service"]),
  fmPsi: pos.min(1500).max(4000),
  type: z.enum(["headed", "bent"]),
  diameterIn: pos.max(1.5),
  threadsPerIn: pos.max(40).optional(),
  fyPsi: pos.max(150_000),
  /** Specified tensile strength: the 2022 edition works from it. */
  fuPsi: pos.max(200_000).optional(),
  /** From the top of the masonry to the bearing face of the head or of the bent leg. */
  embedIn: pos.max(36),
  /** Bent bolts: the leg past the inside of the bend. */
  legIn: pos.max(12).optional(),
  thicknessIn: pos.max(24),
  /** Clear between the shells where the bolt stands. */
  groutWidthIn: pos.max(24).optional(),
  /** Unbroken grout down from the top. */
  groutedDepthIn: non,
  groutKind: z.enum(["fine", "coarse"]).default("coarse"),
  /** To the next bolt each way, and to the end of the masonry each way. Left out: none on that side. */
  spacingLeftIn: pos.optional(), spacingRightIn: pos.optional(), endLeftIn: pos, endRightIn: pos,
  /** On this bolt. */
  tensionLb: non, alongLb: non, acrossLb: non,
  combination: words, loadSource: words,
});
export type MasonryAnchorInput = z.input<typeof masonryAnchorSchema>;
export type MasonryAnchorParsed = z.output<typeof masonryAnchorSchema>;

export function checkMasonryAnchor(i: MasonryAnchorParsed): MasonryResult | { readonly refused: string } {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition].anchor, sd = i.method === "strength";
  if (i.loads !== (sd ? "factored" : "service")) return { refused: `The ${sd ? "strength" : "allowable stress"} method takes ${sd ? "factored" : "service"} loads, and these are stated as ${i.loads}.` };
  if (i.groutedDepthIn <= 0) return { refused: "The bolt is not in grout. The method covers bolts in grout only." };
  if (i.embedIn > i.groutedDepthIn + 1e-6) return { refused: `The bolt goes ${f2(i.embedIn)} in down and the grout is ${f2(i.groutedDepthIn)} in deep, so its cone starts in an open cell. That is not covered.` };
  const db = i.diameterIn;
  if (i.type === "bent" && i.legIn === undefined) return { refused: "State the bent bolt's leg past the inside of its bend, in legIn." };
  const lb = i.type === "bent" ? i.embedIn - db : i.embedIn;
  if (lb <= 0) return { refused: "The bolt has no effective embedment." };
  const ab = boltAreaIn2(db, i.threadsPerIn);
  const root = Math.sqrt(i.fmPsi), t = i.thicknessIn;
  const ahead = (s: number | undefined, end: number) => Math.min(s ?? Infinity, end);
  const shared = (s: number | undefined, end: number) => Math.min(s === undefined ? Infinity : s / 2, end);
  const apt = cutCircle(lb, shared(i.spacingLeftIn, i.endLeftIn), shared(i.spacingRightIn, i.endRightIn), t / 2);
  // Across: half a circle on the wall's face, down to the grout's depth, sharing with the bolts beside it.
  const face = t / 2;
  const apvAcross = cutCircle(face, shared(i.spacingLeftIn, i.endLeftIn), shared(i.spacingRightIn, i.endRightIn), i.groutedDepthIn) / 2;
  // Along: half a circle on a plane across the wall, as wide as the wall and as deep as the grout.
  const lbe = Math.min(ahead(i.spacingLeftIn, i.endLeftIn), ahead(i.spacingRightIn, i.endRightIn));
  const apvAlong = cutCircle(lbe, t / 2, t / 2, i.groutedDepthIn) / 2;

  const checks: MasonryCheck[] = [];
  const A = sd ? "9.1.6.3.1" : "8.1.3.3.1", V = sd ? "9.1.6.3.2" : "8.1.3.3.2";
  const say = sd ? "Design strength" : "Allowable load";
  let bt = Infinity, bv = Infinity;
  const tension = (key: string, label: string, cap: number, how: string) => { bt = Math.min(bt, cap); checks.push(upTo(key, label, "strength", i.tensionLb, cap, "lbf", A, `${say} of one bolt. ${how}`)); };
  const v = Math.hypot(i.alongLb, i.acrossLb);
  const shear = (key: string, label: string, demand: number, cap: number, how: string) => { bv = Math.min(bv, demand > 0 ? (v * cap) / demand : cap); checks.push(upTo(key, label, "strength", demand, cap, "lbf", V, `${say} of one bolt. ${how}`)); };
  const breakout = (area: number) => (sd ? 0.5 * 4 : 1.25) * area * root;
  tension("tension_breakout", "Bolt in tension: masonry breakout", breakout(apt), `Projected area ${f2(apt)} in2 of the ${f2(Math.PI * lb * lb)} in2 a cone ${f2(lb)} in deep has, cut by the wall's faces, its ends and the cones beside it.`);
  if (i.type === "bent") {
    const e = i.legIn ?? 0;
    tension("tension_pullout", "Bent bolt in tension: pullout", sd ? 0.65 * (1.5 * i.fmPsi * e * db + 300 * Math.PI * (lb + e + db) * db) : 0.6 * i.fmPsi * e * db + 120 * Math.PI * (lb + e + db) * db, `Leg ${f2(e)} in.`);
  }
  const ultimate = rules.steel === "ultimate";
  const fu = i.fuPsi === undefined ? null : Math.min(i.fuPsi, 1.9 * i.fyPsi, 125_000);
  const noSteel = ab === null ? `State threadsPerIn: the threaded area of a ${db} in bolt is not listed here.` : ultimate && fu === null ? "The 2022 edition works from the bolt's tensile strength. State fuPsi." : null;
  if (noSteel !== null || ab === null) for (const [key, label, c] of [["tension_steel", "Bolt in tension: steel", A], ["shear_steel", "Bolt in shear: steel", V], ["shear_crushing", "Bolt in shear: masonry crushing", V]] as const) checks.push(open(key, label, "strength", "lbf", c, noSteel ?? ""));
  else {
    const steel = ultimate ? { t: (sd ? 0.75 : 0.5) * ab * (fu ?? 0), v: (sd ? 0.65 * 0.6 : 0.25) * ab * (fu ?? 0) } : { t: (sd ? 0.9 : 0.6) * ab * i.fyPsi, v: (sd ? 0.9 * 0.6 : 0.36) * ab * i.fyPsi };
    tension("tension_steel", "Bolt in tension: steel", steel.t, `Threaded area ${ab.toFixed(3)} in2${ultimate ? `, tensile strength taken as ${f0(fu ?? 0)} psi` : ""}.`);
    shear("shear_steel", "Bolt in shear: steel", v, steel.v, "Threads in the shear plane.");
    shear("shear_crushing", "Bolt in shear: masonry crushing", v, (sd ? 0.5 * rules.crushing : rules.allowableCrushing) * (i.fmPsi * ab) ** 0.25, "On the resultant.");
  }
  if (i.acrossLb > 0 || v === 0) shear("shear_breakout_across", "Bolt in shear across the wall: masonry breakout", i.acrossLb, breakout(apvAcross), `Edge distance ${f2(face)} in to the face, projected area ${f2(apvAcross)} in2.`);
  if (i.alongLb > 0 || v === 0) shear("shear_breakout_along", "Bolt in shear along the wall: masonry breakout", i.alongLb, breakout(apvAlong), `${f2(lbe)} in to the next bolt or the end of the masonry, whichever is nearer, projected area ${f2(apvAlong)} in2.`);
  // Both ways at once is not in the method: the two breakout ratios are added.
  if (i.alongLb > 0 && i.acrossLb > 0) {
    const both = i.alongLb / breakout(apvAlong) + i.acrossLb / breakout(apvAcross);
    bv = Math.min(bv, v / both);
    checks.push(upTo("shear_breakout_both", "Bolt in shear both ways: masonry breakout", "strength", both, 1, "1", V, "The two ratios added. The standard gives no rule for both at once, and adding them is the least favourable reading."));
  }
  shear("shear_pryout", "Bolt in shear: pryout", v, 2 * breakout(apt), "Twice the breakout in tension.");
  if (noSteel !== null) checks.push(open("interaction", "Bolt in tension and shear together", "strength", "1", sd ? "9.1.6.3.3" : "8.1.3.3.3", "Waits for the steel."));
  else {
    const n = rules.interaction, [rt, rv] = [i.tensionLb / bt, v / bv];
    checks.push(upTo("interaction", "Bolt in tension and shear together", "strength", rt ** n + rv ** n, 1, "1", sd ? "9.1.6.3.3" : "8.1.3.3.3", `Tension ratio ${f2(rt)} and shear ratio ${f2(rv)}${n === 1 ? ", added" : ", each to the power 5/3"}.`));
  }
  checks.push(upTo("embedment", "Bolt: least effective embedment", "detailing", Math.max(4 * db, 2), lb, "in", "6.3.6", "The greater of 4 bolt diameters and 2 in."));
  const next = Math.min(i.spacingLeftIn ?? Infinity, i.spacingRightIn ?? Infinity);
  if (Number.isFinite(next)) checks.push(upTo("clear", "Bolt: clear distance to the next", "detailing", Math.max(db, 1), next - db, "in", "6.3.1", "At least a bolt diameter and 1 in."));
  if (i.groutWidthIn !== undefined) checks.push(upTo("grout_cover", "Bolt: grout between it and the unit", "detailing", i.groutKind === "fine" ? 0.25 : 0.5, (i.groutWidthIn - db) / 2, "in", "6.3.1", `${i.groutKind === "fine" ? "Fine" : "Coarse"} grout, to the bolt's shank.`));
  return inEdition(done(checks, { aptIn2: apt, apvAcrossIn2: apvAcross, apvAlongIn2: apvAlong, effectiveEmbedIn: lb, ...(ab === null ? {} : { boltAreaIn2: ab }) }), edition);
}

export interface PlateLoads { readonly upliftPlf: number; readonly alongPlf: number; readonly acrossPlf: number }
/** Bolts along one plate: each takes the plate up to half way to its neighbours, and the last one all of it to the end. `run`: the plate's length, `atIn`: the bolts, `masonry`: the masonry's own ends. */
export function boltShares(run: readonly [number, number], atIn: readonly number[], masonry: readonly [number, number]): { readonly atIn: number; readonly shareFt: number; readonly spacingLeftIn?: number; readonly spacingRightIn?: number; readonly endLeftIn: number; readonly endRightIn: number }[] {
  const at = [...atIn].sort((a, b) => a - b);
  return at.map((u, k) => {
    const [l, r] = [at[k - 1], at[k + 1]];
    const from = l === undefined ? run[0] : (l + u) / 2, to = r === undefined ? run[1] : (u + r) / 2;
    return { atIn: u, shareFt: (to - from) / 12, ...(l === undefined ? {} : { spacingLeftIn: u - l }), ...(r === undefined ? {} : { spacingRightIn: r - u }), endLeftIn: u - masonry[0], endRightIn: masonry[1] - u };
  });
}
