// SPDX-License-Identifier: Apache-2.0
import { pick } from "./plane-frame";
import { cfsFlats, cfsGross, type CfsShape } from "./cfs-section";
import { CFS_E, CFS_G, distortionalStress, effectiveBending, effectiveWidth, lateralStress, lippedFlange, PLATE, sectionLimit, type CfsHole, type CfsMaterial, type CfsStrength } from "./cfs-strength";

/**
 * A C or a track bent about its weak axis, a track bent about its strong one,
 * and the stress a load off the shear center adds. AISI S100-16 (2020) with
 * S2-20, Effective Width Method. Inches, kips and ksi.
 */

/** Which side of the section the moment compresses: the web, or the ends of the flanges. */
export type WeakSide = "web" | "tips";

/** Table B4.1-1 and the grades covered, for a section whose flanges have no lips. */
export function plainLimit(s: CfsShape, m: CfsMaterial): string | null {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  if (s.kind !== "track" && s.kind !== "channel") return `${s.designation} is not a track or a channel.`;
  if (m.fyKsi < 25 || m.fyKsi > 80) return `Fy of ${m.fyKsi} ksi is outside 25 to 80 ksi.`;
  if (f.web / t > 200) return `The web's h/t of ${(f.web / t).toFixed(0)} is over 200.`;
  if (f.flange / t > 60) return `The flange's w/t of ${(f.flange / t).toFixed(0)} is over 60.`;
  if (s.radiusIn / t > 10) return `The bend's R/t of ${(s.radiusIn / t).toFixed(1)} is over 10.`;
  return null;
}
const limitOf = (s: CfsShape, m: CfsMaterial) => (s.kind === "stud" ? sectionLimit(s, m) : plainLimit(s, m));

const slenderness = (w: number, t: number, k: number, f: number) => Math.sqrt(f / (k * PLATE * (t / w) ** 2));

/** Effective width of a flange with no lip, one edge in tension, Appendix 1 Section 1.2.2. `f1` is the compression, `f2` the tension across from it. */
export function plainFlangeWidth(s: CfsShape, side: WeakSide, f1: number, f2: number): number {
  const w = cfsFlats(s).flange;
  const t = s.thicknessIn;
  if (w <= 0 || f1 <= 0) return Math.max(0, w);
  const psi = Math.abs(f2 / f1);
  if (side === "web") {
    if (psi >= 1) return w;
    const l = slenderness(w, t, 1.7 + 5 * psi + 17.1 * psi ** 2, f1);
    return l <= 0.673 ? w : w * Math.min(1, ((1 - psi) * (1 - 0.22 / l)) / l + psi);
  }
  const [bo, ho] = [s.flangeIn, s.depthIn];
  // Alternative 1, tested on plain channels.
  if (bo / ho >= 0.1 && bo / ho <= 1) {
    const l = slenderness(w, t, 0.145 * (bo / ho) + 1.256, f1);
    return l <= 0.856 ? w : (w * 0.925) / Math.sqrt(l);
  }
  const l = slenderness(w, t, 0.57 + 0.21 * psi + 0.07 * psi ** 2, f1);
  return l <= 0.673 * (1 + psi) ? w : w * Math.min(1, ((1 + psi) * (1 - (0.22 * (1 + psi)) / l)) / l);
}

export interface WeakSection { readonly iyIn4: number; readonly sCompressionIn3: number; readonly sTensionIn3: number; /** From the web's outer face. */ readonly neutralIn: number }

