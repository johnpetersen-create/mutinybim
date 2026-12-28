// SPDX-License-Identifier: Apache-2.0
import { beamStabilityFactor, effectiveLength } from "../wood-beam";
import { analyseBeam, BeamAnalysisError, beamNodes, largestBetween, type BeamLoad } from "../wood-member/beam-analysis";

/**
 * Wood members pulled the wrong way: a rafter, joist, ridge or header bent up
 * instead of down, a stud or post in tension, a plate bent between studs, and
 * the plies of a built-up member. Allowable stress, 2018 NDS. Pure: pounds,
 * inches and psi, and every design value stated.
 *
 * Bent up, a member's bottom edge is in compression. Roof or floor sheathing
 * holds the top edge, not that one, so its bracing is asked for on its own.
 */

/** A simple span with an even load and point loads, up positive; `overhang` is the even load's cantilever past the start. */
export interface UpSpan {
  readonly lengthIn: number;
  readonly pli: number;
  readonly points: readonly { readonly atIn: number; readonly lb: number }[];
  readonly overhangIn?: number;
}
export interface UpActions {
  /** Greatest moment that bends the span up, lb-in; 0 when nothing does. */
  readonly moment: number;
  /** The overhang's moment at the support, lb-in. */
  readonly overhangMoment: number;
  readonly shear: number;
  /** Deflection up times EI, lb-in3. */
  readonly deflectionEI: number;
  /** It runs on over supports between its ends: `overhangMoment` is then the greatest the other way, over one of them or at a tail. */
  readonly continuous?: true;
  /** A continuous member's rise bay by bay, each with the length its own limit is measured by: a tail's is twice its length (IBC 2018 Table 1604.3, note i). */
  readonly bays?: readonly UpBay[];
}
export interface UpBay { readonly spanIn: number; readonly deflectionEI: number; readonly tail?: true }

/** The bay that rises most for its length. A short bay beside a long one can pass the long one's limit and not its own. */
function governingBay(a: UpActions, spanIn: number): UpBay {
  return (a.bays ?? []).reduce<UpBay | null>((m, b) => (!m || b.deflectionEI / b.spanIn > m.deflectionEI / m.spanIn ? b : m), null) ?? { spanIn, deflectionEI: a.deflectionEI };
}
const bayText = (a: UpActions, b: UpBay): string => (!a.bays ? "" : b.tail ? ", at a tail, on twice its length" : `, in its ${b.spanIn.toFixed(1)} in. bay`);

