// SPDX-License-Identifier: Apache-2.0
import type { CalcOutput } from "@permitzip/bim-pack/runtime";

/**
 * The basic load combinations of ASCE 7 for signed load cases, and what the
 * NDS allows with each: the load duration factor CD for allowable stress
 * design, or the time effect factor (lambda) for LRFD.
 *
 * A case carries its own sign: wind that lifts is a negative W. A member that
 * wind can push down or lift states both, the lift as Wu: each wind combination
 * is then tried with one and with the other, never the two together. Where a load
 * can act either way (wind, the horizontal seismic effect) both signs are
 * tried. An absent case leaves its term out, and a combination left with no
 * more than another already has is dropped, never repeated.
 *
 * ASCE 7-22 maps ground snow at strength level, so its snow factors differ
 * from 7-16: snow worked out to one edition belongs with that edition's
 * combinations. The edition is always stated.
 */

type Citation = CalcOutput<unknown>["values"][number]["cite"][number];

export const LOAD_CASES = ["D", "L", "Lr", "S", "R", "W", "Wu", "Ev", "Eh"] as const;
export type LoadCase = (typeof LOAD_CASES)[number];
export const LOAD_CASE_WORDS: Readonly<Record<LoadCase, string>> = {
  D: "dead", L: "floor live", Lr: "roof live", S: "snow", R: "rain", W: "wind", Wu: "wind, the lifting case", Ev: "vertical seismic effect", Eh: "horizontal seismic effect",
};

export const ASCE7_EDITIONS = ["2016", "2022"] as const;
export type Asce7Edition = (typeof ASCE7_EDITIONS)[number];
export type DesignMethod = "ASD" | "LRFD";
export type CaseFactors = Readonly<Partial<Record<LoadCase, number>>>;

export interface LoadCombination {
  /** "2.4.1(4)": the section and the combination's number in it. */
  readonly clause: string;
  /** "D + 0.75L + 0.75S". */
  readonly name: string;
  readonly factors: CaseFactors;
  /** ASD: CD of the shortest-lasting load in it (NDS 2.3.2.2). */
  readonly cd: number;
  /** LRFD: the time effect factor (NDS Table N3). */
  readonly lambda: number;
}

/** NDS Table 2.3.2, by the usual duration of each load. Impact is not covered. */
export const LOAD_DURATION: Readonly<Record<LoadCase, number>> = { D: 0.9, L: 1, S: 1.15, Lr: 1.25, R: 1.15, W: 1.6, Wu: 1.6, Ev: 1.6, Eh: 1.6 };

export const asce7 = (edition: Asce7Edition, clause: string): Citation => {
  const detail = "basic load combinations";
  return { source: "code", code: "ASCE 7", edition, clause, detail, text: `ASCE 7-${edition.slice(2)} ${clause}, ${detail}` };
};

type Term = readonly [LoadCase, number];
/** One printed combination: fixed terms, then groups of which one term (or none, when absent) is taken. */
interface Printed { readonly clause: string; readonly fixed: readonly Term[]; readonly oneOf?: readonly (readonly Term[])[]; readonly lambda?: number }