/** The section bent about its weak axis with its extreme compression fiber at `stress`. Zero stress gives the gross section. */
export function weakSection(s: CfsShape, stress: number, side: WeakSide, hole?: CfsHole): WeakSection {
  const f = cfsFlats(s);
  const t = s.thicknessIn;
  const B = s.flangeIn;
  const c = f.corner;
  const lipped = s.lipIn > 0;
  let neutral = B / 3;
  let out!: WeakSection;
  for (let turn = 0; turn < 60; turn++) {
    const at = (x: number) => (side === "web" ? (stress * (neutral - x)) / neutral : (stress * (x - neutral)) / (B - neutral));
    let web = f.web - (hole?.depthIn ?? 0);
    let lip = f.lip;
    /** What of each flange is lost, from and to. */
    let gone: [number, number] = [0, 0];
    if (stress > 0 && side === "web") {
      web = hole ? 2 * effectiveWidth((f.web - hole.depthIn) / 2, t, 0.43, stress) : effectiveWidth(f.web, t, 4, stress);
      const [f1, f2] = [at(c), at(c + f.flange)];
      if (f1 > 0 && f2 < 0) {
        if (!lipped) { const b = plainFlangeWidth(s, side, f1, f2); gone = [c + b, c + f.flange]; }
        else {
          const psi = Math.abs(f2 / f1);
          const be = effectiveWidth(f.flange, t, 4 + 2 * (1 + psi) ** 3 + 2 * (1 + psi), f1);
          const b1 = be / (3 + psi);
          const b2 = psi > 0.236 ? be / 2 : be - b1;
          if (b1 + b2 < neutral - c) gone = [c + b1, neutral - b2];
        }
      }
    } else if (stress > 0) {
      const f1 = at(c + f.flange);
      if (!lipped) { const b = plainFlangeWidth(s, side, f1, Math.min(0, at(c))); gone = [c + b, c + f.flange]; }
      else {
        // The flange as if its whole width were at the tip's stress, which is more than it has.
        const flange = lippedFlange(s, stress);
        const lost = f.flange - flange.flange;
        gone = [c + (f.flange - lost) / 2, c + (f.flange + lost) / 2];
        lip = effectiveWidth(f.lip, t, 0.43, stress) * flange.lipFactor;
      }
    }
    const lost = gone[1] - gone[0];
    const near = c - f.arcCentroid;
    /** length, distance from the web's outer face, own inertia */
    const lines: [number, number, number][] = [
      [web, t / 2, 0], [2 * f.arc, near, 2 * f.arcOwn], [2 * f.flange, c + f.flange / 2, (2 * f.flange ** 3) / 12],
      [-2 * lost, (gone[0] + gone[1]) / 2, (-2 * lost ** 3) / 12],
      ...(lipped ? [[2 * f.arc, B - near, 2 * f.arcOwn], [2 * lip, B - t / 2, 0]] as [number, number, number][] : []),
    ];
    const length = lines.reduce((sum, [l]) => sum + l, 0);
    const next = lines.reduce((sum, [l, x]) => sum + l * x, 0) / length;
    const iy = t * lines.reduce((sum, [l, x, own]) => sum + own + l * (x - next) ** 2, 0);
    const [press, pull] = side === "web" ? [next, B - next] : [B - next, next];
    out = { iyIn4: iy, sCompressionIn3: iy / press, sTensionIn3: iy / pull, neutralIn: next };
    if (Math.abs(next - neutral) < 1e-10) break;
    neutral = next;
  }
  return out;
}

export interface MidlinePoint { readonly x: number; readonly y: number; /** Normalised sectorial coordinate about the shear center, in². */ readonly omega: number; readonly webCorner: boolean }

interface Corner { readonly x: number; readonly y: number; readonly raw: number }

