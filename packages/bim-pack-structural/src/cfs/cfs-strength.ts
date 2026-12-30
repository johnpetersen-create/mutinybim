// SPDX-License-Identifier: Apache-2.0
/**
 * Strength of one cold-formed C-section to AISI S100-16 (reaffirmed 2020) with
 * Supplement 2, by the Effective Width Method. Inches, kips and ksi. The Direct
 * Strength Method is cfs-direct-strength.ts: it shares buckling of the whole
 * member and distortional buckling with this file, and replaces the local step.
 *
 * It covers members whose flanges are braced or unbraced by stated lengths,
 * bent about the strong axis. It never uses a hot-rolled steel rule. A case
 * outside a clause's limits comes back as unsupported with the reason, not as a
 * number.
 */

import { availableStrength, type CfsMethod } from "./cfs-check";
import { keptBySection } from "./cfs-kept";
import { cfsFlats, cfsGross, type CfsGross, type CfsShape } from "./cfs-section";

export const CFS_E = 29500;
export const CFS_G = 11300;
const MU = 0.3;
export const PLATE = (Math.PI ** 2 * CFS_E) / (12 * (1 - MU ** 2));

/** A web hole at mid-depth, as the mill or the roll former punches it. */
export interface CfsHole {
  depthIn: number;
  lengthIn: number;
  spacingIn: number;
  /** Clear distance from the member's end to the first hole. */
  endClearIn: number;
}

export interface CfsMaterial { fyKsi: number; fuKsi: number }

export type CfsStrength =
  | { ok: true; nominal: number; mode: string; clause: string; safety: number; phi: number; notes: string[] }
  /** open: something has to be stated first. Otherwise it is outside what the clause covers. */
  | { ok: false; reason: string; clause: string; open?: true };

/** Effective width, Appendix 1 Eq. 1.1-1 to 1.1-4. */
export function effectiveWidth(widthIn: number, thicknessIn: number, k: number, stressKsi: number): number {
  if (widthIn <= 0 || stressKsi <= 0) return Math.max(0, widthIn);
  const critical = k * PLATE * (thicknessIn / widthIn) ** 2;
  const slender = Math.sqrt(stressKsi / critical);
  return slender <= 0.673 ? widthIn : (widthIn * (1 - 0.22 / slender)) / slender;
}

interface LippedFlange { flange: number; lipFactor: number }

/** A flange with a simple lip under uniform compression, Appendix 1 Section 1.3, or a track's with none, Section 1.2.1. */
export function lippedFlange(s: CfsShape, stress: number): LippedFlange {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  if (!(s.lipIn > 0)) return { flange: effectiveWidth(f.flange, t, 0.43, stress), lipFactor: 0 };
  const slender = f.flange / t;
  const S = 1.28 * Math.sqrt(CFS_E / stress);
  if (slender <= 0.328 * S) return { flange: f.flange, lipFactor: 1 };
  const needed = Math.min(399 * t ** 4 * (slender / S - 0.328) ** 3, t ** 4 * (115 * (slender / S) + 5));
  const lipFactor = Math.min(1, (f.lip ** 3 * t) / 12 / needed);
  const n = Math.max(1 / 3, 0.582 - slender / (4 * S));
  const D = s.lipIn / f.flange;
  const k = Math.min(4, (D <= 0.25 ? 3.57 : 4.82 - 5 * D) * lipFactor ** n + 0.43);
  return { flange: effectiveWidth(f.flange, t, k, stress), lipFactor };
}

/** What the Effective Width Method covers: Table B4.1-1, and the lip of Section 1.3. */
export function sectionLimit(s: CfsShape, m: CfsMaterial): string | null {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  if (s.kind !== "stud") return `${s.designation} has no lips. Strength here covers lipped C-sections only.`;
  if (m.fyKsi < 25 || m.fyKsi > 80) return `Fy of ${m.fyKsi} ksi is outside 25 to 80 ksi.`;
  if (f.web / t > 200) return `The web's h/t of ${(f.web / t).toFixed(0)} is over 200, which calls for bearing stiffeners.`;
  if (f.flange / t > 60) return `The flange's w/t of ${(f.flange / t).toFixed(0)} is over 60.`;
  if (f.lip / t > 60) return `The lip's d/t of ${(f.lip / t).toFixed(0)} is over 60.`;
  if (s.radiusIn / t > 10) return `The bend's R/t of ${(s.radiusIn / t).toFixed(1)} is over 10.`;
  if (s.lipIn / s.flangeIn > 0.7 || s.lipIn / f.flange > 0.8) return "The lip is too deep for its flange.";
  return null;
}

/** The hole limits of Appendix 1 Sections 1.1.1 and 1.1.3 and Section G3. */
export function holeLimit(s: CfsShape, h: CfsHole): string | null {
  const flat = cfsFlats(s).web;
  if (!(h.depthIn > 0 && h.lengthIn > 0)) return "A web hole needs a depth and a length.";
  if (h.depthIn > 2.5) return `The ${h.depthIn} in hole is deeper than 2-1/2 in.`;
  if (h.lengthIn > 4.5) return `The ${h.lengthIn} in hole is longer than 4-1/2 in.`;
  if (h.depthIn / s.depthIn > 0.5) return "The hole is deeper than half the web.";
  if (h.depthIn / flat > 0.7) return "The hole is deeper than 0.7 of the flat web.";
  if (h.spacingIn < 24 || h.spacingIn - h.lengthIn < 18) return "The holes are closer than 24 in on center.";
  if (h.endClearIn < 10) return "A hole is within 10 in of the member's end.";
  return null;
}

/** Effective area under a uniform stress, Section E3.1 with Appendix 1. */
export function effectiveArea(s: CfsShape, stress: number, hole?: CfsHole): number {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  const flange = lippedFlange(s, stress);
  const web = hole
    ? 2 * effectiveWidth((f.web - hole.depthIn) / 2, t, 0.43, stress)
    : effectiveWidth(f.web, t, 4, stress);
  const lip = effectiveWidth(f.lip, t, 0.43, stress) * flange.lipFactor;
  return t * (web + 2 * flange.flange + 2 * lip + f.corners * f.arc);
}

export interface EffectiveBending { ixIn4: number; sCompressionIn3: number; sTensionIn3: number; neutralIn: number }

/**
 * The effective section bent about the strong axis with its extreme compression
 * fiber at a stress. The neutral axis is found by repeating until it holds.
 */
