// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { EDITION_RULES, editionOf, inEdition, masonryEditionSchema } from "./masonry-edition";
import { barSizeSchema, cellSize, masonrySection, masonryUnitSchema, rebarOf, type Rebar } from "./masonry-units";

/**
 * Reinforced concrete masonry by the strength design method of TMS 402
 * chapter 9, in the edition named (2016 unless another is): a wall strip under
 * axial load and out-of-plane bending, a wall segment as a shear wall, and a
 * lintel. What an edition changes is in masonry-edition.ts. Demands arrive factored, with their
 * source. Detailing limits are listed apart from strength. Nothing here picks
 * a bar, a spacing or a load. Forces in lb, lengths in inches unless named.
 */

export type MasonryCheckStatus = "ok" | "over" | "not_checked";
export interface MasonryCheck {
  key: string;
  label: string;
  /** Strength and serviceability, or a detailing requirement. */
  group: "strength" | "service" | "detailing";
  status: MasonryCheckStatus;
  demand: number | null;
  capacity: number | null;
  unit: "lbf" | "lbf.ft" | "psi" | "in" | "in2" | "1";
  ratio: number | null;
  clause: string;
  how: string;
}
export interface MasonryResult { checks: MasonryCheck[]; values: Record<string, number>; passes: boolean; complete: boolean; worst: number | null }

const TMS = "TMS 402-16";
export const EMU = 0.0025;
export const ES = 29_000_000;
const PHI = { flexure: 0.9, shear: 0.8, bearing: 0.6 } as const;
export const words = z.string().trim().min(3).max(200);
export const pos = z.number().finite().positive();
export const non = z.number().finite().nonnegative();

export const masonryMaterialSchema = z.strictObject({
  /** Specified compressive strength of the masonry assembly. */
  fmPsi: pos.min(1500).max(4000),
  fyPsi: pos.min(40_000).max(60_000),
  /** Modulus of rupture for this unit, mortar and grouting, read from the standard by the engineer. */
  ruptureFrPsi: pos.max(400).optional(),
  source: words,
});
export type MasonryMaterial = z.output<typeof masonryMaterialSchema>;

export const upTo = (key: string, label: string, group: MasonryCheck["group"], demand: number, capacity: number, unit: MasonryCheck["unit"], clause: string, how: string): MasonryCheck => {
  const ratio = capacity > 0 ? demand / capacity : demand > 0 ? Infinity : 0;
  return { key, label, group, status: ratio <= 1 + 1e-9 ? "ok" : "over", demand, capacity, unit, ratio, clause: `${TMS} ${clause}`, how };
};
export const open = (key: string, label: string, group: MasonryCheck["group"], unit: MasonryCheck["unit"], clause: string, how: string): MasonryCheck => ({ key, label, group, status: "not_checked", demand: null, capacity: null, unit, ratio: null, clause: `${TMS} ${clause}`, how });
export const done = (checks: MasonryCheck[], values: Record<string, number>): MasonryResult => {
  const ratios = checks.flatMap((c) => (c.ratio === null ? [] : [c.ratio]));
  return { checks, values, passes: checks.every((c) => c.status === "ok"), complete: checks.every((c) => c.status !== "not_checked"), worst: ratios.length ? Math.max(...ratios) : null };
};
export const f0 = (n: number) => Math.round(n).toLocaleString("en-US");
export const f2 = (n: number) => n.toFixed(2);

/** Strength reduction for bending with axial load from the far bar's strain: the 2022 edition's Table 9.1.4. */
export function strainPhi(strain: number, fyPsi: number): number {
  const yields = fyPsi / ES;
  return Math.min(PHI.flexure, 0.65 + (0.25 * Math.max(0, strain - yields)) / 0.003);
}

/** Masonry modulus for concrete masonry, 4.2.2. */
export const emOf = (fm: number) => 900 * fm;

/** Lap or development length of a bar in grout, 6.1.5.1.1 (Eq. 6-1). `coverIn`: least of cover and clear spacing to the next bar. */
export function masonryDevelopmentIn(bar: Rebar, fyPsi: number, fmPsi: number, coverIn: number): number {
  const gamma = bar.size <= 5 ? 1 : bar.size <= 7 ? 1.3 : 1.5;
  const k = Math.min(coverIn, 9 * bar.diameterIn);
  return Math.max(12, (0.13 * bar.diameterIn ** 2 * fyPsi * gamma) / (k * Math.sqrt(fmPsi)));
}

/** Size limits on a bar in a cell, and its lap: 6.1.2, 9.3.3.1, 6.1.6.1.1. */
export function barDetailing(where: string, bar: Rebar, unit: z.output<typeof masonryUnitSchema>, m: Pick<MasonryMaterial, "fyPsi" | "fmPsi">, perCell: number, lapIn: number | undefined, coverIn: number, edition?: string): MasonryCheck[] {
  const { largestBar, barInCell } = EDITION_RULES[editionOf(edition)];
  const c = cellSize(unit);
  const least = Math.min(c.alongIn, c.acrossIn);
  const need = masonryDevelopmentIn(bar, m.fyPsi, m.fmPsi, coverIn);
  return [
    upTo("bar_size", `${where}: bar size`, "detailing", bar.size, largestBar, "1", "9.3.3.1", `Strength design uses bars up to No. ${largestBar}.`),
    upTo("bar_thickness", `${where}: bar diameter against the wall`, "detailing", bar.diameterIn, unit.nominalThicknessIn / 8, "in", "6.1.2.5", "At most one eighth of the nominal thickness."),
    upTo("bar_cell", `${where}: bar diameter against the cell`, "detailing", bar.diameterIn, least * barInCell, "in", "9.3.3.1", `At most a ${barInCell < 0.3 ? "quarter" : "third"} of the least clear cell dimension, ${f2(least)} in.`),
    upTo("bar_area", `${where}: bar area in the cell`, "detailing", perCell * bar.areaIn2, 0.04 * c.alongIn * c.acrossIn, "in2", "9.3.3.1", "At most 4% of the cell, away from laps."),
    lapIn === undefined ? open("lap", `${where}: lap length`, "detailing", "in", "6.1.6.1.1", `State the lap. The least here is ${need.toFixed(1)} in.`)
      : upTo("lap", `${where}: lap length`, "detailing", need, lapIn, "in", "6.1.6.1.1", `Least lap by Eq. 6-1 with ${f2(coverIn)} in of cover, against the ${lapIn} in stated.`),
  ];
}

