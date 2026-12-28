// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { bar, barSizeSchema, flexureCapacity, oneWayShearVc, PHI_SHEAR, sizeEffect } from "../aci-concrete";
import { hookLength, lapLength, straightLength } from "./bar-anchorage";
import { n0, n2, Tally, type FoundationCheckItem } from "./check-tally";
import { plainMoment, plainShear } from "./footing-engine";
import { combine, type CaseValues, type LoadCombination } from "./load-cases";

/**
 * A stem wall as a wall: soil, water and load on the fill pushing it, its
 * bending and shear, its bars and their anchorage into the footing, and what
 * it hands to the footing and to whatever holds its top. Soil values are
 * stated or the wall isn't checked. The fill on the low side is never counted
 * as help. A foot of wall at a time, bending up and down only.
 */

const num = z.number().finite();
const non = num.nonnegative();
const source = z.string().trim().min(3).max(200);
const force = z.strictObject({ restraint: source, capacityPlf: num.positive(), /** Which loads the capacity is stated for: unfactored, or strength with its factor in it. */ basis: z.enum(["allowable", "strength"]), source });
export const retainedSchema = z.strictObject({
  source,
  /** Total unit weight of the fill, and saturated below the water. */
  unitWeightPcf: num.min(60).max(180), saturatedPcf: num.min(70).max(180).optional(),
  pressure: z.union([
    /** A pressure that grows by this much a foot. Below water, `submergedPcf` is the soil's own share; the water is added. */
    z.strictObject({ kind: z.literal("fluid"), pcf: num.positive().max(200), submergedPcf: num.positive().max(200).optional() }),
    z.strictObject({ kind: z.literal("coefficient"), k: num.positive().max(3) }),
  ]),
  state: z.enum(["at_rest", "active"]),
  /** Who says that state applies, and why. */
  justification: source,
  /** Load on the ground behind the wall. Zero is stated, not assumed. */
  surchargePsf: non.max(10_000),
  /** Depth of the ground water below the high side's grade, or "none" from the soil report. */
  water: z.union([z.literal("none"), z.strictObject({ depthFt: non.max(100) })]),
  seismicCategory: z.enum(["A", "B", "C", "D", "E", "F"]),
});
const fill = z.strictObject({
  /** Feet along the wall from its start. */
  fromFt: non, toFt: num.positive(),
  /** Grade over the top of the footing, the high side and the low side, ft. */
  highFt: non.max(40), lowFt: non.max(40),
  /** Seismic earth pressure for this height, from the soil report: its resultant and how far over the footing it acts. */
  seismic: z.strictObject({ plf: num.positive(), atFt: non, source }).optional(),
}).refine((f) => f.toFt > f.fromFt, "a fill's toFt must be past its fromFt").refine((f) => f.highFt >= f.lowFt, "highFt is the higher side");
const spaced = z.strictObject({ size: barSizeSchema, spacingIn: num.positive().max(48) });
export const stemSchema = z.strictObject({
  /** The side the higher fill is on, looking from the wall's start to its end. */
  side: z.enum(["left", "right"]),
  backfill: z.array(fill).min(1).max(40),
  support: z.union([
    z.strictObject({ kind: z.literal("cantilever") }),
    /** Held at its top and pinned at the footing. */
    force.extend({ kind: z.literal("propped"), /** A floor or roof diaphragm that gives enough for active pressure (IBC 1610.1). */ flexibleDiaphragm: z.boolean().optional() }),
  ]),
  /** What takes the wall's push at the footing, a slab say. Left out, the footing takes it. */
  base: force.optional(),
  /** Left out, the wall is plain concrete. */
  bars: z.strictObject({
    vertical: spaced, /** The face the vertical bars are near, and the clear cover over them there. */ face: z.enum(["soil", "inside"]), coverIn: num.positive().max(12), horizontal: spaced,
    /** Bars from the footing lapped with the vertical ones. Left out, the vertical bars run into the footing. */
    dowels: spaced.extend({ lapIn: num.positive() }).optional(),
    intoFooting: z.enum(["hook", "straight"]),
    /** The joint on the footing is cleaned and roughened to 1/4 in (ACI 318-19 Table 22.9.4.2). */
    roughened: z.boolean(),
    /** The inside face is neither on soil nor in the weather. */
    insideDry: z.boolean().optional(),
  }).optional(),
});
export type RetainedSoil = z.output<typeof retainedSchema>;
export type StemDesign = z.output<typeof stemSchema>;
export type StemFill = StemDesign["backfill"][number];