export const effectiveBending = (s: CfsShape, stress: number, hole?: CfsHole): EffectiveBending => keptBending(s, hole, stress);
const keptBending = keptBySection((s, hole, stress: number): EffectiveBending => bendingAt(s, stress, hole));
function bendingAt(s: CfsShape, stress: number, hole?: CfsHole): EffectiveBending {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  const D = s.depthIn;
  const c = f.corner;
  const arcs = f.corners / 2;
  const flange = lippedFlange(s, stress);
  let neutral = D / 2;
  let result!: EffectiveBending;
  for (let turn = 0; turn < 60; turn++) {
    const at = (y: number): number => (stress * (neutral - y)) / neutral;
    // Compression lip: its stress falls toward the free edge.
    const f1 = at(c);
    const lipRatio = Math.max(0, at(c + f.lip) / f1);
    const lip = effectiveWidth(f.lip, t, 0.578 / (lipRatio + 0.34), f1) * flange.lipFactor;
    // Web under a stress gradient.
    const psi = Math.abs(at(D - c) / f1);
    let gapFrom = 0;
    let gapTo = 0;
    if (hole && hole.depthIn / f.web >= 0.38) {
      // The strip beside the hole is an unstiffened element at f1 (Section 1.1.3).
      const strip = (f.web - hole.depthIn) / 2;
      gapFrom = c + effectiveWidth(strip, t, 0.43, f1);
      gapTo = c + strip + hole.depthIn;
    } else {
      const be = effectiveWidth(f.web, t, 4 + 2 * (1 + psi) ** 3 + 2 * (1 + psi), f1);
      const b1 = be / (3 + psi);
      const b2 = D / s.flangeIn <= 4 ? (psi > 0.236 ? be / 2 : be - b1) : be / (1 + psi) - b1;
      const compressed = neutral - c;
      if (b1 + b2 < compressed) { gapFrom = c + b1; gapTo = c + compressed - b2; }
    }
    const gap = gapTo - gapFrom;
    const bend = c - f.arcCentroid;
    /** length, middle from the compression face, own inertia */
    const lines: [number, number, number][] = [
      [flange.flange, t / 2, 0], [f.flange, D - t / 2, 0],
      [arcs * f.arc, bend, arcs * f.arcOwn], [arcs * f.arc, D - bend, arcs * f.arcOwn],
      [lip, c + lip / 2, lip ** 3 / 12], [f.lip, D - c - f.lip / 2, f.lip ** 3 / 12],
      [f.web, D / 2, f.web ** 3 / 12], [-gap, (gapFrom + gapTo) / 2, -(gap ** 3) / 12],
    ];
    const length = lines.reduce((sum, [l]) => sum + l, 0);
    const next = lines.reduce((sum, [l, y]) => sum + l * y, 0) / length;
    const ix = t * lines.reduce((sum, [l, y, own]) => sum + own + l * (y - next) ** 2, 0);
    result = { ixIn4: ix, sCompressionIn3: ix / next, sTensionIn3: ix / (D - next), neutralIn: next };
    if (Math.abs(next - neutral) < 1e-9) break;
    neutral = next;
  }
  return result;
}

/** Flange and lip on their own, square corners, Table 2.3.1.3-1. */
function flangeAlone(s: CfsShape) {
  const t = s.thicknessIn;
  const b = s.flangeIn - t;
  const d = s.lipIn - t / 2;
  const sum = b + d;
  return {
    A: sum * t,
    J: (sum * t ** 3) / 3,
    Ix: (t * (t * t * b * b + 4 * b * d ** 3 + t * t * b * d + d ** 4)) / (12 * sum),
    Iy: (t * (b ** 4 + 4 * d * b ** 3)) / (12 * sum),
    Ixy: (t * b * b * d * d) / (4 * sum),
    xo: (b * b) / (2 * sum),
    hx: -(b * b + 2 * d * b) / (2 * sum),
    yo: -(d * d) / (2 * sum),
  };
}

export interface DistortionalStress { fcrdKsi: number; halfWaveIn: number }

/**
 * Elastic distortional buckling stress, Appendix 2 Sections 2.3.1.3
 * (compression) and 2.3.3.3 (strong-axis bending). The rotational restraint is
 * zero unless the engineer states one. A hole thins the web's share only.
 */
export function distortionalStress(
  s: CfsShape, action: "compression" | "bending",
  { braceIn, kPhi = 0, hole }: { braceIn?: number; kPhi?: number; hole?: CfsHole } = {},
): DistortionalStress { return keptDistortional(s, hole, action, braceIn, kPhi); }
const keptDistortional = keptBySection((s, hole, action: "compression" | "bending", braceIn: number | undefined, kPhi: number): DistortionalStress => distortionalAt(s, action, braceIn, kPhi, hole));
function distortionalAt(s: CfsShape, action: "compression" | "bending", braceIn: number | undefined, kPhi: number, hole: CfsHole | undefined): DistortionalStress {
  const t = s.thicknessIn;
  const ho = s.depthIn;
  const f = flangeAlone(s);
  const pi = Math.PI;
  const arm = f.xo - f.hx;
  const warp = f.Ix * arm ** 2 - (f.Ixy ** 2 / f.Iy) * arm ** 2;
  const plate = 1 - MU ** 2;
  const critical = action === "compression"
    ? ((6 * pi ** 4 * ho * plate * warp) / t ** 3) ** 0.25
    : ((4 * pi ** 4 * ho * plate * warp) / t ** 3 + (pi ** 4 * ho ** 4) / 720) ** 0.25;
  const L = Math.min(critical, braceIn ?? critical);
  const tWeb = hole ? t * Math.cbrt(Math.max(0, 1 - hole.lengthIn / critical)) : t;
  const wave = (pi / L) ** 2;
  const flangeStiff = wave ** 2 * CFS_E * warp + wave * CFS_G * f.J;
  const flangeDemand = wave * (
    f.A * (arm ** 2 * (f.Ixy / f.Iy) ** 2 - 2 * f.yo * arm * (f.Ixy / f.Iy) + f.hx ** 2 + f.yo ** 2) + f.Ix + f.Iy
  );
  let webStiff: number;
  let webDemand: number;
  if (action === "compression") {
    webStiff = (CFS_E * tWeb ** 3) / (6 * ho * plate);
    webDemand = (wave * t * ho ** 3) / 60;
  } else {
    webStiff = ((CFS_E * tWeb ** 3) / (12 * plate)) *
      (3 / ho + (wave * 19 * ho) / 60 + (wave ** 2 * ho ** 3) / 240);
    const r = L / ho;
    const xi = 2;
    webDemand = ((ho * t * pi ** 2) / 13440) *
      (((45360 * (1 - xi) + 62160) * r ** 2 + 448 * pi ** 2 + (53 + 3 * (1 - xi)) * pi ** 4 / r ** 2) /
        (pi ** 4 + 28 * pi ** 2 * r ** 2 + 420 * r ** 4));
  }
  return { fcrdKsi: (flangeStiff + webStiff + kPhi) / (flangeDemand + webDemand), halfWaveIn: L };
}

