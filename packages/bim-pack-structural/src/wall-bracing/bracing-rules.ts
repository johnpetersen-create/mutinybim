// SPDX-License-Identifier: Apache-2.0
import type { BracingMethod, WallBracingBasis, WallBracingLine, WallBracingStory } from "./wall-bracing-settings";

/**
 * IRC 2021 R602.10, the rules that are limits and factors: which table applies,
 * line spacing (Table R602.10.1.3), the adjustment factors of Tables
 * R602.10.3(2) and (4), and what a panel's length contributes (R602.10.5). The
 * required lengths of Tables R602.10.3(1) and (3) are the engineer's to read.
 * Pure: lengths in feet unless a name says otherwise.
 */

export type Sdc = WallBracingBasis["seismic"]["sdc"];
export const isSdcD = (sdc: Sdc): boolean => sdc === "D0" || sdc === "D1" || sdc === "D2";
/** Over this, bracing is not by R602.10 (Table R602.10.1.3). */
export const MAX_WIND_MPH = 140;
export const MAX_OFFSET_FT = 4;
export const MAX_FROM_END_FT = 10;
export const MAX_BETWEEN_PANELS_FT = 20;
export const MIN_TOTAL_IN = 48;

/** R602.10.3 items 1 to 4. */
export const seismicTableApplies = (b: WallBracingBasis): boolean => isSdcD(b.seismic.sdc) || (b.seismic.sdc === "C" && b.dwelling.kind === "townhouse");

/** The most spacing allowed, and the most without the seismic spacing factor. */
export function spacingLimit(b: WallBracingBasis): { readonly most: number; readonly unadjusted: number } {
  if (isSdcD(b.seismic.sdc)) return { most: 35, unadjusted: 25 };
  if (b.seismic.sdc === "C" && b.dwelling.kind === "townhouse") return { most: 50, unadjusted: 35 };
  return { most: 60, unadjusted: 60 };
}

export interface Factor { readonly what: string; readonly factor: number }
/** Straight between the rows, the first row's below it; null past the last. */
export function between(rows: readonly (readonly [number, number])[], v: number): number | null {
  const first = rows[0];
  if (!first || v <= first[0]) return first?.[1] ?? null;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1] as readonly [number, number];
    const b = rows[i] as readonly [number, number];
    if (v <= b[0] + 1e-9) return a[1] + ((b[1] - a[1]) * (v - a[0])) / (b[0] - a[0]);
  }
  return null;
}
const EXPOSURE = { B: [1, 1, 1], C: [1.2, 1.3, 1.4], D: [1.5, 1.6, 1.7] } as const;
const RIDGE: Record<WallBracingStory["supports"], readonly (readonly [number, number])[]> = {
  roof: [[5, 0.7], [10, 1], [15, 1.3], [20, 1.6]],
  roof_1_floor: [[5, 0.85], [10, 1], [15, 1.15], [20, 1.3]],
  roof_2_floors: [[5, 0.9], [10, 1], [15, 1.1]],
};
const HEIGHT = [[8, 0.9], [9, 0.95], [10, 1], [11, 1.05], [12, 1.1]] as const;
const SHEETS: readonly BracingMethod[] = ["DWB", "WSP", "SFB", "PBS", "PCP", "HPS"];
const uses = (methods: readonly BracingMethod[], of: readonly BracingMethod[]) => methods.some((m) => of.includes(m));

export interface FactorInput { readonly basis: WallBracingBasis; readonly story: WallBracingStory; readonly line: WallBracingLine; readonly methods: readonly BracingMethod[]; readonly stories: number; readonly linesInDirection: number; readonly spacingFt: number }
export type Factors = { readonly ok: true; readonly factors: readonly Factor[]; readonly product: number } | { readonly ok: false; readonly why: string };
const product = (factors: readonly Factor[]): Factors => ({ ok: true, factors, product: factors.reduce((p, f) => p * f.factor, 1) });

/** Table R602.10.3(2). */
export function windFactors(i: FactorInput): Factors {
  const { basis: b, story: s, line: l, methods: m } = i;
  const ridge = between(RIDGE[s.supports], s.eaveToRidgeFt);
  const height = between(HEIGHT, s.heightFt);
  if (ridge === null) return { ok: false, why: `an eave-to-ridge height of ${s.eaveToRidgeFt} ft is past Table R602.10.3(2)` };
  if (height === null) return { ok: false, why: `a ${s.heightFt} ft story is past Table R602.10.3(2), which stops at 12 ft` };
  const f: Factor[] = [
    { what: `exposure ${b.wind.exposure}, ${i.stories} stor${i.stories === 1 ? "y" : "ies"}`, factor: EXPOSURE[b.wind.exposure][Math.min(3, Math.max(1, i.stories)) - 1] ?? 1 },
    { what: `eave to ridge ${s.eaveToRidgeFt} ft`, factor: ridge },
    { what: `story height ${s.heightFt} ft`, factor: height },
    { what: `${i.linesInDirection} braced wall lines`, factor: i.linesInDirection <= 2 ? 1 : i.linesInDirection === 3 ? 1.3 : i.linesInDirection === 4 ? 1.45 : 1.6 },
  ];
  // The reduction is for these methods on every panel of a line in the top story; the increases are for any of them.
  if (l.holdDown800 && s.supports === "roof" && m.every((x) => SHEETS.includes(x))) f.push({ what: "800 lb hold-downs, top story", factor: 0.8 });
  if (!l.gypsumInside && uses(m, [...SHEETS, "CS-WSP"])) f.push({ what: "no gypsum board inside", factor: 1.4 });
  if (l.gypsumAt4In && m.every((x) => x === "GB")) f.push({ what: "gypsum fastened at 4 in", factor: 0.7 });
  if (!l.blocked && uses(m, ["WSP", "PBS", "CS-WSP"])) f.push({ what: "horizontal joints not blocked", factor: 2 });
  return product(f);
}