export const WATER_PCF = 62.4;
const ACI = "ACI 318-19";
export const STEM_LIMITS = "One foot of wall at a time: no corners, curve or openings help or hurt it, the load on it is centered, and the fill on its low side is left out. Compaction, vehicles, frost and swelling soil aren't covered.";

/* ---------- pressure ---------- */
/** Unit pressures of a soil: what each foot of depth adds sideways, over and under the water, and what a load on top adds. */
function rates(s: RetainedSoil): { readonly dry: number; readonly wet: number; readonly load: number; readonly waterAt: number } | string {
  const waterAt = s.water === "none" ? Infinity : s.water.depthFt, wet = waterAt < Infinity;
  if (s.pressure.kind === "fluid") {
    if (wet && s.pressure.submergedPcf === undefined) return "state the fluid pressure of the submerged soil (submergedPcf), without the water";
    return { dry: s.pressure.pcf, wet: s.pressure.submergedPcf ?? 0, load: s.pressure.pcf / s.unitWeightPcf, waterAt };
  }
  if (wet && s.saturatedPcf === undefined) return "state the fill's saturated unit weight (saturatedPcf), as there is ground water";
  return { dry: s.pressure.k * s.unitWeightPcf, wet: s.pressure.k * Math.max(0, (s.saturatedPcf ?? WATER_PCF) - WATER_PCF), load: s.pressure.k, waterAt };
}
/** One straight-sided slice of a pressure diagram, by height over the footing's top (negative beside the footing). */
interface Slice { readonly y0: number; readonly y1: number; readonly p0: number; readonly p1: number }
export interface EarthPressure { /** The soil alone. */ readonly soil: readonly Slice[]; /** Water and load on the fill. */ readonly other: readonly Slice[] }
/** Service pressure in psf from `fromFt` (0, or minus the footing's thickness) up to the grade. */
export function earthPressure(s: RetainedSoil, highFt: number, fromFt = 0): EarthPressure | string {
  const r = rates(s);
  if (typeof r === "string") return r;
  const top = highFt, cut = Math.max(fromFt, Math.min(top, highFt - r.waterAt)), at = (y: number) => { const z = highFt - y, dry = Math.min(z, r.waterAt); return r.dry * dry + r.wet * (z - dry); };
  const span = (y0: number, y1: number, p: (y: number) => number): Slice[] => (y1 - y0 > 1e-9 ? [{ y0, y1, p0: p(y0), p1: p(y1) }] : []);
  return {
    soil: [...span(fromFt, cut, at), ...span(cut, top, at)],
    other: [...span(fromFt, cut, (y) => WATER_PCF * (highFt - r.waterAt - y)), ...(s.surchargePsf ? span(fromFt, top, () => r.load * s.surchargePsf) : [])],
  };
}
/** Force of slices above `from`, and its moment about there. */
export function pushAbove(slices: readonly Slice[], from: number): { readonly force: number; readonly moment: number } {
  let [f, m] = [0, 0];
  for (const s of slices) {
    const a = Math.max(from, s.y0);
    if (a >= s.y1) continue;
    const pa = s.p0 + ((s.p1 - s.p0) * (a - s.y0)) / (s.y1 - s.y0), h = s.y1 - a;
    // A trapezoid: the load, and its moment about `from`.
    f += ((pa + s.p1) * h) / 2; m += ((pa + s.p1) * h * (a - from)) / 2 + (h * h * (pa + 2 * s.p1)) / 6;
  }
  return { force: f, moment: m };
}
/** What the pressure does to a wall `heightFt` high: at its foot when it stands alone, or between a held top and a pinned foot. */
export function stemActions(slices: readonly Slice[], heightFt: number, propped: boolean, point: { readonly plf: number; readonly atFt: number } | null = null): { readonly foot: number; readonly top: number; readonly moment: number; readonly atFt: number } {
  const above = (y: number) => { const s = pushAbove(slices, y), q = point && point.atFt > y ? point : null; return { force: s.force + (q?.plf ?? 0), moment: s.moment + (q ? q.plf * (q.atFt - y) : 0) }; };
  const all = above(0);
  if (!propped) return { foot: all.force, top: 0, moment: all.moment, atFt: 0 };
  const top = all.moment / heightFt;
  // Shear falls to zero where the load above balances the top's reaction: the greatest moment.
  let [lo, hi] = [0, heightFt];
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (above(mid).force > top) lo = mid; else hi = mid; }
  const y = (lo + hi) / 2;
  return { foot: all.force - top, top, moment: top * (heightFt - y) - above(y).moment, atFt: y };
}