export interface CfsLengths {
  /** Unbraced lengths for the strong axis, the weak axis and twist. */
  lxIn: number;
  lyIn: number;
  ltIn: number;
}

export interface CfsOptions {
  hole?: CfsHole;
  /** Rotational restraint of the flange, kip-in per radian per inch, with its own evidence. */
  kPhi?: number;
}

function blocked(s: CfsShape, m: CfsMaterial, o: CfsOptions, clause: string): CfsStrength | null {
  const limit = sectionLimit(s, m) ?? (o.hole ? holeLimit(s, o.hole) : null);
  return limit ? { ok: false, reason: limit, clause } : null;
}

/** Elastic global buckling stress in compression, Sections E2.1 and E2.2. */
export function globalColumnStress(g: CfsGross, l: CfsLengths) {
  const ex = (Math.PI ** 2 * CFS_E) / (l.lxIn / g.rxIn) ** 2;
  const ey = (Math.PI ** 2 * CFS_E) / (l.lyIn / g.ryIn) ** 2;
  const twist = (CFS_G * g.jIn4 + (Math.PI ** 2 * CFS_E * g.cwIn6) / l.ltIn ** 2) / (g.areaIn2 * g.roIn ** 2);
  const both = (ex + twist - Math.sqrt((ex + twist) ** 2 - 4 * g.beta * ex * twist)) / (2 * g.beta);
  return { fcreKsi: Math.min(ey, both), mode: ey < both ? "weak-axis buckling" : "flexural-torsional buckling", exKsi: ex, eyKsi: ey, twistKsi: twist };
}

/** Distortional buckling of a column, Section E4, kips. */
export function columnDistortional(s: CfsShape, fyKsi: number, fcrdKsi: number, hole?: CfsHole): number {
  const area = cfsGross(s).areaIn2;
  const py = area * fyKsi;
  const lambda = Math.sqrt(fyKsi / fcrdKsi);
  const curve = (x: number): number => (x <= 0.561 ? py : py * (1 - 0.25 / x ** 1.2) / x ** 1.2);
  if (hole) {
    const net = (area - hole.depthIn * s.thicknessIn) * fyKsi;
    const l1 = 0.561 * (net / py);
    const l2 = 0.561 * (14 * (py / net) ** 0.4 - 13);
    if (lambda <= l1) return net;
    if (lambda <= l2) return net - ((net - curve(l2)) / (l2 - l1)) * (lambda - l1);
  }
  return curve(lambda);
}

/** Modulus of the section less a hole in the middle of its web. */
export const netModulus = (s: CfsShape, hole: CfsHole): number => (cfsGross(s).ixIn4 - (s.thicknessIn * hole.depthIn ** 3) / 12) / (s.depthIn / 2);

/** Distortional buckling of a member bent about its strong axis, Section F4, kip-in. */
export function beamDistortional(s: CfsShape, fyKsi: number, fcrdKsi: number, hole?: CfsHole): number {
  const my = cfsGross(s).sxIn3 * fyKsi;
  const lambda = Math.sqrt(fyKsi / fcrdKsi);
  const curve = (x: number): number => (x <= 0.673 ? my : (my * (1 - 0.22 / x)) / x);
  if (hole) {
    const net = netModulus(s, hole) * fyKsi;
    const l1 = 0.673 * (net / my) ** 3;
    const l2 = 0.673 * (1.7 * (my / net) ** 2.7 - 0.7);
    if (lambda <= l1) return net;
    if (lambda <= l2) return Math.min(net, net - ((net - curve(l2)) / (l2 - l1)) * (lambda - l1));
  }
  return curve(lambda);
}

/** The stress a column reaches before it buckles as a whole, Section E2. */
export function columnStress(fyKsi: number, fcreKsi: number): number {
  const slender = Math.sqrt(fyKsi / fcreKsi);
  return slender <= 1.5 ? 0.658 ** (slender ** 2) * fyKsi : (0.877 / slender ** 2) * fyKsi;
}

/** Elastic lateral-torsional buckling stress, Section F2.1.1. */
export function globalBeamStress(g: CfsGross, l: Pick<CfsLengths, "lyIn" | "ltIn">, cb = 1): number {
  const ey = (Math.PI ** 2 * CFS_E) / (l.lyIn / g.ryIn) ** 2;
  const twist = (CFS_G * g.jIn4 + (Math.PI ** 2 * CFS_E * g.cwIn6) / l.ltIn ** 2) / (g.areaIn2 * g.roIn ** 2);
  return (cb * g.roIn * g.areaIn2 * Math.sqrt(ey * twist)) / g.sxIn3;
}

/** Closer than this, in web depths, and with a web thinner than this, in thicknesses: where the closed form was found to read high. */
const SHORT = 12;
const SLENDER = 55;
/**
 * A column braced at close spacing with a deep, thin web. Section E2 moves the
 * section whole as it buckles. A finite strip analysis lets it change shape as
 * well, and reads lower. This says where, and changes no strength. The limits
 * come from docs/review/cfs-verification/short-columns.json: every single
 * section there whose strength read more than 10% high is inside them. A member
 * held all along (1 in here) was not compared, and is not a matter of braces.
 */
export function shortColumnCaution(s: CfsShape, l: Pick<CfsLengths, "lyIn" | "ltIn">): string | null {
  const braced = Math.min(l.lyIn, l.ltIn);
  // Only the Direct Strength Method takes a flange this slender (Table B4.1-1), and there the flange sets how far the reading runs high.
  const wide = cfsFlats(s).flange / s.thicknessIn > 60 ? 20 * s.flangeIn : 0;
  if (braced <= 1 || braced > Math.max(SHORT * s.depthIn, wide) || s.depthIn <= SLENDER * s.thicknessIn) return null;
  return `Braced every ${Math.round(braced * 10) / 10} in, ${(braced / s.depthIn).toFixed(1)} web depths. A deep, thin section braced this closely can change shape as it buckles, which S100's equation for buckling of the whole member leaves out, so this strength can read more than 10% high. Compare it with a finite strip analysis if it is near its limit.`;
}

