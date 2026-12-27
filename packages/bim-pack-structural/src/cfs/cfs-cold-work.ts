// SPDX-License-Identifier: Apache-2.0
import { cfsFlats, cfsGross, type CfsShape } from "./cfs-section";
import { effectiveArea, effectiveBending, type CfsMaterial } from "./cfs-strength";

/**
 * The yield strength bending the sheet into shape adds, AISI S100 A3.3.2. It is
 * allowed only for a section that local buckling does not reduce at all, so
 * most wall studs get none.
 */
export interface ColdWork { readonly fyaKsi: number; readonly cornerFyKsi: number; readonly share: number }

export function coldWorkYield(s: CfsShape, m: CfsMaterial, use: "compression" | "bending"): ColdWork | { readonly refused: string } {
  const ratio = m.fuKsi / m.fyKsi;
  const bend = s.radiusIn / s.thicknessIn;
  if (ratio < 1.2) return { refused: `Fu over Fy is ${ratio.toFixed(2)}, under the 1.2 the rule needs` };
  if (bend > 7) return { refused: `the bends' R/t is ${bend.toFixed(1)}, over the 7 the rule allows` };
  if (!(bend > 0)) return { refused: "the bend radius is zero" };
  const f = cfsFlats(s);
  const corner = ((3.69 * ratio - 0.819 * ratio ** 2 - 1.79) * m.fyKsi) / bend ** (0.192 * ratio - 0.068);
  const corners = use === "compression" ? f.corners : f.corners / 2;
  // The whole section, or one flange with its bends and its lip. Counting the lip makes the corners' share smaller.
  const length = corners * f.arc + (use === "compression" ? f.web + 2 * f.flange + 2 * f.lip : f.flange + f.lip);
  const share = (corners * f.arc) / length;
  const fya = Math.min(m.fuKsi, share * corner + (1 - share) * m.fyKsi);
  if (fya <= m.fyKsi) return { refused: "the bends are no stronger than the sheet" };
  const gross = cfsGross(s);
  const whole = use === "compression"
    ? effectiveArea(s, fya) >= gross.areaIn2 * (1 - 1e-6)
    : effectiveBending(s, fya).ixIn4 >= gross.ixIn4 * (1 - 1e-6);
  if (!whole) return { refused: "local buckling reduces the section, and the rule is only for one it does not" };
  return { fyaKsi: fya, cornerFyKsi: corner, share };
}
