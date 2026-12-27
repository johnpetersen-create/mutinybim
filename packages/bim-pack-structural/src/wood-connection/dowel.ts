// SPDX-License-Identifier: Apache-2.0
/**
 * Dowel-type fasteners in wood by the 2018 NDS, chapter 12: the yield limit
 * equations, withdrawal, head pull-through and the group action factor. Pure
 * arithmetic in inches, pounds and psi. Every property (specific gravity,
 * bending yield strength, sizes) is an argument; nothing is looked up by
 * species or fastener name.
 *
 * Checked in the tests against the values AWC tabulates in Tables 12C, 12N
 * and 11.3.6A of the same edition.
 */

export type YieldMode = "Im" | "Is" | "II" | "IIIm" | "IIIs" | "IV";

/** Below this diameter one bearing strength serves every grain direction and the geometry factor is 1 (12.3.3, 12.5.1.1). */
export const SMALL_DOWEL_IN = 0.25;

/** Table 12.3.3's formulas, to the nearest 50 psi as the table prints them. `thetaDeg` is the angle between the load and the grain. */
export function dowelBearingStrength(g: number, diameterIn: number, thetaDeg: number): number {
  const near50 = (v: number) => Math.round(v / 50) * 50;
  if (diameterIn < SMALL_DOWEL_IN) return near50(16600 * g ** 1.84);
  const par = near50(11200 * g);
  const perp = near50((6100 * g ** 1.45) / Math.sqrt(diameterIn));
  const t = (thetaDeg * Math.PI) / 180;
  return (par * perp) / (par * Math.sin(t) ** 2 + perp * Math.cos(t) ** 2);
}

/** Rd, Table 12.3.1B. `nominalIn` separates a threaded fastener whose root is under 1/4 in. from a true small dowel (footnote 1). */
export function reductionTerm(mode: YieldMode, diameterIn: number, nominalIn: number, thetaMaxDeg: number): number {
  const kTheta = 1 + 0.25 * (thetaMaxDeg / 90);
  if (diameterIn < SMALL_DOWEL_IN) {
    const kd = diameterIn <= 0.17 ? 2.2 : 10 * diameterIn + 0.5;
    return nominalIn >= SMALL_DOWEL_IN ? kd * kTheta : kd;
  }
  return (mode === "Im" || mode === "Is" ? 4 : mode === "II" ? 3.6 : 3.2) * kTheta;
}

export interface YieldInput {
  readonly shear: "single" | "double";
  /** The diameter the equations use: the shank of a nail or a bolt clear of its threads, the root of a threaded fastener (12.3.7). */
  readonly diameterIn: number;
  readonly nominalIn: number;
  readonly fybPsi: number;
  readonly mainBearingIn: number;
  readonly sideBearingIn: number;
  readonly femPsi: number;
  readonly fesPsi: number;
  readonly thetaMaxDeg: number;
}

/** Reference lateral value Z of one fastener for every mode, Table 12.3.1A; the least governs. */
export function yieldValues(i: YieldInput): { readonly z: number; readonly mode: YieldMode; readonly all: Readonly<Partial<Record<YieldMode, number>>> } {
  const { diameterIn: d, fybPsi: fyb, mainBearingIn: lm, sideBearingIn: ls, femPsi: fem, fesPsi: fes } = i;
  const re = fem / fes;
  const rt = lm / ls;
  const rd = (m: YieldMode) => reductionTerm(m, d, i.nominalIn, i.thetaMaxDeg);
  const k1 = (Math.sqrt(re + 2 * re ** 2 * (1 + rt + rt ** 2) + rt ** 2 * re ** 3) - re * (1 + rt)) / (1 + re);
  const k2 = -1 + Math.sqrt(2 * (1 + re) + (2 * fyb * (1 + 2 * re) * d ** 2) / (3 * fem * lm ** 2));
  const k3 = -1 + Math.sqrt((2 * (1 + re)) / re + (2 * fyb * (2 + re) * d ** 2) / (3 * fem * ls ** 2));
  const planes = i.shear === "double" ? 2 : 1;
  const all: Partial<Record<YieldMode, number>> = {
    Im: (d * lm * fem) / rd("Im"),
    Is: (planes * d * ls * fes) / rd("Is"),
    ...(planes === 1 ? { II: (k1 * d * ls * fes) / rd("II"), IIIm: (k2 * d * lm * fem) / ((1 + 2 * re) * rd("IIIm")) } : {}),
    IIIs: (planes * k3 * d * ls * fem) / ((2 + re) * rd("IIIs")),
    IV: ((planes * d ** 2) / rd("IV")) * Math.sqrt((2 * fem * fyb) / (3 * (1 + re))),
  };
  let mode: YieldMode = "Im";
  let z = Infinity;
  for (const m of ["Im", "Is", "II", "IIIm", "IIIs", "IV"] as const) {
    const v = all[m];
    if (v !== undefined && v < z) { z = v; mode = m; }
  }
  return { z, mode, all };
}