/** Compression: the least of E2 with E3.1, and E4. */
export function axialCompression(s: CfsShape, m: CfsMaterial, l: CfsLengths, o: CfsOptions = {}): CfsStrength {
  const no = blocked(s, m, o, "E");
  if (no) return no;
  const g = cfsGross(s);
  const { fcreKsi, mode } = globalColumnStress(g, l);
  const fn = columnStress(m.fyKsi, fcreKsi);
  const local = effectiveArea(s, fn, o.hole) * fn;

  const distortional = columnDistortional(s, m.fyKsi, distortionalStress(s, "compression", { kPhi: o.kPhi, hole: o.hole }).fcrdKsi, o.hole);
  const governs = distortional < local;
  return {
    ok: true, nominal: Math.min(local, distortional), safety: 1.8, phi: 0.85,
    mode: governs ? "distortional buckling" : `${mode} with local buckling`,
    clause: governs ? "E4" : "E2, E3.1",
    notes: [`Fcre ${fcreKsi.toFixed(2)} ksi, Fn ${fn.toFixed(2)} ksi, Pnl ${local.toFixed(3)} kip, Pnd ${distortional.toFixed(3)} kip`],
  };
}

/** Gross yielding and net rupture, Sections D2 and D3. */
export function axialTension(s: CfsShape, m: CfsMaterial, netAreaIn2: number, method: CfsMethod = "ASD"): CfsStrength {
  const g = cfsGross(s);
  if (!(netAreaIn2 > 0 && netAreaIn2 <= g.areaIn2)) {
    return { ok: false, clause: "D3", reason: "The net area must be stated, more than zero and no more than the gross area." };
  }
  const yielding = g.areaIn2 * m.fyKsi;
  const rupture = netAreaIn2 * m.fuKsi;
  const gross: CfsStrength = { ok: true, nominal: yielding, mode: "yielding of the gross section", clause: "D2", safety: 1.67, phi: 0.9, notes: [] };
  const net: CfsStrength = { ok: true, nominal: rupture, mode: "rupture of the net section", clause: "D3", safety: 2, phi: 0.75, notes: [] };
  return availableStrength(gross, method) <= availableStrength(net, method) ? gross : net;
}

/** The stress a flexural member reaches before it buckles sideways, Section F2.1. */
export const lateralStress = (fy: number, fcre: number): number => (fcre <= 0.56 * fy ? fcre : fcre < 2.78 * fy ? (10 / 9) * fy * (1 - (10 * fy) / (36 * fcre)) : fy);

/** Strong-axis bending: the least of F2 with F3.1, and F4. */
export function strongAxisBending(
  s: CfsShape, m: CfsMaterial, l: Pick<CfsLengths, "lyIn" | "ltIn">, o: CfsOptions & { cb?: number; braced?: boolean } = {},
): CfsStrength {
  const no = blocked(s, m, o, "F");
  if (no) return no;
  const g = cfsGross(s);
  let fn = m.fyKsi;
  let mode = "yielding with local buckling";
  if (!o.braced) {
    fn = lateralStress(m.fyKsi, globalBeamStress(g, l, o.cb));
    if (fn < m.fyKsi) mode = "lateral-torsional buckling with local buckling";
  }
  const section = effectiveBending(s, fn, o.hole);
  const local = Math.min(section.sCompressionIn3 * fn, section.sTensionIn3 * m.fyKsi);

  const distortional = beamDistortional(s, m.fyKsi, distortionalStress(s, "bending", { kPhi: o.kPhi, hole: o.hole }).fcrdKsi, o.hole);
  const governs = distortional < local;
  return {
    ok: true, nominal: Math.min(local, distortional), safety: 1.67, phi: 0.9,
    mode: governs ? "distortional buckling" : mode, clause: governs ? "F4" : "F2, F3.1",
    notes: [`Fn ${fn.toFixed(2)} ksi, Mnl ${local.toFixed(3)} kip-in, Mnd ${distortional.toFixed(3)} kip-in`],
  };
}

/** Web shear, Section G2 without stiffeners, and G3 beside a hole. */
export function webShear(s: CfsShape, m: CfsMaterial, hole?: CfsHole): CfsStrength {
  const no = blocked(s, m, { hole }, "G2");
  if (no) return no;
  const h = cfsFlats(s).web;
  const t = s.thicknessIn;
  const vy = 0.6 * h * t * m.fyKsi;
  const vcr = h * t * 5.34 * PLATE * (t / h) ** 2;
  const slender = Math.sqrt(vy / vcr);
  const solid = slender <= 0.815 ? vy : slender <= 1.227 ? 0.815 * Math.sqrt(vcr * vy) : vcr;
  let reduce = 1;
  if (hole) {
    const c = (h - hole.depthIn) / 2;
    if (c / t < 5) return { ok: false, clause: "G3", reason: "Too little web is left beside the hole." };
    reduce = Math.min(1, c / (54 * t));
  }
  return {
    ok: true, nominal: solid * reduce, safety: 1.6, phi: 0.95, clause: hole ? "G2.1, G3" : "G2.1",
    mode: slender <= 0.815 ? "web yielding" : slender <= 1.227 ? "inelastic web buckling" : "elastic web buckling",
    notes: hole ? [`qs ${reduce.toFixed(3)} beside the hole`] : [],
  };
}

export type CripplingCase = "end-one-flange" | "interior-one-flange" | "end-two-flange" | "interior-two-flange";

/** Table G5-2, stiffened flanges fastened to the support: C, CR, CN, Ch, omega, phi, most R/t. */
const CRIPPLING: Readonly<Record<CripplingCase, readonly [number, number, number, number, number, number, number]>> = {
  "end-one-flange": [4, 0.14, 0.35, 0.02, 1.75, 0.85, 9],
  "interior-one-flange": [13, 0.23, 0.14, 0.01, 1.65, 0.9, 5],
  "end-two-flange": [7.5, 0.08, 0.12, 0.048, 1.75, 0.85, 12],
  "interior-two-flange": [20, 0.1, 0.08, 0.031, 1.75, 0.85, 12],
};

/**
 * Table G5-1, two C-sections back to back, per web. Loads on one flange are
 * for flanges fastened to the support. The table gives loads on both flanges
 * only for flanges that are not fastened. No header uses those two rows
 * (CFS-P4-03): they are kept to compare with other programs.
 */