function printed(method: DesignMethod, edition: Asce7Edition): readonly Printed[] {
  const old = edition === "2016";
  if (method === "ASD") {
    const roof = (k: number): readonly Term[] => [["Lr", k], ["S", k * (old ? 1 : 0.7)], ["R", k]];
    return [
      { clause: "2.4.1(1)", fixed: [["D", 1]] },
      { clause: "2.4.1(2)", fixed: [["D", 1], ["L", 1]] },
      { clause: "2.4.1(3)", fixed: [["D", 1]], oneOf: [roof(1)] },
      { clause: "2.4.1(4)", fixed: [["D", 1], ["L", 0.75]], oneOf: [roof(0.75)] },
      { clause: "2.4.1(5)", fixed: [["D", 1], ["W", 0.6]] },
      { clause: "2.4.1(6)", fixed: [["D", 1], ["L", 0.75], ["W", 0.45]], oneOf: [roof(0.75)] },
      { clause: "2.4.1(7)", fixed: [["D", 0.6], ["W", 0.6]] },
      { clause: "2.4.5(8)", fixed: [["D", 1], ["Ev", 0.7], ["Eh", 0.7]] },
      { clause: "2.4.5(9)", fixed: [["D", 1], ["Ev", 0.525], ["Eh", 0.525], ["L", 0.75], ["S", old ? 0.75 : 0.1]] },
      { clause: "2.4.5(10)", fixed: [["D", 0.6], ["Ev", -0.7], ["Eh", 0.7]] },
    ];
  }
  const companion: readonly Term[] = [["Lr", 0.5], ["S", old ? 0.5 : 0.3], ["R", 0.5]];
  return [
    { clause: "2.3.1(1)", fixed: [["D", 1.4]], lambda: 0.6 },
    { clause: "2.3.1(2)", fixed: [["D", 1.2], ["L", 1.6]], oneOf: [companion], lambda: 0.8 },
    { clause: "2.3.1(3)", fixed: [["D", 1.2]], oneOf: [[["Lr", 1.6], ["S", old ? 1.6 : 1], ["R", 1.6]], [["L", 1], ["W", 0.5]]], lambda: 0.8 },
    { clause: "2.3.1(4)", fixed: [["D", 1.2], ["W", 1], ["L", 1]], oneOf: [companion], lambda: 1 },
    { clause: "2.3.1(5)", fixed: [["D", 0.9], ["W", 1]], lambda: 1 },
    { clause: "2.3.6(6)", fixed: [["D", 1.2], ["Ev", 1], ["Eh", 1], ["L", 1], ["S", old ? 0.2 : 0.15]], lambda: 1 },
    { clause: "2.3.6(7)", fixed: [["D", 0.9], ["Ev", -1], ["Eh", 1]], lambda: 1 },
  ];
}

const num = (v: number) => String(Math.round(v * 1000) / 1000);
/** "D + 0.75L - 0.45W". */
export function combinationName(factors: CaseFactors): string {
  let out = "";
  for (const c of LOAD_CASES) {
    const f = factors[c];
    if (!f) continue;
    out += `${out ? (f < 0 ? " - " : " + ") : f < 0 ? "-" : ""}${Math.abs(f) === 1 ? "" : num(Math.abs(f))}${c}`;
  }
  return out;
}

export interface CombinationOptions {
  readonly method: DesignMethod;
  readonly edition: Asce7Edition;
  /** The cases that carry some load. */
  readonly present: Iterable<LoadCase>;
  /** Cases tried in both signs. Absent: Eh, which the standard gives no sign, and never W, whose sign the load states. */
  readonly reversible?: Iterable<LoadCase>;
  /** LRFD with floor live load from storage: lambda 0.7 in combination 2 (NDS Table N3). */
  readonly storageLive?: boolean;
}

const WIND_OR_SEISMIC: ReadonlySet<LoadCase> = new Set(["W", "Wu", "Ev", "Eh"]);