/** Compression force and first moment (about the compression face) of a uniform stress over depth a, on a strip b wide whose core is bw wide behind the shell. */
export function block(a: number, b: number, bw: number, shell: number, t: number): { area: number; arm: number } {
  const flange = Math.min(a, shell);
  const core = Math.max(0, Math.min(a, t - shell) - shell);
  const back = Math.max(0, Math.min(a, t) - (t - shell));
  const area = b * flange + bw * core + b * back;
  const moment = (b * flange * flange) / 2 + bw * core * (shell + core / 2) + b * back * (t - shell + back / 2);
  return { area, arm: area > 0 ? moment / area : 0 };
}
/** The depth a that gives a compression area. */
function depthFor(area: number, b: number, bw: number, shell: number, t: number): number {
  let lo = 0, hi = t;
  if (block(t, b, bw, shell, t).area < area) return Infinity;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (block(mid, b, bw, shell, t).area < area) lo = mid; else hi = mid; }
  return hi;
}

export const masonryWallSchema = z.strictObject({
  /** The edition of TMS 402 on record. Left out: 2016. */
  edition: masonryEditionSchema.optional(),
  unit: masonryUnitSchema,
  material: masonryMaterialSchema,
  /** Every cell grouted, or only those with bars. */
  grout: z.enum(["solid", "partial"]),
  bar: barSizeSchema,
  spacingIn: pos.min(8).max(120),
  /** From the compression face to the bar. Leave out for a bar at mid-thickness. */
  depthIn: pos.optional(),
  lapIn: pos.max(120).optional(),
  heightFt: pos.max(60),
  /** Factored, on each foot of wall: at the top, and where it acts from the wall's centre. */
  axialPlf: non,
  eccentricityIn: non.default(0),
  /** Factored weight of the wall itself, psf of face. */
  wallPsf: non,
  /** Factored, across the wall. */
  transversePsf: non,
  /** Axial load for the most-reinforcement limit, D + 0.75L + 0.525QE on each foot at mid-height. */
  ductilityAxialPlf: non.optional(),
  /** Service level, for the deflection limit. */
  service: z.strictObject({ axialPlf: non, wallPsf: non, transversePsf: non }).optional(),
  combination: words,
  loadSource: words,
  /** The one end condition checked here. */
  ends: z.literal("pinned"),
});
export type MasonryWallInput = z.input<typeof masonryWallSchema>;
export type MasonryWallParsed = z.output<typeof masonryWallSchema>;

