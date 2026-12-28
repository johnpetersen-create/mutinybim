// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { CalcOutput } from "@permitzip/bim-pack/runtime";
import { bar, barSizeSchema, developmentLength, flexureCapacity, oneWayShearVc, PHI_BEARING, PHI_SHEAR, slabMinSteelRatio, type BarSize } from "../aci-concrete";
import { runSpreadFooting, spreadFootingInputSchema } from "../spread-footing";
import { runWallFooting, wallFootingInputSchema } from "../wall-footing";
import { straightLength } from "./bar-anchorage";
import { n0, n2, Tally, type FoundationCheckItem } from "./check-tally";
import { bearingStrength, compression, crackedEi, grossEi, lambdaL, lineOfColumns, plainDepth, plainMoment, plainPunching, plainShear, punchingStrength, punchingStress, RIGID_LAMBDA_L, rigidPressure, rigidPressureTwoWay, settlement, stiffestRigid, stripOnSprings, type SoilLayer } from "./footing-engine";
import { junctionsSchema } from "./junction-bars";
import { areaMoments, beyond, chord, planePressure, positivePart, rectangle, stressAt, tipFactor, within, type PlanePoint, type PressedArea } from "./soil-plane";
import { checkStem, earthOnFooting, fillProblem, retainedSchema, stemNotChecked, stemSchema, type EarthOnFooting, type StemCheck } from "./stem-wall-check";
import type { FoundationPlan, PlannedPad, PlannedPedestal, PlannedStrip } from "./foundation-plan";
import { casesIn, combinations, combine, EARTH_CASES, FOOTING_CASES, type CaseValues, type LoadCombination, type LoadingEdition } from "./load-cases";
export type { FoundationCheckItem } from "./check-tally";

/**
 * A planned foundation checked against stated soil, concrete, bars and loads.
 * Soil and stability use allowable stress combinations, concrete uses
 * strength ones, each worked through whole. A dead and live load straight
 * down goes to the two footing calculations the project already has; a moment
 * is brought to them as the greatest pressure held over the whole footing,
 * which no section can exceed. What isn't stated is named, never assumed.
 */

const num = z.number().finite();
const non = num.nonnegative();
const source = z.string().trim().min(3).max(200);
const caseShape = { dead: num, live: num.default(0), roofLive: num.optional(), snow: num.optional(), wind: num.optional(), windAcross: num.optional(), seismic: num.optional(), seismicVertical: num.optional() };
const someCases = z.strictObject({ ...caseShape, dead: num.optional(), live: num.optional() });
const barsSchema = z.strictObject({ size: barSizeSchema, count: z.number().int().min(2).max(200) });
const pointSchema = z.strictObject({ ...caseShape, atFt: non, /** The loaded area's size along the strip, in. */ alongIn: num.positive().optional(), source: source.optional() });
const loads = z.strictObject({
  ...caseShape, dead: non, live: non.default(0),
  /** Level force at the top of the footing: across a strip, along a pad's width. */
  lateral: someCases.optional(),
  /** Moment at the top of the footing, lb-ft, the same way round. */
  moment: someCases.optional(),
  /** The same along a pad's depth. */
  lateralAcross: someCases.optional(), momentAcross: someCases.optional(),
  /** Concentrated loads on a strip, by distance from the start of its wall. */
  points: z.array(pointSchema).max(200).optional(),
  source: source.optional(),
});
const layer = z.union([
  z.strictObject({ fromFt: non, toFt: num.positive(), modulusKsf: num.positive() }),
  z.strictObject({ fromFt: non, toFt: num.positive(), cc: num.positive().max(5), cr: num.positive().max(5).optional(), e0: num.positive().max(10), initialPsf: num.positive(), pastPsf: num.positive().optional() }),
]).refine((l) => l.toFt > l.fromFt, "a layer's toFt must be below its fromFt");
export const foundationDesignSchema = z.strictObject({
  allowableBearingPsf: num.positive().max(100_000),
  soilSource: source,
  loadSource: source,
  /** Soil over the footings. */
  soilDepthFt: non.max(50).default(0),
  /** ASCE 7 combinations, needed for anything but dead and live load. */
  loading: z.strictObject({ edition: z.enum(["2016", "2022"]), source }).optional(),
  /** A strength-level bearing resistance from the same report, checked beside the allowable pressure and never in its place. */
  bearingStrength: z.strictObject({ nominalPsf: num.positive(), phi: num.positive().max(1), source }).optional(),
  /** For sliding and overturning: friction under the footing, passive resistance over its side if any, and the safety factor both must reach. */
  stability: z.strictObject({ friction: num.positive().max(2).optional(), passivePsf: non.optional(), factor: num.min(1).max(10), source }).optional(),
  /** Modulus of subgrade reaction, lb/in3, for concentrated loads on a strip. */
  subgrade: z.strictObject({ pci: num.positive(), source }).optional(),
  settlement: z.strictObject({ layers: z.array(layer).min(1).max(30), source, limitIn: num.positive().optional(), differentialIn: num.positive().optional(),
    /** "spread": the footing's average pressure, spread 2 down to 1 across. "elastic": the pressure where it is, uneven or partly lifted, and every other footing's, down through an elastic half-space. */
    method: z.enum(["spread", "elastic"]).default("spread"),
    /** The steepest a footing may lean, as a ratio (1/300 is 0.00333). Needs "elastic". */
    tiltLimit: num.positive().max(1).optional() }).optional(),
  fcPsi: num.positive().optional(),
  fyPsi: num.positive().optional(),
  /** Plain concrete, where no bars are stated. Give the seismic design category: D to F limit it. */
  plain: z.strictObject({ seismicCategory: z.enum(["A", "B", "C", "D", "E", "F"]), /** ACI 318-19 14.1.4 (b): a detached one- or two-family house of stud bearing walls, three stories at most. */ studHouse: z.boolean().default(false) }).optional(),
  strip: z.strictObject({ /** Left out, the strip bends across its width as plain concrete, its long bars carrying it over soft spots. */ transverse: z.strictObject({ size: z.string(), spacingIn: num.positive() }).optional(), longitudinal: z.strictObject({ size: z.string(), count: z.number().int().min(2).max(200) }).optional(), /** Top bars across the strip, for the fill behind a wall pressing its heel down. */ top: z.strictObject({ size: barSizeSchema, spacingIn: num.positive() }).optional() }).optional(),
  pad: barsSchema.optional(),
  /** A pad under several columns: bars along it at the bottom and top, and across it. */
  combined: z.strictObject({ bottom: barsSchema, top: barsSchema, across: z.strictObject({ size: barSizeSchema, spacingIn: num.positive() }) }).optional(),
  /** Bars from footing to pedestal. */
  dowels: barsSchema.optional(),
  /** The soil the stem walls hold back. */
  retained: retainedSchema.optional(),
  /** Each stem wall's fill, support and bars, by the id of the wall it is under. */
  stems: z.record(z.string(), stemSchema).optional(),
  /** Bars where strips meet, end in a pad or step, by the kind of junction. */
  junctions: junctionsSchema.optional(),
  /** Service loads on the top of each footing, stem wall or pedestal included: pounds a foot along a wall, pounds under a column. By id. */
  loads: z.record(z.string(), loads).default({}),
});
export type FoundationDesign = z.input<typeof foundationDesignSchema>;
export type FoundationDesignRead = z.output<typeof foundationDesignSchema>;
type Design = z.output<typeof foundationDesignSchema>;
type Loads = Design["loads"][string];

export interface FoundationCheck {
  readonly hostId: string;
  readonly kind: "strip" | "pad" | "combined";
  /** Everything together: over when anything made is not met, not_checked when a part was not made. */
  readonly status: "ok" | "over" | "not_checked";
  /** What fails, or what is missing. */
  readonly why: string;
  /** Greatest service pressure on the soil, footing and soil over it included, against the stated allowable. Needs no bars. */
  readonly bearingPsf: number | null;
  readonly bearingRatio: number | null;
  /** The least share of the footing in contact with the soil in any combination. */
  readonly contact: number | null;
  /** The footing's own concrete and bars: the worst demand over capacity. */
  readonly concrete: "ok" | "over" | "not_checked";
  readonly concreteRatio: number | null;
  readonly settlementIn: number | null;
  /** How far it leans, as a ratio, by the "elastic" settlement. */
  readonly tilt?: number;
  /** Every check made, with the combination that governs it. */
  readonly items: readonly FoundationCheckItem[];
  /** What this footing's loads or details raise and nothing here checks. */
  readonly open: readonly string[];
}

const CONCRETE_PCF = 150;
const SOIL_PCF = 120;
const ACI = "ACI 318-19";
const own = (v: Loads): CaseValues => Object.fromEntries(FOOTING_CASES.flatMap((c) => { const x = (v as CaseValues)[c]; return x ? [[c, x]] : []; }));
const plus = (a: CaseValues, b: CaseValues | undefined, k = 1): CaseValues => Object.fromEntries(FOOTING_CASES.map((c) => [c, (a[c] ?? 0) + k * (b?.[c] ?? 0)] as const).filter(([, v]) => v !== 0));