/** What a fill hands to the footing, a foot of wall: pushes at its top and turning about its middle there, positive toward the wall's right, and the weights on it. */
export interface EarthOnFooting { readonly push: CaseValues; readonly turn: CaseValues; /** Turning by weight that stands off its middle. */ readonly offset: CaseValues; readonly vertical: CaseValues; /** Soil on both sides of the wall, lb, and its turning about the middle. */ readonly soilWeight: number; readonly soilTurn: number; /** Psf on the footing past the wall, high side: soil, and the load on it. */ readonly heelPsf: number; readonly heelLoadPsf: number; /** Force the base restraint takes instead, service. */ readonly held: CaseValues }
export function earthOnFooting(s: RetainedSoil, stem: StemDesign, f: StemFill, heightFt: number, wallFt: number, widthFt: number, thicknessFt: number): EarthOnFooting | string {
  const whole = earthPressure(s, f.highFt, -thicknessFt);
  if (typeof whole === "string") return whole;
  const toward = stem.side === "left" ? 1 : -1, propped = stem.support.kind === "propped", past = (widthFt - wallFt) / 2;
  const put = (slices: readonly Slice[], point: { readonly plf: number; readonly atFt: number } | null) => {
    // The top's reaction comes off first; what is left acts on the footing, moved to its top.
    const top = propped ? stemActions(slices, heightFt, true, point).top : 0;
    const all = pushAbove(slices, -thicknessFt), push = all.force + (point?.plf ?? 0) - top, moment = all.moment + (point ? point.plf * (point.atFt + thicknessFt) : 0) - top * (heightFt + thicknessFt);
    return { push: toward * push, turn: toward * (moment - push * thicknessFt) };
  };
  const earth = put(whole.soil, null), water = put(whole.other, null), shake = f.seismic ? put([], f.seismic) : null;
  const wetAt = s.water === "none" ? Infinity : s.water.depthFt, column = (h: number) => { const dry = Math.min(h, Math.max(0, h - (f.highFt - wetAt))); return s.unitWeightPcf * dry + (s.saturatedPcf ?? s.unitWeightPcf) * (h - dry); };
  const heel = column(f.highFt), toe = s.unitWeightPcf * f.lowFt, arm = (wallFt + past) / 2;
  const head = Math.max(0, f.highFt + thicknessFt - wetAt), pushes: CaseValues = { earth: earth.push, water: water.push, ...(shake ? { seismic: shake.push } : {}) };
  return {
    push: stem.base ? {} : pushes, held: stem.base ? pushes : {}, turn: { earth: earth.turn, water: water.turn, ...(shake ? { seismic: shake.turn } : {}) }, offset: { surcharge: -toward * s.surchargePsf * past * arm },
    // Water lifts the whole underside at the high side's head: the most it can.
    vertical: { surcharge: s.surchargePsf * past, ...(head ? { uplift: -WATER_PCF * head * widthFt } : {}) },
    soilWeight: (heel + toe) * past, soilTurn: -toward * (heel - toe) * past * arm, heelPsf: heel, heelLoadPsf: s.surchargePsf,
  };
}