/** A member over three or more supports, or cantilevered past one, along its slope from its first support: loads up positive, some of them past an end. */
export interface UpRun {
  readonly supportsIn: readonly number[];
  readonly lines: readonly { readonly fromIn: number; readonly toIn: number; readonly pli: number }[];
  readonly points: readonly { readonly atIn: number; readonly lb: number }[];
}
/** The run as one section on supports that don't settle and hold both ways; null where its supports can't be solved. */
export function upContinuous(r: UpRun): UpActions | null {
  const xs = [...r.supportsIn, ...r.lines.flatMap((l) => [l.fromIn, l.toIn]), ...r.points.map((p) => p.atIn)], lo = Math.min(...xs), hi = Math.max(...xs);
  const loads: BeamLoad[] = [...r.lines.filter((l) => l.toIn - l.fromIn > 1e-6).map((l) => ({ kind: "line" as const, fromIn: l.fromIn - lo, toIn: l.toIn - lo, startPli: l.pli, endPli: l.pli })), ...r.points.map((p) => ({ kind: "point" as const, atIn: p.atIn - lo, lb: p.lb }))];
  const geometry = { lengthIn: hi - lo, ei: 1, supports: r.supportsIn.map((x) => ({ atIn: x - lo })) };
  try {
    const got = analyseBeam(geometry, [loads])[0];
    if (!got) return null;
    const nodes = beamNodes(geometry, loads), most = (f: (x: number, side: -1 | 1) => number) => Math.max(0, ...nodes.slice(1).map((b, i) => { const a = nodes[i] ?? 0; return Math.max(f(a, 1), f(b, -1), largestBetween((x) => f(x, x >= b ? -1 : 1), a, b).value); }));
    const stops = [...new Set([0, ...geometry.supports.map((s) => s.atIn).sort((a, b) => a - b), hi - lo])];
    const first = Math.min(...geometry.supports.map((s) => s.atIn)), last = Math.max(...geometry.supports.map((s) => s.atIn));
    const bays = stops.slice(1).flatMap((to, i): UpBay[] => {
      const from = stops[i] ?? 0, tail = to <= first || from >= last;
      if (to - from <= 1e-6) return [];
      const inside = [from, ...nodes.filter((x) => x > from + 1e-6 && x < to - 1e-6), to], rise = (x: number) => got.at(x).y;
      const deflectionEI = Math.max(0, ...inside.slice(1).map((b, k) => largestBetween(rise, inside[k] ?? from, b).value));
      return [{ spanIn: (to - from) * (tail ? 2 : 1), deflectionEI, ...(tail ? { tail: true as const } : {}) }];
    });
    return { bays, moment: most((x, s) => got.at(x, s).m), overhangMoment: most((x, s) => -got.at(x, s).m), shear: most((x, s) => Math.abs(got.at(x, s).v)), deflectionEI: most((x, s) => got.at(x, s).y), continuous: true };
  } catch (e) {
    if (e instanceof BeamAnalysisError) return null;
    throw e;
  }
}
/** Statics of the span. The overhang's relief is not taken: the span is worked out as if it were not there. */
export function upActions(s: UpSpan): UpActions {
  const L = s.lengthIn, pts = s.points.map((p) => ({ x: Math.min(L, Math.max(0, p.atIn)), p: p.lb }));
  const r0 = (s.pli * L) / 2 + pts.reduce((t, q) => t + (q.p * (L - q.x)) / L, 0);
  const total = s.pli * L + pts.reduce((t, q) => t + q.p, 0);
  const at = (x: number) => r0 * x - (s.pli * x * x) / 2 - pts.reduce((t, q) => t + (x > q.x ? q.p * (x - q.x) : 0), 0);
  // Moment peaks at a point load or where the shear passes zero between two.
  const stops = [0, ...pts.map((q) => q.x), L].sort((a, b) => a - b), xs = [...stops];
  if (s.pli) for (let i = 0; i + 1 < stops.length; i++) {
    const [a = 0, b = 0] = [stops[i], stops[i + 1]], x = (r0 - pts.reduce((t, q) => t + (q.x <= a + 1e-9 ? q.p : 0), 0)) / s.pli;
    if (x > a && x < b) xs.push(x);
  }
  // Conjugate beam by Simpson's rule.
  const n = 400, dx = L / n;
  let area = 0, first = 0;
  const weigh = (i: number) => (i === 0 || i === n ? 1 : i % 2 ? 4 : 2);
  for (let i = 0; i <= n; i++) { const m = at(i * dx); area += (weigh(i) * m * dx) / 3; first += (weigh(i) * m * i * dx * dx) / 3; }
  const slope = area - first / L;
  let best = 0, theta = slope, y = 0;
  for (let i = 0; i < n; i++) { const mid = at((i + 0.5) * dx); y += theta * dx - (mid * dx * dx) / 2; theta -= mid * dx; best = Math.max(best, y); }
  const oh = s.overhangIn ?? 0;
  return { moment: Math.max(0, ...xs.map(at)), overhangMoment: Math.max(0, (s.pli * oh * oh) / 2), shear: Math.max(Math.abs(r0), Math.abs(total - r0), Math.abs(s.pli * oh)), deflectionEI: best };
}

