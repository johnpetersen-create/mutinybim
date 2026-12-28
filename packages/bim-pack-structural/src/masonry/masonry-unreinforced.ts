// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { editionOf, inEdition, masonryEditionSchema } from "./masonry-edition";
import { checkStackBond } from "./masonry-junction";
import { done, emOf, f0, f2, non, open, pos, upTo, words, type MasonryCheck, type MasonryResult } from "./masonry-strength";
import { masonrySection, masonryUnitSchema } from "./masonry-units";

/**
 * Unreinforced (plain) concrete masonry: a foot of wall across its plane, or a
 * segment along it. In stack bond only the shear differs, since the wall spans
 * up its height and bends across its bed joints. Allowable stress to TMS 402 Section 8.2 or
 * strength to Section 9.2, each its own path. The section stays uncracked, and
 * the tension it may take is read from the standard's table by the engineer.
 */

export const masonryPlainWallSchema = z.strictObject({
  edition: masonryEditionSchema.optional(),
  method: z.enum(["strength", "allowable"]),
  loads: z.enum(["factored", "service"]),
  unit: masonryUnitSchema,
  /** Every cell grouted, or none. */
  grout: z.enum(["solid", "none"]),
  /** Stack: head joints that line up, in units with closed ends. */
  bond: z.enum(["running", "stack"]).optional(),
  fmPsi: pos.min(1500).max(4000),
  /** Normal to the bed joints: the modulus of rupture for strength design, the allowable flexural tension for allowable stress. */
  tensionPsi: non.max(400),
  /** The table and row it was read from. */
  tensionSource: words,
  heightFt: pos.max(60),
  /** Out of plane, on each foot. */
  wall: z.strictObject({ axialPlf: non, eccentricityIn: non.default(0), wallPsf: non, transversePsf: non }).optional(),
  /** In plane, on the whole segment, at its base. */
  segment: z.strictObject({ lengthIn: pos.min(16).max(2400), axialLb: non, shearLb: non, momentLbFt: non }).optional(),
  combination: words, loadSource: words,
});
export type MasonryPlainWallInput = z.input<typeof masonryPlainWallSchema>;