/** Why a wall's stated fill can't be used, or null. */
export function fillProblem(s: RetainedSoil, stem: StemDesign, heightFt: number, runFt: number): string | null {
  const list = [...stem.backfill].sort((a, b) => a.fromFt - b.fromFt);
  let to = 0;
  for (const f of list) {
    if (f.fromFt > to + 0.1) return `no fill is stated from ${n2(to)} to ${n2(f.fromFt)} ft along it`;
    if (f.fromFt < to - 0.1) return `two fills are stated at ${n2(f.fromFt)} ft along it`;
    to = f.toFt;
  }
  if (to < runFt - 0.1) return `no fill is stated from ${n2(to)} to ${n2(runFt)} ft along it`;
  const high = Math.max(...list.map((f) => f.highFt));
  if (high > heightFt + 1e-6) return `the fill is ${n2(high)} ft deep and the wall ${n2(heightFt)} ft high`;
  if (s.state === "active" && stem.support.kind === "propped" && !(stem.support.flexibleDiaphragm && high <= 8)) return "active pressure is stated for a wall held at its top. Use at-rest pressure unless a flexible diaphragm holds it and it is no more than 8 ft below grade (IBC 1610.1)";
  const shaken = list.find((f) => !f.seismic && f.highFt > 6);
  if (/[DEF]/.test(s.seismicCategory) && shaken) return `${n2(shaken.highFt)} ft of fill stands against it in Seismic Design Category ${s.seismicCategory}: state the seismic earth pressure from the soil report (ASCE 7 11.8.3, IBC 1803.5.12)`;
  const r = rates(s);
  return typeof r === "string" ? r : null;
}

export interface StemCheck {
  /** The wall it is under. */
  readonly hostId: string;
  readonly status: "ok" | "over" | "not_checked";
  readonly why: string;
  readonly support: "cantilever" | "propped" | null;
  /** Greatest reaction on what holds its top, unfactored, lb/ft. */
  readonly topReactionPlf: number | null;
  /** Each length of fill: the unfactored push at the footing, and the greatest moment and how high. */
  readonly segments: readonly { readonly fromFt: number; readonly toFt: number; readonly highFt: number; readonly lowFt: number; readonly footPlf: number; readonly momentLbFt: number; readonly momentAtFt: number }[];
  /** Where the fill, the wall's foot or its height changes, and what has to carry past it. */
  readonly transitions: readonly string[];
  readonly items: readonly FoundationCheckItem[];
  readonly open: readonly string[];
}

export interface StemInputs {
  readonly hostId: string; readonly heightIn: number; readonly thicknessIn: number; readonly runFt: number; readonly footingIn: number; /** The footing's bars under the hooks. */ readonly matIn: number;
  readonly retained: RetainedSoil | undefined; readonly stem: StemDesign | undefined; readonly fc: number | undefined; readonly fy: number | undefined;
  readonly plain: { readonly studHouse: boolean } | undefined;
  /** Service load down on the footing's top, lb/ft, and the strength combinations of it. */
  readonly vertical: CaseValues; readonly strength: readonly LoadCombination[] | null; /** A force or moment stated at the footing's top. */ readonly pushed: boolean;
  /** Where the wall's foot steps. */ readonly steps: readonly string[];
}
export const stemNotChecked = (hostId: string, why: string): StemCheck => ({ hostId, status: "not_checked", why, support: null, topReactionPlf: null, segments: [], transitions: [], items: [], open: [] });