const BUILT_UP: typeof CRIPPLING = {
  "end-one-flange": [10, 0.14, 0.28, 0.001, 2, 0.75, 5], "interior-one-flange": [20.5, 0.17, 0.11, 0.001, 1.75, 0.85, 5],
  "end-two-flange": [15.5, 0.09, 0.08, 0.04, 2, 0.75, 3], "interior-two-flange": [36, 0.14, 0.08, 0.04, 2, 0.75, 3],
};

/** Loads on opposite flanges nearer than this many flat webs press on one piece of web, and so does a load this near the member's end (G5). */
export const NEAR_WEBS = 1.5;
/** Table G5-2's interior loading on both flanges was tested with this much member past the bearing, and on webs at least this deep. */
const [BOTH_FLANGES_PAST, BOTH_FLANGES_DEEP_IN] = [2.5, 4.5];
/**
 * Which of G5's four cases a bearing is. `endIn`: clear from the bearing's edge
 * to the member's nearer end. `oppositeIn`: clear to the nearest load or
 * reaction on the other flange, or none. An interior load on both flanges with
 * less member past it than the table was tested with, or on a shallower web, is
 * taken as an end one, which is never stronger.
 */
export function cripplingCase(s: CfsShape, clear: { readonly endIn: number; readonly oppositeIn?: number | undefined }, builtUp = false): CripplingCase {
  const h = cfsFlats(s).web;
  const both = clear.oppositeIn !== undefined && clear.oppositeIn < NEAR_WEBS * h;
  const interior = clear.endIn > NEAR_WEBS * h && !(both && !builtUp && (clear.endIn < BOTH_FLANGES_PAST * h || s.depthIn < BOTH_FLANGES_DEEP_IN));
  return `${interior ? "interior" : "end"}-${both ? "two" : "one"}-flange`;
}

/** Whether a load on one flange, `clearIn` from an end bearing, presses the same web as the reaction there. */
export const pressesAcross = (s: CfsShape, clearIn: number | undefined): boolean => clearIn !== undefined && clearIn < NEAR_WEBS * cfsFlats(s).web;
/** The strength with where the other load is said beside it. */
export const clearSaid = (web: CfsStrength, clearIn: number | undefined, crossed: boolean): CfsStrength =>
  web.ok && crossed && clearIn !== undefined ? { ...web, notes: [...web.notes, `the load across from it is ${Math.max(0, clearIn).toFixed(1)} in clear, under ${NEAR_WEBS} webs`] } : web;

function cripplingForce(s: CfsShape, fy: number, bearing: number, c: number, cr: number, cn: number, ch: number): number {
  const t = s.thicknessIn;
  const h = cfsFlats(s).web;
  return c * t ** 2 * fy * (1 - cr * Math.sqrt(s.radiusIn / t)) *
    (1 + cn * Math.sqrt(bearing / t)) * (1 - ch * Math.sqrt(h / t));
}

/** Table G5-2 for an end reaction with the flanges not fastened, as in a slip track: the same coefficients, more safety, tighter bend. */
const LOOSE_END = { safety: 1.85, phi: 0.8, bend: 5 } as const;

/** Web crippling of one web on its support, Section G5, with G6 for a hole near an end. Fastened to it unless `loose`. */
export function webCrippling(s: CfsShape, m: CfsMaterial, bearingIn: number, at: CripplingCase, o: { hole?: CfsHole; loose?: boolean; builtUp?: boolean; /** Clear from a hole to the bearing, at an interior load. */ holeClearIn?: number } = {}): CfsStrength {
  const no = blocked(s, m, {}, "G5");
  if (no) return no;
  const t = s.thicknessIn;
  const h = cfsFlats(s).web;
  const both = at === "end-two-flange" || at === "interior-two-flange";
  const [c, cr, cn, ch, ...rest] = (o.builtUp ? BUILT_UP : CRIPPLING)[at];
  if (o.builtUp && bearingIn / h > 1) return { ok: false, clause: "G5", reason: "The bearing is longer than Table G5-1 covers." };
  if (o.loose && at !== "end-one-flange") return { ok: false, clause: "G5", reason: "A flange that is not fastened is covered for an end reaction only." };
  const [safety, phi, bend] = o.loose ? [LOOSE_END.safety, LOOSE_END.phi, LOOSE_END.bend] : rest;
  if (!(bearingIn >= 0.75)) return { ok: false, clause: "G5", reason: "The bearing length must be at least 3/4 in." };
  if (bearingIn / t > 210 || bearingIn / h > 2) return { ok: false, clause: "G5", reason: "The bearing is longer than Table G5-2 covers." };
  if (s.radiusIn / t > bend) return { ok: false, clause: "G5", reason: `R/t is over ${bend}.` };
  if (at === "interior-two-flange" && !o.builtUp && s.depthIn < BOTH_FLANGES_DEEP_IN) return { ok: false, clause: "G5", reason: `Loads on both flanges away from an end are covered for webs at least ${BOTH_FLANGES_DEEP_IN} in deep.` };
  if (both && o.hole) return { ok: false, clause: "G6", reason: "A web with holes is covered for loads on one flange, not for a load across from a reaction." };
  let reduce = 1;
  if (o.hole && at === "end-one-flange") {
    const clear = o.hole.endClearIn - bearingIn;
    if (clear < 0) return { ok: false, clause: "G6", reason: "A hole is over the bearing." };
    if (bearingIn < 1 || o.hole.endClearIn < s.depthIn) return { ok: false, clause: "G6", reason: "The hole is closer to the end than the web is deep, or the bearing is under 1 in." };
    reduce = Math.min(1, 1.01 - (0.325 * o.hole.depthIn) / h + (0.083 * clear) / h);
  }
  if (o.hole && at === "interior-one-flange" && o.holeClearIn !== undefined) {
    if (o.holeClearIn < 0) return { ok: false, clause: "G6", reason: "A hole is over the bearing." };
    if (bearingIn < 3) return { ok: false, clause: "G6", reason: "Beside a hole, an interior bearing under 3 in is not covered." };
    reduce = Math.min(1, 0.9 - (0.047 * o.hole.depthIn) / h + (0.053 * o.holeClearIn) / h);
  }
  return {
    ok: true, nominal: reduce * cripplingForce(s, m.fyKsi, bearingIn, c, cr, cn, ch), safety, phi, mode: both ? "web crippling between loads on both flanges" : "web crippling",
    clause: `G5, Table ${o.builtUp ? "G5-1" : "G5-2"}${o.hole ? ", G6" : ""}`, notes: reduce < 1 ? [`Rc ${reduce.toFixed(3)} for the hole`] : [],
  };
}

