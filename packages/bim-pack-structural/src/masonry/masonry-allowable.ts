// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { EDITION_RULES, editionOf, inEdition } from "./masonry-edition";
import { done, emOf, ES, f0, f2, masonryDevelopmentIn, open, prescriptiveBars, upTo, masonryLintelSchema, masonryShearWallSchema, masonryWallSchema, type MasonryCheck, type MasonryMaterial, type MasonryResult } from "./masonry-strength";
import { cellSize, masonrySection, rebarOf, type MasonryUnit, type Rebar } from "./masonry-units";

/**
 * Reinforced concrete masonry by the allowable stress design method of TMS 402
 * chapter 8, Section 8.3. Loads are service loads. Stresses come from a
 * cracked section that stays linear elastic: plane sections, no tension in the
 * masonry, bars counted in tension only. A path of its own: nothing here uses
 * a strength-reduction factor, and nothing in the strength checks uses these.
 *
 * The inputs are the strength checks' own, less what belongs to that method.
 * The caller says the loads are service loads.
 */

/** The strength checks' inputs less what is theirs alone. `loads` has to say service. */
const service = { loads: z.literal("service") };
export const masonryWallAllowableSchema = masonryWallSchema.omit({ service: true, ductilityAxialPlf: true }).extend(service);
export const masonryShearWallAllowableSchema = masonryShearWallSchema.omit({ ductilityAxialLb: true }).extend(service);
export const masonryLintelAllowableSchema = masonryLintelSchema.omit({ stirrups: true }).extend(service);
export type MasonryWallAllowableInput = z.input<typeof masonryWallAllowableSchema>;
export type MasonryShearWallAllowableInput = z.input<typeof masonryShearWallAllowableSchema>;
export type MasonryLintelAllowableInput = z.input<typeof masonryLintelAllowableSchema>;

type Refused = { readonly refused: string };
const SERVICE = "Service loads.";

/** Allowable tension in a bar, 8.3.3.1: Grade 60, or Grades 40 and 50. */
export const allowableBarPsi = (fyPsi: number): number => (fyPsi >= 60_000 ? 32_000 : 20_000);

/** A part of a section between two distances from the compression face, of one width. */
export interface SectionPart { readonly from: number; readonly to: number; readonly width: number }
export interface SectionBar { readonly at: number; readonly area: number }
export interface ElasticStress { readonly c: number; readonly fm: number; /** The greatest bar stress; 0 when the whole section is in compression. */ readonly fs: number }

/** Stresses under an axial load at mid-depth and a moment about it. Null when the load can't be balanced. Inches and pounds. */
export function elasticStress(depth: number, parts: readonly SectionPart[], bars: readonly SectionBar[], n: number, p: number, m: number): ElasticStress | null {
  const area = parts.reduce((s, q) => s + q.width * (q.to - q.from), 0);
  const inertia = parts.reduce((s, q) => s + (q.width * ((q.to - depth / 2) ** 3 - (q.from - depth / 2) ** 3)) / 3, 0);
  // All in compression: the plain section carries it.
  if (p > 0 && m / inertia * (depth / 2) <= p / area) return { c: Infinity, fm: p / area + ((m * depth) / 2) / inertia, fs: 0 };
  /** Force and moment about mid-depth for 1 psi at the face, with the neutral axis at c. */
  const per = (c: number) => {
    let force = 0, moment = 0;
    for (const q of parts) {
      const a = q.from, b = Math.min(q.to, c);
      if (b <= a) continue;
      const i0 = b - a - (b * b - a * a) / (2 * c), i1 = (b * b - a * a) / 2 - (b ** 3 - a ** 3) / (3 * c);
      force += q.width * i0; moment += q.width * (i0 * (depth / 2) - i1);
    }
    for (const r of bars) if (r.at > c) { const t = (n * r.area * (r.at - c)) / c; force -= t; moment += t * (r.at - depth / 2); }
    return { force, moment };
  };
  // The section's eccentricity falls as the neutral axis goes deeper. Written without division so no axial load works too.
  const off = (c: number) => { const u = per(c); return u.force * m - u.moment * p; };
  let lo = depth * 1e-6, hi = depth;
  if (!(off(lo) < 0) || !(off(hi) > 0)) return null;
  for (let k = 0; k < 100; k++) { const mid = (lo + hi) / 2; if (off(mid) < 0) lo = mid; else hi = mid; }
  const c = (lo + hi) / 2, u = per(c);
  const fm = m > 0 ? m / u.moment : p / u.force;
  return { c, fm, fs: Math.max(0, ...bars.map((r) => (n * fm * (r.at - c)) / c)) };
}

