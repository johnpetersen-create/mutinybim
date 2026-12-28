// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { MasonryCheck, MasonryResult } from "./masonry-strength";

/**
 * What changes between editions of TMS 402, as data beside the checks. The
 * checks are written with the 2016 edition's clause numbers and moved to the
 * recorded edition's on the way out. A clause whose number in another edition
 * could not be compared with a public source is given by its chapter section.
 *
 * Compared with: the 2013 edition's text; the 2016 changes in Bennett (13th
 * Canadian Masonry Symposium) and The Masonry Society's 2018 shear wall
 * handout; the 2022 changes in the society's October 2022 handout and its
 * 2021 public comment draft. The published 2022 text itself was not compared.
 */

export const MASONRY_EDITIONS = ["2013", "2016", "2022"] as const;
export type MasonryEdition = (typeof MASONRY_EDITIONS)[number];
export const masonryEditionSchema = z.enum(MASONRY_EDITIONS);
export const editionOf = (e: string | undefined): MasonryEdition => MASONRY_EDITIONS.find((x) => x === e) ?? "2016";

export interface EditionRules {
  /** Partly grouted shear walls keep this much of their shear strength. */
  readonly partGrouted: number;
  /** One strength-reduction factor for bending, or one that falls as the bars' strain does. */
  readonly flexurePhi: "constant" | "strain";
  /** Most reinforcement: a strain limit for every member, or only for beams and the seismic walls in plane. */
  readonly mostSteel: "all" | "seismic";
  /** Shear friction where Mu/(Vu dv) is 1.0 or more; null where the edition has no shear friction rule. */
  readonly slidingHigh: "compression" | "clamping" | null;
  /** A bar's diameter against the least clear dimension of its cell, and the largest bar, in strength design. */
  readonly barInCell: number;
  readonly largestBar: number;
  /** Bar diameters a standard hook takes off the development length. */
  readonly hookDb: (size: number) => number;
  readonly allowable: {
    readonly axial: number; readonly shearAxial: number; readonly shearFriction: number | null;
    /** A special shear wall's shear is multiplied by this, and its masonry's share cut to this part of a plain wall's. */
    readonly specialShear: number; readonly specialMasonry: number;
  };
  readonly anchor: { readonly crushing: number; readonly allowableCrushing: number; /** Exponent on the tension and shear ratios. */ readonly interaction: number; readonly steel: "yield" | "ultimate" };
}

export const EDITION_RULES: Readonly<Record<MasonryEdition, EditionRules>> = {
  "2013": {
    partGrouted: 0.75, flexurePhi: "constant", mostSteel: "all", slidingHigh: null, barInCell: 1 / 4, largestBar: 9, hookDb: () => 13,
    allowable: { axial: 0.25, shearAxial: 0.25, shearFriction: null, specialShear: 1.5, specialMasonry: 0.5 },
    anchor: { crushing: 1050, allowableCrushing: 350, interaction: 1, steel: "yield" },
  },
  "2016": {
    partGrouted: 0.75, flexurePhi: "constant", mostSteel: "all", slidingHigh: "compression", barInCell: 1 / 4, largestBar: 9, hookDb: () => 13,
    allowable: { axial: 0.25, shearAxial: 0.25, shearFriction: 0.6, specialShear: 1.5, specialMasonry: 0.5 },
    anchor: { crushing: 1750, allowableCrushing: 580, interaction: 5 / 3, steel: "yield" },
  },
  "2022": {
    partGrouted: 0.7, flexurePhi: "strain", mostSteel: "seismic", slidingHigh: "clamping", barInCell: 1 / 3, largestBar: 11, hookDb: (size) => (size <= 8 ? 9 : 8),
    allowable: { axial: 0.3, shearAxial: 0.2, shearFriction: 0.75, specialShear: 2, specialMasonry: 1 },
    anchor: { crushing: 1750, allowableCrushing: 580, interaction: 5 / 3, steel: "ultimate" },
  },
};

/** 2016 clause to the other edition's. Longest match first, so a clause not listed falls back to its section. */
const MOVED: Readonly<Record<"2013" | "2022", readonly (readonly [from: string, to: string])[]>> = {
  "2013": [
    ["9.3.3.2", "9.3.3.5"], ["6.1.2.5", "9.3.3.1"], ["6.1.6.1.1", "9.3.3.4"], ["6.1.5.1.1", "9.3.3.3"], ["6.1.5.1.3", "9.3.3.2"], ["6.1.7.1", "9.3.3.3.2.1"], ["6.1.7", "9.3.3.3.2"], ["6.1.8", "6.1.6"], ["6.3", "6.2"], ["4.2.2", "4.2.2"],
  ],
  "2022": [
    ["9.3.4.1.1", "9.3.3.1.1"], ["9.3.4.1.2", "9.3.3.1.2"], ["9.3.4.2.2.2", "9.3.3.2"], ["9.3.4.2.2.3", "9.3.3.2"], ["9.3.4.2.3", "9.3.3.2.3"], ["9.3.4.2", "9.3.3.2"], ["9.3.5.5", "9.3.4.5"], ["9.3.5.4.2", "9.3.4"], ["9.3.5.4", "9.3.4"], ["9.3.5.2", "9.3.4"],
    ["9.3.6.5", "9.3.5"], ["9.3.6.2", "9.3.5"], ["9.3.3.2", "9.3"], ["9.3.3.1", "6.1"], ["6.1.2.5", "6.1"], ["6.1.6.1.1", "6.1.7.1.2.1"], ["6.1.5.1.1", "6.1.6.3.1"], ["6.1.5.1.3", "6.1.6.3.3"], ["6.1.7.1", "6.1.8.1"], ["6.1.7", "6.1.8.2.1"], ["6.1.8", "6.1"],
    ["7.3.2.6.1.1", "7.3.2.5"], ["7.3.2.6.1.2", "7.3.2.5"], ["7.3.2.6(d)", "7.3.2.5"], ["7.3.2.6", "7.3.2.5"], ["7.3.2.5", "7.3.2.4"], ["7.3.2.4", "7.3.2.3"], ["7.3.2.3.1", "7.3.2.2.1"], ["4.5", "4.6"], ["5.1.1.2.5", "5.1.1.1.5"],
  ],
};

const one = (edition: "2013" | "2022", clause: string): string => MOVED[edition].find(([from]) => from === clause)?.[1] ?? clause;

/** "TMS 402-16 9.3.4.1.2 and 9.3.6" in another edition's numbers. A clause of another standard, or a maker's, is left alone. */
export function clauseIn(edition: MasonryEdition, clause: string): string {
  const m = /^TMS 402-16 (.*)$/.exec(clause);
  if (!m || edition === "2016") return clause;
  return `TMS 402-${edition.slice(2)} ${(m[1] ?? "").split(" and ").map((c) => one(edition, c)).filter((c, i, all) => all.indexOf(c) === i).join(" and ")}`;
}

export function inEdition<T extends MasonryResult | { readonly refused: string }>(result: T, edition: MasonryEdition): T {
  if (edition === "2016" || "refused" in result) return result;
  return { ...result, checks: result.checks.map((c: MasonryCheck) => ({ ...c, clause: clauseIn(edition, c.clause) })) };
}