/** The section as straight lines at mid-thickness, square corners, x from the web toward the lips and y up. */
export function midline(s: CfsShape): { readonly points: readonly MidlinePoint[]; readonly cwIn6: number; /** The product of warping and height: zero about the true shear center. */ readonly unbalanced: number; readonly jIn: number; readonly centroidIn: number } {
  const t = s.thicknessIn;
  const g = cfsGross(s);
  const a = s.depthIn - t;
  const b = s.flangeIn - (s.lipIn > 0 ? t : t / 2);
  const c = s.lipIn > 0 ? s.lipIn - t / 2 : 0;
  const line = [...(c ? [{ x: b, y: a / 2 - c }] : []), { x: b, y: a / 2 }, { x: 0, y: a / 2 }, { x: 0, y: -a / 2 }, { x: b, y: -a / 2 }, ...(c ? [{ x: b, y: c - a / 2 }] : [])];
  const xs = -g.mIn;
  const raw = [0];
  // Twice the area swept from the shear center, positive counterclockwise.
  for (let i = 1; i < line.length; i++) { const [p, q] = [pick(line, i - 1), pick(line, i)]; raw.push(pick(raw, i - 1) + (p.x - xs) * q.y - (q.x - xs) * p.y); }
  let [area, first, xsum] = [0, 0, 0];
  const seg = (use: (from: Corner, to: Corner, len: number) => void) => { for (let i = 1; i < line.length; i++) { const [p, q] = [pick(line, i - 1), pick(line, i)]; use({ ...p, raw: pick(raw, i - 1) }, { ...q, raw: pick(raw, i) }, Math.hypot(q.x - p.x, q.y - p.y)); } };
  seg((p, q, len) => { area += len; first += (len * (p.raw + q.raw)) / 2; xsum += (len * (p.x + q.x)) / 2; });
  const xbar = xsum / area;
  let [cw, mix, cubic, iy] = [0, 0, 0, 0];
  seg((p, q, len) => {
    const [w1, w2] = [p.raw - first / area, q.raw - first / area];
    cw += (len * t * (w1 * w1 + w1 * w2 + w2 * w2)) / 3;
    mix += (len * t * (2 * w1 * p.y + 2 * w2 * q.y + w1 * q.y + w2 * p.y)) / 6;
    // Three Gauss points integrate the cubic exactly.
    for (const [u, k] of [[-Math.sqrt(0.6), 5 / 9], [0, 8 / 9], [Math.sqrt(0.6), 5 / 9]] as const) {
      const x = p.x + ((1 + u) / 2) * (q.x - p.x) - xbar;
      const y = p.y + ((1 + u) / 2) * (q.y - p.y);
      cubic += (k * len * t * (x ** 3 + x * y * y)) / 2;
      iy += (k * len * t * x * x) / 2;
    }
  });
  return { points: line.map((p, i) => ({ ...p, omega: pick(raw, i) - first / area, webCorner: p.x === 0 })), cwIn6: cw, unbalanced: mix, jIn: cubic / (2 * iy) - (xs - xbar), centroidIn: xbar };
}

export interface WeakOptions {
  readonly side: WeakSide;
  /** Between points held against moving along the web's depth, and against twist. */
  readonly lxIn: number;
  readonly ltIn: number;
  /** Smaller over larger end moment of that length, positive for a double curve. Leave out where the moment peaks between its ends. */
  readonly endMoments?: number;
  readonly hole?: CfsHole;
  /** Elastic distortional buckling stress with the lips compressed, from an engineer's own analysis. Left out, a lower bound stands in. */
  readonly fcrdKsi?: number;
}