const slenderness = (hr: number) => (hr <= 99 ? 1 - (hr / 140) ** 2 : (70 / hr) ** 2);

/** Bar size limits of 6.1.2 for this method, and its lap. */
function detailing(where: string, bar: Rebar, unit: MasonryUnit, m: MasonryMaterial, perCell: number, lapIn: number | undefined, coverIn: number, edition: string): MasonryCheck[] {
  const c = cellSize(unit), least = Math.min(c.alongIn, c.acrossIn), need = masonryDevelopmentIn(bar, m.fyPsi, m.fmPsi, coverIn);
  const third = edition === "2022";
  return [
    upTo("bar_size", `${where}: bar size`, "detailing", bar.size, 11, "1", "6.1.2", "Bars up to No. 11."),
    upTo("bar_cell", `${where}: bar diameter against the cell`, "detailing", bar.diameterIn, least / (third ? 3 : 2), "in", "6.1.2", `At most a ${third ? "third" : "half"} of the least clear cell dimension, ${f2(least)} in.`),
    ...(third ? [
      upTo("bar_thickness", `${where}: bar diameter against the wall`, "detailing", bar.diameterIn, unit.nominalThicknessIn / 8, "in", "6.1.2", "At most one eighth of the nominal thickness."),
      upTo("bar_area", `${where}: bar area in the cell`, "detailing", perCell * bar.areaIn2, 0.04 * c.alongIn * c.acrossIn, "in2", "6.1.2", "At most 4% of the cell, away from laps."),
    ] : []),
    lapIn === undefined ? open("lap", `${where}: lap length`, "detailing", "in", "6.1.6.1.1", `State the lap. The least here is ${need.toFixed(1)} in.`)
      : upTo("lap", `${where}: lap length`, "detailing", need, lapIn, "in", "6.1.6.1.1", `Least lap by Eq. 6-1 with ${f2(coverIn)} in of cover, against the ${lapIn} in stated.`),
  ];
}

/** Clauses of the allowable stress chapter that carry other numbers in 2013 and 2022 are given by section, 8.1.6 there. */
export const inAllowableEdition = <T extends MasonryResult | Refused>(r: T, edition: "2013" | "2016" | "2022"): T => {
  const out = inEdition(r, edition);
  return edition !== "2013" || "refused" in out ? out : { ...out, checks: out.checks.map((c: MasonryCheck) => ({ ...c, clause: c.clause.replace("9.3.3.4", "8.1.6.7.1.1").replace("9.3.3.3.2.1", "8.1.6.6").replace("9.3.3.3.2", "8.1.6.6.1.2").replace("9.3.3.3", "8.1.6.3").replace(/9\.3\.3\.2$/, "8.1.6.5.1") })) };
};