export function checkStem(i: StemInputs): StemCheck {
  const { retained: soil, stem } = i;
  if (!stem || !soil) return stemNotChecked(i.hostId, "State what this stem wall holds back: design.retained for the soil and design.stems for its fill, support and bars. A wall level on both sides states highFt and lowFt the same.");
  if (!i.fc) return stemNotChecked(i.hostId, "State the concrete strength (fcPsi).");
  if (!i.strength) return stemNotChecked(i.hostId, "State the load on this footing, and the ASCE 7 edition where it isn't only dead and live.");
  const heightFt = i.heightIn / 12, t = i.thicknessIn, problem = fillProblem(soil, stem, heightFt, i.runFt);
  if (problem) return stemNotChecked(i.hostId, `Stem wall not checked: ${problem}.`);
  const fc = i.fc, tally = new Tally(), open: string[] = [], propped = stem.support.kind === "propped", bars = stem.bars, fy = i.fy;
  if (bars && !fy) return stemNotChecked(i.hostId, "State the bars' yield strength (fyPsi).");
  if (!bars) {
    // Plain concrete: only a wall that can't move sideways, and the house exception in high seismic.
    const unbalanced = Math.max(...stem.backfill.map((f) => f.highFt - f.lowFt));
    if (!i.plain) return stemNotChecked(i.hostId, "Stem wall not checked: no bars are stated, and it isn't said to be plain concrete.");
    if (!propped) return stemNotChecked(i.hostId, `Stem wall not checked: plain concrete must be braced against moving sideways (${ACI} 14.2.2.2). State bars, or what holds its top.`);
    if (/[DEF]/.test(soil.seismicCategory) && !(i.plain.studHouse && t >= 7.5 && unbalanced <= 4)) return stemNotChecked(i.hostId, `Stem wall not checked: plain concrete isn't allowed in Seismic Design Category ${soil.seismicCategory} but for a stud house's wall 7 1/2 in thick or more with no more than 4 ft of unbalanced fill (${ACI} 14.1.4).`);
    if (fc < 2500) return stemNotChecked(i.hostId, `Stem wall not checked: ${n0(fc)} psi concrete is under the 2,500 psi least (${ACI} 19.2.1.1).`);
  }
  if (i.pushed) tally.skip("s:other", "Other sideways load", "The force or moment stated at the footing's top isn't put through the stem wall");

  const label = (f: StemFill) => (stem.backfill.length > 1 ? `, ${n2(f.fromFt)} to ${n2(f.toFt)} ft along` : "");
  const area = 12 * t, segments: StemCheck["segments"][number][] = [];
  let topReactionPlf = 0;
  for (const f of stem.backfill) {
    const p = earthPressure(soil, f.highFt);
    if (typeof p === "string") return stemNotChecked(i.hostId, `Stem wall not checked: ${p}.`);
    const all = [...p.soil, ...p.other], service = stemActions(all, heightFt, propped), shake = f.seismic ?? null;
    segments.push({ fromFt: f.fromFt, toFt: f.toFt, highFt: f.highFt, lowFt: f.lowFt, footPlf: service.foot, momentLbFt: service.moment, momentAtFt: service.atFt });
    const cases = [{ say: "H", all: service, up: stemActions(all.map((s) => ({ ...s, p0: 1.6 * s.p0, p1: 1.6 * s.p1 })), heightFt, propped), upSay: "1.6H" }, ...(shake ? [{ say: "H + 0.7E", all: stemActions(all, heightFt, propped, { ...shake, plf: 0.7 * shake.plf }), up: stemActions(all.map((s) => ({ ...s, p0: 1.6 * s.p0, p1: 1.6 * s.p1 })), heightFt, propped, shake), upSay: "1.6H + E" }] : [])];
    const hold = (key: string, what: string, r: z.output<typeof force>, reaction: "top" | "foot") => {
      for (const c of cases) { const strong = r.basis === "strength", v = strong ? c.up[reaction] : c.all[reaction], name = strong ? c.upSay : c.say; tally.put(key, what, r.source, v / r.capacityPlf, name + label(f), `${r.restraint} takes ${n0(v)} lb/ft${label(f)} against ${n0(r.capacityPlf)}`); }
    };
    if (stem.support.kind === "propped") { hold("s:top", "Reaction at the top", stem.support, "top"); topReactionPlf = Math.max(topReactionPlf, ...cases.map((c) => c.all.top)); }
    if (stem.base) hold("s:base", "Reaction at the foot, on its restraint", stem.base, "foot");

    // Slenderness, single curvature with load across it: 6.6.4.4.2, 6.6.4.4.4 (a) with all the load sustained, 6.6.4.5.2.
    const pc = (Math.PI ** 2 * 0.2 * 57_000 * Math.sqrt(fc) * ((12 * t ** 3) / 12)) / ((propped ? 1 : 2) * i.heightIn) ** 2;
    for (const c of i.strength) for (const x of cases) {
      const name = `${c.name} + ${x.upSay}${label(f)}`, pu = combine(i.vertical, c.factors);
      if (pu < 0) { tally.skip("s:axial", "Axial load", `Under ${c.name} the wall is pulled up, which this doesn't cover`); continue; }
      const grows = pu / (0.75 * pc), more = grows < 1 ? 1 / (1 - grows) : Infinity;
      if (more > 1.4) { tally.put("s:slender", "Slenderness", `${ACI} 6.2.5.3, 6.6.4.5`, 9.99, name, `The wall is too slender for ${n0(pu)} lb/ft: its moment grows by more than 1.4`); continue; }
      const mu = 12 * Math.max(x.up.moment * more, (pu * (0.6 + 0.03 * t)) / 12);
      if (bars && fy) {
        // The face in tension: the soil's at the foot of a cantilever, the other between two supports.
        const tension = propped ? "inside" : "soil", foot = !propped && bars.dowels ? bars.dowels : bars.vertical, { db, area: one } = bar(foot.size), deep = bars.face === tension ? t - bars.coverIn - db / 2 : bars.coverIn + db / 2, as = (one * 12) / foot.spacingIn;
        const cap = flexureCapacity(as, 12, deep, fc, fy);
        if (pu > 0.1 * fc * area) { tally.skip("s:axial", "Axial load", `Under ${c.name} the wall carries more than a tenth of f'c times its area: bending and axial load together aren't worked out here`); continue; }
        tally.put("s:flexure", propped ? "Bending between its supports" : "Bending at the footing", `${ACI} ${propped ? "11.5.1.1" : "13.3.6"}, 22.2, 6.6.4.5; axial load left out`, cap.phiMn > 0 ? mu / cap.phiMn : 9.99, name, `Stem wall Mu = ${n0(mu / 12)} lb-ft/ft against ${n0(cap.phiMn / 12)}, bars ${n2(deep)} in deep`);
        const vc = PHI_SHEAR * oneWayShearVc(12, deep, as, fc, 1, sizeEffect(deep)).vc, vu = Math.max(x.up.foot, x.up.top);
        tally.put("s:shear", "Shear", `${ACI} 22.5.5.1, at the support`, vu / vc, name, `Stem wall Vu = ${n0(vu)} lb/ft against ${n0(vc)}`);
      } else {
        const sm = (12 * t * t) / 6, pull = plainMoment(12, t, fc) / sm, low = combine(i.vertical, c.factors), stress = mu / sm - low / area;
        const mn = 0.6 * 0.85 * fc * sm, slender = i.heightIn / (32 * t), pn = 0.6 * 0.6 * fc * area * (1 - slender ** 2);
        tally.put("s:plain_tension", "Bending, plain concrete, tension side", `${ACI} 14.5.4.1`, stress / pull, name, `Tension ${n0(Math.max(0, stress))} psi in the plain stem wall against ${n0(pull)}`);
        tally.put("s:plain_compression", "Bending with axial load, plain concrete", `${ACI} 14.5.3.1, 14.5.4.1`, pn > 0 ? mu / mn + pu / pn : 9.99, name, `Bending and axial load use ${n2(pn > 0 ? mu / mn + pu / pn : 9.99)} of the plain stem wall`);
        const vcap = plainShear(12, t, fc), vu = Math.max(x.up.foot, x.up.top);
        tally.put("s:plain_shear", "Shear, plain concrete", `${ACI} 14.5.5.1, at the support`, vu / vcap, name, `Stem wall Vu = ${n0(vu)} lb/ft against ${n0(vcap)} of plain concrete`);
      }
      // Across the joint on the footing: shear friction, bars at no more than 60 ksi, no help from the load above.
      if (bars && fy) {
        const cross = bars.dowels ?? bars.vertical, avf = (bar(cross.size).area * 12) / cross.spacingIn, ac = 12 * (t - bars.coverIn), mu0 = bars.roughened ? 1 : 0.6;
        const vn = Math.min(mu0 * avf * Math.min(fy, 60_000), 0.2 * fc * ac, (bars.roughened ? Math.min(480 + 0.08 * fc, 1600) : 800) * ac);
        tally.put("s:joint", "Shear across the joint on the footing", `${ACI} 22.9.4, ${bars.roughened ? "roughened to 1/4 in" : "not roughened"}`, x.up.foot / (PHI_SHEAR * vn), name, `Joint on the footing: ${n0(x.up.foot)} lb/ft against ${n0(PHI_SHEAR * vn)} of shear friction`);
      } else if (service.foot > 0) tally.skip("s:joint", "Shear across the joint on the footing", `No bars cross the joint on the footing, so nothing here carries ${n0(service.foot)} lb/ft across it. State dowels, or a key by its own design`);
    }
  }

  if (bars && fy) details(tally, i, bars, stem, propped, fy, fc);
  else tally.put("s:plain_thickness", "Least thickness, plain concrete", `${ACI} 14.3.1.1`, Math.max(7.5, i.heightIn / 24) / t, "size", `${n2(t)} in thick against ${n2(Math.max(7.5, i.heightIn / 24))} in least`);
  if (t > 10 && propped && bars) open.push(`A wall over 10 in thick takes bars at both faces unless it is a one-story basement wall (${ACI} 11.7.2.3). One layer is checked.`);
  if (/[DEF]/.test(soil.seismicCategory) && stem.backfill.some((f) => !f.seismic)) open.push("No seismic earth pressure is stated for fill of 6 ft or less.");
  open.push(STEM_LIMITS);
  const sorted = [...stem.backfill].sort((a, b) => a.fromFt - b.fromFt), reach = bars && fy ? ` Carry the level bars ${n0(lapLength(bars.horizontal.size, bars.horizontal.size, fy, fc, bars.coverIn, bars.horizontal.spacingIn))} in past it.` : "";
  const transitions = [...sorted.flatMap((f, k) => { const g = sorted[k + 1]; return g && (g.highFt !== f.highFt || g.lowFt !== f.lowFt) ? [`${n2(f.toFt)} ft along: the high side goes from ${n2(f.highFt)} to ${n2(g.highFt)} ft and the low side from ${n2(f.lowFt)} to ${n2(g.lowFt)} ft.${reach}`] : []; }), ...i.steps.map((s) => `${s}${reach}`)];
  const items = tally.list(), over = items.filter((x) => x.status === "over"), left = items.filter((x) => x.status === "not_checked");
  return { hostId: i.hostId, status: over.length ? "over" : left.length ? "not_checked" : "ok", why: [...over, ...left].map((x) => x.words).join(". ") || "Every check made is met", support: stem.support.kind, topReactionPlf: propped ? topReactionPlf : null, segments, transitions, items, open };
}