/** A foot of wall, pinned top and bottom, under axial load and out-of-plane bending: 9.3.4.1.1, 9.3.4.1.2, 9.3.5. */
export const checkMasonryWall = (i: MasonryWallParsed): MasonryResult | { readonly refused: string } => inEdition(masonryWallChecks(i), editionOf(i.edition));
function masonryWallChecks(i: MasonryWallParsed): MasonryResult | { readonly refused: string } {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition];
  const bar = rebarOf(i.bar);
  if (!bar) return { refused: `No. ${i.bar} is not a bar size.` };
  const u = i.unit, m = i.material;
  const s = masonrySection(u, i.grout === "solid" ? "solid" : i.spacingIn);
  const t = s.thicknessIn;
  const d = i.depthIn ?? t / 2;
  if (d >= t) return { refused: `The bar is ${d} in from the face of a ${t} in wall.` };
  const h = i.heightFt * 12;
  const as = (bar.areaIn2 * 12) / i.spacingIn;
  // Compression width goes with each bar, 5.1.2; the web of the section is the grouted cell.
  const beff = Math.min(i.spacingIn, 6 * u.nominalThicknessIn, 72);
  const b = (12 * beff) / i.spacingIn;
  const bw = i.grout === "solid" ? b : (12 * Math.min(s.groutedWidthIn, i.spacingIn)) / i.spacingIn;
  const pMid = i.axialPlf + i.wallPsf * (i.heightFt / 2);
  const pBase = i.axialPlf + i.wallPsf * i.heightFt;
  const em = emOf(m.fmPsi), n = ES / em;
  const checks: MasonryCheck[] = [];
  const values: Record<string, number> = { netAreaIn2: s.netAreaIn2, netInertiaIn4: s.netInertiaIn4, radiusIn: s.radiusIn, asIn2PerFt: as };

  const hr = h / s.radiusIn;
  const slender = hr <= 99 ? 1 - (hr / 140) ** 2 : (70 / hr) ** 2;
  const pn = 0.8 * 0.8 * m.fmPsi * s.netAreaIn2 * slender;
  values["hOverR"] = hr;
  checks.push(upTo("axial", "Axial load at the base", "strength", pBase, (edition === "2022" ? 0.65 : PHI.flexure) * pn, "lbf", "9.3.4.1.1", `Untied bars are not counted in compression. h/r ${f2(hr)} on the average section, slenderness factor ${f2(slender)}, An ${f2(s.netAreaIn2)} in2 per foot.`));

  const limit = h / u.nominalThicknessIn > 30 ? 0.05 : 0.2;
  checks.push(upTo("slender_axial", "Axial stress allowed with this slenderness", "strength", pMid / s.netAreaIn2, limit * m.fmPsi, "psi", "9.3.5.4.2", `h/t is ${f2(h / u.nominalThicknessIn)}, so the mid-height stress stays within ${limit}f'm.`));

  const area = (as * m.fyPsi + pMid) / (0.8 * m.fmPsi);
  const a = depthFor(area, b, bw, u.faceShellIn, t);
  const c = a / 0.8;
  if (!Number.isFinite(a) || c >= d) return { refused: "The bars would not reach yield: the section is controlled by compression, which this check does not cover." };
  const steelStrain = (EMU * (d - c)) / c;
  if (steelStrain < m.fyPsi / ES) return { refused: "The bars would not reach yield: the section is controlled by compression, which this check does not cover." };
  // The 2022 factor falls with the bar's strain, taken at the axial load over that factor.
  let phiF: number = PHI.flexure;
  if (rules.flexurePhi === "strain") {
    for (let k = 0; k < 40; k++) {
      const cu = depthFor((as * m.fyPsi + pMid / phiF) / (0.8 * m.fmPsi), b, bw, u.faceShellIn, t) / 0.8;
      const strain = cu < d ? (EMU * (d - cu)) / cu : 0;
      if (strain <= m.fyPsi / ES) return { refused: "The bars would not reach yield: the section is controlled by compression, which this check does not cover." };
      phiF = Math.min(phiF, strainPhi(strain, m.fyPsi));
    }
    const cb = (d * EMU) / (EMU + m.fyPsi / ES);
    const pBal = 0.8 * m.fmPsi * block(0.8 * cb, b, bw, u.faceShellIn, t).area - as * m.fyPsi;
    checks.push(upTo("axial_balance", "Axial load against the balanced point", "strength", pMid, 0.65 * pBal, "lbf", "9.1.4", "At most 0.65 of the axial load that yields the bar as the masonry crushes."));
    values["phi"] = phiF;
  }
  const comp = block(a, b, bw, u.faceShellIn, t);
  // About the centre of the wall, where the axial load acts.
  const mn = 0.8 * m.fmPsi * comp.area * (t / 2 - comp.arm) + as * m.fyPsi * (d - t / 2);
  const asEff = as + (pMid * (t / (2 * d))) / m.fyPsi;
  const steelI = edition === "2022" ? n * as * (d - c) ** 2 + (n * pMid * (t / 2 - c) ** 2) / m.fyPsi : n * asEff * (d - c) ** 2;
  const icr = Math.min(s.netInertiaIn4, steelI + (b * c ** 3 - (c > u.faceShellIn ? (b - bw) * (c - u.faceShellIn) ** 3 : 0)) / 3);
  const mcr = m.ruptureFrPsi === undefined ? null : m.ruptureFrPsi * s.netModulusIn3;
  /** Mid-height deflection and moment with the axial load acting on the deflected shape, 9.3.5.4. */
  const second = (w: number, p: number, pTop: number): { moment: number; delta: number } | null => {
    const first = (w * (h * h)) / 8 / 12 + (pTop * i.eccentricityIn) / 2;
    const ku = (5 * h * h) / (48 * em * s.netInertiaIn4), kc = (5 * h * h) / (48 * em * icr);
    const un = 1 - p * ku;
    if (un > 0 && mcr !== null && first / un <= mcr) return { moment: first / un, delta: (first / un) * ku };
    const cr = 1 - p * kc;
    if (cr <= 0) return null;
    const known = mcr ?? 0;
    const moment = (first + p * (known * ku - known * kc)) / cr;
    return { moment, delta: known * ku + (moment - known) * kc };
  };
  const got = second(i.transversePsf, pMid, i.axialPlf);
  values["aIn"] = a; values["cIn"] = c; values["icrIn4"] = icr; values["mnInLb"] = mn;
  if (mcr !== null) values["mcrInLb"] = mcr;
  const basis = mcr === null ? "No modulus of rupture is stated, so the wall is taken as cracked throughout, which gives more deflection." : `Cracking moment ${f0(mcr / 12)} lb-ft.`;
  if (!got) checks.push({ ...open("flexure", "Out-of-plane bending with axial load", "strength", "lbf.ft", "9.3.5.4", "The wall is unstable: the axial load on its deflected shape grows without limit."), status: "over" });
  else {
    values["muInLb"] = got.moment; values["deltaUIn"] = got.delta;
    checks.push(upTo("flexure", "Out-of-plane bending with axial load", "strength", got.moment / 12, (phiF * mn) / 12, "lbf.ft", "9.3.5.2 and 9.3.5.4", `Mid-height, ${f0(pMid)} lb axial, moment grown by the ${f2(got.delta)} in deflection. a ${f2(a)} in, As ${f2(as)} in2 per foot over a ${f2(beff)} in compression width. ${basis}`));
  }
  const vu = i.transversePsf * (i.heightFt / 2) + (i.axialPlf * i.eccentricityIn) / h;
  const gammaG = i.grout === "solid" ? 1 : rules.partGrouted;
  // The 2022 edition takes the shear area to the bar. Beside the grouted cells nothing is counted.
  const anv = edition === "2022" ? bw * d : s.netAreaIn2;
  const vn = Math.min(2.25 * anv * Math.sqrt(m.fmPsi) + 0.25 * i.axialPlf, 4 * anv * Math.sqrt(m.fmPsi)) * gammaG;
  checks.push(upTo("shear", "Out-of-plane shear", "strength", vu, PHI.shear * vn, "lbf", "9.3.4.1.2", `Masonry alone, with Mu/(Vu dv) taken as 1.0${gammaG < 1 ? ` and the ${gammaG} factor for partly grouted walls applied, though the standard asks it of shear walls only` : ""}.`));

  if (rules.mostSteel === "seismic") { /* Out of plane the 2022 edition has no such limit: its factor falls instead. */ }
  else if (i.ductilityAxialPlf === undefined) checks.push(open("max_steel", "Most flexural reinforcement", "strength", "in2", "9.3.3.2", "State the axial load from D + 0.75L + 0.525QE."));
  else {
    const cMax = (d * EMU) / (EMU + (1.5 * m.fyPsi) / ES);
    const most = Math.max(0, (0.8 * m.fmPsi * block(0.8 * cMax, b, bw, u.faceShellIn, t).area - i.ductilityAxialPlf) / m.fyPsi);
    checks.push(upTo("max_steel", "Most flexural reinforcement", "strength", as, most, "in2", "9.3.3.2", `Per foot, with the bar at 1.5 times its yield strain and ${f0(i.ductilityAxialPlf)} lb of axial load.`));
  }
  if (!i.service) checks.push(open("deflection", "Service deflection at mid-height", "service", "in", "9.3.5.5", "State the service loads."));
  else {
    const p = i.service.axialPlf + i.service.wallPsf * (i.heightFt / 2);
    const g = second(i.service.transversePsf, p, i.service.axialPlf);
    checks.push(g ? upTo("deflection", "Service deflection at mid-height", "service", g.delta, 0.007 * h, "in", "9.3.5.5", `At most 0.007h. ${basis}`)
      : { ...open("deflection", "Service deflection at mid-height", "service", "in", "9.3.5.5", "Unstable under the service loads."), status: "over" });
  }
  checks.push(...barDetailing("Vertical bars", bar, u, m, 1, i.lapIn, Math.min(d, t - d) - bar.diameterIn / 2, edition));
  return done(checks, values);
}

export const masonryShearWallSchema = z.strictObject({
  /** The edition of TMS 402 on record. Left out: 2016. */
  edition: masonryEditionSchema.optional(),
  unit: masonryUnitSchema,
  material: masonryMaterialSchema,
  grout: z.enum(["solid", "partial"]),
  lengthIn: pos.min(16).max(2400),
  heightFt: pos.max(60),
  /** Vertical bars from one end of the segment, each in its grouted cell. */
  bars: z.array(z.strictObject({ atIn: non, size: barSizeSchema })).min(1).max(150),
  horizontal: z.strictObject({
    size: barSizeSchema, count: z.number().int().min(1).max(2).default(1),
    /** The greatest height with no bar in it, from the base to the top of the wall. Not the spacing of the bars that are there. */
    spacingIn: pos.min(4).max(720),
    /** From the highest bar to the top of the wall. */
    fromTopIn: non.optional(),
    /** Hooked round the end bars, or turned into a crossing wall and developed there. Left out: not stated. */
    hooked: z.boolean().optional(),
  }).optional(),
  /** Factored, on the whole segment, at its base. */
  axialLb: non, shearLb: pos, momentLbFt: non,
  /** Axial load for the most-reinforcement limit, D + 0.75L + 0.525QE. */
  ductilityAxialLb: non.optional(),
  type: z.enum(["ordinary", "intermediate", "special"]),
  /** Coefficient of friction at the base for the interface as built, chosen by the engineer. */
  frictionMu: pos.max(1).optional(),
  combination: words,
  loadSource: words,
});
export type MasonryShearWallInput = z.input<typeof masonryShearWallSchema>;
export type MasonryShearWallParsed = z.output<typeof masonryShearWallSchema>;