export type StudPlace = "interior" | "opening_lips" | "opening_web";
/** Table B3.2.5.1-1, single studs: away from an opening, with the lips facing it, and with the web facing it. */
const STUD_PLACE: Readonly<Record<StudPlace, number>> = { interior: 3.7, opening_lips: 2.78, opening_web: 1.85 };
/** The same table, for each of two studs lips to lips beside an opening: half of 5.55. Every other pair is 7.40, one stud's twice. */
const TOE_TO_TOE_AT_OPENING = 5.55 / 2;
/** How two studs side by side are put together. A jamb is beside an opening. */
export const STUD_PAIRS = ["back_to_back", "back_to_back_jamb", "toe_to_toe"] as const;
export type StudPair = (typeof STUD_PAIRS)[number];
/** Table B3.2.5.1-4: the only track leg the back-to-back jambs were tested in. */
const JAMB_LEG_IN = 1.25;
/** Track and studs count as the same thickness within this. */
const SAME_IN = 0.0005;
const SAY_PAIR: CfsStrength = { ok: false, open: true, clause: "S240-15 B3.2.5.1", reason: `State how the two studs are put together (pair: ${STUD_PAIRS.join(", ")}). Back to back beside an opening they can punch through the track.` };

/** Track leg a seated stud bears on: the least, and the most S240-20 Eq. B3.2.5.1-1 counts. */
const SEAT_IN = 1.25;
const SEAT_MOST_IN = 2.375;
export interface SeatTrack { readonly thicknessIn: number; readonly fuKsi: number; /** Its leg, which only S240-20 counts. */ readonly flangeIn?: number | undefined; /** Two studs side by side are not the single stud that the lower safety factor, and S240-20's longer leg, are for. */ readonly studs?: number; readonly pair?: StudPair | undefined;
  /** Its yield strength, compared with the tested range. */ readonly fyKsi?: number | undefined;
  /** The screws through its legs, by number, compared with the least the rule was tested with. */ readonly screwNo?: number | undefined;
  /** "one_flange": the stud is not fastened to both of the track's legs, B3.2.5.1(d) and (e). */ readonly fastened?: "both_flanges" | "one_flange" | undefined }

/** Tables B3.2.5.1-2 to -4: the least screw through the track's legs for a stud this thick. A pair back to back beside an opening takes No. 10 at least. */
const seatScrew = (t: number, jamb: boolean): number => (t > 0.0566 + SAME_IN ? 12 : jamb || t > 0.0451 + SAME_IN ? 10 : 8);

/**
 * A stud's end seated in track, both flanges fastened, AISI S240-15 Eq.
 * B3.2.5.1-1. A stud beside an opening has a lower coefficient, and lower
 * again where its web faces the opening. Outside the tested range it is refused.
 *
 * Two studs have to say how they are put together. Back to back beside an
 * opening they can also punch through the track, item (c): the lesser of the
 * two nominal strengths, over that item's own factor whichever it is. It covers
 * track as thick as the studs with a 1-1/4 in leg, and nothing else.
 */
export function studInTrack(s: CfsShape, m: CfsMaterial, track: SeatTrack, at: StudPlace = "interior", edition: "2015" | "2020" = "2015"): CfsStrength {
  const pair = track.studs === 2, jamb = pair && (track.pair === "back_to_back_jamb" || (track.pair === "back_to_back" && at !== "interior"));
  const clause = `S240-15 B3.2.5.1${jamb ? "(c)" : ""}`;
  const no = blocked(s, m, {}, clause);
  if (no) return no;
  const t = s.thicknessIn;
  if (t < 0.0346 || t > 0.077 || s.depthIn < 3.5 || s.depthIn > 6 || m.fyKsi < 33 || m.fyKsi > 50) {
    return { ok: false, clause, reason: `${s.designation} is outside the tested range: 3.5 to 6 in deep, 0.0346 to 0.077 in thick, 33 to 50 ksi.` };
  }
  if (track.thicknessIn < 0.0346 || track.thicknessIn > 0.077) return { ok: false, clause, reason: "The track is outside the tested thickness range." };
  if (track.fyKsi !== undefined && (track.fyKsi < 33 || track.fyKsi > 50)) return { ok: false, clause, reason: `The track is ${track.fyKsi} ksi steel. The tested range is 33 to 50 ksi.` };
  if (track.fastened === "one_flange") {
    // Items (d) and (e). S100's row for flanges that aren't fastened is the lower of its two, and two studs are each on their own.
    if (track.thicknessIn < t) return { ok: false, clause: `${clause}(d)`, reason: "Track thinner than a stud that is not fastened to both its legs is not covered." };
    const web = webCrippling(s, m, SEAT_IN, "end-one-flange", { loose: true });
    const part = at === "interior" ? "(d)" : "(e)";
    return web.ok ? { ...web, nominal: web.nominal * (at === "interior" ? 1 : 0.5), mode: "stud web crippling in the track, not fastened to both its legs", clause: `${clause}${part}, S100 G5`, notes: at === "interior" ? [] : ["halved beside an opening"] } : web;
  }
  if (at !== "interior" && track.thicknessIn < t) return { ok: false, clause, reason: "Track thinner than a stud beside an opening is not covered." };
  // S240-20 lets a stud away from openings count the whole track leg. S240-15 counts 1-1/4 in of it anywhere.
  const leg = edition === "2020" ? track.flangeIn : undefined;
  const wide = track.flangeIn;
  if (wide !== undefined && !jamb && (wide < SEAT_IN - 1e-9 || wide > SEAT_MOST_IN + 1e-9)) return { ok: false, clause, reason: `The track's leg is ${wide} in. The tested range is ${SEAT_IN} to ${SEAT_MOST_IN} in.` };
  if (track.screwNo !== undefined && track.screwNo < seatScrew(t, jamb)) return { ok: false, clause, reason: `No. ${track.screwNo} screws through the track's legs are smaller than the No. ${seatScrew(t, jamb)} this stud was tested with.` };
  if (track.pair && !pair) return { ok: false, clause, reason: "The end says how two studs are put together (pair), and there is one." };
  if (pair && track.thicknessIn < t) return { ok: false, clause, reason: "Track thinner than a pair of studs is not covered." };
  if (pair && !track.pair) return SAY_PAIR;
  if (jamb) {
    if (track.thicknessIn > t + SAME_IN) return { ok: false, clause, reason: `Two studs back to back beside an opening are covered in track as thick as they are, ${t} in. This track is ${track.thicknessIn} in.` };
    if (track.flangeIn === undefined) return { ok: false, open: true, clause, reason: `State the track's leg (flangeIn). Two studs back to back beside an opening are covered in a ${JAMB_LEG_IN} in leg only.` };
    if (Math.abs(track.flangeIn - JAMB_LEG_IN) > 0.005) return { ok: false, clause, reason: `Two studs back to back beside an opening are covered in track with a ${JAMB_LEG_IN} in leg. This one's is ${track.flangeIn} in.` };
  }
  const screwed = track.screwNo === undefined ? `taken as screwed to both legs of the track with No. ${seatScrew(t, jamb)} screws or larger` : `No. ${track.screwNo} screws to both legs of the track`;
  const bearing = at === "interior" && !pair ? leg ?? SEAT_IN : SEAT_IN;
  let nominal = cripplingForce(s, m.fyKsi, bearing, !pair ? STUD_PLACE[at] : track.pair === "toe_to_toe" && at !== "interior" ? TOE_TO_TOE_AT_OPENING : STUD_PLACE.interior, 0.19, 0.74, 0.019);
  let mode = "stud web crippling in the track";
  if (track.thicknessIn < t) {
    const tear = 0.6 * track.thicknessIn * (20 * track.thicknessIn + 0.56) * track.fuKsi;
    if (tear < nominal) { nominal = tear; mode = "track tear-through"; }
  }
  if (jamb) {
    // Half of Eq. B3.2.5.1-3, since a strength here is for one of the two webs.
    const punch = (15.2 * track.thicknessIn ** 2 * track.fuKsi) / 2;
    if (punch < nominal) { nominal = punch; mode = "two studs back to back punching through the track"; }
    return { ok: true, nominal, safety: 2.1, phi: 0.75, mode, clause, notes: [screwed] };
  }
  // Both editions keep 1.70 (0.90) for one stud away from openings. Every other arrangement takes 1.90 (0.85).
  const inside = at === "interior" && !pair;
  const notes = edition === "2015" || pair ? [...(pair ? [track.pair === "toe_to_toe" ? "two studs lips to lips" : "two studs back to back, away from openings"] : [])] : [bearing > SEAT_IN ? `bearing on ${bearing} in of track leg` : `bearing on ${SEAT_IN} in${inside && leg === undefined ? ", the least, because the track's leg isn't stated (flangeIn)" : ""}`];
  return { ok: true, nominal, safety: inside ? 1.7 : 1.9, phi: inside ? 0.9 : 0.85, mode, clause, notes: [...notes, screwed] };
}