export interface UpSection { /** One ply. */ readonly thicknessIn: number; readonly depthIn: number; readonly plies: number }
export interface UpValues {
  /** Reference design values, psi. Each is asked for only by the check that uses it. */
  readonly fb?: number | undefined; readonly fv?: number | undefined; readonly ft?: number | undefined; readonly e?: number | undefined; readonly emin?: number | undefined;
  readonly cd: number;
  /** Size factor on Fb, and on Ft; repetitive use; flat use; and every other factor (wet service, temperature, incising) as one number. */
  /** Volume factor of a glued laminated or composite member, in place of a size factor. */
  readonly cv?: number | undefined;
  readonly cf?: number | undefined; readonly cft?: number | undefined; readonly cr?: number | undefined; readonly cfu?: number | undefined; readonly other?: number | undefined;
}
export interface UpCheck { readonly what: "bending_up" | "overhang" | "shear" | "deflection_up" | "tension" | "tension_and_bending" | "plate_bending" | "plate_shear" | "plies" | "section" | "held_down" | "stands" | "soil" | "sliding" | "reaction" | "brace" | "bearing" | "hogging" | "sagging" | "footing_shear" | "joint" | "sheathing" | "plate_bolt" | "sole_plate"; readonly label: string; readonly demand: number; readonly capacity: number | null; readonly unit: "psi" | "psf" | "in" | "lb" | "lb-ft" | "ft" | "plf" | "ratio"; readonly ratio: number | null; readonly basis: string; /** What is missing, when it could not be made. */ readonly why?: string }
export const made = (what: UpCheck["what"], label: string, demand: number, capacity: number, unit: UpCheck["unit"], basis: string): UpCheck => ({ what, label, demand, capacity, unit, ratio: demand / capacity, basis });
export const missing = (what: UpCheck["what"], label: string, basis: string, why: string): UpCheck => ({ what, label, demand: 0, capacity: null, unit: "ratio", ratio: null, basis, why });

/** CL with the bottom edge in compression (3.3.3), one ply's breadth; null past a slenderness of 50. `braceIn` 0: held along its whole length. */
export function upStability(sec: UpSection, braceIn: number, spanIn: number, emin: number, fbStar: number): number | null {
  if (braceIn <= 0 || sec.depthIn <= sec.thicknessIn) return 1;
  const le = effectiveLength(braceIn, sec.depthIn, braceIn >= spanIn - 1e-6 ? "uniform" : "other"), rb = Math.sqrt((le * sec.depthIn) / sec.thicknessIn ** 2);
  return rb > 50 ? null : beamStabilityFactor((1.2 * emin) / rb ** 2, fbStar);
}

/** Bending up, shear and deflection of a member on edge. `limit` 240 means L/240. */
export function upBending(a: UpActions, spanIn: number, sec: UpSection, v: UpValues, braceIn: number | undefined, limit: number | undefined): UpCheck[] {
  const b = sec.thicknessIn * sec.plies, d = sec.depthIn, sx = (b * d * d) / 6, other = v.other ?? 1, out: UpCheck[] = [], bay = governingBay(a, spanIn);
  const bend = "NDS 2018 3.3, bottom edge in compression";
  if (v.fb === undefined) out.push(missing("bending_up", "Bending up", bend, "state Fb"));
  else if (braceIn === undefined) out.push(missing("bending_up", "Bending up", bend, "state how the bottom edge is braced: sheathing on top does not hold it"));
  else if (braceIn > 0 && d > sec.thicknessIn && v.emin === undefined) out.push(missing("bending_up", "Bending up", bend, "state Emin"));
  else {
    // CV over 1 acts together with CL; at 1 or less only the smaller of the two counts (NDS 5.3.6, 8.3.6.1).
    const cv = v.cv ?? 1, star = v.fb * v.cd * (v.cf ?? 1) * (v.cr ?? 1) * other * Math.max(cv, 1), cl = upStability(sec, Math.min(braceIn, spanIn), spanIn, (v.emin ?? 0) * other, star);
    if (cl === null) out.push(missing("bending_up", "Bending up", bend, "the bottom edge is too slender (over 50, NDS 3.3.3.7): brace it closer"));
    else {
      const k = Math.min(cl, cv, 1);
      out.push(made("bending_up", "Bending up", a.moment / sx, star * k, "psi", `${bend}, CL ${cl.toFixed(2)}${v.cv === undefined ? "" : `, CV ${cv.toFixed(2)}, the less of the two`}`));
      // The tail is short and its bottom edge is free: braced only at the support. Over a support between its ends the same limit is kept, which is the lower one.
      if (a.overhangMoment > 0) out.push(made("overhang", a.continuous ? "Bending over a support or at a tail" : "Bending up of the overhang", a.overhangMoment / sx, star * k, "psi", bend));
    }
  }
  out.push(v.fv === undefined ? missing("shear", "Shear", "NDS 2018 3.4", "state Fv") : made("shear", "Shear", (1.5 * a.shear) / (b * d), v.fv * v.cd * other, "psi", "NDS 2018 3.4, at the support"));
  if (limit !== undefined) out.push(v.e === undefined ? missing("deflection_up", "Deflection up", "NDS 2018 3.5", "state E") : made("deflection_up", "Deflection up", bay.deflectionEI / (v.e * other * ((b * d ** 3) / 12)), bay.spanIn / limit, "in", `NDS 2018 3.5, against L/${limit} as stated${bayText(a, bay)}`));
  return out;
}