/** The prescriptive bars of the declared wall type, 7.3.2, the same for both methods. `bars` run from one end of the segment. */
export function prescriptiveBars(i: Pick<MasonryShearWallParsed, "type" | "lengthIn" | "heightFt" | "horizontal"> & { readonly thicknessIn: number }, bars: readonly { readonly at: number; readonly bar: Rebar }[]): MasonryCheck[] {
  const checks: MasonryCheck[] = [];
  const { lengthIn: lw, thicknessIn: t } = i;
  const [first, last] = [bars[0], bars[bars.length - 1]];
  const hBar = i.horizontal ? rebarOf(i.horizontal.size) : null;
  if (!first || !last) return checks;
  const gaps = bars.slice(1).map((r, k) => r.at - (bars[k]?.at ?? 0));
  const widest = gaps.length ? Math.max(...gaps) : lw;
  const most = i.type === "ordinary" ? 120 : i.type === "intermediate" ? 48 : Math.min(48, lw / 3, (i.heightFt * 12) / 3);
  const at = i.type === "ordinary" ? "7.3.2.4" : i.type === "intermediate" ? "7.3.2.5" : "7.3.2.6";
  checks.push(upTo("vertical_spacing", "Vertical bar spacing for the wall type", "detailing", widest, most, "in", at, `A ${i.type} reinforced shear wall, as declared.`));
  checks.push(upTo("end_bars", "Bars near each end of the segment", "detailing", Math.max(first.at, lw - last.at), 8, "in", "7.3.2.3.1", "Within 8 in of the ends."));
  checks.push(upTo("least_vertical", "Vertical bars at least No. 4", "detailing", 0.2, Math.min(...bars.map((r) => r.bar.areaIn2)), "in2", "7.3.2.3.1", "The least bar area anywhere in the segment."));
  if (!i.horizontal || !hBar) checks.push(open("horizontal_spacing", "Horizontal bars for the wall type", "detailing", "in", at, "No horizontal bars are stated."));
  else {
    checks.push(upTo("horizontal_spacing", "Horizontal bar spacing for the wall type", "detailing", i.horizontal.spacingIn, i.type === "special" ? most : 120, "in", at, "The greatest height with no bar, base and top of the wall included."));
    checks.push(upTo("least_horizontal", "Horizontal bars at least 0.2 in2", "detailing", 0.2, hBar.areaIn2 * i.horizontal.count, "in2", "7.3.2.3.1", "Bars in one bond beam."));
    checks.push(i.horizontal.fromTopIn === undefined ? open("top_bar", "A horizontal bar near the top of the wall", "detailing", "in", "7.3.2.3.1", "State how far the highest bar is from the top of the wall.")
      : upTo("top_bar", "A horizontal bar near the top of the wall", "detailing", i.horizontal.fromTopIn, 16, "in", "7.3.2.3.1", "Within 16 in of the top."));
    if (i.type === "special") {
      const rhoV = bars.reduce((sum, r) => sum + r.bar.areaIn2, 0) / (lw * t);
      const rhoH = (hBar.areaIn2 * i.horizontal.count) / (i.horizontal.spacingIn * t);
      checks.push(upTo("least_each", "Least reinforcement each way", "detailing", 0.0007, Math.min(rhoV, rhoH), "1", at, "Area over gross area."));
      checks.push(upTo("least_sum", "Least reinforcement both ways together", "detailing", 0.002, rhoV + rhoH, "1", at, "Area over gross area."));
      checks.push(upTo("vertical_third", "Vertical bars at least a third of the shear bars", "detailing", rhoH / 3, rhoV, "1", at, "Area over gross area."));
    }
  }
  return checks;
}

