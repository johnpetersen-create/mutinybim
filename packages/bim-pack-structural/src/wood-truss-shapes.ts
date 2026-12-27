// SPDX-License-Identifier: Apache-2.0
import type { WoodTrussChord, WoodTrussWeb } from "./wood-truss";

/**
 * The common truss shapes, as panel points and members. Each lays its panel points out by the usual rule for its name;
 * a drawing whose panel points differ is entered point by point instead.
 *
 * Points: HL and HR are the bottom chord's two ends, TL and TR the top chord's (the overhang's tail when there is one),
 * PK the peak. B1, B2, … are the bottom chord's panel points and T1, T2, … the top chord's, left to right.
 * Members: TC1, TC2 the top chords, BC1, BC2 the bottom chords, W1, W2, … the webs, left to right.
 */
export const WOOD_TRUSS_CONFIGURATIONS = ["king_post", "fink", "howe", "mono", "scissor", "attic", "parallel_chord"] as const;
export type WoodTrussConfiguration = (typeof WOOD_TRUSS_CONFIGURATIONS)[number];

export interface WoodTrussShapeInput {
  readonly configuration: WoodTrussConfiguration;
  readonly spanMm: number;
  /** Rise over run of the top chord. */
  readonly slope?: number;
  /** Rise over run of a scissor's bottom chord. */
  readonly bottomSlope?: number;
  readonly heelMm?: number;
  /** A parallel chord truss's overall depth. */
  readonly depthMm?: number;
  readonly overhangLeftMm?: number;
  readonly overhangRightMm?: number;
  /** How many panels the bottom chord is divided into (howe, scissor: even, default 4; mono: default 2; parallel chord: even). */
  readonly panels?: number;
  /** An attic truss's clear room between its side walls and over its bottom chord. */
  readonly room?: { readonly widthMm: number; readonly heightMm: number };
  readonly bottomChordDepthMm: number;
}

export interface WoodTrussLayout {
  readonly points: Record<string, [number, number]>;
  readonly chords: readonly Pick<WoodTrussChord, "id" | "kind" | "from" | "to">[];
  readonly webs: readonly Pick<WoodTrussWeb, "id" | "from" | "to" | "line">[];
}

