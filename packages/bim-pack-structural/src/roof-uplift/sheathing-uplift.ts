// SPDX-License-Identifier: Apache-2.0
import type { SheathingUplift, SolePlate } from "./roof-uplift-settings";
import { solePlateIssues } from "./sole-plate-detail";

/**
 * Wood structural panels that carry wind uplift and shear at the same time:
 * SDPWS 2021 4.4.1. The uplift goes from the upper top plate through the
 * panels' edge nails to the bottom plate, and through its bolts and plate
 * washers to the foundation. It is not gathered to the hold-downs.
 *
 * The nominal uplift is the engineer's, read from Table 4.4.1 or worked out
 * from the nails: those at the plate less those the shear needs, each a nail
 * resists one or the other (the 2015 Commentary's Example C4.4.1-1). Here it
 * is brought to the design level (divided by 2.0 for ASD, times 0.65 for
 * LRFD), adjusted for the framing's specific gravity and the plywood's
 * species as the table's footnotes say, and the section's construction rules
 * are checked one by one. None of the table is copied.
 *
 * Not covered: uplift-only walls (4.4.2), panels under 7/16 in., gypsum
 * between, other anchors than bolts at a foundation, and seismic.
 */
export interface SheathingResult {
  /** Design uplift, plf; null when it can't be had. */
  readonly plf: number | null;
  readonly how: string;
  /** Rules that are not met, or not said to be: any one, and the wall is not resolved. */
  readonly unmet: readonly string[];
}
const LEAST = 7 / 16, near = 1e-9;
/** The nominal uplift the stated nails make, plf: Example C4.4.1-1's arithmetic. */
export const nominalFromNails = (n: { readonly plateFt: number; readonly shearFt: number; readonly zLb: number; readonly cd: number }): number => Math.max(0, n.plateFt - n.shearFt) * n.zLb * n.cd * 2;

export function sheathingUplift(s: SheathingUplift, basis: "asd" | "strength", sole: SolePlate | undefined): SheathingResult {
  const unmet: string[] = [], need = (ok: boolean, message: string, section: string) => { if (!ok) unmet.push(`${message} (SDPWS 2021 ${section})`); };
  const factor = basis === "asd" ? 0.5 : 0.65, level = basis === "asd" ? "/ 2.0" : "x 0.65";
  need(s.thicknessIn >= LEAST - near, `its panels are ${s.thicknessIn} in. thick, under 7/16`, "4.4.1.2");
  need(s.rowSpacingIn >= 3 - near, `the nails in a row are ${s.rowSpacingIn} in. apart, closer than 3`, "4.4.1.1");
  // Table 4.4.1's own nailing: one row 3/4 in. from the edge, two rows at least 1/2.
  need(s.edgeIn >= (s.rows === 1 ? 0.75 : 0.5) - near, `the nails are ${s.edgeIn} in. from the panel's edge, under ${s.rows === 1 ? "3/4 for one row" : "1/2 for two"}`, "Table 4.4.1");
  need(s.g.value >= 0.42 - near, `framing of specific gravity ${s.g.value} is under the 0.42 the table's values are for`, "Table 4.4.1");
  need(s.top.upperPlate, "its top edge is not nailed to the upper top plate", "4.4.1.5");
  need(s.top.sameSide, "the ties from above are not on the panels' side, so they twist the top plate", "4.4.1.5");
  if (s.nails) need(Math.abs((s.rows * 12) / s.rowSpacingIn - s.nails.plateFt) < 0.01, `${s.rows} row${s.rows === 1 ? "" : "s"} at ${s.rowSpacingIn} in. is not ${s.nails.plateFt} nails a foot`, "4.4.1.1");
  if (s.base.to === "foundation") {
    const b = s.base, bolt = sole?.load === "through_plate" ? sole.bolt : undefined;
    if (!bolt) unmet.push("its bottom plate's bolts are not stated (solePlates, through_plate) (SDPWS 2021 4.4.1.6)");
    else {
      need(bolt.diaIn >= 0.5 - near, `its bolts are ${bolt.diaIn} in., under 1/2`, "Table 4.4.1.6");
      need(bolt.spacingIn <= b.maxSpacingIn + near, `its bolts are ${bolt.spacingIn} in. apart, over the ${b.maxSpacingIn} stated from the table`, "4.4.1.6");
      need(b.endMinIn >= 7 * bolt.diaIn - near, `a bolt is ${b.endMinIn} in. from a plate's end, under 7 diameters`, "4.4.1.6");
      need(b.endMaxIn <= Math.min(b.maxSpacingIn / 2, 12) + near, `a plate's last bolt is ${b.endMaxIn} in. from its end, over ${Math.min(b.maxSpacingIn / 2, 12)}`, "4.4.1.6");
    }
    for (const x of sole ? solePlateIssues(sole) : []) unmet.push(x);
  } else if (s.base.to === "common_member") need(s.base.spacingIn >= (s.base.rows === 1 ? 3 : 6) - near, `at the member both stories' panels meet on, the nails are ${s.base.spacingIn} in. apart, under ${s.base.rows === 1 ? "3 for one row" : "6 for two"}`, "4.4.1.7(1)");
  const nominal = s.nominal?.plf ?? (s.nails ? nominalFromNails(s.nails) : 0);
  if (!(nominal > 0)) return { plf: null, how: "no nails are left for uplift once the shear has its own", unmet };
  const over = typeof s.joints === "object" ? s.joints.blockedPlf : Infinity, species = s.nominal && s.panel === "plywood" && s.otherSpecies ? 0.9 : 1, heavy = s.nominal && s.g.value >= 0.49 - near ? 1.08 : 1;
  const least = Math.min(nominal, over);
  return {
    plf: least * factor * species * heavy, unmet,
    how: `SDPWS 2021 4.4.1: nominal ${Math.round(least)} plf${over < nominal ? " at a blocked joint" : ""} ${level}${heavy > 1 ? " x 1.08 for G" : ""}${species < 1 ? " x 0.90 for species" : ""}; ${s.nominal?.source ?? s.nails?.source ?? s.source}`,
  };
}