/** One rectangular segment resisting load along its length: 9.3.4.1, 9.3.6 and the prescriptive bars of 7.3.2. */
export const checkMasonryShearWall = (i: MasonryShearWallParsed): MasonryResult | { readonly refused: string } => inEdition(masonryShearWallChecks(i), editionOf(i.edition));
function masonryShearWallChecks(i: MasonryShearWallParsed): MasonryResult | { readonly refused: string } {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition];
  const u = i.unit, m = i.material, lw = i.lengthIn;
  const bars: { at: number; bar: Rebar }[] = [];
  for (const r of i.bars) {
    const bar = rebarOf(r.size);
    if (!bar || r.atIn > lw) return { refused: `Bar No. ${r.size} at ${r.atIn} in is not a bar in this ${lw} in segment.` };
    bars.push({ at: r.atIn, bar });
  }
  bars.sort((a, b) => a.at - b.at);
  const first = bars[0], last = bars[bars.length - 1];
  if (!first || !last) return { refused: "State the segment's vertical bars." };
  const t = u.nominalThicknessIn - 0.375;
  const cell = cellSize(u);
  const half = (cell.alongIn + 2 * u.webIn) / 2;
  const cells = bars.map((b) => [Math.max(0, b.at - half), Math.min(lw, b.at + half)] as const);
  /** Compression area within x of one end: the shells, and the cores of the grouted cells. */
  const areaTo = (x: number, flip: boolean): { area: number; moment: number } => {
    if (i.grout === "solid") return { area: t * x, moment: (t * x * x) / 2 };
    const shells = 2 * u.faceShellIn;
    let area = shells * x, moment = (shells * x * x) / 2;
    for (const [p, q] of cells) {
      const [from, to] = flip ? [lw - q, lw - p] : [p, q];
      const end = Math.min(to, x);
      if (end > from) { area += (end - from) * cell.acrossIn; moment += ((end * end - from * from) / 2) * cell.acrossIn; }
    }
    return { area, moment };
  };
  const an = areaTo(lw, false).area;
  /** Moment strength about mid-length at an axial load, with one end in compression. Bars in compression are not counted. */
  const strengthAt = (p: number, flip: boolean): { mn: number; c: number } | null => {
    const axial = (c: number) => {
      const steel = bars.reduce((sum, b) => { const x = flip ? lw - b.at : b.at; const e = (EMU * (x - c)) / c; return e > 0 ? sum + b.bar.areaIn2 * Math.min(m.fyPsi, ES * e) : sum; }, 0);
      return 0.8 * m.fmPsi * areaTo(Math.min(lw, 0.8 * c), flip).area - steel;
    };
    let lo = 1e-3, hi = 1.25 * lw;
    if (axial(hi) < p) return null;
    for (let k = 0; k < 80; k++) { const mid = (lo + hi) / 2; if (axial(mid) < p) lo = mid; else hi = mid; }
    const c = hi;
    const comp = areaTo(Math.min(lw, 0.8 * c), flip);
    let mn = 0.8 * m.fmPsi * (comp.area * (lw / 2) - comp.moment);
    for (const b of bars) { const x = flip ? lw - b.at : b.at; const e = (EMU * (x - c)) / c; if (e > 0) mn += b.bar.areaIn2 * Math.min(m.fyPsi, ES * e) * (x - lw / 2); }
    return { mn, c };
  };
  const sides = [strengthAt(i.axialLb, false), strengthAt(i.axialLb, true)];
  const checks: MasonryCheck[] = [];
  const values: Record<string, number> = { netAreaIn2: an };
  const s = masonrySection(u, i.grout === "solid" ? "solid" : Math.max(8, lw / bars.length));
  const hr = (i.heightFt * 12) / s.radiusIn;
  const slender = hr <= 99 ? 1 - (hr / 140) ** 2 : (70 / hr) ** 2;
  checks.push(upTo("axial", "Axial load", "strength", i.axialLb, (edition === "2022" ? 0.65 : PHI.flexure) * 0.8 * 0.8 * m.fmPsi * an * slender, "lbf", "9.3.4.1.1", `Between floors, h/r ${f2(hr)}. Untied bars are not counted in compression.`));
  const [a, b] = sides;
  /** The 2022 factor, from the far bar's strain at the axial load over that factor, with one end in compression. */
  const phiAt = (flip: boolean): number => {
    let phi: number = PHI.flexure;
    const dt = flip ? lw - first.at : last.at;
    if (rules.flexurePhi === "strain") for (let k = 0; k < 20; k++) { const c = strengthAt(i.axialLb / phi, flip)?.c ?? Infinity; phi = Math.min(phi, strainPhi((EMU * (dt - c)) / c, m.fyPsi)); }
    return phi;
  };
  if (!a || !b) checks.push({ ...open("flexure", "In-plane bending with axial load", "strength", "lbf.ft", "9.3.4.1.1", "The axial load is more than the section carries."), status: "over" });
  else {
    const [pa, pb] = [phiAt(false), phiAt(true)];
    const weak = a.mn * pa <= b.mn * pb ? a : b, phi = weak === a ? pa : pb;
    if (rules.flexurePhi === "strain") {
      values["phi"] = phi;
      const balance = Math.min(...[false, true].map((flip) => {
        const dt = flip ? lw - first.at : last.at, c = (dt * EMU) / (EMU + m.fyPsi / ES);
        const steel = bars.reduce((sum, r) => { const x = flip ? lw - r.at : r.at; const e = (EMU * (x - c)) / c; return e > 0 ? sum + r.bar.areaIn2 * Math.min(m.fyPsi, ES * e) : sum; }, 0);
        return 0.8 * m.fmPsi * areaTo(0.8 * c, flip).area - steel;
      }));
      if (phi > 0.65) checks.push(upTo("axial_balance", "Axial load against the balanced point", "strength", i.axialLb, 0.65 * balance, "lbf", "9.1.4", "At most 0.65 of the axial load that yields the far bar as the masonry crushes."));
    }
    values["cIn"] = weak.c; values["mnLbFt"] = weak.mn / 12;
    checks.push(upTo("flexure", "In-plane bending with axial load", "strength", i.momentLbFt, (phi * weak.mn) / 12, "lbf.ft", "9.3.4.1.1", `Strain compatibility over every bar, weaker end in compression, neutral axis ${f2(weak.c)} in.`));
  }
  const dv = lw;
  const ratio = (i.momentLbFt * 12) / (i.shearLb * dv);
  const mv = Math.min(1, ratio);
  const root = Math.sqrt(m.fmPsi);
  const gammaG = i.grout === "solid" ? 1 : rules.partGrouted;
  const vnm = (4 - 1.75 * mv) * an * root + 0.25 * i.axialLb;
  const hBar = i.horizontal ? rebarOf(i.horizontal.size) : null;
  // A crack at 45 degrees rises by the segment's length. Bars further apart than that can miss it, so they count for nothing.
  const crossed = i.horizontal !== undefined && i.horizontal.spacingIn <= lw + 1e-6;
  const vns = i.horizontal && hBar && crossed ? (0.5 * (hBar.areaIn2 * i.horizontal.count) * m.fyPsi * dv) / i.horizontal.spacingIn : 0;
  const cap = (mv <= 0.25 ? 6 : mv >= 1 ? 4 : 6 - ((mv - 0.25) / 0.75) * 2) * an * root * gammaG;
  const vn = Math.min((vnm + vns) * gammaG, cap);
  values["vnmLb"] = vnm; values["vnsLb"] = vns; values["vnLb"] = vn;
  checks.push(upTo("shear", "In-plane shear", "strength", i.shearLb, PHI.shear * vn, "lbf", "9.3.4.1.2", `Masonry ${f0(vnm)} lb and horizontal bars ${f0(vns)} lb, times ${gammaG}, capped at ${f0(cap)} lb. Mu/(Vu dv) ${f2(ratio)}.${i.horizontal && !crossed ? ` The horizontal bars leave ${f2(i.horizontal.spacingIn)} in of height with none, more than the segment is long, so they are not counted.` : ""}`));
  // A bar that carries shear is hooked at its ends, 6.1.7.1. On a special wall every shear bar is, 7.3.2.6(d).
  const alone = PHI.shear * Math.min(vnm * gammaG, cap);
  // The 2022 edition asks it of special walls only.
  if (vns > 0 && (i.type === "special" || (edition !== "2022" && i.shearLb > alone)) && i.horizontal?.hooked !== true) {
    checks.push({ ...open("shear_hooks", "Hooks on the shear bars", "detailing", "1", i.type === "special" ? "7.3.2.6(d)" : "6.1.7.1", i.horizontal?.hooked === false ? "The bars are counted in shear and end straight. Hook them round the end bars, or turn them into the crossing wall." : "The bars are counted in shear. State that they are hooked round the end bars, or turned into the crossing wall."), ...(i.horizontal?.hooked === false ? { status: "over" as const } : {}) });
  }
  if (i.type === "special" && edition === "2022") checks.push(open("capacity_shear", "Shear at 1.25 times the bending strength", "strength", "lbf", "7.3.2.6.1.1", "The 2022 edition's rule for a special wall's design shear could not be compared with a public source. It is not worked out here."));
  else if (i.type === "special") {
    if (!a || !b || i.momentLbFt <= 0) checks.push(open("capacity_shear", "Shear at 1.25 times the bending strength", "strength", "lbf", "7.3.2.6.1.1", "State the moment that goes with the shear."));
    else {
      // The stronger end in compression gives the greater shear. Or the nominal strength is 2.5 times the shear applied.
      const strong = Math.max(a.mn, b.mn) / 12;
      const develop = (1.25 * strong * i.shearLb) / i.momentLbFt;
      const byCapacity = develop / (PHI.shear * vn), byCeiling = (2.5 * i.shearLb) / vn;
      checks.push(byCapacity <= byCeiling
        ? upTo("capacity_shear", "Shear at 1.25 times the bending strength", "strength", develop, PHI.shear * vn, "lbf", "7.3.2.6.1.1", `The shear that goes with 1.25 times a nominal moment of ${f0(strong)} lb-ft.`)
        : upTo("capacity_shear", "Shear at 1.25 times the bending strength", "strength", 2.5 * i.shearLb, vn, "lbf", "7.3.2.6.1.1", `Nominal strength against 2.5 times the shear applied, the lesser of the two. Shear is then likely to govern how the wall fails.`));
    }
  }

  if (rules.slidingHigh === null) checks.push(open("sliding", "Sliding at the base", "strength", "lbf", "9.3.6", "The 2013 edition gives no shear friction rule, and a later one is not used in its place. Work it out apart from this."));
  else if (i.frictionMu === undefined) checks.push(open("sliding", "Sliding at the base", "strength", "lbf", "9.3.6.5", "State the coefficient of friction for the base as built."));
  else {
    const steel = bars.reduce((sum, r) => sum + r.bar.areaIn2, 0);
    const low = i.frictionMu * (steel * m.fyPsi + i.axialLb);
    // At Mu/(Vu dv) of 1.0 and more only the compression zone counts.
    const weakC = Math.min(a?.c ?? 0, b?.c ?? 0);
    const anc = Math.min(areaTo(Math.min(lw, weakC), false).area, areaTo(Math.min(lw, weakC), true).area);
    const high = rules.slidingHigh === "clamping" ? 0.65 * (0.75 * steel * m.fyPsi + i.axialLb) : 0.42 * m.fmPsi * anc;
    const vnf = ratio <= 0.5 ? low : ratio >= 1 ? high : low + ((ratio - 0.5) / 0.5) * (high - low);
    checks.push(upTo("sliding", "Sliding at the base", "strength", i.shearLb, PHI.shear * vnf, "lbf", "9.3.6.5", `Shear friction with a coefficient of ${i.frictionMu}. The bars must be developed on both sides of the joint.`));
  }
  if (rules.mostSteel === "seismic" && i.type === "ordinary") { /* The 2022 edition asks it of intermediate and special walls only. */ }
  else if (i.ductilityAxialLb === undefined) checks.push(open("max_steel", "Most flexural reinforcement", "strength", "lbf", "9.3.3.2", "State the axial load from D + 0.75L + 0.525QE."));
  else {
    const alpha = ratio >= 1 ? { ordinary: 1.5, intermediate: 3, special: 4 }[i.type] : 1.5;
    const least = Math.min(...[false, true].map((flip) => {
      const dMax = flip ? lw - first.at : last.at;
      const c = (dMax * EMU) / (EMU + (alpha * m.fyPsi) / ES);
      const steel = bars.reduce((sum, r) => { const x = flip ? lw - r.at : r.at; const e = (EMU * (x - c)) / c; return e > 0 ? sum + r.bar.areaIn2 * Math.min(m.fyPsi, ES * e) : sum; }, 0);
      return 0.8 * m.fmPsi * areaTo(0.8 * c, flip).area - steel;
    }));
    checks.push(least <= 0 ? { ...open("max_steel", "Most flexural reinforcement", "strength", "lbf", "9.3.3.2", `Too much steel: with the far bar at ${alpha} times yield strain the section can't balance any axial load.`), status: "over" }
      : upTo("max_steel", "Most flexural reinforcement", "strength", i.ductilityAxialLb, least, "lbf", "9.3.3.2", `The axial load the section balances with its far bar at ${alpha} times yield strain. Compression steel is not counted.`));
  }

  checks.push(...prescriptiveBars({ ...i, thicknessIn: t }, bars));
  return done(checks, values);
}