/** Weak-axis bending: F2.1.2 with F3.1, and F4 for lips in compression. */
export function weakAxisBending(s: CfsShape, m: CfsMaterial, o: WeakOptions): CfsStrength {
  const clause = "F2.1.2, F3.1";
  const limit = limitOf(s, m);
  if (limit) return { ok: false, clause, reason: limit };
  const lipped = s.lipIn > 0;
  // S100 has no formula for lips compressed by weak-axis bending. The stress for the whole section compressed as hard
  // as the lips is never more: there the web pushes the flange over, and here it is in tension and holds it back.
  const fcrd = lipped && o.side === "tips" ? o.fcrdKsi ?? distortionalStress(s, "compression", {}).fcrdKsi : null;
  const g = cfsGross(s);
  const gross = weakSection(s, 0, o.side, o.hole);
  const lines = midline(s);
  const ctf = o.endMoments === undefined ? 1 : 0.6 - 0.4 * Math.max(-1, Math.min(1, o.endMoments));
  const ex = (Math.PI ** 2 * CFS_E) / (o.lxIn / g.rxIn) ** 2;
  const twist = (CFS_G * g.jIn4 + (Math.PI ** 2 * CFS_E * g.cwIn6) / o.ltIn ** 2) / (g.areaIn2 * g.roIn ** 2);
  const cs = o.side === "web" ? 1 : -1;
  const fcre = ((cs * g.areaIn2 * ex) / (ctf * gross.sCompressionIn3)) * (lines.jIn + cs * Math.sqrt(lines.jIn ** 2 + g.roIn ** 2 * (twist / ex)));
  const fn = lateralStress(m.fyKsi, fcre);
  // The flange tips usually yield in tension first: then the web is under less stress and more of it works.
  let stress = fn;
  let section = weakSection(s, stress, o.side, o.hole);
  let local = section.sCompressionIn3 * stress;
  let pulled = false;
  for (let i = 0; i < 60 && section.sTensionIn3 * m.fyKsi < section.sCompressionIn3 * stress - 1e-9; i++) {
    pulled = true;
    stress = (section.sTensionIn3 * m.fyKsi) / section.sCompressionIn3;
    section = weakSection(s, stress, o.side, o.hole);
    local = section.sTensionIn3 * m.fyKsi;
  }
  local = Math.min(local, section.sCompressionIn3 * fn, section.sTensionIn3 * m.fyKsi);
  let distortional = Infinity;
  if (fcrd !== null) {
    const my = Math.min(gross.sCompressionIn3, gross.sTensionIn3) * m.fyKsi;
    const l = Math.sqrt(my / (gross.sCompressionIn3 * fcrd));
    distortional = l <= 0.673 ? my : (my * (1 - 0.22 / l)) / l;
  }
  const governs = distortional < local;
  return {
    ok: true, nominal: Math.min(local, distortional), safety: 1.67, phi: 0.9,
    mode: governs ? "distortional buckling of the lips" : fn < m.fyKsi && !pulled ? "lateral-torsional buckling with local buckling" : pulled ? "tension yielding with local buckling" : "yielding with local buckling",
    clause: governs ? "F4" : clause, notes: [`Fcre ${fcre.toFixed(1)} ksi, Fn ${fn.toFixed(2)} ksi, ${o.side === "web" ? "web" : "flange ends"} compressed`, ...(fcrd === null ? [] : [`lips buckle with their flanges at ${fcrd.toFixed(1)} ksi, ${o.fcrdKsi ? "as entered" : "taken as if the whole section were compressed (rational, A1.2(c))"}`])],
  };
}

/** A track or channel bent about its strong axis: F2 with F3.1. F4 is for flanges with lips. */
export function plainStrongBending(s: CfsShape, m: CfsMaterial, l: { readonly lyIn: number; readonly ltIn: number; readonly cb?: number } | "braced"): CfsStrength {
  const clause = "F2, F3.1";
  const limit = plainLimit(s, m);
  if (limit) return { ok: false, clause, reason: limit };
  const g = cfsGross(s);
  let fn = m.fyKsi;
  if (l !== "braced") {
    const ey = (Math.PI ** 2 * CFS_E) / (l.lyIn / g.ryIn) ** 2;
    const twist = (CFS_G * g.jIn4 + (Math.PI ** 2 * CFS_E * g.cwIn6) / l.ltIn ** 2) / (g.areaIn2 * g.roIn ** 2);
    fn = lateralStress(m.fyKsi, ((l.cb ?? 1) * g.roIn * g.areaIn2 * Math.sqrt(ey * twist)) / g.sxIn3);
  }
  const e = effectiveBending(s, fn);
  return { ok: true, nominal: Math.min(e.sCompressionIn3 * fn, e.sTensionIn3 * m.fyKsi), safety: 1.67, phi: 0.9, clause, mode: fn < m.fyKsi ? "lateral-torsional buckling with local buckling" : "yielding with local buckling", notes: [`Fn ${fn.toFixed(2)} ksi`] };
}