type Wall = Omit<z.output<typeof masonryWallSchema>, "service" | "ductilityAxialPlf">;
/** A foot of wall, pinned top and bottom, under axial load and bending out of plane: 8.3.4 and 8.3.5. */
export function checkMasonryWallAllowable(i: Wall): MasonryResult | Refused {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition];
  const bar = rebarOf(i.bar);
  if (!bar) return { refused: `No. ${i.bar} is not a bar size.` };
  const u = i.unit, m = i.material, s = masonrySection(u, i.grout === "solid" ? "solid" : i.spacingIn), t = s.thicknessIn, d = i.depthIn ?? t / 2;
  if (d >= t) return { refused: `The bar is ${d} in from the face of a ${t} in wall.` };
  const h = i.heightFt * 12, as = (bar.areaIn2 * 12) / i.spacingIn, n = ES / emOf(m.fmPsi);
  const beff = Math.min(i.spacingIn, 6 * u.nominalThicknessIn, 72), b = (12 * beff) / i.spacingIn;
  const bw = i.grout === "solid" ? b : (12 * Math.min(s.groutedWidthIn, i.spacingIn)) / i.spacingIn;
  const parts: SectionPart[] = [{ from: 0, to: u.faceShellIn, width: b }, { from: u.faceShellIn, to: t - u.faceShellIn, width: bw }, { from: t - u.faceShellIn, to: t, width: b }];
  const pMid = i.axialPlf + (i.wallPsf * i.heightFt) / 2, pBase = i.axialPlf + i.wallPsf * i.heightFt, hr = h / s.radiusIn;
  const checks: MasonryCheck[] = [];
  const pa = rules.allowable.axial * m.fmPsi * s.netAreaIn2 * slenderness(hr);
  checks.push(upTo("axial", "Axial load at the base", "strength", pBase, pa, "lbf", "8.3.4.2.1", `${SERVICE} ${rules.allowable.axial}f'm on ${f2(s.netAreaIn2)} in2 a foot, h/r ${f2(hr)}. Untied bars are not counted in compression.`));
  const fbAllow = 0.45 * m.fmPsi, fsAllow = allowableBarPsi(m.fyPsi);
  const values: Record<string, number> = { netAreaIn2: s.netAreaIn2, asIn2PerFt: as, hOverR: hr };
  const places = [["At mid-height", pMid, (i.transversePsf * h * h) / 96 + (i.axialPlf * i.eccentricityIn) / 2], ["At the top", i.axialPlf, i.axialPlf * i.eccentricityIn]] as const;
  const got = places.map(([where, p, mo]) => ({ where, p, mo, at: mo > 0 || p > 0 ? elasticStress(t, parts, [{ at: d, area: as }], n, p, mo) : { c: Infinity, fm: 0, fs: 0 } }));
  const bad = got.find((g) => !g.at);
  if (bad) return { refused: `${bad.where} the axial load and moment can't be balanced on this section.` };
  const [worstM, worstS] = (["fm", "fs"] as const).map((k) => got.reduce((x, y) => ((y.at?.[k] ?? 0) > (x.at?.[k] ?? 0) ? y : x)));
  if (worstM?.at && worstS?.at) {
    values["fmPsi"] = worstM.at.fm; values["fsPsi"] = worstS.at.fs; values["cIn"] = worstM.at.c;
    const say = (g: { where: string; p: number; mo: number }) => `${g.where}, ${f0(g.p)} lb and ${f0(g.mo / 12)} lb-ft a foot, on a cracked elastic section with n of ${f2(n)}.`;
    checks.push(upTo("masonry_stress", "Out-of-plane bending with axial load: masonry", "strength", worstM.at.fm, fbAllow, "psi", "8.3.4.2.2", `${say(worstM)} The allowable stresses leave room for second-order bending, as the commentary to 8.3.3 says.`));
    checks.push(upTo("steel_stress", "Out-of-plane bending with axial load: bars", "strength", worstS.at.fs, fsAllow, "psi", "8.3.3.1", `${say(worstS)} ${m.fyPsi >= 60_000 ? "Grade 60" : "Grade 40 or 50"}.`));
  }
  const v = i.transversePsf * (i.heightFt / 2) + (i.axialPlf * i.eccentricityIn) / h;
  const anv = edition === "2022" ? bw * d : s.netAreaIn2, root = Math.sqrt(m.fmPsi), g = i.grout === "solid" ? 1 : rules.partGrouted;
  const fv = Math.min(1.125 * root + (rules.allowable.shearAxial * i.axialPlf) / s.netAreaIn2, 2 * root) * g;
  checks.push(upTo("shear", "Out-of-plane shear", "strength", v / anv, fv, "psi", "8.3.5.1", `Masonry alone, with M/(V dv) taken as 1.0${g < 1 ? ` and the ${g} factor for partly grouted walls applied, though the standard asks it of shear walls only` : ""}.`));
  checks.push(...detailing("Vertical bars", bar, u, m, 1, i.lapIn, Math.min(d, t - d) - bar.diameterIn / 2, edition));
  return inAllowableEdition(done(checks, values), edition);
}