/** A stud or post pulled along its grain, with bending from wind on its face where stated (3.8, 3.9.1). `holeIn` is taken off its depth. */
export function upTension(lb: number, lengthIn: number, sec: UpSection, v: UpValues, facePli: number, holeIn = 0): UpCheck[] {
  const b = sec.thicknessIn * sec.plies, d = sec.depthIn, net = b * (d - holeIn), other = v.other ?? 1, how = "NDS 2018 3.8.1";
  if (v.ft === undefined) return [missing("tension", "Tension along the grain", how, "state Ft")];
  if (net <= 0) return [missing("tension", "Tension along the grain", how, "the stated hole leaves no section")];
  const ft = lb / net, ftA = v.ft * v.cd * (v.cft ?? 1) * other, out = [made("tension", "Tension along the grain", ft, ftA, "psi", how)];
  if (facePli > 0) {
    const bend = "NDS 2018 3.9.1";
    if (v.fb === undefined) return [...out, missing("tension_and_bending", "Tension with bending", bend, "state Fb")];
    const fb = (facePli * lengthIn ** 2) / 8 / ((b * d * d) / 6), star = v.fb * v.cd * (v.cf ?? 1) * (v.cr ?? 1) * other;
    // Eq. 3.9-1; 3.9-2 (net compression on the edge) with CL = 1: sheathing holds both edges of a wall stud, and is asked for.
    out.push(made("tension_and_bending", "Tension with bending", Math.max(ft / ftA + fb / star, (fb - ft) / star), 1, "ratio", bend));
  }
  return out;
}

/** A top plate bent flat by a pull midway between two studs, one simple span: the worst place it can land. */
export function upPlate(lb: number, studSpacingIn: number, sec: UpSection, v: UpValues): UpCheck[] {
  // Plies lie flat, one on another, and are not taken as acting together.
  const area = sec.depthIn * sec.thicknessIn * sec.plies, s = (sec.plies * sec.depthIn * sec.thicknessIn ** 2) / 6, other = v.other ?? 1;
  return [
    v.fb === undefined ? missing("plate_bending", "Plate bent between studs", "NDS 2018 3.3, flatwise", "state Fb") : made("plate_bending", "Plate bent between studs", (lb * studSpacingIn) / 4 / s, v.fb * v.cd * (v.cf ?? 1) * (v.cfu ?? 1) * other, "psi", "NDS 2018 3.3, flatwise, plies apart"),
    v.fv === undefined ? missing("plate_shear", "Plate shear", "NDS 2018 3.4", "state Fv") : made("plate_shear", "Plate shear", (1.5 * lb) / area, v.fv * v.cd * other, "psi", "NDS 2018 3.4, the pull beside a stud"),
  ];
}