/** A lintel's reaction on the masonry under it, 9.1.4 and 9.1.8. Only grouted cells are counted. */
function bearingUnder(reactionLb: number, thicknessIn: number, bearingIn: number, groutedIn: number | undefined, fmPsi: number): MasonryCheck {
  const long = Math.min(bearingIn, groutedIn ?? bearingIn);
  if (long <= 0) return open("bearing", "Bearing under each end", "strength", "psi", "9.1.4 and 9.1.8", "No cell under the lintel's ends is grouted. Bearing on hollow units is not covered.");
  return upTo("bearing", "Bearing under each end", "strength", reactionLb / (thicknessIn * long), PHI.bearing * 0.8 * fmPsi, "psi", "9.1.4 and 9.1.8", `Spread evenly over ${f2(long)} in of grouted masonry.`);
}

export interface PrecastLintelInput { readonly unit: z.output<typeof masonryUnitSchema>; readonly material: MasonryMaterial; readonly clearSpanIn: number; readonly bearingIn: number; readonly groutedBearingIn?: number; readonly uniformPlf: number; /** Factored, for this span and bearing, as its maker states it. */ readonly capacityPlf?: number | undefined; readonly source: string }
/** A precast lintel: its own strength is its maker's to state, and only its bearing is worked out here. */
export function checkPrecastLintel(i: PrecastLintelInput): MasonryResult {
  const reaction = (i.uniformPlf / 12) * (i.clearSpanIn / 2 + i.bearingIn);
  return done([
    i.capacityPlf === undefined ? open("maker", "The maker's stated strength", "strength", "lbf", "9.3.4.2", `Not masonry, so not worked out here. State the factored load its maker allows on this span (${i.source}).`)
      : { ...upTo("maker", "The maker's stated strength, lb per ft", "strength", i.uniformPlf, i.capacityPlf, "lbf", "9.3.4.2", `As stated: ${i.source}.`), clause: "Maker's data" },
    bearingUnder(reaction, i.unit.nominalThicknessIn - 0.375, i.bearingIn, i.groutedBearingIn, i.material.fmPsi),
    upTo("bearing_length", "Bearing length", "detailing", 4, i.bearingIn, "in", "5.2.1.3", "At least 4 in along the span."),
  ], { reactionLb: reaction });
}