type Shear = Omit<z.output<typeof masonryShearWallSchema>, "ductilityAxialLb">;
/** One segment resisting load along its length: 8.3.4, 8.3.5, shear friction and the prescriptive bars of 7.3.2. */
export function checkMasonryShearWallAllowable(i: Shear): MasonryResult | Refused {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition], allow = rules.allowable;
  const u = i.unit, m = i.material, lw = i.lengthIn, n = ES / emOf(m.fmPsi), t = u.nominalThicknessIn - 0.375;
  const bars: { at: number; bar: Rebar }[] = [];
  for (const r of i.bars) { const bar = rebarOf(r.size); if (!bar || r.atIn > lw) return { refused: `Bar No. ${r.size} at ${r.atIn} in is not a bar in this ${lw} in segment.` }; bars.push({ at: r.atIn, bar }); }
  bars.sort((a, b) => a.at - b.at);
  const [first, last] = [bars[0], bars[bars.length - 1]];
  if (!first || !last) return { refused: "State the segment's vertical bars." };
  const cell = cellSize(u), half = (cell.alongIn + 2 * u.webIn) / 2;
  const partsOf = (flip: boolean): SectionPart[] => (i.grout === "solid" ? [{ from: 0, to: lw, width: t }] : [{ from: 0, to: lw, width: 2 * u.faceShellIn }, ...bars.map((b) => { const x = flip ? lw - b.at : b.at; return { from: Math.max(0, x - half), to: Math.min(lw, x + half), width: cell.acrossIn }; })]);
  const an = partsOf(false).reduce((s, q) => s + q.width * (q.to - q.from), 0);
  const s = masonrySection(u, i.grout === "solid" ? "solid" : Math.max(8, lw / bars.length)), hr = (i.heightFt * 12) / s.radiusIn;
  const checks: MasonryCheck[] = [upTo("axial", "Axial load", "strength", i.axialLb, allow.axial * m.fmPsi * an * slenderness(hr), "lbf", "8.3.4.2.1", `${SERVICE} Between floors, h/r ${f2(hr)}. Untied bars are not counted in compression.`)];
  const values: Record<string, number> = { netAreaIn2: an };
  const sides = [false, true].map((flip) => elasticStress(lw, partsOf(flip), bars.map((b) => ({ at: flip ? lw - b.at : b.at, area: b.bar.areaIn2 })), n, i.axialLb, i.momentLbFt * 12));
  const [a, b] = sides;
  if (!a || !b) return { refused: "The axial load and moment can't be balanced on this segment." };
  const fm = Math.max(a.fm, b.fm), fs = Math.max(a.fs, b.fs), c = Math.min(a.c, b.c);
  values["fmPsi"] = fm; values["fsPsi"] = fs;
  checks.push(upTo("masonry_stress", "In-plane bending with axial load: masonry", "strength", fm, 0.45 * m.fmPsi, "psi", "8.3.4.2.2", `Cracked elastic section, every bar in tension counted, n ${f2(n)}. The worse of the two ends.`));
  checks.push(upTo("steel_stress", "In-plane bending with axial load: bars", "strength", fs, allowableBarPsi(m.fyPsi), "psi", "8.3.3.1", `The far bar${Number.isFinite(c) ? `, neutral axis ${f2(c)} in from the end` : ": the whole segment is in compression"}.`));

  const ratio = (i.momentLbFt * 12) / (i.shearLb * lw), mv = Math.min(1, ratio), root = Math.sqrt(m.fmPsi), special = i.type === "special";
  const g = i.grout === "solid" ? 1 : rules.partGrouted;
  const fvm = 0.5 * (special ? allow.specialMasonry : 1) * (4 - 1.75 * mv) * root + (allow.shearAxial * i.axialLb) / an;
  const hBar = i.horizontal ? rebarOf(i.horizontal.size) : null, spacing = i.horizontal?.spacingIn ?? Infinity;
  // Shear bars further apart than the lesser of d/2 and 48 in count for nothing here.
  const farthest = Math.min(lw / 2, 48), counts = hBar !== null && spacing <= farthest + 1e-6;
  const fvs = counts ? (0.5 * (hBar?.areaIn2 ?? 0) * (i.horizontal?.count ?? 1) * allowableBarPsi(m.fyPsi) * lw) / (an * spacing) : 0;
  const cap = (mv <= 0.25 ? 3 : mv >= 1 ? 2 : 3 - (mv - 0.25) / 0.75) * root * g;
  const demand = ((special ? allow.specialShear : 1) * i.shearLb) / an;
  values["fvmPsi"] = fvm; values["fvsPsi"] = fvs;
  checks.push(upTo("shear", "In-plane shear", "strength", demand, Math.min((fvm + fvs) * g, cap), "psi", special ? "8.3.5.1 and 7.3.2.6.1.2" : "8.3.5.1", `Masonry ${f2(fvm)} psi and horizontal bars ${f2(fvs)} psi, times ${g}, capped at ${f2(cap)} psi. M/(V dv) ${f2(ratio)}.${special ? ` The shear on a special wall is taken ${allow.specialShear} times.` : ""}${hBar && !counts ? ` The horizontal bars leave ${f2(spacing)} in of height with none, more than the ${f2(farthest)} in this method counts, so they are not counted.` : ""}`));
  const needed = demand > Math.min(fvm * g, cap);
  if (needed && counts && hBar) {
    const av = (hBar.areaIn2 * (i.horizontal?.count ?? 1)) / spacing, vertical = bars.reduce((sum, r) => sum + r.bar.areaIn2, 0) / lw;
    checks.push(upTo("shear_perpendicular", "Vertical bars at least a third of the shear bars", "detailing", av / 3, vertical, "in2", "8.3.5.2.2", "Area to each inch."));
  }
  if (fvs > 0 && (special || (needed && edition !== "2022")) && i.horizontal?.hooked !== true) checks.push({ ...open("shear_hooks", "Hooks on the shear bars", "detailing", "1", special ? "7.3.2.6(d)" : "6.1.7.1", i.horizontal?.hooked === false ? "The bars are counted in shear and end straight. Hook them round the end bars, or turn them into the crossing wall." : "The bars are counted in shear. State that they are hooked round the end bars, or turned into the crossing wall."), ...(i.horizontal?.hooked === false ? { status: "over" as const } : {}) });

  if (allow.shearFriction === null) checks.push(open("sliding", "Sliding at the base", "strength", "psi", "8.3.5", "The 2013 edition gives no shear friction rule, and a later one is not used in its place. Work it out apart from this."));
  else if (i.frictionMu === undefined) checks.push(open("sliding", "Sliding at the base", "strength", "psi", "8.3", "State the coefficient of friction for the base as built."));
  else {
    const pull = bars.reduce((sum, r) => sum + r.bar.areaIn2, 0) * allowableBarPsi(m.fyPsi);
    const low = (i.frictionMu * (pull + i.axialLb)) / an, high = (0.65 * (allow.shearFriction * pull + i.axialLb)) / an;
    checks.push(upTo("sliding", "Sliding at the base", "strength", i.shearLb / an, ratio <= 0.5 ? low : ratio >= 1 ? high : low + ((ratio - 0.5) / 0.5) * (high - low), "psi", "8.3", `Shear friction with a coefficient of ${i.frictionMu}. The bars must be developed on both sides of the joint.`));
  }
  if (special && ratio >= 1 && i.axialLb > 0.05 * m.fmPsi * an) {
    const one = (flip: boolean, k: number) => bars.reduce((sum, r) => (((flip ? lw - r.at : r.at) > k) ? sum + r.bar.areaIn2 : sum), 0) / (t * (flip ? lw - first.at : last.at));
    checks.push(upTo("max_steel", "Most flexural reinforcement", "strength", Math.max(one(false, a.c), one(true, b.c)), (n * m.fmPsi) / (2 * m.fyPsi * (n + m.fyPsi / m.fmPsi)), "1", "8.3.4.4", "A special wall with M/(V dv) of 1.0 or more and an axial load over 0.05f'm An."));
  }
  checks.push(...prescriptiveBars({ ...i, thicknessIn: t }, bars));
  return inAllowableEdition(done(checks, values), edition);
}

