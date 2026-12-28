// SPDX-License-Identifier: Apache-2.0
import { convert, type SiInput } from "@permitzip/bim-units";
import { copyPlainData } from "@permitzip/bim-kernel";
import { solveGraph } from "./joint-graph";
import { readGraph, type GraphRead, type GraphRequest, type GraphSummary, type GraphWitness } from "./joint-graph-witness";

export type Metres = SiInput<"length", "m">;
export type Newtons = SiInput<"force", "N">;
export type SpringRate = SiInput<"angular_stiffness", "N.m/rad">;
export type Radians = SiInput<"angle", "rad">;
export type Range<T> = readonly [T, T];

/** Physical declarations use SI. Native joint drivers use degrees. */
export function angleDegrees([lo, hi]: Range<Radians>): Range<number> {
  return [convert(lo, "rad", "deg"), convert(hi, "rad", "deg")];
}

export type DeclaredGraphAnswer =
  | { readonly status: "not_proven"; readonly reason: string; readonly witness: null }
  | { readonly status: "checked"; readonly summary: GraphSummary; readonly witness: GraphWitness };

const invalid = (): never => { throw new Error("invalid declaration or receipt"); };

/** Bind the graph to one data snapshot. The independent wire reader can then
 * inspect a plain receipt without running getters or host-specific prototypes. */
export function declaredGraph<T>(name: string, build: (value: unknown) => GraphRequest | null) {
  const reason = "unsupported " + name + " declaration";
  function question(input: unknown): GraphRequest | null {
    try {
      return build(copyPlainData(input, invalid, { depth: 12, entries: 4096, characters: 65536 }));
    } catch { return null; }
  }
  function read(witness: unknown, expected: T): GraphRead {
    const q = question(expected);
    if (!q) return { status: "rejected", reason };
    try {
      const result = readGraph(copyPlainData(witness, invalid), q);
      return result.status === "ok" && result.unpaired.length ? { status: "rejected", reason: "unpaired body" } : result;
    } catch { return { status: "rejected", reason: "unsupported graph receipt" }; }
  }
  function prove(input: T): DeclaredGraphAnswer {
    const q = question(input);
    if (!q) return { status: "not_proven", reason, witness: null };
    try {
      const witness = solveGraph(q), result = readGraph(witness, q);
      if (result.status !== "ok" || result.unpaired.length) return { status: "not_proven", reason: "graph receipt not accepted", witness: null };
      return { status: "checked", summary: result.summary, witness };
    } catch { return { status: "not_proven", reason: "graph could not prove the declaration", witness: null }; }
  }
  return { question, read, prove };
}