/** Every distinct combination of the cases present. */
export function loadCombinations(o: CombinationOptions): readonly LoadCombination[] {
  const present = new Set(o.present);
  const reversible = new Set(o.reversible ?? ["Eh"]);
  const out = new Map<string, LoadCombination>();
  // The lifting wind takes the wind's place in every combination that has one.
  const lifted = (t: Term): Term => (t[0] === "W" ? ["Wu", t[1]] : t);
  const all = printed(o.method, o.edition).flatMap((p) => {
    const hasWind = p.fixed.some(([c]) => c === "W") || (p.oneOf ?? []).some((g) => g.some(([c]) => c === "W"));
    return hasWind && present.has("Wu") ? [p, { ...p, fixed: p.fixed.map(lifted), ...(p.oneOf ? { oneOf: p.oneOf.map((g) => g.map(lifted)) } : {}) }] : [p];
  });
  for (const p of all) {
    const fixed = p.fixed.filter(([c]) => present.has(c));
    // A wind or seismic combination without that load is another combination's, with the wrong duration.
    const lateral = p.fixed.some(([c]) => WIND_OR_SEISMIC.has(c));
    if (lateral && !fixed.some(([c]) => WIND_OR_SEISMIC.has(c))) continue;
    let sets: Term[][] = [[...fixed]];
    for (const group of p.oneOf ?? []) {
      const choices = group.filter(([c]) => present.has(c));
      if (choices.length > 0) sets = sets.flatMap((s) => choices.map((t) => [...s, t]));
    }
    for (const terms of sets) {
      const flips = terms.filter(([c]) => reversible.has(c)).map(([c]) => c);
      for (let bits = 0; bits < 2 ** flips.length; bits++) {
        const factors: Partial<Record<LoadCase, number>> = {};
        for (const [c, f] of terms) factors[c] = flips.includes(c) && (bits >> flips.indexOf(c)) & 1 ? -f : f;
        const name = combinationName(factors);
        if (!name || out.has(name)) continue;
        const cd = Math.max(...terms.map(([c]) => LOAD_DURATION[c]));
        const lambda = p.clause === "2.3.1(2)" && !present.has("L") ? 0.8 : p.clause === "2.3.1(2)" && o.storageLive ? 0.7 : p.lambda ?? 1;
        out.set(name, { clause: p.clause, name, factors, cd, lambda });
      }
    }
  }
  return [...out.values()];
}

/** What one combination makes of signed case values. */
export const combine = (factors: CaseFactors, values: Readonly<Partial<Record<LoadCase, number>>>): number =>
  LOAD_CASES.reduce((sum, c) => sum + (factors[c] ?? 0) * (values[c] ?? 0), 0);

/* Live load reduction, ASCE 7 4.7 and 4.8. */

export interface FloorLiveReduction { readonly factor: number; readonly reducedPsf: number; readonly reason: string }

/**
 * Uniform floor live load reduced for its influence area, ASCE 7 4.7.2: L =
 * Lo(0.25 + 15/√(KLL·AT)), never under half of it for a member with one
 * floor, or 0.4 of it with two or more. Nothing is taken off under 400 ft² of influence area, over 100 psf,
 * or where the engineer says the occupancy does not allow it (assembly,
 * parking). KLL is the engineer's, from Table 4.7-1.
 */
export function floorLiveReduction(i: { readonly loPsf: number; readonly kll: number; readonly tributaryFt2: number; readonly floors: number; readonly allowed: boolean }): FloorLiveReduction {
  const none = (reason: string): FloorLiveReduction => ({ factor: 1, reducedPsf: i.loPsf, reason });
  if (!i.allowed) return none("the engineer states this occupancy takes no reduction");
  if (i.loPsf > 100) return none("live loads over 100 psf are not reduced here (4.7.3 has its own rule for two or more floors)");
  const influence = i.kll * i.tributaryFt2;
  if (influence < 400) return none(`the influence area ${num(influence)} ft² is under 400 ft²`);
  const least = i.floors >= 2 ? 0.4 : 0.5;
  const worked = 0.25 + 15 / Math.sqrt(influence);
  const factor = Math.min(1, Math.max(least, worked));
  return { factor, reducedPsf: i.loPsf * factor, reason: worked < least ? `held at ${least} of the unreduced load` : `0.25 + 15/√${num(influence)}` };
}

/** Roof live load on an ordinary flat, pitched or curved roof, ASCE 7 4.8.2: Lo·R1·R2, from 12 to 20 psf. `rise` is in inches per foot. */
export function roofLiveReduction(i: { readonly loPsf: number; readonly tributaryFt2: number; readonly rise: number }): { readonly r1: number; readonly r2: number; readonly reducedPsf: number } {
  const r1 = i.tributaryFt2 <= 200 ? 1 : i.tributaryFt2 >= 600 ? 0.6 : 1.2 - 0.001 * i.tributaryFt2;
  const r2 = i.rise <= 4 ? 1 : i.rise >= 12 ? 0.6 : 1.2 - 0.05 * i.rise;
  return { r1, r2, reducedPsf: Math.min(i.loPsf, Math.max(12, i.loPsf * r1 * r2)) };
}