export function checkFoundation(plan: FoundationPlan, design: Design | null, wallKind: (hostId: string) => "concrete" | "masonry" | null): FoundationCheck[] {
  const none = (hostId: string, kind: FoundationCheck["kind"], why: string): FoundationCheck => ({ hostId, kind, status: "not_checked", why, bearingPsf: null, bearingRatio: null, contact: null, concrete: "not_checked", concreteRatio: null, settlementIn: null, items: [], open: [] });
  const invalid = (e: z.ZodError): string => { const i = e.issues[0]; return `${i?.path.map(String).join(".") || "input"}: ${i?.message ?? "not covered"}`; };
  const NO_DESIGN = "State the soil's allowable bearing pressure, the bars and the loads.";
  const NO_LOAD = "State the load on this footing.";
  const d = design;
  const material = { ...(d?.fcPsi ? { fc_psi: d.fcPsi } : {}), ...(d?.fyPsi ? { fy_psi: d.fyPsi } : {}) };
  const fc = d?.fcPsi ?? 4000, fy = d?.fyPsi ?? 60_000;

  /** The combinations at both levels, or why there are none. */
  const combosFor = (...all: (CaseValues | undefined)[]): { readonly allowable: LoadCombination[]; readonly strength: LoadCombination[] } | string => {
    const present = casesIn(...all);
    present.add("dead");
    const extra = [...present].some((c) => c !== "dead" && c !== "live" && !EARTH_CASES.some((e) => e === c));
    if (extra && !d?.loading) return "State the ASCE 7 edition the roof, wind or seismic loads are combined by.";
    const edition: LoadingEdition = d?.loading?.edition ?? "2022";
    return { allowable: combinations(edition, "allowable", present), strength: combinations(edition, "strength", present) };
  };
  /** Concrete lines of one of the two footing calculations, into the tally. */
  const take = (t: Tally, out: CalcOutput<unknown>, combination: string) => {
    for (const v of out.values) {
      if (!v.key.startsWith("utilisation_") || v.key === "utilisation_bearing" || typeof v.value !== "number") continue;
      const label = v.label.replace(/: demand ÷ capacity$/, ""), fail = out.issues.find((i) => i.severity === "error" && i.message.includes(label));
      t.put(`c:${v.key.slice(12)}`, label, v.cite.map((c) => c.text).join("; "), v.value, combination, fail?.message ?? `${label} is met`);
    }
    for (const i of out.issues) if (i.severity === "error" && /too thin/.test(i.message)) t.put("c:depth", "Depth for flexure", ACI, 9.99, combination, i.message);
  };
  const plainAllowed = (): string | null => {
    if (!d?.plain) return "no bars are stated, and it isn't said to be plain concrete";
    if (/[DEF]/.test(d.plain.seismicCategory) && !d.plain.studHouse) return `plain concrete isn't allowed in Seismic Design Category ${d.plain.seismicCategory} outside the house exception (${ACI} 14.1.4)`;
    if (fc < 2500) return `${n0(fc)} psi concrete is under the 2,500 psi least (${ACI} 19.2.1.1)`;
    return null;
  };
  const layers = d?.settlement?.layers.map((l): SoilLayer => ("modulusKsf" in l ? { fromFt: l.fromFt, toFt: l.toFt, how: { kind: "modulus", ksf: l.modulusKsf } } : { fromFt: l.fromFt, toFt: l.toFt, how: { kind: "consolidation", cc: l.cc, e0: l.e0, initialPsf: l.initialPsf, ...(l.cr ? { cr: l.cr } : {}), ...(l.pastPsf ? { pastPsf: l.pastPsf } : {}) } })) ?? [];
  const elastic = d?.settlement?.method === "elastic";
  /** Settlement from the average pressure, where the lasting load presses evenly enough for that to mean something. */
  const settle = (t: Tally, netPsf: number, widthFt: number, lengthFt: number, uneven: number): number | null => {
    if (!d?.settlement || elastic) return null;
    if (uneven > 1.05) { t.skip("settlement", "Settlement", `Settlement not checked: the lasting load presses ${n2(uneven)} times as hard at one edge as on average. State method: "elastic"`); return null; }
    return settlement(netPsf, Math.min(widthFt, lengthFt), Math.max(widthFt, lengthFt), layers).totalIn;
  };
  /** Greatest over average pressure under dead and live load alone. */
  const unevenly = (vertical: CaseValues, turns: readonly CaseValues[], along: number, across: number): number => { const [p, mx, my] = [vertical, ...turns].map((v) => (v.dead ?? 0) + (v.live ?? 0)), q = rigidPressureTwoWay(p ?? 0, mx ?? 0, my ?? 0, along, across); return !p ? 1 : q?.stands ? (q.max * along * across) / p : Infinity; };
  const finish = (hostId: string, kind: FoundationCheck["kind"], t: Tally, contact: number, bearingPsf: number, settlementIn: number | null, concreteNote: string | null, open: readonly string[]): FoundationCheck => {
    if (settlementIn !== null && d?.settlement?.limitIn && !elastic) t.put("settlement", "Settlement", `${d.settlement.source}; pressure spread 2 down to 1 across`, settlementIn / d.settlement.limitIn, "D + L", `Settles ${n2(settlementIn)} in against ${n2(d.settlement.limitIn)} in`);
    const items = t.list(), soil = t.items.get("bearing"), over = items.filter((i) => i.status === "over"), skipped = items.filter((i) => i.status === "not_checked");
    const ofConcrete = items.filter((i) => i.key.startsWith("c:") && i.status !== "not_checked");
    const concrete = concreteNote || !ofConcrete.length ? "not_checked" : ofConcrete.some((i) => i.status === "over") ? "over" : "ok";
    const status = over.length ? "over" : concrete === "not_checked" || skipped.length ? "not_checked" : "ok";
    const said = [...over.map((i) => i.words), ...(concreteNote ? [...(over.length ? [] : ["Soil pressure is met"]), `Concrete not checked: ${concreteNote}`] : []), ...skipped.map((i) => i.words)];
    return { hostId, kind, status, why: said.join(". ") || "Every check made is met", bearingPsf: Number.isFinite(bearingPsf) ? Math.round(bearingPsf) : null, bearingRatio: soil?.worst.ratio ?? null, contact, concrete, concreteRatio: ofConcrete.length ? Math.max(...ofConcrete.map((i) => i.ratio ?? 0)) : null, settlementIn, items, open };
  };

  /** Soil pressure, uplift, sliding and overturning over the allowable stress combinations. Pressure in psf, sizes in feet. */
  interface OnSoil {
    readonly vertical: CaseValues; readonly weight: number; readonly push: CaseValues; readonly turn: CaseValues; readonly pushAcross: CaseValues; readonly turnAcross: CaseValues;
    /** False when the only moment is loads standing off center: soil pressure covers that. */ readonly tipped?: boolean;
    readonly along: number; readonly across: number; readonly thickness: number;
    /** Weight standing off the middle: it turns the footing, but tips it only by moving where the load rests. */ readonly offset?: CaseValues; readonly weightTurn?: number; readonly weightTurnAcross?: number;
    /** An outline that isn't the rectangle, about the point the moments are taken about. */ readonly outline?: readonly PlanePoint[];
    /** Said after the combination, where one length of a wall is meant. */ readonly where?: string;
    /** Ways the footing's own stiffness is judged here. */ readonly stiff: "along" | "both" | "across";
  }
  const under = (v: OnSoil, factors: CaseValues) => {
    const load = combine(v.vertical, factors) + (factors.dead ?? 0) * v.weight, [hx, hy] = [combine(v.push, factors), combine(v.pushAcross, factors)];
    const acting = [combine(v.turn, factors) + hx * v.thickness, combine(v.turnAcross, factors) + hy * v.thickness] as const, still = [combine(v.offset, factors) + (factors.dead ?? 0) * (v.weightTurn ?? 0), (factors.dead ?? 0) * (v.weightTurnAcross ?? 0)] as const;
    const [mx, my] = [acting[0] + still[0], acting[1] + still[1]];
    return { load, hx, hy, acting, still, mx, my, p: load > 0 ? (v.outline ? planePressure(v.outline, load, mx, my) : rigidPressureTwoWay(load, mx, my, v.along, v.across)) : null };
  };
  // Apply the stated resistance to the same pressure envelope used for
  // service bearing, with each strength combination evaluated independently.
  const strengthPressure = (t: Tally, name: string, psf: number | null) => {
    const resistance = d?.bearingStrength;
    if (!resistance) return;
    const label = "Soil resistance, strength level";
    if (psf === null) {
      t.skip("bearing_strength", label, `Under ${name} the soil pressure cannot be established by this model`);
      return;
    }
    const limit = resistance.phi * resistance.nominalPsf;
    t.put("bearing_strength", label, resistance.source, psf / limit, name, `Factored soil pressure is ${n0(psf)} psf against ${n0(limit)} psf`);
  };
  const soil = (t: Tally, open: string[], combos: readonly LoadCombination[], v: OnSoil) => {
    if (!d) return { contact: 1, max: 0 };
    let contact = 1, max = 0;
    const pushed = casesIn(v.push, v.pushAcross).size > 0, turned = v.tipped ?? (pushed || casesIn(v.turn, v.turnAcross).size > 0), ways = stiffness(v, open);
    const multiplier = (load: number, mx: number, my: number, factors: CaseValues) => ways.reduce<number | null>((n, w) => {
      const k = w(load, w.way === "along" ? mx : my, factors);
      return n === null || k === null ? null : n * k;
    }, 1);
    for (const { name: plain, factors } of combos) {
      const name = plain + (v.where ?? ""), { load, hx, hy, acting, still, mx, my, p } = under(v, factors);
      if (load <= 0) { t.put("uplift", "Uplift", "ASCE 7 2.4", 1 + (1 - load / Math.max(1, v.weight)), name, `The footing lifts under ${name}: ${n0(-load)} lb more upward than down, its own weight counted`); contact = 0; continue; }
      if (!p) { t.skip("bearing_two_way", "Soil pressure, bent both ways", `Under ${name} the soil's pressure can't be balanced`); contact = 0; continue; }
      if (!p.stands) { t.put("bearing", "Soil pressure", d.soilSource, 9.99, name, `Under ${name} the load falls outside the footing`); contact = 0; continue; }
      const peak = multiplier(load, mx, my, factors);
      if (peak === null) t.skip("bearing", "Soil pressure", v.outline ? "The pad isn't rigid on this soil, and that isn't worked out for an irregular outline. Make it thicker" : `Under ${name} the footing bends enough on this soil to lift at an edge, which the spring model doesn't cover. Make it thicker`);
      const q = p.max * (peak ?? 1);
      contact = Math.min(contact, p.contact); max = Math.max(max, q);
      t.put("bearing", "Soil pressure", d.soilSource, q / d.allowableBearingPsf, name, `Soil pressure is ${n0(q)} psf against ${d.allowableBearingPsf} psf`);
      if (casesIn(v.vertical).size && Object.values(v.vertical).some((x) => (x ?? 0) < 0)) {
        const up = FOOTING_CASES.reduce((n, c) => n + Math.max(0, -((v.vertical[c] ?? 0) * (factors[c] ?? 0))), 0);
        if (up > 0) t.put("uplift", "Uplift", "ASCE 7 2.4", up / (load + up), name, `${n0(up)} lb up against ${n0(load + up)} lb down`);
      }
      const h = Math.hypot(hx, hy);
      if (h > 0 && d.stability?.friction) { const hold = d.stability.friction * load + (d.stability.passivePsf ?? 0) * v.thickness * (hy === 0 ? v.across : hx === 0 ? v.along : 0); t.put("sliding", "Sliding", d.stability.source, (d.stability.factor * h) / hold, name, `Sliding: ${n0(h)} lb against ${n0(hold)} lb, ${n2(hold / h)} against a factor of ${n2(d.stability.factor)}`); }
      if (d.stability && v.outline) {
        if (acting[0] || acting[1]) { const times = tipFactor(v.outline, { x: still[0] / load, y: still[1] / load }, { x: acting[0] / load, y: acting[1] / load }); t.put("overturning", "Overturning", d.stability.source, times > 0 ? d.stability.factor / times : 9.99, name, `Overturning: held ${n2(times)} times over against a factor of ${n2(d.stability.factor)}`); }
      } else if (d.stability) for (const [m, own, len] of [[acting[0], still[0], v.along], [acting[1], still[1], v.across]] as const) if (m) { const holds = (load * len) / 2 - Math.sign(m) * own; t.put("overturning", "Overturning", d.stability.source, holds > 0 ? (d.stability.factor * Math.abs(m)) / holds : 9.99, name, `Overturning: ${n0(Math.abs(m))} lb-ft against ${n0(holds)} lb-ft`); }
    }
    if (d.bearingStrength) {
      const strength = combosFor(v.vertical, v.push, v.turn, v.pushAcross, v.turnAcross, v.offset);
      if (typeof strength !== "string") for (const { name: plain, factors } of strength.strength) {
        const name = plain + (v.where ?? ""), { p, load, mx, my } = under(v, factors);
        if (p?.stands) {
          const peak = multiplier(load, mx, my, factors);
          strengthPressure(t, name, peak === null ? null : p.max * peak);
        } else if (load > 0 && !p) strengthPressure(t, name, null);
        else t.put("bearing_strength", "Soil resistance, strength level", d.bearingStrength.source, 9.99, name, `Under ${name} the load falls outside the footing`);
      }
    }
    if (pushed && !d.stability?.friction) t.skip("sliding", "Sliding", "Sliding not checked: state the friction and safety factor");
    if (turned && !d.stability) t.skip("overturning", "Overturning", "Overturning not checked: state the safety factor");
    return { contact, max };
  };

  /**
   * How much harder a footing presses under its middle for bending on its soil, each way it isn't rigid (lambda L over
   * pi/4), its load at its middle, as a strip on springs with a cracked section. Both ways are multiplied. Own
   * approximation, for the soil only: the concrete is worked out for the greatest pressure over the whole footing.
   */
  type Way = ((load: number, moment: number, factors: CaseValues) => number | null) & { readonly way: "along" | "across" };
  const stiffness = (v: OnSoil, open: string[]): Way[] => {
    const h = v.thickness * 12, out: Way[] = [];
    for (const way of v.stiff === "both" ? (["along", "across"] as const) : [v.stiff]) {
      const [length, b] = way === "along" ? [v.along * 12, v.across * 12] : [v.across * 12, v.along * 12], ei = crackedEi(b, h, fc);
      if (!d?.subgrade) { open.push(`Taken as rigid ${v.along === v.across ? "" : way === "along" ? "along its width " : "across it "}on soil no stiffer than ${n0(stiffestRigid(length, b, ei))} lb/in3. No soil stiffness is stated to compare.`); continue; }
      const ks = d.subgrade.pci;
      if (lambdaL(length, b, ei, ks) <= RIGID_LAMBDA_L) continue;
      if (!v.outline) open.push(`It isn't rigid on this soil (lambda L ${n2(lambdaL(length, b, ei, ks))} over ${n2(RIGID_LAMBDA_L)}): its pressure is raised by what a strip on springs finds.`);
      const run = (load: number, moment: number, factors: CaseValues) => {
        if (v.outline) return null;
        const spread = Math.min(load, (factors.dead ?? 0) * v.weight), r = stripOnSprings(length, b, ei, ks, spread / length, [{ at: length / 2, load: load - spread, moment: moment * 12 }]), flat = rigidPressure(load, moment * 12, length, b);
        return r.minPressure < -1e-6 || !flat.stands ? null : Math.max(1, r.maxPressure / flat.max);
      };
      out.push(Object.assign(run, { way }));
    }
    return out;
  };

  /** Where a footing lifts, its overhang hangs from the wall: tension at the top, carried by plain concrete, as only bottom bars are stated. */
  const hangs = (t: Tally, name: string, overhangIn: number, weightPsf: number, thicknessIn: number, dead: number) => {
    const mu = ((1.2 * weightPsf) / 144) * 12 * (overhangIn ** 2 / 2), cap = plainMoment(12, plainDepth(thicknessIn), fc);
    if (dead > 0) t.put("c:top", "Top tension where it lifts", `${ACI} 14.5.2.1, 14.5.1.7`, mu / cap, name, `The lifted overhang's weight puts ${n0(mu / 12)} lb-ft/ft at the top against ${n0(cap / 12)}`);
  };

  const strips = plan.strips.map((s) => {
    const load = d?.loads[s.hostId];
    if (!d || !load) return none(s.hostId, "strip", d ? NO_LOAD : NO_DESIGN);
    const t = new Tally(), open: string[] = [];
    const stem = plan.stems.find((x) => x.hostId === s.hostId), type = stem ? "concrete" : wallKind(s.hostId), wallMm = stem?.thicknessMm ?? s.wallThicknessMm;
    const [b, h, wall] = [s.widthMm / 304.8, s.thicknessMm / 304.8, wallMm / 304.8], overPsf = d.soilDepthFt * SOIL_PCF, weight = b * h * CONCRETE_PCF + (b - wall) * overPsf;
    const vertical = own(load), push = load.lateral ?? {}, turn = load.moment ?? {};
    // A wall that holds back soil: each length of fill on its own.
    const held = stem && d.stems?.[s.hostId], ground0 = d.retained, wrong = held ? (ground0 ? fillProblem(ground0, held, stem.heightMm / 304.8, stem.runMm / 304.8) : "state the soil it holds back (design.retained)") : null;
    if (wrong) t.skip("earth", "Soil held back", `The soil held back isn't on this footing: ${wrong}`);
    const fills = held && ground0 && !wrong ? held.backfill.flatMap((f) => { const e = earthOnFooting(ground0, held, f, stem.heightMm / 304.8, wall, b, h); return typeof e === "string" ? [] : [{ e, where: held.backfill.length > 1 ? `, ${n2(f.fromFt)} to ${n2(f.toFt)} ft along` : "" }]; }) : [];
    const points = [
      ...(load.points ?? []).map((p) => ({ atIn: (p.atFt * 304.8 + s.wallAtMm) / 25.4, cases: own({ ...p, dead: p.dead, live: p.live } as Loads), alongIn: p.alongIn ?? null })),
      ...plan.onStrips.filter((x) => x.stripId === s.hostId).flatMap((x) => { const c = d.loads[x.columnId], ped = plan.pedestals.find((q) => q.hostId === x.columnId); return c ? [{ atIn: x.atMm / 25.4, cases: own(c), alongIn: ped ? Math.min(ped.widthMm, ped.depthMm) / 25.4 : null }] : []; }),
    ];
    for (const x of plan.onStrips) if (x.stripId === s.hostId && !d.loads[x.columnId]) t.skip("points", "Concentrated loads", "The column on this strip has no stated load");
    const combos = combosFor(vertical, push, turn, ...points.map((p) => p.cases));
    if (typeof combos === "string") return none(s.hostId, "strip", combos);
    const flat = { pushAcross: {}, turnAcross: {}, along: b, across: 1, thickness: h, stiff: "along" } as const;
    let ground = fills.length ? { contact: 1, max: 0 } : soil(t, open, combos.allowable, { vertical, weight, push, turn, ...flat });
    for (const { e, where } of fills) {
      const on = { vertical: plus(vertical, e.vertical), push: plus(push, e.push), turn: plus(turn, e.turn), offset: e.offset, weight: b * h * CONCRETE_PCF + e.soilWeight, weightTurn: e.soilTurn, where };
      const with_ = combosFor(on.vertical, on.push, on.turn, on.offset);
      if (typeof with_ === "string") return none(s.hostId, "strip", with_);
      // Shaken soil alone doesn't call for 0.6D: sliding and tipping are judged at the whole weight and the stated factor (IBC 1807.2.3).
      const loose = casesIn(vertical, push, turn), shaken = ["wind", "windAcross", "seismic", "seismicVertical"].some((c) => loose.has(c as (typeof FOOTING_CASES)[number]));
      const got = soil(t, open, with_.allowable.filter((c) => shaken || c.factors.dead !== 0.6), { ...on, ...flat });
      ground = { contact: Math.min(ground.contact, got.contact), max: Math.max(ground.max, got.max) };
    }

    // Concentrated loads spread along the strip as it bends on the soil.
    const lengthIn = s.lengthMm / 25.4, [bIn, hIn] = [b * 12, h * 12], ei = 57_000 * Math.sqrt(fc) * ((bIn * hIn ** 3) / 12);
    let max = ground.max;
    /** Greatest factored net pressure under a concentrated load, psi, by combination. */
    const local = new Map<string, number>();
    if (points.length && d.bearingStrength && (!d.subgrade || s.arc || held)) strengthPressure(t, "concentrated loads", null);
    if (points.length && !d.subgrade) t.skip("points", "Concentrated loads", "Concentrated loads on the strip not checked: state the soil's modulus of subgrade reaction");
    else if (points.length && s.arc) t.skip("points", "Concentrated loads", "Concentrated loads on a curved strip aren't worked out here");
    else if (points.length && held) t.skip("points", "Concentrated loads", "Concentrated loads on a strip whose wall holds back soil aren't worked out here");
    else if (points.length && d.subgrade) {
      if (casesIn(push, turn).size) open.push("The concentrated loads are spread along the strip with its uniform load centered; the moment across it is checked for the uniform load only.");
      const run = (c: LoadCombination, withWeight: boolean) => stripOnSprings(lengthIn, bIn, ei, d.subgrade?.pci ?? 1, (combine(vertical, c.factors) + (withWeight ? (c.factors.dead ?? 0) * weight : 0)) / 12, points.map((p) => ({ at: p.atIn, load: combine(p.cases, c.factors) })));
      for (const c of combos.allowable) {
        const r = run(c, true), psf = r.maxPressure * 144;
        max = Math.max(max, psf);
        t.put("bearing", "Soil pressure", d.soilSource, psf / d.allowableBearingPsf, c.name, `Soil pressure under a concentrated load is ${n0(psf)} psf against ${d.allowableBearingPsf} psf`);
        if (r.minPressure < -1e-6) t.skip("points_lift", "Concentrated loads", `Under ${c.name} part of the strip lifts off the soil, which the spring model doesn't cover`);
      }
      const lon = d.strip?.longitudinal ? barSizeSchema.safeParse(d.strip.longitudinal.size) : null, count = d.strip?.longitudinal?.count ?? 0;
      for (const c of combos.strength) {
        const r = run(c, false);
        local.set(c.name, r.maxPressure);
        if (d.bearingStrength) {
          // The flexure result is net. Uniform self-weight adds pressure
          // everywhere without adding curvature to the strip.
          const ownPsf = (c.factors.dead ?? 0) * weight / b;
          strengthPressure(t, c.name, r.minPressure * 144 + ownPsf < -1e-6 ? null : r.maxPressure * 144 + ownPsf);
        }
        const plainCap = plainMoment(bIn, plainDepth(hIn), fc);
        if (lon?.success) {
          const { db, area } = bar(lon.data), depth = hIn - 3 - (d.strip?.transverse ? bar(barSizeSchema.catch("#4").parse(d.strip.transverse.size)).db : 0) - db / 2, steel = area * count, cap = flexureCapacity(steel, bIn, depth, fc, fy).phiMn;
          t.put("c:along_bottom", "Bending along the strip, bottom", `${ACI} 22.2; strip on soil springs`, r.sag.moment / cap, c.name, `Along the strip Mu = ${n0(r.sag.moment / 12)} lb-ft against ${n0(cap / 12)}`);
          t.put("c:along_shear", "Shear along the strip", `${ACI} 22.5.5.1; strip on soil springs`, r.maxShear / (PHI_SHEAR * oneWayShearVc(bIn, depth, steel, fc, 1, 1).vc), c.name, `Along the strip Vu = ${n0(r.maxShear)} lb`);
        } else if (d.plain) {
          t.put("c:along_bottom", "Bending along the strip, bottom", `${ACI} 14.5.2.1; strip on soil springs`, r.sag.moment / plainCap, c.name, `Along the strip Mu = ${n0(r.sag.moment / 12)} lb-ft against ${n0(plainCap / 12)} of plain concrete`);
          t.put("c:along_shear", "Shear along the strip", `${ACI} 14.5.5.1; strip on soil springs`, r.maxShear / plainShear(bIn, plainDepth(hIn), fc), c.name, `Along the strip Vu = ${n0(r.maxShear)} lb`);
        } else t.skip("c:along_bottom", "Bending along the strip", "Bending along the strip not checked: state its longitudinal bars");
        t.put("c:along_top", "Bending along the strip, top", `${ACI} 14.5.2.1; strip on soil springs, no top bars stated`, -r.hog.moment / plainCap, c.name, `Along the strip Mu = ${n0(-r.hog.moment / 12)} lb-ft at the top against ${n0(plainCap / 12)} of plain concrete`);
      }
    }

    // Across the strip, a foot at a time.
    let note: string | null = null;
    const bars = d.strip?.transverse ? { transverse: d.strip.transverse, longitudinal: d.strip.longitudinal } : null, simple = combos.strength.every((c) => Object.keys(c.factors).every((k) => k === "dead" || k === "live")) && !casesIn(push, turn).size && !local.size && !fills.length;
    const framed = !type, wallIn = framed ? 0.1 : wallMm / 25.4;
    const strip = (pu: number | null, name: string): string | null => {
      if (bars) {
        const input = wallFootingInputSchema.safeParse({
          width_ft: b, thickness_in: hIn, wall_thickness_in: wallIn, wall_type: type ?? "concrete", dead_klf: load.dead / 1000, live_klf: Math.max(0, load.live) / 1000, ...(pu === null ? {} : { pu_klf: pu / 1000 }),
          allowable_bearing_psf: d.allowableBearingPsf, soil_depth_ft: d.soilDepthFt, ...material, transverse_bars: { size: bars.transverse.size, spacing_in: bars.transverse.spacingIn }, ...(bars.longitudinal ? { longitudinal_bars: bars.longitudinal } : {}),
        });
        if (!input.success) return invalid(input.error);
        take(t, runWallFooting(input.data), name);
        return null;
      }
      const why = plainAllowed();
      if (why) return why;
      const q = (pu ?? Math.max(1.4 * load.dead, 1.2 * load.dead + 1.6 * load.live)) / (bIn * 12), deep = plainDepth(hIn), arm = (bIn - (type === "masonry" ? wallIn / 2 : wallIn)) / 2, shear = Math.max(0, arm - deep);
      const [mu, cap, vu, vcap] = [(q * 12 * arm ** 2) / 2, plainMoment(12, deep, fc), q * 12 * shear, plainShear(12, deep, fc)];
      t.put("c:plain_flexure", "Bending across, plain concrete", `${ACI} 14.4.3.2.1, 14.5.2.1, 14.5.1.7`, mu / cap, name, `Across the strip Mu = ${n0(mu / 12)} lb-ft/ft against ${n0(cap / 12)} of plain concrete`);
      t.put("c:plain_shear", "Shear across, plain concrete", `${ACI} 14.4.3.3.1, 14.5.5.1`, vu / vcap, name, `Across the strip Vu = ${n0(vu)} lb/ft against ${n0(vcap)}`);
      t.put("c:plain_thickness", "Least thickness, plain concrete", `${ACI} 14.3.2.1`, 8 / hIn, name, `${n2(hIn)} in thick against 8 in least`);
      return null;
    };
    if (simple) note = strip(null, "1.2D + 1.6L");
    else if (fills.length) for (const { e, where } of fills) note = strengthWithEarth(e, where) ?? note;
    else for (const c of combos.strength) {
      const pu = combine(vertical, c.factors), mu = combine(turn, c.factors) + combine(push, c.factors) * h, p = rigidPressure(pu, mu, b, 1), gross = rigidPressure(pu + (c.factors.dead ?? 0) * weight, mu, b, 1);
      if (!gross.stands) { t.skip("c:stands", "Concrete across the strip", `Under ${c.name} the footing doesn't stand, so its concrete isn't worked out`); continue; }
      if (gross.contact < 1) hangs(t, c.name, (bIn - wallIn) / 2, h * CONCRETE_PCF + overPsf, hIn, load.dead);
      // Net pressure at its greatest, held over the whole width. The gross pressure bounds it, and is less where part of the footing lifts.
      const q = Math.max(p.stands ? Math.min(p.max, gross.max) : gross.max, (local.get(c.name) ?? 0) * 144);
      if (q > 0) note = strip(q * b, c.name) ?? note;
    }
    /** Each strength combination with the soil on: the greatest pressure held over the whole width with nothing taken off for the weights above, and the heel under the fill with nothing pushing up. */
    function strengthWithEarth(e: EarthOnFooting, where: string): string | null {
      let said: string | null = null;
      const on: OnSoil = { vertical: plus(vertical, e.vertical), push: plus(push, e.push), turn: plus(turn, e.turn), offset: e.offset, weight: b * h * CONCRETE_PCF + e.soilWeight, weightTurn: e.soilTurn, ...flat }, set = combosFor(on.vertical, on.push, on.turn, on.offset);
      if (typeof set === "string") return set;
      for (const c of set.strength) {
        const { p } = under(on, c.factors);
        if (!p?.stands) { t.skip("c:stands", "Concrete across the strip", `Under ${c.name}${where} the footing doesn't stand on factored loads, so its concrete isn't worked out. Make it wider`); continue; }
        said = strip(p.max * b, c.name + where) ?? said;
      }
      const heel = (bIn - wallMm / 25.4) / 2, w = Math.max(1.4 * (e.heelPsf + h * CONCRETE_PCF), 1.2 * (e.heelPsf + h * CONCRETE_PCF) + 1.6 * e.heelLoadPsf) / 12, [mu, vu] = [(w * heel ** 2) / 2, w * heel], top = d?.strip?.top, name = `1.2D + 1.6H${where}`;
      if (top) {
        const { db, area } = bar(top.size), deep = hIn - 2 - db / 2, as = (area * 12) / top.spacingIn, cap = flexureCapacity(as, 12, deep, fc, fy).phiMn, vc = PHI_SHEAR * oneWayShearVc(12, deep, as, fc, 1, 1).vc, ld = straightLength(top.size, fy, fc, 2, top.spacingIn, hIn - 2 - db > 12);
        t.put("c:heel_top", "Heel pressed down by the fill, top", `${ACI} 22.2; the fill's weight, nothing pushing up`, mu / cap, name, `The fill puts ${n0(mu / 12)} lb-ft/ft at the top of the heel against ${n0(cap / 12)}`);
        t.put("c:heel_shear", "Shear in the heel", `${ACI} 22.5.5.1, at the wall's face`, vu / vc, name, `The fill puts ${n0(vu)} lb/ft across the heel against ${n0(vc)}`);
        t.put("c:heel_development", "Heel top bars past the wall's face", `${ACI} 25.4.2.4`, ld / Math.max(1e-6, heel - 2), "size", `Heel top bars need ${n2(ld)} in past the wall's face and have ${n2(heel - 2)}`);
      } else {
        const cap = plainMoment(12, plainDepth(hIn), fc), vc = plainShear(12, plainDepth(hIn), fc);
        t.put("c:heel_top", "Heel pressed down by the fill, top", `${ACI} 14.5.2.1, no top bars stated; the fill's weight, nothing pushing up`, mu / cap, name, `The fill puts ${n0(mu / 12)} lb-ft/ft at the top of the heel against ${n0(cap / 12)} of plain concrete`);
        t.put("c:heel_shear", "Shear in the heel", `${ACI} 14.5.5.1, at the wall's face`, vu / vc, name, `The fill puts ${n0(vu)} lb/ft across the heel against ${n0(vc)}`);
      }
      return said;
    }
    if (framed && !note) open.push("The wall stands on the footing with no concrete between: the code places no critical section for a framed wall, so the wall's center line is used, which asks more than any it does place.");
    if (stem && !note) { const pu = Math.max(...combos.strength.map((c) => combine(vertical, c.factors))); t.put("c:stem_bearing", "Stem wall bearing on the strip", `${ACI} 22.8.3.2`, pu / bearingStrength((wallMm / 25.4) * 12, fc, 1, PHI_BEARING), "strength", `The stem wall bears ${n0(pu)} lb/ft on the strip`); }
    if (stem) open.push("The stem wall and its bars into the strip have their own check.");
    if (held && d.settlement) t.skip("settlement", "Settlement", "Settlement not checked: the fill one side of the wall settles the ground too, and that isn't worked out");
    return finish(s.hostId, "strip", t, ground.contact, max, held ? null : settle(t, (load.dead + load.live) / b, b, s.lengthMm / 304.8, unevenly(vertical, [plus(turn, push, h)], b, 1)), note, [...new Set(open)]);
  });

  const pads = plan.pads.map((p) => (p.carries.length > 1 ? combinedPad(p) : onePad(p)));
  function onePad(p: PlannedPad): FoundationCheck {
    const load = d?.loads[p.hostId];
    if (!d || !load) return none(p.hostId, "pad", d ? NO_LOAD : NO_DESIGN);
    const t = new Tally(), open: string[] = [], pedestal = plan.pedestals.find((x) => x.hostId === p.hostId);
    const [lx, ly, h] = [p.widthMm / 304.8, p.depthMm / 304.8, p.thicknessMm / 304.8], covered = pedestal ? planArea(pedestal) : 0;
    const outline = p.shaped ? ownFrame(p) : undefined, spots = areaMoments(outline ?? rectangle(lx, ly)), weight = spots.a * h * CONCRETE_PCF + (spots.a - covered) * d.soilDepthFt * SOIL_PCF;
    const v = { vertical: own(load), push: load.lateral ?? {}, turn: load.moment ?? {}, pushAcross: load.lateralAcross ?? {}, turnAcross: load.momentAcross ?? {} };
    const combos = combosFor(v.vertical, v.push, v.turn, v.pushAcross, v.turnAcross);
    if (typeof combos === "string") return none(p.hostId, "pad", combos);
    const ground = soil(t, open, combos.allowable, { ...v, weight, along: lx, across: ly, thickness: h, stiff: "both", ...(outline ? { outline, weightTurn: (spots.x / spots.a) * weight, weightTurnAcross: (spots.y / spots.a) * weight } : {}) });
    const net = (load.dead + load.live) / spots.a, lasting = [plus(v.turn, v.push, h), plus(v.turnAcross, v.pushAcross, h)], settled = outline && d.settlement && !elastic ? (t.skip("settlement", "Settlement", "Settlement of an irregular pad needs method: \"elastic\""), null) : settle(t, net, lx, ly, unevenly(v.vertical, lasting, lx, ly)), hIn = h * 12;
    const simple = combos.strength.every((c) => Object.keys(c.factors).every((k) => k === "dead" || k === "live")) && !casesIn(v.push, v.turn, v.pushAcross, v.turnAcross).size;
    let note: string | null = pedestal ? null : "it needs a pedestal. For a base plate, use structural.padFootingAssembly";
    if (pedestal) {
      // A round pedestal is taken as a square of the same area (13.2.7.3, 14.4.3.1.1).
      const side = pedestal.round ? Math.sqrt(planArea(pedestal)) * 12 : 0, [cx, cy] = pedestal.round ? [side, side] : [pedestal.widthMm / 25.4, pedestal.depthMm / 25.4];
      const check = (pu: number | null, name: string): string | null => {
        if (d.pad) {
          const input = spreadFootingInputSchema.safeParse({ width_x_ft: lx, width_y_ft: ly, thickness_in: hIn, column_x_in: cx, column_y_in: cy, column_type: "concrete", dead_kip: load.dead / 1000, live_kip: Math.max(0, load.live) / 1000, ...(pu === null ? {} : { pu_kip: pu / 1000 }), allowable_bearing_psf: d.allowableBearingPsf, soil_depth_ft: d.soilDepthFt, ...material, bars_x: d.pad });
          if (!input.success) return invalid(input.error);
          take(t, runSpreadFooting(input.data), name);
          return null;
        }
        const why = plainAllowed();
        if (why) return why;
        const total = pu ?? Math.max(1.4 * load.dead, 1.2 * load.dead + 1.6 * load.live), q = total / (lx * ly * 144), deep = plainDepth(hIn);
        for (const [len, wide, c, way] of [[lx * 12, ly * 12, cx, "along"], [ly * 12, lx * 12, cy, "across"]] as const) {
          const arm = (len - c) / 2, mu = (q * wide * arm ** 2) / 2, cap = plainMoment(wide, deep, fc), vu = q * wide * Math.max(0, arm - deep);
          t.put("c:plain_flexure", "Bending, plain concrete", `${ACI} 14.4.3.2.1, 14.5.2.1, 14.5.1.7`, mu / cap, name, `Bending ${way} the pad Mu = ${n0(mu / 12)} lb-ft against ${n0(cap / 12)} of plain concrete`);
          t.put("c:plain_shear", "Shear, plain concrete", `${ACI} 14.4.3.3.1, 14.5.5.1`, vu / plainShear(wide, deep, fc), name, `Shear ${way} the pad Vu = ${n0(vu)} lb`);
        }
        t.put("c:plain_thickness", "Least thickness, plain concrete", `${ACI} 14.3.2.1`, 8 / hIn, name, `${n2(hIn)} in thick against 8 in least`);
        return null;
      };
      const punch = (pu: number, mx: number, my: number, q: number, name: string) => {
        const deep = d.pad ? hIn - 3 - bar(d.pad.size).db : plainDepth(hIn), cut = (cx + deep) * (cy + deep);
        if (cut >= lx * ly * 144 || deep <= 0) return;
        const vu = Math.max(0, pu - q * cut), stress = Math.max(punchingStress(vu, mx * 12, cx, cy, deep), punchingStress(vu, my * 12, cy, cx, deep)), beta = Math.max(cx, cy) / Math.min(cx, cy);
        const cap = d.pad ? PHI_SHEAR * punchingStrength(beta, 2 * (cx + cy + 2 * deep), deep, fc) : plainPunching(beta, fc);
        t.put("c:punching_moment", "Punching", d.pad ? `${ACI} 22.6.5.2, 8.4.4.2` : `${ACI} 14.4.3.4.1, 14.5.5.1`, stress / cap, name, `Punching ${stress.toFixed(1)} psi against ${cap.toFixed(1)} psi`);
      };
      if (outline) note = shapedConcrete(t, open, combos.strength, { ...v, outline, h, weight, spots: [(spots.x / spots.a) * weight, (spots.y / spots.a) * weight], cx, cy, overPsf: d.soilDepthFt * SOIL_PCF });
      else if (simple) { note = check(null, "1.2D + 1.6L"); if (!d.pad && !note) { const pu = Math.max(1.4 * load.dead, 1.2 * load.dead + 1.6 * load.live); punch(pu, 0, 0, pu / (lx * ly * 144), "1.2D + 1.6L"); } }
      else for (const c of combos.strength) {
        const pu = combine(v.vertical, c.factors), mx = combine(v.turn, c.factors) + combine(v.push, c.factors) * h, my = combine(v.turnAcross, c.factors) + combine(v.pushAcross, c.factors) * h;
        const netP = rigidPressureTwoWay(pu, mx, my, lx, ly), gross = rigidPressureTwoWay(pu + (c.factors.dead ?? 0) * weight, mx, my, lx, ly);
        if (!gross) { t.skip("c:two_way", "Concrete, bent both ways", `Under ${c.name} the soil's pressure can't be balanced, so the pad's concrete isn't worked out`); continue; }
        if (!gross.stands) { t.skip("c:stands", "Concrete of the pad", `Under ${c.name} the footing doesn't stand, so its concrete isn't worked out`); continue; }
        if (gross.contact < 1) hangs(t, c.name, Math.max(lx * 12 - cx, ly * 12 - cy) / 2, h * CONCRETE_PCF + d.soilDepthFt * SOIL_PCF, hIn, load.dead);
        const q = netP?.stands ? Math.min(netP.max, gross.max) : gross.max;
        if (q > 0) { note = check(q * lx * ly, c.name) ?? note; if (!note) punch(Math.max(pu, 0), mx, my, netP?.stands ? netP.min / 144 : 0, c.name); }
      }
      if (!note) interfaceOf(t, open, pedestal, outline ? { widthMm: 0, depthMm: 0, thicknessMm: p.thicknessMm } : p, Math.max(...combos.strength.map((c) => combine(v.vertical, c.factors))));
    }
    return finish(p.hostId, "pad", t, ground.contact, ground.max, settled, note, [...new Set(open)]);
  }

  /** An irregular pad's concrete at sections through each face of its pedestal and a depth past it, under the greatest net pressure held over the whole outline. */
  function shapedConcrete(t: Tally, open: string[], strength: readonly LoadCombination[], v: { readonly vertical: CaseValues; readonly push: CaseValues; readonly turn: CaseValues; readonly pushAcross: CaseValues; readonly turnAcross: CaseValues; readonly outline: readonly PlanePoint[]; readonly h: number; readonly weight: number; readonly spots: readonly [number, number]; readonly cx: number; readonly cy: number; readonly overPsf: number }): string | null {
    const bars = d?.pad, hIn = v.h * 12, xs = v.outline.map((q) => q.x), ys = v.outline.map((q) => q.y);
    if (!bars) { const why = plainAllowed(); if (why) return why; }
    const db = bars ? bar(bars.size).db : 0, deep = bars ? hIn - 3 - 1.5 * db : plainDepth(hIn);
    if (!(deep > 0)) return "the pad is too thin for its cover";
    const faces = ([[1, 0, v.cx], [-1, 0, v.cx], [0, 1, v.cy], [0, -1, v.cy]] as const).map(([ox, oy, c]) => {
      const out = { x: ox, y: oy }, way = { x: -oy, y: ox }, at = (far: number) => ({ x: ox * far, y: oy * far }), face = c / 24, span = ox ? [Math.min(...ys), Math.max(...ys)] as const : [Math.min(...xs), Math.max(...xs)] as const;
      const atFace = beyond(v.outline, at(face), out), atShear = beyond(v.outline, at(face + deep / 12), out);
      // Bars spread evenly over the pad's span. One that ends short of its development counts by the share of its strength it can build up there.
      const count = bars?.count ?? 0, gap = count > 1 ? ((span[1] - span[0]) * 12 - 6) / (count - 1) : 0, ld = bars ? straightLength(bars.size, fy, fc, 3, Math.max(gap, 1)) : 1;
      let steel = 0;
      for (let i = 0; i < count; i++) {
        const u = span[0] + (3 + i * gap) / 12, from = { x: ox * face + Math.abs(way.x) * u, y: oy * face + Math.abs(way.y) * u };
        const run = chord(v.outline, from, out).find(([x, y]) => x <= 1e-9 && y > 0), room = run ? run[1] * 12 - 3 : 0;
        if (room > 0 && bars) steel += bar(bars.size).area * Math.min(1, room / ld);
      }
      return { atFace, atShear, steel, gap, span: span[1] - span[0] };
    });
    const cut = ((v.cx + deep) * (v.cy + deep)) / 144, [px, py] = [(v.cx + deep) / 24, (v.cy + deep) / 24], round = [[px, 1, 0], [px, -1, 0], [py, 0, 1], [py, 0, -1]] as const;
    const inside = Math.abs(areaMoments(round.reduce<readonly PlanePoint[]>((q, [a, b, c]) => positivePart(q, a, b, c), v.outline)).a - cut) < 1e-6 * cut;
    if (!inside) t.skip("c:punching_edge", "Punching near an edge", "Punching not checked: the critical perimeter round the pedestal runs off the pad");
    for (const c of strength) {
      const all: OnSoil = { ...v, along: 1, across: 1, thickness: v.h, weightTurn: v.spots[0], weightTurnAcross: v.spots[1], stiff: "both" }, gross = under(all, c.factors), net = under({ ...all, weight: 0, weightTurn: 0, weightTurnAcross: 0 }, c.factors);
      if (!gross.p?.stands) { t.skip("c:stands", "Concrete of the pad", `Under ${c.name} the footing doesn't stand, so its concrete isn't worked out`); continue; }
      if (gross.p.contact < 1) hangs(t, c.name, Math.max(...xs.map((x) => Math.abs(x) * 12 - v.cx / 2), ...ys.map((y) => Math.abs(y) * 12 - v.cy / 2)), v.h * CONCRETE_PCF + v.overPsf, hIn, 1);
      const q = net.p?.stands ? Math.min(net.p.max, gross.p.max) : gross.p.max;
      for (const f of faces) {
        if (f.atFace.area < 1e-6) continue;
        const mu = q * f.atFace.turn * 12, vu = q * f.atShear.area, [wide, wideV] = [f.atFace.length * 12, f.atShear.length * 12];
        const cap = bars ? (f.steel > 0 ? flexureCapacity(f.steel, wide, deep, fc, fy).phiMn : 0) : plainMoment(wide, deep, fc);
        t.put("c:flexure", "Bending at the pedestal's face", bars ? `${ACI} 13.2.7.1, 22.2, 25.4.1.1` : `${ACI} 14.4.3.2.1, 14.5.2.1, 14.5.1.7`, cap > 0 ? mu / cap : 9.99, c.name, `At the pedestal's face Mu = ${n0(mu / 12)} lb-ft over ${n2(wide)} in against ${n0(cap / 12)}`);
        if (f.atShear.area > 1e-6) { const vc = bars ? PHI_SHEAR * oneWayShearVc(wideV, deep, f.steel, fc, 1, 1).vc : plainShear(wideV, deep, fc); t.put("c:one_way_shear", "Shear past the pedestal's face", bars ? `${ACI} 13.2.7.2, 22.5.5.1` : `${ACI} 14.4.3.3.1, 14.5.5.1`, vc > 0 ? vu / vc : 9.99, c.name, `Past the pedestal's face Vu = ${n0(vu)} lb over ${n2(wideV)} in against ${n0(vc)}`); }
      }
      if (inside) {
        const vu = Math.max(0, combine(v.vertical, c.factors) - (net.p?.stands ? net.p.min : 0) * cut), st = Math.max(punchingStress(vu, net.mx * 12, v.cx, v.cy, deep), punchingStress(vu, net.my * 12, v.cy, v.cx, deep)), beta = Math.max(v.cx, v.cy) / Math.min(v.cx, v.cy), cap = bars ? PHI_SHEAR * punchingStrength(beta, 2 * (v.cx + v.cy + 2 * deep), deep, fc) : plainPunching(beta, fc);
        t.put("c:punching", "Punching", bars ? `${ACI} 22.6.5.2, 8.4.4.2` : `${ACI} 14.4.3.4.1, 14.5.5.1`, st / cap, c.name, `Punching ${st.toFixed(1)} psi against ${cap.toFixed(1)} psi`);
      }
    }
    if (bars) { const least = Math.max(...faces.map((f) => (slabMinSteelRatio(fy) * f.span * 12 * hIn) / (bar(bars.size).area * bars.count))); t.put("c:steel_min", "Least bars each way", `${ACI} 8.6.1.1`, least, "size", `The bars each way are ${n2(1 / least)} times the least`);
      t.put("c:spacing", "Bar spacing", `${ACI} 8.7.2.2`, Math.max(...faces.map((f) => f.gap)) / Math.min(2 * hIn, 18), "size", `Bars at ${n2(Math.max(...faces.map((f) => f.gap)))} in against ${n2(Math.min(2 * hIn, 18))} at most`);
      t.put("c:min_depth", "Depth above the bottom bars", `${ACI} 13.3.1.2`, 6 / deep, "size", `Bars ${n2(deep)} in deep against 6 in least`);
    }
    else t.put("c:plain_thickness", "Least thickness, plain concrete", `${ACI} 14.3.2.1`, 8 / hIn, "size", `${n2(hIn)} in thick against 8 in least`);
    open.push("Sections square to the pedestal are checked. An inside corner of the outline needs a section and bars of its own.");
    return null;
  }

  function interfaceOf(t: Tally, open: string[], pedestal: PlannedPedestal, p: Pick<PlannedPad, "widthMm" | "depthMm" | "thicknessMm">, pu: number) {
    const a1 = planArea(pedestal) * 144, room = Math.min(p.widthMm, p.depthMm) / Math.min(pedestal.widthMm, pedestal.depthMm), rise = 1 + (4 * p.thicknessMm) / Math.min(pedestal.widthMm, pedestal.depthMm);
    t.put("c:pedestal_bearing", "Pedestal bearing on the footing", `${ACI} 22.8.3.2`, pu / bearingStrength(a1, fc, Math.min(room, rise), PHI_BEARING), "strength", `The pedestal bears ${n0(pu)} lb on the footing`);
    if (d?.dowels) { const has = bar(d.dowels.size).area * d.dowels.count, needs = 0.005 * a1; t.put("c:dowels", "Bars from footing to pedestal", `${ACI} 16.3.4.1`, needs / has, "strength", `${n2(has)} in2 of bars into the pedestal against ${n2(needs)} in2`); open.push("Development of the pedestal bars into the footing, and any uplift or shear across that joint."); }
    else open.push(`Bars from the footing into the pedestal: at least ${n2(0.005 * a1)} in2 (${ACI} 16.3.4.1). None are stated.`);
  }

  function combinedPad(p: PlannedPad): FoundationCheck {
    if (!d) return none(p.hostId, "combined", NO_DESIGN);
    const list = p.carries.map((id) => ({ id, load: d.loads[id], pedestal: plan.pedestals.find((x) => x.hostId === id) }));
    const missing = list.find((c) => !c.load);
    if (missing) return none(p.hostId, "combined", "State the load on every column of this combined pad.");
    const t = new Tally(), open: string[] = [], r = (p.rotationDeg * Math.PI) / 180, dir = { x: Math.cos(r), y: Math.sin(r) };
    const [lx, ly, h] = [p.widthMm / 304.8, p.depthMm / 304.8, p.thicknessMm / 304.8], [lIn, wIn, hIn] = [lx * 12, ly * 12, h * 12];
    const at = list.map((c) => { const q = plan.columnsAt[c.id] ?? p.at; return ((q.x - p.at.x) * dir.x + (q.y - p.at.y) * dir.y) / 25.4 + lIn / 2; });
    if (list.some((c) => c.load?.lateralAcross || c.load?.momentAcross)) return none(p.hostId, "combined", "A combined pad is worked out along its length only: a moment or force across it isn't covered.");
    const all = list.map((c) => c.load).filter((x): x is Loads => !!x), combos = combosFor(...all.map(own), ...all.map((x) => x.lateral), ...all.map((x) => x.moment));
    if (typeof combos === "string") return none(p.hostId, "combined", combos);
    const covered = list.reduce((n, c) => n + (c.pedestal ? planArea(c.pedestal) : 0), 0), weight = lx * ly * h * CONCRETE_PCF + (lx * ly - covered) * d.soilDepthFt * SOIL_PCF;
    const vertical = all.reduce<CaseValues>((n, x) => plus(n, own(x)), {}), push = all.reduce<CaseValues>((n, x) => plus(n, x.lateral), {});
    const turn = all.reduce<CaseValues>((n, x, i) => plus(plus(n, x.moment), own(x), ((at[i] ?? 0) - lIn / 2) / 12), {});
    const ground = soil(t, open, combos.allowable, { vertical, weight, push, turn, tipped: casesIn(push, ...all.map((x) => x.moment)).size > 0, pushAcross: {}, turnAcross: {}, along: lx, across: ly, thickness: h, stiff: "across" });
    // Along the pad: rigid only where its stiffness against the soil's says so, else a strip on springs, whole and cracked.
    const ei = crackedEi(wIn, hIn, fc), ks = d.subgrade?.pci, bends = ks !== undefined && lambdaL(lIn, wIn, ei, ks) > RIGID_LAMBDA_L, limit = n0(stiffestRigid(lIn, wIn, ei));
    if (ks === undefined) t.skip("rigid", "Stiffness of the pad", `State the soil's modulus of subgrade reaction: along its length the pad is rigid only on soil no stiffer than ${limit} lb/in3`);
    else if (!bends) t.put("rigid", "Stiffness of the pad", "Hetenyi 1946, section 17: lambda L under pi/4, a quarter of the whole section", lambdaL(lIn, wIn, ei, ks) / RIGID_LAMBDA_L, "D + L", `The pad is rigid on soil up to ${limit} lb/in3 and the soil is ${n0(ks)}`);
    else open.push(`Not rigid along its length on this soil (rigid only up to ${limit} lb/in3), so it is worked out as a strip on soil springs, with its whole section and with a quarter of it.`);
    const line = (c: LoadCombination) => all.map((x, i) => ({ at: at[i] ?? 0, load: combine(own(x), c.factors), moment: 12 * (combine(x.moment, c.factors) + combine(x.lateral, c.factors) * h) }));
    const onSprings = (c: LoadCombination) => [grossEi(wIn, hIn, fc), ei].map((e) => stripOnSprings(lIn, wIn, e, ks ?? 1, 0, line(c)));
    let most = ground.max;
    if (bends) for (const c of combos.allowable) for (const s of onSprings(c)) {
      const own_ = ((c.factors.dead ?? 0) * weight) / (lx * ly), psf = s.maxPressure * 144 + own_;
      if (s.minPressure * 144 + own_ < -1e-6) t.skip("bearing", "Soil pressure", `Under ${c.name} part of the pad lifts as it bends on the soil, which the spring model doesn't cover. Make it thicker`);
      most = Math.max(most, psf);
      t.put("bearing", "Soil pressure", `${d.soilSource}; strip on soil springs`, psf / d.allowableBearingPsf, c.name, `Soil pressure is ${n0(psf)} psf against ${d.allowableBearingPsf} psf`);
    }
    if (d.bearingStrength && ks === undefined) strengthPressure(t, "combined pad loads without soil stiffness", null);
    if (d.bearingStrength && bends) for (const c of combos.strength) for (const s of onSprings(c)) {
      const ownPsf = ((c.factors.dead ?? 0) * weight) / (lx * ly);
      strengthPressure(t, c.name, s.minPressure * 144 + ownPsf < -1e-6 ? null : s.maxPressure * 144 + ownPsf);
    }
    let note: string | null = !d.combined ? "state the combined pad's bars along it, top and bottom, and across it" : list.some((c) => !c.pedestal) ? "every column on it needs a pedestal" : null;
    if (!note && d.combined) {
      const { bottom, top, across } = d.combined, ab = bar(bottom.size), dt = bar(across.size), deep = hIn - 3 - ab.db / 2, deepTop = hIn - 2 - dt.db - bar(top.size).db / 2, asB = ab.area * bottom.count, asT = bar(top.size).area * top.count;
      const [capB, capT] = [flexureCapacity(asB, wIn, deep, fc, fy).phiMn, flexureCapacity(asT, wIn, deepTop, fc, fy).phiMn], cover = slabMinSteelRatio(fy) * wIn * hIn;
      const size = list.map((c) => { const q = c.pedestal; const s = q?.round ? Math.sqrt(planArea(q)) * 12 : 0; return q ? (q.round ? [s, s] : [q.widthMm / 25.4, q.depthMm / 25.4]) as [number, number] : [0, 0] as [number, number]; });
      for (const c of combos.strength) {
        const cols = line(c), total = cols.reduce((n, x) => n + x.load, 0), rigid = lineOfColumns(lIn, wIn, cols);
        if (total <= 0 || !rigid.pressure.stands) { t.skip("c:along", "Concrete along the pad", `Under ${c.name} the columns' loads alone don't stand on the pad, so its concrete isn't worked out`); continue; }
        const how = bends ? "strip on soil springs" : "rigid pad";
        const beams = bends ? onSprings(c).map((s) => ({ ...s, least: Math.max(0, s.minPressure), lifts: s.minPressure * 144 * lx * ly + (c.factors.dead ?? 0) * weight < -1e-6 })) : [{ ...rigid, least: rigid.pressure.min, lifts: false }];
        if (beams.some((x) => x.lifts)) t.skip("c:along", "Concrete along the pad", `Under ${c.name} part of the pad lifts as it bends on the soil, which the spring model doesn't cover`);
        for (const beam of beams) {
        t.put("c:along_bottom", "Bending along the pad, bottom", `${ACI} 13.2.6, 22.2; ${how}`, beam.sag.moment / capB, c.name, `Along the pad Mu = ${n0(beam.sag.moment / 12)} lb-ft against ${n0(capB / 12)} at the bottom`);
        t.put("c:along_top", "Bending along the pad, top", `${ACI} 13.2.6, 22.2; ${how}`, -beam.hog.moment / capT, c.name, `Along the pad Mu = ${n0(-beam.hog.moment / 12)} lb-ft against ${n0(capT / 12)} at the top`);
        const vc = PHI_SHEAR * oneWayShearVc(wIn, Math.min(deep, deepTop), Math.min(asB, asT), fc, 1, 1).vc;
        cols.forEach((x, i) => {
          const [cx, cy] = size[i] ?? [0, 0], face = cx / 2 + Math.min(deep, deepTop);
          for (const s of [x.at - face, x.at + face]) if (s > 0 && s < lIn && !cols.some((o, j) => j !== i && Math.abs(o.at - s) < (size[j]?.[0] ?? 0) / 2)) { const vu = Math.abs(beam.at(s).shear); t.put("c:along_shear", "Shear along the pad", `${ACI} 13.2.7.2, 22.5.5.1`, vu / vc, c.name, `Along the pad Vu = ${n0(vu)} lb against ${n0(vc)}`); }
          const cut = (cx + deep) * (cy + deep), bo = 2 * (cx + cy + 2 * deep), edge = Math.min(x.at, lIn - x.at) - (cx + deep) / 2, side = (wIn - cy - deep) / 2;
          if (edge < 0 || side < 0) t.skip("c:punching_edge", "Punching near an edge", "Punching not checked at a column whose critical perimeter runs off the pad's edge");
          else { const vu = Math.max(0, x.load - beam.least * cut), st = punchingStress(vu, x.moment, cx, cy, deep), cap = PHI_SHEAR * punchingStrength(Math.max(cx, cy) / Math.max(1e-6, Math.min(cx, cy)), bo, deep, fc); t.put("c:punching", "Punching", `${ACI} 22.6.5.2, 8.4.4.2`, st / cap, c.name, `Punching ${st.toFixed(1)} psi against ${cap.toFixed(1)} psi`); }
          // Across the pad each column's load is carried by a band its own width and d/2 each side.
          const band = Math.min(cx + deep, 2 * Math.min(x.at, lIn - x.at)), arm = (wIn - cy) / 2, mu = ((Math.max(0, x.load) / wIn) * arm ** 2) / 2, da = deep - ab.db / 2 - dt.db / 2, cap = flexureCapacity((dt.area * band) / across.spacingIn, band, da, fc, fy).phiMn, vAcross = (Math.max(0, x.load) / wIn) * Math.max(0, arm - da);
          t.put("c:across_shear", "Shear across the pad under a column", `${ACI} 13.2.7.2, 22.5.5.1; the column's load over a band d/2 past each face`, vAcross / (PHI_SHEAR * oneWayShearVc(band, da, (dt.area * band) / across.spacingIn, fc, 1, 1).vc), c.name, `Across the pad Vu = ${n0(vAcross)} lb in a ${n2(band)} in band`);
          t.put("c:across", "Bending across the pad under a column", `${ACI} 22.2; the column's load over a band d/2 past each face`, mu / cap, c.name, `Across the pad Mu = ${n0(mu / 12)} lb-ft against ${n0(cap / 12)} in a ${n2(band)} in band`);
        });
        }
      }
      const develop = (s: BarSize, spacing: number, room: number, key: string, label: string) => { const { ld } = developmentLength(s, fy, fc, 1, 3 + bar(s).db / 2, spacing); t.put(key, label, `${ACI} 25.4.2.4`, ld / Math.max(room, 1e-6), "strength", `${label}: ${n2(ld)} in needed, ${n2(room)} in there`); };
      develop(across.size, across.spacingIn, Math.min(...size.map(([, cy]) => (wIn - cy) / 2 - 3)), "c:across_development", "Development across");
      t.put("c:steel_min", "Least bars along the pad", `${ACI} 24.4.3.2`, cover / (asB + asT), "strength", `${n2(asB + asT)} in2 along the pad against ${n2(cover)} in2`);
      open.push("Where the bars along the pad may stop (their development past each moment).");
      list.forEach((c, i) => { const x = all[i]; if (c.pedestal && x) interfaceOf(t, open, c.pedestal, p, Math.max(...combos.strength.map((k) => combine(own(x), k.factors)))); });
    }
    return finish(p.hostId, "combined", t, ground.contact, most, settle(t, all.reduce((n, x) => n + x.dead + x.live, 0) / (lx * ly), lx, ly, unevenly(vertical, [plus(turn, push, h)], lx, ly)), note, [...new Set(open)]);
  }
  return withDifferential(withElastic([...strips, ...pads]));

  /** Settlement under every footing's own pressure at once, and how far each leans. */
  function withElastic(checks: FoundationCheck[]): FoundationCheck[] {
    const limits = d?.settlement;
    if (!d || !limits) return checks;
    const put = (c: FoundationCheck, item: FoundationCheckItem): FoundationCheck => {
      const status = item.status === "over" || c.status === "over" ? "over" : item.status === "not_checked" || c.status === "not_checked" ? "not_checked" : "ok";
      return { ...c, status, items: [...c.items, item], why: item.status === "ok" ? c.why : c.status === "ok" ? item.words : `${c.why}. ${item.words}` };
    };
    const missing = (key: string, label: string, words: string): FoundationCheckItem => ({ key, label, status: "not_checked", ratio: null, combination: null, words, basis: "" });
    if (!elastic) return limits.tiltLimit ? checks.map((c) => put(c, missing("tilt", "Lean", 'Lean not checked: it needs settlement method "elastic"'))) : checks;
    const pressed = new Map(checks.map((c) => [c.hostId, pressedBy(c.hostId)] as const)), short = [...pressed.values()].find((x) => typeof x === "string");
    const areas = [...pressed.values()].flatMap((x) => (typeof x === "string" ? [] : [x.area]));
    return checks.map((c) => {
      const mine = pressed.get(c.hostId);
      if (!mine || typeof mine === "string" || typeof short === "string") return c.items.some((i) => i.key === "settlement") ? c : put(c, missing("settlement", "Settlement", `Settlement not checked: ${typeof mine === "string" ? mine : short ?? "its place isn't known"}`));
      const { points, bottomFt } = mine, sinks = points.map((q) => compression(layers, (z) => stressAt(areas, q.at, bottomFt - z)).totalIn), mean = sinks.reduce((n, x) => n + x, 0) / sinks.length;
      const lean = (u: (q: (typeof points)[number]) => number) => { const mid = points.reduce((n, q) => n + u(q), 0) / points.length, over = points.reduce((n, q) => n + (u(q) - mid) ** 2, 0); return over > 0 ? points.reduce((n, q, i) => n + (u(q) - mid) * ((sinks[i] ?? 0) - mean), 0) / over / 12 : 0; };
      const tilt = Math.hypot(lean((q) => q.across), mine.strip ? 0 : lean((q) => q.along)), basis = `${limits.source}; Boussinesq under every footing's own pressure, layers compressed one way, the mean of nine points`;
      let out: FoundationCheck = { ...c, settlementIn: mean, tilt };
      if (limits.limitIn) out = put(out, { key: "settlement", label: "Settlement", status: mean > limits.limitIn * (1 + 1e-9) ? "over" : "ok", ratio: mean / limits.limitIn, combination: "D + L", words: `Settles ${n2(mean)} in against ${n2(limits.limitIn)} in`, basis });
      if (limits.tiltLimit) out = put(out, { key: "tilt", label: "Lean", status: tilt > limits.tiltLimit * (1 + 1e-9) ? "over" : "ok", ratio: tilt / limits.tiltLimit, combination: "D + L", words: `Leans 1 in ${tilt > 1e-9 ? n0(1 / tilt) : "infinity"} against 1 in ${n0(1 / limits.tiltLimit)}`, basis });
      return out;
    });
  }
  /** A footing's lasting pressure where it lies, or why it isn't known. Plan coordinates in feet, moved near zero. */
  function pressedBy(hostId: string): { readonly area: PressedArea; readonly bottomFt: number; readonly strip: boolean; readonly points: readonly { readonly at: PlanePoint; readonly along: number; readonly across: number }[] } | string {
    const from = plan.strips[0]?.start ?? plan.pads[0]?.at ?? { x: 0, y: 0 }, ft = (q: PlanePoint): PlanePoint => ({ x: (q.x - from.x) / 304.8, y: (q.y - from.y) / 304.8 });
    const s = plan.strips.find((x) => x.hostId === hostId), p = plan.pads.find((x) => x.hostId === hostId), shape = s ?? p;
    if (!shape) return "its place isn't known";
    const outline = shape.outline.map(ft), m = areaMoments(outline), bottomFt = (shape.topMm - shape.thicknessMm) / 304.8, h = shape.thicknessMm / 304.8, lasting = (v: CaseValues | undefined) => (v?.dead ?? 0) + (v?.live ?? 0);
    const hosts = p ? p.carries : [hostId], given = hosts.map((id) => d?.loads[id]);
    if (given.some((x) => !x)) return "state the load on every footing: each one settles its neighbors";
    if (s && d?.stems?.[hostId]) return "a wall here holds back soil, whose weight settles the ground too";
    let [load, mx, my] = [0, 0, 0];
    if (p) {
      const r = (p.rotationDeg * Math.PI) / 180, [cos, sin] = [Math.cos(r), Math.sin(r)];
      hosts.forEach((id, i) => {
        const g = given[i], q = ft(plan.columnsAt[id] ?? p.at), w = lasting(g ? own(g) : undefined), a = lasting(g?.moment) + lasting(g?.lateral) * h, b = lasting(g?.momentAcross) + lasting(g?.lateralAcross) * h;
        load += w; mx += w * q.x + a * cos - b * sin; my += w * q.y + a * sin + b * cos;
      });
    } else if (s) {
      const g = given[0], runFt = m.a / (s.widthMm / 304.8), points = [...(g?.points ?? []), ...plan.onStrips.filter((x) => x.stripId === hostId).flatMap((x) => { const c = d?.loads[x.columnId]; return c ? [c] : []; })];
      if (points.length) return "a concentrated load stands on a strip, which presses unevenly along it";
      const turn = lasting(g?.moment) + lasting(g?.lateral) * h, len = Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y), n = { x: (s.end.y - s.start.y) / len, y: -(s.end.x - s.start.x) / len };
      if (s.arc && turn) return "a moment across a curved strip isn't covered";
      load = lasting(g ? own(g) : undefined) * runFt; mx = (load * m.x) / m.a + turn * runFt * n.x; my = (load * m.y) / m.a + turn * runFt * n.y;
    }
    const plane = planePressure(outline, load, mx, my);
    if (!plane?.stands) return "the lasting load alone doesn't stand on a footing";
    // Nine points at the places a parabola is averaged by (Gauss), of those the ones on the footing.
    const r = ((s ? Math.atan2(s.end.y - s.start.y, s.end.x - s.start.x) * 180 / Math.PI : p?.rotationDeg ?? 0) * Math.PI) / 180, d1 = { x: Math.cos(r), y: Math.sin(r) }, d2 = { x: -Math.sin(r), y: Math.cos(r) };
    const us = outline.map((q) => q.x * d1.x + q.y * d1.y), vs = outline.map((q) => q.x * d2.x + q.y * d2.y), pick = (list: readonly number[]) => { const [a, b] = [Math.min(...list), Math.max(...list)]; return [0.1127, 0.5, 0.8873].map((k) => a + k * (b - a)); };
    const points = pick(us).flatMap((u) => pick(vs).map((v) => ({ at: { x: u * d1.x + v * d2.x, y: u * d1.y + v * d2.y }, along: u, across: v }))).filter((q) => within(outline, q.at));
    if (points.length < 3 || s?.arc) return "a footing this shape has no settlement worked out here";
    return { area: { outline, plane, bottomFt }, bottomFt, strip: !!s, points };
  }

  /** Each footing against the one it settles farthest from, when a limit is stated. */
  function withDifferential(checks: FoundationCheck[]): FoundationCheck[] {
    const limit = d?.settlement?.differentialIn;
    if (!limit) return checks;
    const pairs = differentialSettlement(plan, checks);
    return checks.map((c) => {
      const far = pairs.filter((x) => x.between.includes(c.hostId)).reduce<(typeof pairs)[number] | null>((n, x) => (x.inches > (n?.inches ?? -1) ? x : n), null);
      if (!far) return c;
      const over = far.inches > limit * (1 + 1e-9), words = `Settles ${n2(far.inches)} in differently from another footing ${n0(far.overFt)} ft away, against ${n2(limit)} in`;
      const item: FoundationCheckItem = { key: "differential", label: "Differential settlement", status: over ? "over" : "ok", ratio: far.inches / limit, combination: "D + L", words, basis: d?.settlement?.source ?? "" };
      return { ...c, items: [...c.items, item], ...(over ? { status: "over" as const, why: c.status === "over" ? `${words}. ${c.why}` : words } : {}) };
    });
  }
}
const planArea = (p: PlannedPedestal): number => (p.round ? (Math.PI * p.widthMm ** 2) / 4 : p.widthMm * p.depthMm) / 304.8 ** 2;