/** Dowels lapped with the wall's bars, 6.1.6.1.1. How they hold in what is underneath belongs to its concrete. */
export function checkMasonryDowels(i: { readonly unit: z.output<typeof masonryUnitSchema>; readonly material: MasonryMaterial; readonly bar: number; readonly dowel: number; readonly projectIn: number; readonly edition?: string }): MasonryResult | { readonly refused: string } {
  const [bar, dowel] = [rebarOf(i.bar), rebarOf(i.dowel)];
  if (!bar || !dowel) return { refused: `No. ${bar ? i.dowel : i.bar} is not a bar size.` };
  const larger = dowel.diameterIn > bar.diameterIn ? dowel : bar;
  const cover = (i.unit.nominalThicknessIn - 0.375 - larger.diameterIn) / 2;
  return inEdition(done([
    upTo("dowel_lap", "Dowels: lap with the wall's bars", "detailing", masonryDevelopmentIn(larger, i.material.fyPsi, i.material.fmPsi, cover), i.projectIn, "in", "6.1.6.1.1", `Least lap by Eq. 6-1 for the larger bar with ${f2(cover)} in of cover, against the dowel's height over the base.`),
    upTo("dowel_area", "Dowels: area against the bars they lap", "detailing", bar.areaIn2, dowel.areaIn2, "in2", "9.3.6.5", "So that sliding at the base can count the wall's bars on both sides of the joint."),
  ], {}), editionOf(i.edition));
}

export const masonryLintelSchema = z.strictObject({
  /** The edition of TMS 402 on record. Left out: 2016. */
  edition: masonryEditionSchema.optional(),
  unit: masonryUnitSchema,
  material: masonryMaterialSchema,
  /** Clear opening, the lintel's whole depth, and the depth to its tension bars. */
  clearSpanIn: pos.max(480), depthIn: pos.min(7).max(96), barDepthIn: pos,
  bar: barSizeSchema, count: z.number().int().min(1).max(3),
  bearingIn: pos.max(48),
  /** Only where the bottom bars are lapped. Left out, they run in one piece. */
  lapIn: pos.max(120).optional(),
  /** Bearing with grouted cells under it, where that is less than the bearing. */
  groutedBearingIn: non.max(48).optional(),
  /** A 180 degree standard hook on each end of every bar. */
  hooked: z.boolean().optional(),
  /** One leg, hooked 180 degrees round a bar at the top and one at the bottom. `firstIn`: from the face of the support. `topBarDepthIn`: from the lintel's top to the top bars. */
  stirrups: z.strictObject({ size: barSizeSchema.max(5), spacingIn: pos.max(96), firstIn: pos.max(96), topBar: barSizeSchema, topBarDepthIn: pos.max(24) }).optional(),
  /** Clear of the bars' ends to the end of the lintel. */
  endCoverIn: pos.max(12).default(2),
  /** Factored, on its length, with its own weight and the masonry over it. No arching is assumed. */
  uniformPlf: pos,
  /** Between supports of the compression face. */
  lateralSupportIn: pos.max(480),
  service: z.strictObject({ uniformPlf: pos, spanOver: pos.min(100).max(2000) }).optional(),
  combination: words,
  loadSource: words,
});
export type MasonryLintelInput = z.input<typeof masonryLintelSchema>;
export type MasonryLintelParsed = z.output<typeof masonryLintelSchema>;