/** The most axial load a curtain wall stud may have, kips: AISI S240-15's own definition. The tested track rule is written for those studs only. */
export const CURTAIN_WALL_KIP = 0.2;

/**
 * A stud's web at its track under a transverse reaction. A curtain wall stud
 * uses the tested rule. A stud with more axial load is outside that rule's
 * words, so it takes the lower of it (where its range holds) and Section G5
 * over a 1-1/4 in track leg: the lower in the method asked for, since the two
 * rules' ASD and LRFD factors are not in proportion. Two studs that don't say how they are put together
 * take G5 only where it is the lower however they are.
 */
export function studEndInTrack(s: CfsShape, m: CfsMaterial, track: SeatTrack, at: StudPlace, axialKip: number, hole?: CfsHole, edition: "2015" | "2020" = "2015", method: CfsMethod = "ASD"): CfsStrength {
  const tested = studInTrack(s, m, track, at, edition);
  if (axialKip <= CURTAIN_WALL_KIP || track.fastened === "one_flange" || (track.pair && track.studs !== 2)) return tested;
  const general = webCrippling(s, m, 1.25, "end-one-flange", { hole });
  if (!general.ok) return general;
  const worth = (r: Extract<CfsStrength, { ok: true }>) => availableStrength(r, method);
  if (track.studs === 2 && !track.pair) {
    if (track.thicknessIn < s.thicknessIn) return tested;
    // The jamb's limit is taken at the studs' own thickness: thicker track is not weaker. Beside an opening each may also stand alone.
    const each = [studInTrack(s, m, { ...track, pair: "back_to_back_jamb", thicknessIn: s.thicknessIn, flangeIn: JAMB_LEG_IN }, at, edition), studInTrack(s, m, { ...track, pair: "toe_to_toe" }, at, edition), ...(at === "interior" ? [] : [studInTrack(s, m, { thicknessIn: track.thicknessIn, fuKsi: track.fuKsi }, at, edition)])];
    if (!each.every((r) => r.ok && worth(general) <= worth(r))) return SAY_PAIR;
  } else if (!tested.ok && (at !== "interior" || track.thicknessIn < s.thicknessIn || tested.open || tested.clause.endsWith("(c)"))) return tested;
  const lower = tested.ok && worth(tested) < worth(general) ? tested : general;
  return { ...lower, notes: [...lower.notes, `an axial load over 200 lb takes the stud outside S240-${edition.slice(2)} B3.2.5.1's curtain wall rule, so S100 G5 is checked too`] };
}

/**
 * The top of a stud in a slip track, AISI S240-15 B3.2.5.2: the lower of the
 * stud's web with unfastened flanges, over no more than 1 in of engagement,
 * and the track's leg bending, in the method asked for. Curtain wall studs only.
 */