/** Table R602.10.3(4), less its veneer items: veneer above the first story is refused before this. */
export function seismicFactors(i: FactorInput): Factors {
  const { basis: b, story: s, line: l, methods: m } = i;
  if (s.heightFt > 12 + 1e-9) return { ok: false, why: `a ${s.heightFt} ft story is past Table R602.10.3(4), which stops at 12 ft` };
  if (!b.dead) return { ok: false, why: "state the wall and roof dead loads: Table R602.10.3(4) adjusts for them" };
  if (b.dead.wallPsf >= 15) return { ok: false, why: `walls of ${b.dead.wallPsf} psf are past Table R602.10.3(4), which is for less than 15 psf` };
  if (b.dead.roofPsf > 25) return { ok: false, why: `a ${b.dead.roofPsf} psf roof is past Table R602.10.3(4), which stops at 25 psf` };
  const f: Factor[] = [{ what: `story height ${s.heightFt} ft`, factor: s.heightFt > 10 ? 1.2 : 1 }];
  if (isSdcD(b.seismic.sdc) && i.spacingFt > 25) f.push({ what: `lines ${i.spacingFt.toFixed(1)} ft apart`, factor: i.spacingFt > 30 ? 1.4 : 1.2 });
  if (b.seismic.sdc === "C" && i.spacingFt > 35) f.push({ what: `lines ${i.spacingFt.toFixed(1)} ft apart`, factor: 1.43 });
  f.push({ what: `walls ${b.dead.wallPsf} psf`, factor: b.dead.wallPsf < 8 ? 0.85 : 1 });
  f.push({ what: `roof ${b.dead.roofPsf} psf`, factor: b.dead.roofPsf <= 15 ? 1 : s.supports === "roof" ? 1.2 : 1.1 });
  if (!l.gypsumInside && uses(m, [...SHEETS, "CS-WSP"])) f.push({ what: "no gypsum board inside", factor: 1.5 });
  if (!l.blocked && uses(m, ["WSP", "PBS", "CS-WSP"])) f.push({ what: "horizontal joints not blocked", factor: 2 });
  return product(f);
}

export interface PanelInput { readonly method: BracingMethod; readonly lengthIn: number; readonly wallHeightFt: number; readonly sdc: Sdc; readonly sides?: 1 | 2; readonly minPanelIn?: number }
export interface PanelCredit { readonly counted: boolean; readonly creditIn: number; readonly why: string | null;
  /** How many panels of the least length it holds: a solid 24 ft wall is one stretch and several panels. */
  readonly holds: number }
const LIB_MIN = [[8, 55], [9, 62], [10, 69]] as const;
const SHEET_MIN = [[8, 48], [10, 48], [11, 53], [12, 58]] as const;

/** R602.10.5 and R602.10.5.2: the length a panel counts for. */
export function panelCredit(p: PanelInput): PanelCredit {
  const no = (why: string): PanelCredit => ({ counted: false, creditIn: 0, why, holds: 0 });
  if (p.method === "CS-WSP") {
    if (p.minPanelIn === undefined) return no("state the least panel length for the opening beside it (Table R602.10.5)");
    return p.lengthIn < p.minPanelIn - 0.01 ? no(`${p.lengthIn.toFixed(1)} in long, under the ${p.minPanelIn} in the engineer read`) : { counted: true, creditIn: p.lengthIn, why: null, holds: Math.floor((p.lengthIn + 0.01) / p.minPanelIn) };
  }
  const least = between(p.method === "LIB" ? LIB_MIN : SHEET_MIN, p.wallHeightFt);
  if (least === null) return no(p.method === "LIB" ? "let-in bracing stops at 10 ft walls" : "Table R602.10.5 stops at 12 ft walls");
  const share = p.method === "GB" && p.sides !== 2 ? 0.5 : 1;
  if (p.lengthIn >= least - 0.01) return { counted: true, creditIn: p.lengthIn * share, why: share < 1 ? "gypsum on one side counts half" : null, holds: Math.floor((p.lengthIn + 0.01) / least) };
  // Table R602.10.5.2: 36 to 48 in panels of these methods, SDC A to C, walls to 9 ft.
  if (p.method !== "GB" && p.method !== "LIB" && !isSdcD(p.sdc) && p.lengthIn >= 36 - 0.01 && p.wallHeightFt <= 9 + 1e-9) {
    const at8 = between([[36, 27], [42, 36], [48, 48]], p.lengthIn);
    const at9 = p.lengthIn >= 42 - 0.01 ? between([[42, 36], [48, 48]], p.lengthIn) : null;
    const credit = p.wallHeightFt <= 8 + 1e-9 ? at8 : at9;
    if (credit !== null) return { counted: true, creditIn: Math.min(credit, p.lengthIn), why: "partial credit, Table R602.10.5.2", holds: 1 };
  }
  return no(`${p.lengthIn.toFixed(1)} in long, under the ${least.toFixed(0)} in least length`);
}
