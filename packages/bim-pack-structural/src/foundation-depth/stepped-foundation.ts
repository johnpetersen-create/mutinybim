// SPDX-License-Identifier: Apache-2.0

/**
 * A braced wall line on a foundation that steps, against IRC 2021 R602.11.2:
 * where the height from the foundation up to the floor above varies by more
 * than 4 ft along it, in Seismic Design Categories D0 to D2. Arithmetic only.
 */

const FT = 304.8;
export const STEP_RULE = { variesFt: 4, sillFt: 8, lapFt: 4, boltNearFt: 1, boltFarFt: 3 } as const;

export interface SteppedLineInput {
  /** From the top of the foundation to the floor above, at its highest and its lowest foundation, mm. */
  readonly leastHeightMm: number; readonly mostHeightMm: number;
  readonly seismicApplies: boolean | null;
  /** Length of sill bolted straight to the higher foundation, along the line. */
  readonly sillLengthMm: number;
  /** Its bolts, from the step. Null when none are laid out by this review. */
  readonly boltsFromStepMm: readonly number[] | null;
  /** How far the cripple wall's upper top plate laps along the higher foundation. */
  readonly lapFt: number | undefined;
  /** How the cripple wall below is braced by R602.10.10, or undefined. */
  readonly crippleBracing: string | undefined;
}
export interface SteppedItem { readonly key: string; readonly label: string; readonly status: "met" | "short" | "not_checked"; readonly why: string }
export interface SteppedLineRead { readonly status: "met" | "short" | "not_checked" | "not_applicable"; readonly variesMm: number; readonly items: readonly SteppedItem[]; readonly why: string }

export function checkSteppedLine(i: SteppedLineInput, say: (mm: number) => string): SteppedLineRead {
  const variesMm = i.mostHeightMm - i.leastHeightMm, over = variesMm > STEP_RULE.variesFt * FT + 0.5, head = `The height up to the floor varies by ${say(variesMm)}`;
  if (!over) return { status: "not_applicable", variesMm, items: [], why: `${head}, and the rule starts over 4 ft.` };
  if (i.seismicApplies === null) return { status: "not_checked", variesMm, items: [], why: `${head}. The rule goes by seismic design category, and none it covers is stated.` };
  if (!i.seismicApplies) return { status: "not_applicable", variesMm, items: [], why: `${head}. The rule is for Seismic Design Categories D0 to D2.` };
  const items: SteppedItem[] = [];
  const add = (key: string, label: string, ok: boolean | null, why: string) => { items.push({ key, label, status: ok === null ? "not_checked" : ok ? "met" : "short", why }); };
  add("sill", "Sill bolted straight to the foundation", i.sillLengthMm >= STEP_RULE.sillFt * FT - 0.5, `${say(i.sillLengthMm)} long; at least 8 ft along the line counts as braced.`);
  const bolts = i.boltsFromStepMm, near = bolts?.length ? Math.min(...bolts) : null;
  add("bolt", "Bolt beside the step", bolts === null || near === null ? null : bolts.some((b) => b >= STEP_RULE.boltNearFt * FT - 0.5 && b <= STEP_RULE.boltFarFt * FT + 0.5), near === null ? "No bolts are laid out in that sill. List it in anchors.walls." : `The nearest is ${say(near)} from the step; one has to stand 1 ft to 3 ft from it.`);
  add("lap", "Cripple wall's top plate lapped along the foundation", i.lapFt === undefined ? null : i.lapFt >= STEP_RULE.lapFt - 1e-6, i.lapFt === undefined ? "State lapFt: how far the upper top plate runs on along the foundation." : `${i.lapFt} ft stated; at least 4 ft.`);
  add("cripple", "Cripple wall braced", i.crippleBracing === undefined ? null : true, i.crippleBracing === undefined ? "State how the cripple wall is braced (R602.10.10). It isn't worked out here." : `As stated, not worked out here: ${i.crippleBracing}`);
  return { status: items.some((x) => x.status === "short") ? "short" : items.every((x) => x.status === "met") ? "met" : "not_checked", variesMm, items, why: `${head} (IRC 2021 R602.11.2).` };
}