/** A track's web in shear, Section G2.1. */
export function plainShear(s: CfsShape, m: CfsMaterial): CfsStrength {
  const limit = plainLimit(s, m);
  if (limit) return { ok: false, clause: "G2.1", reason: limit };
  return shearOfPlate(cfsFlats(s).web, s.thicknessIn, m.fyKsi, 5.34, "G2.1");
}
/** Shear across both flanges, as when a track is loaded square to its web. Each is a plate held along one edge, k = 1.28 (rational analysis, A1.2(c)). */
export function flangeShear(s: CfsShape, m: CfsMaterial): CfsStrength {
  const limit = limitOf(s, m);
  if (limit) return { ok: false, clause: "A1.2(c)", reason: limit };
  const one = shearOfPlate(cfsFlats(s).flange, s.thicknessIn, m.fyKsi, 1.28, "A1.2(c), G2.1");
  return one.ok ? { ...one, nominal: 2 * one.nominal, safety: 2, phi: 0.8 } : one;
}
function shearOfPlate(h: number, t: number, fy: number, kv: number, clause: string): CfsStrength {
  const vy = 0.6 * h * t * fy;
  const vcr = h * t * kv * PLATE * (t / h) ** 2;
  const l = Math.sqrt(vy / vcr);
  return { ok: true, nominal: l <= 0.815 ? vy : l <= 1.227 ? 0.815 * Math.sqrt(vcr * vy) : vcr, safety: 1.6, phi: 0.95, clause, mode: l <= 0.815 ? "yielding in shear" : "shear buckling", notes: [] };
}

export interface CfsTwist {
  /** Largest bimoment, kip-in². */
  readonly bimoment: number;
  /** What strong-axis strength is multiplied by, Section H4. */
  readonly factor: number;
  readonly warpingKsi: number;
  readonly atWebCorner: boolean;
}

/**
 * Bending with twist from a load that misses the shear center, Section H4.
 * The member is held against twist at `lengthIn` with its ends free to warp,
 * which is the most warping a length between two holds can have.
 *
 * `offsetIn` is the load's line from the middle of the web, positive toward
 * the lips; the shear center is `m` behind the web. `perIn` and `point` are the
 * loads across the web that twist it, and `momentKipIn` the bending with them.
 */
export function twistFactor(s: CfsShape, o: { readonly momentKipIn: number; readonly perIn: number; readonly point?: number; readonly offsetIn: number; readonly lengthIn: number }): CfsTwist {
  const g = cfsGross(s);
  const lines = midline(s);
  const e = o.offsetIn + g.mIn;
  const a = Math.sqrt((CFS_E * g.cwIn6) / (CFS_G * g.jIn4));
  const x = o.lengthIn / (2 * a);
  const bimoment = Math.abs(e) * (o.perIn * a * a * (1 - 1 / Math.cosh(x)) + (((o.point ?? 0) * a) / 2) * Math.tanh(x));
  // A downward load to the lips' side of the shear center turns the section clockwise.
  const sign = -Math.sign(e);
  const top = (s.depthIn - s.thicknessIn) / 2;
  let worst = { sum: 0, bend: 0, warp: 0, corner: false };
  for (const p of lines.points) {
    const bend = (-o.momentKipIn * p.y) / g.ixIn4;
    const warp = (sign * bimoment * p.omega) / lines.cwIn6;
    if (Math.abs(bend + warp) > worst.sum) worst = { sum: Math.abs(bend + warp), bend, warp, corner: p.webCorner };
  }
  if (!(worst.sum > 0)) return { bimoment, factor: 1, warpingKsi: 0, atWebCorner: false };
  const plain = (o.momentKipIn * top) / g.ixIn4 / worst.sum;
  return { bimoment, factor: Math.min(1, plain * (worst.corner && s.lipIn > 0 ? 1.15 : 1)), warpingKsi: Math.abs(worst.warp), atWebCorner: worst.corner };
}