export function checkMasonryPlainWall(i: z.output<typeof masonryPlainWallSchema>): MasonryResult | { readonly refused: string } {
  const edition = editionOf(i.edition), sd = i.method === "strength";
  if (i.loads !== (sd ? "factored" : "service")) return { refused: `The ${sd ? "strength" : "allowable stress"} method takes ${sd ? "factored" : "service"} loads, and these are stated as ${i.loads}.` };
  if (!i.wall === !i.segment) return { refused: "Give a foot of wall or a segment, one of the two." };
  const s = masonrySection(i.unit, i.grout === "solid" ? "solid" : null), h = i.heightFt * 12, hr = h / s.radiusIn;
  const slender = hr <= 99 ? 1 - (hr / 140) ** 2 : (70 / hr) ** 2;
  const seg = i.segment, w = i.wall;
  // Along the wall the net area is the shells and any grout, evenly spread over the length.
  const area = seg ? (s.netAreaIn2 * seg.lengthIn) / 12 : s.netAreaIn2, modulus = seg ? (s.netAreaIn2 * seg.lengthIn ** 2) / 72 : s.netModulusIn3;
  const places: readonly (readonly [where: string, p: number, m: number])[] = seg ? [["At the base", seg.axialLb, seg.momentLbFt * 12]]
    : w ? [["At mid-height", w.axialPlf + (w.wallPsf * i.heightFt) / 2, (w.transversePsf * h * h) / 96 + (w.axialPlf * w.eccentricityIn) / 2], ["At the top", w.axialPlf, w.axialPlf * w.eccentricityIn]] : [];
  const most = seg ? seg.axialLb : w ? w.axialPlf + w.wallPsf * i.heightFt : 0;
  const v = seg ? seg.shearLb : w ? w.transversePsf * (i.heightFt / 2) + (w.axialPlf * w.eccentricityIn) / h : 0;
  const checks: MasonryCheck[] = [];
  const values: Record<string, number> = { netAreaIn2: area, netModulusIn3: modulus, hOverR: hr };
  const root = Math.sqrt(i.fmPsi), solid = i.grout === "solid", about = `h/r ${f2(hr)} on the average section, net area ${f2(area)} in2.`;
  // Units whose ends are closed keep the head joints ungrouted, so a stack bond wall has the least shear of any.
  const stack = i.bond === "stack" ? checkStackBond({ edition, horizontalRatio: 1, spacingIn: 8, beamSpacingIn: null, unitLengthIn: 16, thicknessIn: i.unit.nominalThicknessIn, openEnds: false, grouted: solid }).plainShear : undefined;
  const noShear = (clause: string) => checks.push(open("shear", "Shear", "strength", sd ? "lbf" : "psi", clause, "Stack bond that isn't grouted solid. No shear strength for it was found that reads the same in every edition. Grout it solid, or reinforce it."));
  const tension = (allowed: number, demand: number, clause: string, how: string) => {
    if (i.tensionPsi === 0 && demand > 0) checks.push({ ...open("tension", "Tension across the bed joints", "strength", "psi", clause, `${f2(demand)} psi of tension and the engineer allows none. ${how}`), status: "over", demand, capacity: 0 });
    else checks.push(upTo("tension", "Tension across the bed joints", "strength", Math.max(0, demand), allowed, "psi", clause, how));
  };
  if (sd) {
    // Moment grown for slenderness at an h/r over 45, 9.2.4.3.
    const pr = area * i.fmPsi * (70 / hr) ** 2;
    const grown = places.map(([where, p, m]) => { const left = 1 - p / pr; return { where, p, m: hr <= 45 || seg ? m : left > 0 ? m / left : Infinity }; });
    if (grown.some((g) => !Number.isFinite(g.m))) return { refused: "The axial load is past what this slenderness can carry: the moment grows without limit." };
    checks.push(upTo("axial", "Axial load", "strength", most, 0.6 * 0.8 * 0.8 * area * i.fmPsi * slender, "lbf", "9.2.4.2", about));
    const press = grown.reduce((x, y) => (y.p / area + y.m / modulus > x.p / area + x.m / modulus ? y : x)), pull = grown.reduce((x, y) => (y.m / modulus - y.p / area > x.m / modulus - x.p / area ? y : x));
    checks.push(upTo("compression", "Bending with axial load: compression", "strength", press.p / area + press.m / modulus, 0.6 * 0.8 * i.fmPsi, "psi", "9.2.4.1", `${press.where}, ${f0(press.p)} lb and ${f0(press.m / 12)} lb-ft${hr > 45 && !seg ? ", with the moment grown for slenderness" : ""}.`));
    tension(0.6 * i.tensionPsi, pull.m / modulus - pull.p / area, "9.2.4.1", `${pull.where}, against 0.6 of the ${f0(i.tensionPsi)} psi modulus of rupture from ${i.tensionSource}.`);
    const [psi, part] = stack ? [stack.nominalPsi, stack.axialPart] : [solid ? 90 : 56, 0.45];
    const vn = Math.min(3.8 * area * root, 300 * area, psi * area + part * (seg ? seg.axialLb : w?.axialPlf ?? 0));
    if (stack === null) noShear("9.2.6.1");
    else checks.push(upTo("shear", "Shear", "strength", v, 0.8 * vn, "lbf", "9.2.6.1", `${stack ? "Stack bond" : "Running bond"}, ${solid ? "fully grouted" : "not grouted"}.`));
  } else {
    const fa = 0.25 * i.fmPsi * slender, fb = i.fmPsi / 3;
    const unity = places.map(([where, p, m]) => ({ where, n: p / area / fa + m / modulus / fb, pull: m / modulus - p / area, p, m }));
    const press = unity.reduce((x, y) => (y.n > x.n ? y : x)), pull = unity.reduce((x, y) => (y.pull > x.pull ? y : x));
    checks.push(upTo("axial", "Axial stress", "strength", most / area, fa, "psi", "8.2.4.1", about));
    checks.push(upTo("compression", "Bending with axial load: compression", "strength", press.n, 1, "1", "8.2.4.1", `${press.where}: axial stress over ${f0(fa)} psi and bending stress over ${f0(fb)} psi, added.`));
    if (w) {
      const e = w.eccentricityIn / s.radiusIn, pe = 0.577 * e < 1 ? ((Math.PI ** 2 * emOf(i.fmPsi) * s.netInertiaIn4) / (h * h)) * (1 - 0.577 * e) ** 3 : 0;
      checks.push(upTo("buckling", "Axial load against a quarter of the buckling load", "strength", most, pe / 4, "lbf", "8.2.4.1", `Eccentricity ${f2(w.eccentricityIn)} in, that of the axial load itself.`));
    }
    tension(i.tensionPsi, pull.pull, "8.2.4.2", `${pull.where}, against the ${f0(i.tensionPsi)} psi allowed from ${i.tensionSource}.`);
    // A solid section's greatest shear stress is 3/2 of its average. On mortared shells across the wall VQ/Ib is less, so this is not under it.
    if (stack === null) noShear("8.2.6");
    else checks.push(upTo("shear", "Shear stress", "strength", (1.5 * v) / area, Math.min(1.5 * root, 120, (stack ? stack.allowablePsi : solid ? 60 : 37) + ((stack ? stack.axialPart : 0.45) * (seg ? seg.axialLb : w?.axialPlf ?? 0)) / area), "psi", "8.2.6", `3/2 of the average on the net area, ${stack ? "stack" : "running"} bond, ${solid ? "fully grouted" : "not grouted"}.`));
  }
  const need = edition === "2022" ? 25 : 27, webs = (3 * i.unit.webIn * 144) / 16;
  checks.push(upTo("web_area", "Web area of the unit, in2 to each ft2 of face", "detailing", need, webs, "in2", sd ? "9.2.6.2" : "8.2.6.3", "Three full webs of the stated thickness to a 16 in unit. A unit with less has to have the shear between its shells and webs worked out."));
  return inEdition(done(checks, values), edition);
}