export function studInSlipTrack(
  s: CfsShape, m: CfsMaterial, track: { thicknessIn: number; fyKsi: number; legIn: number; gapIn: number; studSpacingIn: number; /** Screws through the slot or leg, by number, and from the stud's web to where the track ends. */ screwNo?: number | undefined; endClearIn?: number | undefined }, axialKip: number, method: CfsMethod,
): CfsStrength {
  const clause = "S240-15 B3.2.5.2";
  if (axialKip > 0) return { ok: false, clause, reason: "A slip track carries no axial load." };
  const t = track.thicknessIn;
  const between = (v: number, lo: number, hi: number) => v >= lo - 1e-9 && v <= hi + 1e-9;
  if (!between(s.thicknessIn, 0.0451, 0.0713) || !between(t, 0.0451, 0.0713) || !between(s.depthIn, 3.5, 6) || !between(s.flangeIn, 1.625, 2.5) || !between(track.legIn, 2, 3) ||
    !between(track.studSpacingIn, 12, 24) || !between(m.fyKsi, 33, 50) || !between(track.fyKsi, 33, 50)) {
    return { ok: false, clause, reason: "Outside the tested range of the slip track rule: 43 to 68 mil stud and track, 3.5 to 6 in studs, a 2 to 3 in track leg, 12 to 24 in spacing, 33 to 50 ksi." };
  }
  if (track.screwNo !== undefined && track.screwNo < 10) return { ok: false, clause, reason: `No. ${track.screwNo} screws are smaller than the No. 10 the slip track was tested with.` };
  if (!(track.gapIn > 0)) return { ok: false, clause, reason: "State the slip gap." };
  const engaged = Math.min(1, track.legIn - t - track.gapIn);
  if (engaged < 0.75) return { ok: false, clause, reason: "Less than 3/4 in of the stud stays in the track." };
  const web = webCrippling(s, m, engaged, "end-one-flange", { loose: true });
  if (!web.ok) return web;
  const length = Math.min((0.11 * Math.sqrt(track.gapIn)) / t ** 1.5 + 5.5, track.studSpacingIn);
  if (track.endClearIn !== undefined && track.endClearIn < length / 2 - 1e-9) return { ok: false, clause, reason: `The track ends ${track.endClearIn} in past the stud. It needs half of its effective length, ${(length / 2).toFixed(2)} in.` };
  const leg = { ok: true as const, nominal: (length * t ** 2 * track.fyKsi) / (4 * track.gapIn), safety: 2.8, phi: 0.55, mode: "the slip track's leg bending", clause, notes: [`effective track length ${length.toFixed(2)} in${track.endClearIn === undefined ? `, half of it needed past the stud (${(length / 2).toFixed(2)} in)` : ""}`] };
  if (availableStrength(leg, method) < availableStrength(web, method)) return leg;
  return { ...web, mode: "stud web crippling in the slip track", clause: `${clause}, S100 G5` };
}

/**
 * The end of an axially loaded stud standing on its track's web: the section at
 * Fy with no global buckling, Section E3.1. The gap under it is the standard's
 * own limit (S240-15 C3.4.3), checked by the caller.
 */
export function endBearing(s: CfsShape, m: CfsMaterial): CfsStrength {
  const no = blocked(s, m, {}, "E3.1");
  if (no) return no;
  return { ok: true, nominal: effectiveArea(s, m.fyKsi) * m.fyKsi, safety: 1.8, phi: 0.85, mode: "local strength of the stud's end", clause: "S240-15 C3.4.3, S100 E3.1", notes: [] };
}

/** One screw in shear, Section J4.3: tilting, bearing and the maker's own screw strength. */
export function screwShear(
  first: { thicknessIn: number; fuKsi: number }, second: { thicknessIn: number; fuKsi: number },
  screw: { diameterIn: number; nominalShearKip: number },
): CfsStrength {
  const d = screw.diameterIn;
  if (d < 0.08 || d > 0.25) return { ok: false, clause: "J4", reason: "Screws from 0.08 to 0.25 in across are covered." };
  if (!(screw.nominalShearKip > 0)) return { ok: false, clause: "J4.3.2", reason: "Enter the screw's own shear strength and where it is published." };
  const t1 = first.thicknessIn;
  const t2 = second.thicknessIn;
  const bearing = Math.min(2.7 * t1 * d * first.fuKsi, 2.7 * t2 * d * second.fuKsi);
  const tilting = Math.min(4.2 * Math.sqrt(t2 ** 3 * d) * second.fuKsi, bearing);
  const r = t2 / t1;
  const sheet = r <= 1 ? tilting : r >= 2.5 ? bearing : tilting + ((bearing - tilting) * (r - 1)) / 1.5;
  const own = screw.nominalShearKip <= sheet;
  return {
    ok: true, nominal: Math.min(sheet, screw.nominalShearKip), safety: 3, phi: 0.5,
    mode: own ? "screw shear" : "tilting and bearing", clause: own ? "J4.3.2" : "J4.3.1", notes: [],
  };
}

/** One screw in tension, Section J4.4: pulling out of the far sheet, the head pulling through the near one, or the screw. */
export function screwTension(
  first: { thicknessIn: number; fuKsi: number }, second: { thicknessIn: number; fuKsi: number },
  screw: { diameterIn: number; headIn: number; nominalTensionKip: number },
): Record<"pullOut" | "pullOver" | "screw", CfsStrength> {
  const no = (clause: string, reason: string): CfsStrength => ({ ok: false, clause, reason });
  const yes = (nominal: number, mode: string, clause: string): CfsStrength => ({ ok: true, nominal, safety: 3, phi: 0.5, mode, clause, notes: [] });
  const sized = screw.diameterIn >= 0.08 && screw.diameterIn <= 0.25;
  const head = screw.headIn >= 5 / 16 - 1e-9;
  return {
    pullOut: sized ? yes(0.85 * second.thicknessIn * screw.diameterIn * second.fuKsi, "pull-out", "J4.4.1") : no("J4", "Screws from 0.08 to 0.25 in across are covered."),
    pullOver: head ? yes(1.5 * first.thicknessIn * Math.min(screw.headIn, 0.75) * first.fuKsi, "pull-over", "J4.4.2") : no("J4.4", "A screw in tension needs a head or washer at least 5/16 in across."),
    screw: screw.nominalTensionKip > 0 ? yes(screw.nominalTensionKip, "screw tension", "J4.4.3") : no("J4.4.3", "Enter the screw's own tension strength and where it is published."),
  };
}

/** Deflection stiffness at a service moment: the stress and section are solved together. */
export const serviceInertia = (s: CfsShape, momentKipIn: number, hole?: CfsHole): number => keptInertia(s, hole, momentKipIn);
const keptInertia = keptBySection((s, hole, momentKipIn: number): number => inertiaAt(s, momentKipIn, hole));
/** The stresses on the way belong to this one moment, so they are not kept. */
function inertiaAt(s: CfsShape, momentKipIn: number, hole?: CfsHole): number {
  const g = cfsGross(s);
  if (momentKipIn <= 0) return g.ixIn4;
  let stress = momentKipIn / g.sxIn3;
  let section = bendingAt(s, stress, hole);
  for (let i = 0; i < 40; i++) {
    const next = momentKipIn / section.sCompressionIn3;
    if (Math.abs(next - stress) < 1e-7) break;
    stress = next;
    section = bendingAt(s, stress, hole);
  }
  return Math.min(section.ixIn4, g.ixIn4);
}