function details(tally: Tally, i: StemInputs, bars: NonNullable<StemDesign["bars"]>, stem: StemDesign, propped: boolean, fy: number, fc: number) {
  const t = i.thicknessIn, v = bars.vertical, h = bars.horizontal, areaOf = (b: { readonly size: typeof v.size; readonly spacingIn: number }) => (bar(b.size).area * 12) / b.spacingIn, small = (b: typeof v) => bar(b.size).db <= 0.625 && fy >= 60_000;
  // A braced wall by Chapter 11; one that stands alone as a one-way slab (13.3.6.1).
  const [least, leastH, where] = propped ? [small(v) ? 0.0012 : 0.0015, small(h) ? 0.002 : 0.0025, "11.6.1"] : [0.0018, 0.0018, "13.3.6.1, 7.6.1.1, 24.4.3.2"];
  tally.put("s:vertical_steel", "Least vertical bars", `${ACI} ${where}`, (least * 12 * t) / areaOf(v), "size", `${n2(areaOf(v))} in2/ft of vertical bars against ${n2(least * 12 * t)}`);
  tally.put("s:level_steel", "Least level bars", `${ACI} ${where}`, (leastH * 12 * t) / areaOf(h), "size", `${n2(areaOf(h))} in2/ft of level bars against ${n2(leastH * 12 * t)}`);
  const cc = bars.coverIn, apart = propped ? Math.min(3 * t, 18) : Math.min(3 * t, 18, 15 * (40_000 / ((2 / 3) * fy)) - 2.5 * cc, 12 * (40_000 / ((2 / 3) * fy)));
  tally.put("s:vertical_spacing", "Spacing of vertical bars", `${ACI} ${propped ? "11.7.2.1" : "7.7.2.3, 24.3.2"}`, apart > 0 ? (stem.bars?.dowels && !propped ? Math.max(v.spacingIn, stem.bars.dowels.spacingIn) : v.spacingIn) / apart : 9.99, "size", `Vertical bars at ${n2(v.spacingIn)} in against ${n2(apart)} at most`);
  const level = Math.min((propped ? 3 : 5) * t, 18);
  tally.put("s:level_spacing", "Spacing of level bars", `${ACI} ${propped ? "11.7.3.1" : "24.4.3.3"}`, h.spacingIn / level, "size", `Level bars at ${n2(h.spacingIn)} in against ${n2(level)} at most`);
  const cover = bars.face === "inside" && bars.insideDry ? 0.75 : bar(v.size).db > 0.625 ? 2 : 1.5;
  tally.put("s:cover", "Cover over the vertical bars", `${ACI} 20.5.1.3.1`, cover / cc, "size", `${n2(cc)} in of cover against ${n2(cover)}`);
  if (cc + bar(v.size).db > t - 0.75) tally.put("s:fit", "Bars in the wall", "geometry", 9.99, "size", "The vertical bars don't fit in the wall with that cover");

  // Into the footing: the bars that cross the joint, developed below it, lapped above it.
  const cross = bars.dowels ?? v, room = i.footingIn - 3 - i.matIn, needs = bars.intoFooting === "hook" ? hookLength(cross.size, fy, fc, cross.spacingIn) : straightLength(cross.size, fy, fc, 3, cross.spacingIn);
  tally.put("s:into_footing", "Bars into the footing", `${ACI} ${bars.intoFooting === "hook" ? "25.4.3.1" : "25.4.2.4"}, 13.3.6.3`, room > 0 ? needs / room : 9.99, "size", `${cross.size} bars need ${n2(needs)} in ${bars.intoFooting === "hook" ? "to a hook" : "straight"} in the footing, which has ${n2(room)}`);
  tally.put("s:joint_steel", "Least bars across the joint", `${ACI} 16.3.4.2, 11.6.1`, ((small(cross) ? 0.0012 : 0.0015) * 12 * t) / areaOf(cross), "size", `${n2(areaOf(cross))} in2/ft across the joint against ${n2((small(cross) ? 0.0012 : 0.0015) * 12 * t)}`);
  if (bars.dowels) {
    const lap = lapLength(cross.size, v.size, fy, fc, cc, Math.max(cross.spacingIn, v.spacingIn));
    tally.put("s:lap", "Lap of dowels and vertical bars", `${ACI} 25.5.2`, lap / Math.min(bars.dowels.lapIn, i.heightIn - 2), "size", `Dowels lap ${n2(bars.dowels.lapIn)} in in a ${n2(i.heightIn)} in wall, and need ${n2(lap)}`);
    if (!propped && areaOf(bars.dowels) < areaOf(v) - 1e-9) tally.put("s:dowel_area", "Dowels against vertical bars", `${ACI} 13.3.6.3`, areaOf(v) / areaOf(bars.dowels), "size", `Dowels give ${n2(areaOf(bars.dowels))} in2/ft where the wall has ${n2(areaOf(v))}`);
  } else {
    const up = straightLength(v.size, fy, fc, cc, v.spacingIn), reach = (propped ? i.heightIn / 2 : i.heightIn) - 2;
    tally.put("s:develop", "Vertical bars past the greatest moment", `${ACI} 25.4.2.4`, reach > 0 ? up / reach : 9.99, "size", `Vertical bars need ${n2(up)} in past the greatest moment and have ${n2(reach)}`);
  }
}