/** What the fasteners between plies carry when the pull is on one ply only: every other ply's share crosses to it. */
export const upPlies = (lb: number, plies: number, capacityLb: number | undefined): UpCheck =>
  capacityLb === undefined ? missing("plies", "Between plies", "statics", "state what the fasteners between its plies carry: a tie on one face holds one ply")
    : made("plies", "Between plies", (lb * (plies - 1)) / plies, capacityLb, "lb", "statics: a tie on one ply, equal plies");

/** What an I-joist's maker rates it for upside down, at one load duration. */
export interface ReversedRating { readonly momentLbFt: number; readonly shearLb: number; readonly reactionLb: number; readonly unbracedFt: number; readonly webStiffeners: "fitted" | "not_required"; readonly eiLbIn2?: number | undefined; readonly source: string }
/**
 * An I-joist bent up. NDS 7.4 leaves its strength, the bracing of the flange
 * that is now squeezed and the web at a pull on a flange to its maker, so each
 * is compared with the maker's value for that condition and nothing is worked
 * out from its ordinary one.
 */
export function upJoist(a: UpActions, endLb: number, spanIn: number, r: ReversedRating | undefined, braceIn: number | undefined, limit: number | undefined): UpCheck[] {
  const how = "NDS 2018 7.4: the maker's value upside down";
  if (!r) return [missing("bending_up", "Bending up", how, "state its maker's values for load that lifts it: they are not its ordinary ones")];
  const by = `${how} (${r.source})`, bay = governingBay(a, spanIn), free = Math.min(braceIn ?? spanIn, spanIn) / 12;
  return [
    made("bending_up", "Bending up", Math.max(a.moment, a.overhangMoment) / 12, r.momentLbFt, "lb-ft", by),
    made("shear", "Shear", a.shear, r.shearLb, "lb", by),
    made("reaction", "Held down at its end", endLb, r.reactionLb, "lb", `${by}, web stiffeners ${r.webStiffeners === "fitted" ? "fitted" : "not needed, by its maker"}`),
    braceIn === undefined ? missing("brace", "Bottom flange held", by, "state how the bottom flange is braced: sheathing on top does not hold it") : made("brace", "Bottom flange held", free, r.unbracedFt, "ft", by),
    ...(limit === undefined ? [] : [r.eiLbIn2 === undefined ? missing("deflection_up", "Deflection up", by, "state its EI") : made("deflection_up", "Deflection up", bay.deflectionEI / r.eiLbIn2, bay.spanIn / limit, "in", `${by}, against L/${limit} as stated${bayText(a, bay)}, shear deflection not in it`)]),
  ];
}

/** Wood squeezed across its grain under a strap, washer or plate (3.10.2). CD does not apply to it, and Cb only to a seat under 6 in. long and 3 in. or more from the end (3.10.4). */
export function upBearing(lb: number, s: { readonly lengthIn: number; readonly widthIn: number; readonly round?: boolean | undefined; readonly holeIn?: number | undefined; readonly endIn: number; readonly seats: number; readonly fcPerp: number; readonly factor?: number | undefined; readonly kind: string }): UpCheck {
  const how = "NDS 2018 3.10.2", hole = (Math.PI * (s.holeIn ?? 0) ** 2) / 4, area = (s.round ? (Math.PI * s.lengthIn ** 2) / 4 : s.lengthIn * s.widthIn) - hole;
  if (!(area > 0)) return missing("bearing", `Bearing under the ${s.kind}`, how, "the stated hole leaves no area");
  const cb = s.lengthIn < 6 && s.endIn >= 3 ? (s.lengthIn + 0.375) / s.lengthIn : 1;
  return made("bearing", `Bearing under the ${s.kind}`, lb / (area * s.seats), s.fcPerp * (s.factor ?? 1) * cb, "psi", `${how}, Cb ${cb.toFixed(2)}, no load duration factor`);
}