/** A solidly grouted lintel on simple supports: 5.2, 9.3.4.2. */
export const checkMasonryLintel = (i: MasonryLintelParsed): MasonryResult | { readonly refused: string } => inEdition(masonryLintelChecks(i), editionOf(i.edition));
function masonryLintelChecks(i: MasonryLintelParsed): MasonryResult | { readonly refused: string } {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition];
  const bar = rebarOf(i.bar);
  if (!bar) return { refused: `No. ${i.bar} is not a bar size.` };
  const m = i.material, b = i.unit.nominalThicknessIn - 0.375, d = i.barDepthIn, h = i.depthIn;
  if (d >= h) return { refused: `The bars are ${d} in down in a lintel ${h} in deep.` };
  const span = Math.min(i.clearSpanIn + h, i.clearSpanIn + i.bearingIn);
  if (i.clearSpanIn / h < 1) return { refused: "The lintel is at least as deep as its clear span: a deep beam, not covered." };
  const as = i.count * bar.areaIn2;
  const w = i.uniformPlf / 12;
  const mu = (w * span * span) / 8, vu = (w * i.clearSpanIn) / 2, reaction = w * (i.clearSpanIn / 2 + i.bearingIn);
  const a = (as * m.fyPsi) / (0.8 * m.fmPsi * b), c = a / 0.8;
  if (c >= d || (EMU * (d - c)) / c < m.fyPsi / ES) return { refused: "The bars would not reach yield: too much steel for this depth." };
  const mn = as * m.fyPsi * (d - a / 2);
  const checks: MasonryCheck[] = [upTo("flexure", "Bending", "strength", mu / 12, (PHI.flexure * mn) / 12, "lbf.ft", "9.3.4.2", `Simple span ${f2(span / 12)} ft (5.2.1.1), a ${f2(a)} in.`)];
  const vnm = 2.25 * b * d * Math.sqrt(m.fmPsi);
  const st = i.stirrups, stBar = st ? rebarOf(st.size) : null, topBar = st ? rebarOf(st.topBar) : null;
  if (!st || !stBar || !topBar) checks.push(upTo("shear", "Shear", "strength", vu, PHI.shear * vnm, "lbf", "9.3.4.1.2", "At the face of the support, masonry alone with Mu/(Vu dv) taken as 1.0. Stirrups are not counted."));
  else if (vu <= PHI.shear * vnm) checks.push(upTo("shear", "Shear", "strength", vu, PHI.shear * vnm, "lbf", "9.3.4.1.2 and 9.3.4.2.3", "At the face of the support. The masonry alone is enough, so the stirrups are not needed and not counted."));
  else {
    const vns = 0.5 * (stBar.areaIn2 / st.spacingIn) * m.fyPsi * d, most = 4 * b * d * Math.sqrt(m.fmPsi);
    checks.push(upTo("shear", "Shear", "strength", vu, PHI.shear * Math.min(vnm + vns, most), "lbf", "9.3.4.1.2", `At the face of the support, with Mu/(Vu dv) taken as 1.0. Masonry ${f0(vnm)} lb and stirrups ${f0(vns)} lb, capped at ${f0(most)} lb. The depth used is the bars' own, not the lintel's.`));
    checks.push(upTo("stirrup_area", "Stirrups: least area", "detailing", 0.0007 * b * st.spacingIn, stBar.areaIn2, "in2", "9.3.4.2.3", "0.0007 of the lintel's thickness times the spacing."));
    checks.push(upTo("stirrup_spacing", "Stirrups: spacing", "detailing", st.spacingIn, Math.min(h / 2, 48), "in", "9.3.4.2.3", "At most half of the lintel's depth and 48 in."));
    checks.push(upTo("stirrup_first", "Stirrups: the first from the support", "detailing", st.firstIn, h / 4, "in", "9.3.4.2.3", "At most a quarter of the lintel's depth."));
    checks.push(upTo("stirrup_hook", "Stirrups: hooks between the shells", "detailing", 8 * stBar.diameterIn, cellSize(i.unit).acrossIn, "in", "6.1.8", "A 180 degree hook, outside to outside."));
    checks.push(upTo("stirrup_bar", "Stirrups: hooks round the lintel's bars", "detailing", Math.max(bar.diameterIn, topBar.diameterIn), 6 * stBar.diameterIn, "in", "9.3.4.2.3", "The larger bar against the inside of the bend."));
    const ld = masonryDevelopmentIn(stBar, m.fyPsi, m.fmPsi, (b - stBar.diameterIn) / 2), ds = stBar.diameterIn;
    const room = Math.min(d / 2 + bar.diameterIn / 2 - 3 * ds, d / 2 - (st.topBarDepthIn - topBar.diameterIn / 2) - 3 * ds);
    checks.push(upTo("stirrup_anchorage", "Stirrups: length from mid-depth to each hook", "detailing", ld / 2, Math.max(0, room), "in", "6.1.7", `Half of a development length of ${f2(ld)} in, beside the hook. Mid-depth is half the depth to the bars.`));
  }
  checks.push(bearingUnder(reaction, b, i.bearingIn, i.groutedBearingIn, m.fmPsi));
  // From 2022 a beam is tension controlled: its bars 0.003 past their yield strain.
  const far = edition === "2022" ? m.fyPsi / ES + 0.003 : (1.5 * m.fyPsi) / ES;
  const most = (0.64 * m.fmPsi * b * ((d * EMU) / (EMU + far))) / m.fyPsi;
  checks.push(upTo("max_steel", "Most flexural reinforcement", "strength", as, most, "in2", "9.3.3.2", edition === "2022" ? "With the bars 0.003 past their yield strain." : "With the bars at 1.5 times their yield strain."));
  const ratio = mu / (PHI.flexure * mn);
  if (ratio <= 0.75) checks.push(upTo("min_steel", "Least flexural reinforcement", "strength", ((4 / 3) * mu) / 12, (PHI.flexure * mn) / 12, "lbf.ft", "9.3.4.2.2.3", "The bars are at least a third more than bending needs, so the cracking limit does not govern."));
  else if (m.ruptureFrPsi === undefined) checks.push(open("min_steel", "Least flexural reinforcement", "strength", "lbf.ft", "9.3.4.2.2.2", "State the modulus of rupture."));
  else checks.push(upTo("min_steel", "Least flexural reinforcement", "strength", (1.3 * m.ruptureFrPsi * b * h * h) / 6 / 12, mn / 12, "lbf.ft", "9.3.4.2.2.2", "Strength at least 1.3 times the cracking moment."));
  if (!i.service) checks.push(open("deflection", "Service deflection", "service", "in", "5.2.1.4", "State the service load and the span limit."));
  else if (m.ruptureFrPsi === undefined) checks.push(open("deflection", "Service deflection", "service", "in", "5.2.1.4", "State the modulus of rupture."));
  else {
    const em = emOf(m.fmPsi), n = ES / em, ws = i.service.uniformPlf / 12, ms = (ws * span * span) / 8;
    const ig = (b * h ** 3) / 12, mcr = (m.ruptureFrPsi * b * h * h) / 6;
    const rho = as / (b * d), k = Math.sqrt((n * rho) ** 2 + 2 * n * rho) - n * rho;
    const icr = (b * (k * d) ** 3) / 3 + n * as * (d - k * d) ** 2;
    const r = Math.min(1, mcr / ms) ** 3;
    const ie = Math.min(ig, ig * r + icr * (1 - r));
    checks.push(upTo("deflection", "Service deflection", "service", (5 * ws * span ** 4) / (384 * em * ie), span / i.service.spanOver, "in", "5.2.1.4", `Effective inertia ${f0(ie)} in4, limit span/${i.service.spanOver} as stated. Creep is not counted.`));
  }
  checks.push(upTo("bearing_length", "Bearing length", "detailing", 4, i.bearingIn, "in", "5.2.1.3", "At least 4 in along the span."));
  checks.push(upTo("lateral", "Support of the compression face", "detailing", i.lateralSupportIn, Math.min(32 * b, (120 * b * b) / d), "in", "5.2.1.2", "The lesser of 32b and 120b2/d."));
  const cover = Math.min(h - d, b / 2) - bar.diameterIn / 2;
  checks.push(...barDetailing("Lintel bars", bar, i.unit, m, i.count, i.lapIn, cover, edition).filter((x) => x.key !== "bar_area" && (x.key !== "lap" || i.lapIn !== undefined)));
  checks.push(upTo("bar_development", "Lintel bars: length each side of midspan", "detailing", masonryDevelopmentIn(bar, m.fyPsi, m.fmPsi, cover), i.clearSpanIn / 2 + i.bearingIn - i.endCoverIn + (i.hooked ? rules.hookDb(bar.size) * bar.diameterIn : 0), "in", i.hooked ? "6.1.5.1.1 and 6.1.5.1.3" : "6.1.5.1.1", `${i.hooked ? `Hooked bars, each hook counted as ${rules.hookDb(bar.size)} bar diameters,` : "Straight bars"} with ${f2(cover)} in of cover, developed from the greatest moment to their ends.`));
  // A hook lying flat is 8 bar diameters across, and stays inside the shells.
  if (i.hooked) checks.push(upTo("hook_fits", "Lintel hooks between the shells", "detailing", (bar.size <= 8 ? 8 : 10) * bar.diameterIn, cellSize(i.unit).acrossIn, "in", "6.1.8", "A flat 180 degree hook, outside to outside."));
  return done(checks, { spanIn: span, aIn: a, mnInLb: mn, reactionLb: reaction });
}
