// SPDX-License-Identifier: Apache-2.0
import { cfsGross, type CfsShape } from "./cfs-section";
import { axialCompression, CFS_E, CFS_G, globalColumnStress, type CfsHole, type CfsMaterial } from "./cfs-strength";
import { midline } from "./cfs-weak-axis";

/**
 * Twist together with compression, or with bending both ways. S100-16 Section
 * H4 stops at bending with twist, so this is a rational analysis under Section
 * A1.2(c), used only where the engineer asks for it. Inches, kips and ksi.
 *
 * The demands are second order: the member's twist and sideways bow feed each
 * other, and each is grown to a bound no less than the coupled beam equations
 * give (`__tests__/cfs-twist-combined.test.ts` solves those by themselves).
 * The strengths are added in a straight line, as if every peak fell on the same
 * fiber.
 */

export interface TwistCombinedInput {
  /** 1.6 for ASD loads, 1 for LRFD: buckling does not scale with a load's factor. */
  readonly alpha: number;
  readonly axial: number;
  /** Strong-axis moment and the load across the web that twists the member, per inch. */
  readonly moment: number; readonly perIn: number; readonly offsetIn: number;
  readonly weakMoment: number; readonly weakSpanIn: number;
  readonly lxIn: number; readonly lyIn: number; readonly ltIn: number;
  readonly hole?: CfsHole;
}
export interface TwistDemand { readonly bimoment: number; readonly strong: number; readonly weak: number; readonly twistRad: number; /** What the twist is grown by. */ readonly grown: number }

/** Null where the load is past what the member can carry without buckling. */
export function twistDemand(s: CfsShape, i: TwistCombinedInput): TwistDemand | null {
  const g = cfsGross(s);
  const [ix, iy, cw, L] = [CFS_E * g.ixIn4, CFS_E * g.iyIn4, CFS_E * g.cwIn6, i.ltIn];
  // A row of holes leaves the warping stiffness nearly whole and lowers the other one, so that is left out.
  const gj = i.hole ? 0 : CFS_G * g.jIn4;
  const grow = (span: number, stiff: number) => 1 - (i.alpha * i.axial * span ** 2) / (Math.PI ** 2 * stiff);
  const [byStrong, byWeak] = [grow(i.lxIn, ix), grow(i.weakMoment > 0 ? Math.max(i.lyIn, i.weakSpanIn) : i.lyIn, iy)];
  if (byStrong <= 0 || byWeak <= 0) return null;
  const strong = i.moment / byStrong;
  const across = i.weakMoment / byWeak;
  // Torque per inch: the load off the shear center, the strong-axis moment on a bowed member, and the axial load off it.
  const torque = i.perIn * Math.abs(i.offsetIn + g.mIn) + i.alpha * (strong * across / iy + (i.axial * Math.abs(g.xoIn) * strong) / ix);
  const flat = (t: number) => {
    if (gj === 0) return { bimoment: (t * L ** 2) / 8, twist: (5 * t * L ** 4) / (384 * cw) };
    const a = Math.sqrt(cw / gj);
    const bimoment = t * a * a * (1 - 1 / Math.cosh(L / (2 * a)));
    return { bimoment, twist: ((t * L ** 2) / 8 - bimoment) / gj };
  };
  const twisting = gj + (Math.PI ** 2 * cw) / L ** 2;
  const ey = (Math.PI ** 2 * iy) / i.lyIn ** 2;
  const lateral = Math.sqrt(ey * twisting);
  const column = globalColumnStress(g, { lxIn: i.lxIn, lyIn: i.lyIn, ltIn: L }).fcreKsi * g.areaIn2 * (i.hole ? twisting / (CFS_G * g.jIn4 + twisting) : 1);
  // The load sits on the flange, above the shear center, and leans further as the member twists.
  const lean = flat((i.perIn * s.depthIn) / 2).twist;
  const left = 1 - i.alpha * (i.axial / column + strong / lateral + lean);
  if (left <= 0) return null;
  const first = flat(torque);
  const twistRad = first.twist / left;
  // Twisted, the axial load is off the shear center the other way too, which bends the strong axis a little more.
  const lifted = strong + (i.axial * Math.abs(g.xoIn) * twistRad) / byStrong;
  return { bimoment: first.bimoment / left, strong: lifted, weak: (across + lifted * twistRad) / left, twistRad, grown: 1 / left };
}

/** The most bimoment the section holds: yield at its worst corner, cut by what its plates lose to buckling when all of it is pressed. */
export function bimomentStrength(s: CfsShape, m: CfsMaterial, hole?: CfsHole): { readonly ok: true; readonly nominal: number; readonly kept: number } | { readonly ok: false; readonly reason: string } {
  const stub = axialCompression(s, m, { lxIn: 1, lyIn: 1, ltIn: 1 }, hole ? { hole } : {});
  if (!stub.ok) return { ok: false, reason: stub.reason };
  const kept = Math.min(1, stub.nominal / (cfsGross(s).areaIn2 * m.fyKsi));
  const lines = midline(s);
  return { ok: true, kept, nominal: (kept * m.fyKsi * lines.cwIn6) / Math.max(...lines.points.map((p) => Math.abs(p.omega))) };
}