export type FastenerType = "nail" | "wood_screw" | "lag_screw" | "bolt";

/** Reference withdrawal per inch of penetration, side grain: Eq. 12.2-1 (lag), 12.2-2 (wood screw), 12.2-3 (smooth nail). A bolt is not a withdrawal fastener. */
export function withdrawalPerInch(type: FastenerType, g: number, nominalIn: number): number | null {
  if (type === "nail") return 1380 * g ** 2.5 * nominalIn;
  if (type === "wood_screw") return 2850 * g ** 2 * nominalIn;
  if (type === "lag_screw") return 1800 * g ** 1.5 * nominalIn ** 0.75;
  return null;
}

/** Head pull-through of a round head through the side member, Eq. 12.2-6. */
export function headPullThrough(g: number, headIn: number, sideIn: number): number {
  return sideIn <= 2.5 * headIn ? 690 * Math.PI * headIn * g ** 2 * sideIn : 1725 * Math.PI * headIn ** 2 * g ** 2;
}

/** Group action factor Cg, Eq. 11.3-1. `stiffness` is E times gross area, in pounds; `n` fasteners in a row at `spacingIn`. */
export function groupActionFactor(i: { readonly n: number; readonly spacingIn: number; readonly diameterIn: number; readonly mainStiffness: number; readonly sideStiffness: number; readonly metalSide: boolean }): number {
  if (i.n <= 1 || i.diameterIn < SMALL_DOWEL_IN) return 1;
  const rea = Math.min(i.sideStiffness / i.mainStiffness, i.mainStiffness / i.sideStiffness);
  const gamma = (i.metalSide ? 270000 : 180000) * i.diameterIn ** 1.5;
  const u = 1 + ((gamma * i.spacingIn) / 2) * (1 / i.mainStiffness + 1 / i.sideStiffness);
  const m = u - Math.sqrt(u * u - 1);
  const n = i.n;
  return ((m * (1 - m ** (2 * n))) / (n * ((1 + rea * m ** n) * (1 + m) - 1 + m ** (2 * n)))) * ((1 + rea) / (1 - m));
}

/** Lateral and withdrawal together on one fastener (12.4). `alphaDeg` is the angle of the load to the wood surface. */
export function combinedValue(type: FastenerType, withdrawal: number, lateral: number, alphaDeg: number): number {
  const a = (alphaDeg * Math.PI) / 180;
  const c = type === "nail" ? Math.cos(a) : Math.cos(a) ** 2;
  const s = type === "nail" ? Math.sin(a) : Math.sin(a) ** 2;
  return (withdrawal * lateral) / (withdrawal * c + lateral * s);
}

/** What a distance or spacing gives the geometry factor: 1 at the full distance, in proportion down to the least allowed, null below it (12.5.1.2). */
export function geometryFactor(actual: number, least: number, full: number): number | null {
  if (actual < least - 1e-9) return null;
  return Math.min(1, actual / full);
}