type Lintel = z.output<typeof masonryLintelSchema>;
/** A solidly grouted lintel on simple supports: 5.2 and 8.3. */
export function checkMasonryLintelAllowable(i: Lintel): MasonryResult | Refused {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition];
  const bar = rebarOf(i.bar);
  if (!bar) return { refused: `No. ${i.bar} is not a bar size.` };
  const m = i.material, b = i.unit.nominalThicknessIn - 0.375, d = i.barDepthIn, h = i.depthIn;
  if (d >= h) return { refused: `The bars are ${d} in down in a lintel ${h} in deep.` };
  if (i.clearSpanIn / h < 1) return { refused: "The lintel is at least as deep as its clear span: a deep beam, not covered." };
  if (i.stirrups) return { refused: "Stirrups are worked out by the strength method only. Leave them out, or use that method." };
  const span = Math.min(i.clearSpanIn + h, i.clearSpanIn + i.bearingIn), w = i.uniformPlf / 12, mo = (w * span * span) / 8, v = (w * i.clearSpanIn) / 2;
  const as = i.count * bar.areaIn2, n = ES / emOf(m.fmPsi), rho = as / (b * d), k = Math.sqrt((n * rho) ** 2 + 2 * n * rho) - n * rho, j = 1 - k / 3;
  const fs = mo / (as * j * d), fm = (2 * mo) / (j * k * b * d * d), root = Math.sqrt(m.fmPsi);
  const checks: MasonryCheck[] = [
    upTo("masonry_stress", "Bending: masonry", "strength", fm, 0.45 * m.fmPsi, "psi", "8.3.4.2.2", `${SERVICE} Simple span ${f2(span / 12)} ft (5.2.1.1), k ${k.toFixed(3)}, j ${j.toFixed(3)}, n ${f2(n)}.`),
    upTo("steel_stress", "Bending: bars", "strength", fs, allowableBarPsi(m.fyPsi), "psi", "8.3.3.1", m.fyPsi >= 60_000 ? "Grade 60." : "Grade 40 or 50."),
    upTo("shear", "Shear", "strength", v / (b * d), 1.125 * root, "psi", "8.3.5.1", "At the face of the support, masonry alone with M/(V dv) taken as 1.0."),
  ];
  const on = Math.min(i.bearingIn, i.groutedBearingIn ?? i.bearingIn), reaction = w * (i.clearSpanIn / 2 + i.bearingIn);
  checks.push(on <= 0 ? open("bearing", "Bearing under each end", "strength", "psi", "8.1.5", "No cell under the lintel's ends is grouted. Bearing on hollow units is not covered.")
    : upTo("bearing", "Bearing under each end", "strength", reaction / (b * on), 0.33 * m.fmPsi, "psi", "8.1.5", `Spread evenly over ${f2(on)} in of grouted masonry.`));
  if (!i.service) checks.push(open("deflection", "Service deflection", "service", "in", "5.2.1.4", "State the service load and the span limit."));
  else if (m.ruptureFrPsi === undefined) checks.push(open("deflection", "Service deflection", "service", "in", "5.2.1.4", "State the modulus of rupture."));
  else {
    const ws = i.service.uniformPlf / 12, ms = (ws * span * span) / 8, ig = (b * h ** 3) / 12, icr = (b * (k * d) ** 3) / 3 + n * as * (d - k * d) ** 2, r = Math.min(1, (m.ruptureFrPsi * b * h * h) / 6 / ms) ** 3;
    const ie = Math.min(ig, ig * r + icr * (1 - r));
    checks.push(upTo("deflection", "Service deflection", "service", (5 * ws * span ** 4) / (384 * emOf(m.fmPsi) * ie), span / i.service.spanOver, "in", "5.2.1.4", `Effective inertia ${f0(ie)} in4, limit span/${i.service.spanOver} as stated. Creep is not counted.`));
  }
  checks.push(upTo("bearing_length", "Bearing length", "detailing", 4, i.bearingIn, "in", "5.2.1.3", "At least 4 in along the span."));
  checks.push(upTo("lateral", "Support of the compression face", "detailing", i.lateralSupportIn, Math.min(32 * b, (120 * b * b) / d), "in", "5.2.1.2", "The lesser of 32b and 120b2/d."));
  const cover = Math.min(h - d, b / 2) - bar.diameterIn / 2, hook = i.hooked ? rules.hookDb(bar.size) * bar.diameterIn : 0;
  checks.push(...detailing("Lintel bars", bar, i.unit, m, i.count, i.lapIn, cover, edition).filter((x) => x.key !== "bar_area" && (x.key !== "lap" || i.lapIn !== undefined)));
  checks.push(upTo("bar_development", "Lintel bars: length each side of midspan", "detailing", masonryDevelopmentIn(bar, m.fyPsi, m.fmPsi, cover), i.clearSpanIn / 2 + i.bearingIn - i.endCoverIn + hook, "in", "6.1.5.1.1", `${i.hooked ? "Hooked" : "Straight"} bars with ${f2(cover)} in of cover, developed from the greatest moment to their ends.`));
  if (i.hooked) checks.push(upTo("hook_fits", "Lintel hooks between the shells", "detailing", (bar.size <= 8 ? 8 : 10) * bar.diameterIn, cellSize(i.unit).acrossIn, "in", "6.1.8", "A flat 180 degree hook, outside to outside."));
  return inAllowableEdition(done(checks, { spanIn: span, fmPsi: fm, fsPsi: fs, k, reactionLb: reaction }), edition);
}