/** How far apart two footings settle, worst pair first by slope. Nothing until every settlement is known. */
export function differentialSettlement(plan: FoundationPlan, checks: readonly FoundationCheck[]): readonly { readonly between: readonly [string, string]; readonly inches: number; readonly overFt: number }[] {
  const at = new Map<string, { x: number; y: number }>([...plan.pads.map((p) => [p.hostId, p.at] as const), ...plan.strips.map((s: PlannedStrip) => [s.hostId, { x: (s.start.x + s.end.x) / 2, y: (s.start.y + s.end.y) / 2 }] as const)]);
  const known = checks.flatMap((c) => { const p = at.get(c.hostId); return c.settlementIn !== null && p ? [{ id: c.hostId, s: c.settlementIn, p }] : []; });
  return known.flatMap((a, i) => known.slice(i + 1).map((b) => ({ between: [a.id, b.id] as const, inches: Math.abs(a.s - b.s), overFt: Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y) / 304.8 }))).filter((x) => x.overFt > 0).sort((a, b) => b.inches / b.overFt - a.inches / a.overFt);
}
/** A pad's outline about its column, in feet, square to the pad. */
function ownFrame(p: PlannedPad): PlanePoint[] {
  const r = (-p.rotationDeg * Math.PI) / 180;
  return p.outline.map((q) => { const [x, y] = [(q.x - p.at.x) / 304.8, (q.y - p.at.y) / 304.8]; return { x: x * Math.cos(r) - y * Math.sin(r), y: x * Math.sin(r) + y * Math.cos(r) }; });
}