/** The panel points and members of a named shape, or what it still needs in plain words. */
export function woodTrussLayout(input: WoodTrussShapeInput): WoodTrussLayout | { readonly problem: string } {
  const { configuration, spanMm: L } = input;
  const name = configuration.replace(/_/g, " ");
  if (!(L > 0)) return { problem: "The span must be more than zero." };
  const points: Record<string, [number, number]> = {};
  const webs: { id: string; from: string; to: string; line?: "left" | "right" }[] = [];
  const web = (from: string, to: string, line?: "left" | "right") => webs.push({ id: `W${webs.length + 1}`, from, to, ...(line ? { line } : {}) });

  if (configuration === "parallel_chord") {
    const D = input.depthMm;
    const n = input.panels;
    if (D === undefined || !(D > 0)) return { problem: "A parallel chord truss needs `depth`, its height from the bottom of the bottom chord to the top of the top chord." };
    if (n === undefined || !Number.isInteger(n) || n < 2 || n % 2 !== 0 || n > 60) return { problem: "A parallel chord truss needs `panels`, an even number from 2 to 60: how many diagonals it has along its span." };
    Object.assign(points, { HL: [0, 0], HR: [L, 0], TL: [0, D], TR: [L, D] });
    const at = (i: number) => (i === 0 ? "HL" : i === n ? "HR" : i % 2 === 0 ? `B${i / 2}` : `T${(i + 1) / 2}`);
    for (let i = 1; i < n; i++) points[at(i)] = [(L * i) / n, i % 2 === 0 ? 0 : D];
    web("HL", "TL", "left");
    for (let i = 0; i < n; i++) web(at(i), at(i + 1));
    web("HR", "TR", "right");
    return { points, chords: [{ id: "TC1", kind: "top", from: "TL", to: "TR" }, { id: "BC1", kind: "bottom", from: "HL", to: "HR" }], webs };
  }

  const s = input.slope;
  const heel = input.heelMm;
  if (s === undefined || !(s > 0)) return { problem: `A ${name} truss needs \`pitch\`, more than zero.` };
  if (heel === undefined || !(heel > 0)) return { problem: `A ${name} truss needs \`heel\`: the height from the bottom of the bottom chord to the top of the top chord at the end of the span.` };
  const mono = configuration === "mono";
  const [ol, or] = [input.overhangLeftMm ?? 0, input.overhangRightMm ?? 0];
  if (ol < 0 || or < 0) return { problem: "An overhang can't be less than zero." };
  const top = (x: number) => heel + s * (mono ? x : Math.min(x, L - x));
  const below = configuration === "scissor" ? input.bottomSlope : 0;
  if (below === undefined || below < 0) return { problem: "A scissor truss needs `bottomPitch`, the slope of its bottom chords." };
  if (below >= s) return { problem: "A scissor truss's bottom chords must be flatter than its top chords." };
  const bottom = (x: number) => below * Math.min(x, L - x);
  Object.assign(points, { HL: [0, 0], HR: [L, 0], TL: [-ol, top(-ol)], TR: [L + or, top(L + or)] });
  if (!mono) points.PK = [L / 2, top(L / 2)];

  switch (configuration) {
    case "king_post":
      points.B1 = [L / 2, 0];
      web("B1", "PK");
      break;
    case "fink":
      Object.assign(points, { B1: [L / 3, 0], B2: [(2 * L) / 3, 0], T1: [L / 4, top(L / 4)], T2: [(3 * L) / 4, top(L / 4)] });
      web("T1", "B1");
      web("B1", "PK");
      web("PK", "B2");
      web("B2", "T2");
      break;
    case "howe":
    case "scissor": {
      const n = input.panels ?? 4;
      if (!Number.isInteger(n) || n < 2 || n % 2 !== 0 || n > 20) return { problem: `A ${name} truss needs an even number of \`panels\`, from 2 to 20.` };
      const half = n / 2;
      const upper = (i: number) => (i === half ? "PK" : `T${i < half ? i : i - 1}`);
      for (let i = 1; i < n; i++) {
        const x = (L * i) / n;
        points[`B${i}`] = [x, bottom(x)];
        if (i !== half) points[upper(i)] = [x, top(x)];
      }
      for (let i = 1; i < n; i++) {
        if (i > half) web(`B${i - 1}`, upper(i));
        web(`B${i}`, upper(i));
        if (i < half) web(upper(i), `B${i + 1}`);
      }
      break;
    }
    case "mono": {
      const n = input.panels ?? 2;
      if (!Number.isInteger(n) || n < 1 || n > 20) return { problem: "A mono truss needs a whole number of `panels`, from 1 to 20." };
      const lower = (i: number) => (i === n ? "HR" : `B${i}`);
      for (let i = 1; i < n; i++) {
        const x = (L * i) / n;
        points[`B${i}`] = [x, 0];
        points[`T${i}`] = [x, top(x)];
      }
      for (let i = 1; i < n; i++) {
        web(`B${i}`, `T${i}`);
        web(`T${i}`, lower(i + 1));
      }
      // Its high end stands on the end of the span, under the top chord.
      if (or > 0) points[`T${n}`] = [L, top(L)];
      web("HR", or > 0 ? `T${n}` : "TR", "right");
      break;
    }
    case "attic": {
      const room = input.room;
      if (!room || !(room.widthMm > 0) || !(room.heightMm > 0)) return { problem: "An attic truss needs `room`, the clear width between its side walls and the clear height over its bottom chord." };
      const x1 = (L - room.widthMm) / 2;
      const ceiling = input.bottomChordDepthMm + room.heightMm;
      const reach = (ceiling - heel) / s;
      if (x1 <= 0 || reach >= L / 2) return { problem: "The attic room is bigger than the truss: its ceiling or its side walls fall outside the top chords. Check the room's width and height." };
      const wallMeetsRoof = top(x1) < ceiling;
      Object.assign(points, {
        B1: [x1, 0], B2: [L - x1, 0],
        C1: [reach, ceiling], C2: [L - reach, ceiling], CM: [L / 2, ceiling],
        T1: [x1, wallMeetsRoof ? top(x1) : ceiling], T2: [L - x1, wallMeetsRoof ? top(x1) : ceiling],
      });
      // The points are on the room's faces, so the room keeps its clear size.
      web("B1", "T1", "right");
      web("C1", "C2", "left");
      web("CM", "PK");
      web("B2", "T2", "left");
      break;
    }
  }
  const chords: WoodTrussLayout["chords"] = [
    ...(mono ? [{ id: "TC1", kind: "top" as const, from: "TL", to: "TR" }] : [{ id: "TC1", kind: "top" as const, from: "TL", to: "PK" }, { id: "TC2", kind: "top" as const, from: "PK", to: "TR" }]),
    ...(configuration === "scissor" ? [{ id: "BC1", kind: "bottom" as const, from: "HL", to: `B${(input.panels ?? 4) / 2}` }, { id: "BC2", kind: "bottom" as const, from: `B${(input.panels ?? 4) / 2}`, to: "HR" }] : [{ id: "BC1", kind: "bottom" as const, from: "HL", to: "HR" }]),
  ];
  return { points, chords, webs };
}