/** Every stem wall the plan has, checked as a wall. What isn't stated for one is named, and it reads not checked. */
export function checkStems(plan: FoundationPlan, d: Design | null): StemCheck[] {
  return plan.stems.map((s) => {
    const strip = plan.strips.find((x) => x.hostId === s.hostId), load = d?.loads[s.hostId];
    if (!d || !strip) return stemNotChecked(s.hostId, "State the soil this stem wall holds back, its support, bars and loads.");
    const vertical = load ? own(load) : {}, present = casesIn(vertical);
    present.add("dead");
    const extra = [...present].some((c) => c !== "dead" && c !== "live"), set = load && (!extra || d.loading) ? combinations(d.loading?.edition ?? "2022", "strength", present) : null;
    const steps = plan.joints.flatMap((j) => { if (!j.stepMm || !j.between.includes(s.hostId)) return []; const other = plan.stems.find((x) => x.hostId === j.between.find((id) => id !== s.hostId)); return other ? [`The wall's foot steps ${n2(Math.abs(j.stepMm) / 25.4)} in where it meets the next: each side is checked at its own height.`] : []; });
    const mat = [d.strip?.transverse?.size, d.strip?.longitudinal?.size].reduce((n, size) => { const read = barSizeSchema.safeParse(size); return n + (read.success ? bar(read.data).db : 0); }, 0);
    return checkStem({
      hostId: s.hostId, heightIn: s.heightMm / 25.4, thicknessIn: s.thicknessMm / 25.4, runFt: s.runMm / 304.8, footingIn: strip.thicknessMm / 25.4, matIn: mat, retained: d.retained, stem: d.stems?.[s.hostId], fc: d.fcPsi, fy: d.fyPsi, plain: d.plain, vertical,
      strength: set ? [...set, ...(set.some((c) => c.name === "0.9D") ? [] : [{ name: "0.9D", factors: { dead: 0.9 } }])] : null, pushed: casesIn(load?.lateral, load?.moment).size > 0, steps,
    });
  });
}
