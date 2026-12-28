// SPDX-License-Identifier: Apache-2.0
/** Declared deck-hinge opening moment margin over a box of deck and lip angles.
 * All weights are vertical forces in newtons, lever arms metres, moments N*m.
 * The lip is externally constrained at its relative angle, not a free joint.
 * Only this static scalar inequality is checked; no actuator, hinge reaction,
 * stability, structural strength, dynamics, or lifting safety certification.
 */
import type { SiInput } from "@permitzip/bim-units";
import { angleDegrees, declaredGraph, type DeclaredGraphAnswer, type Metres, type Newtons, type Radians, type Range, type SpringRate } from "./declared-graph";
import type { GraphRequest, Scalar } from "./joint-graph-witness";

type NewtonMetres = SiInput<"moment", "N.m">;
type Band = Range<number>;
export interface MomentBalanceInput {
  readonly deckAngleRad: Range<Radians>;
  /** Nonnegative angle magnitude relative to the deck, with direction explicit. */
  readonly lipAngleRad: Range<Radians>;
  readonly lipDirection: "up" | "down";
  readonly deckLengthM: Metres;
  readonly deckComM: Metres;
  readonly lipComM: Metres;
  readonly payloadOffsetM: Metres;
  readonly deckWeightN: Range<Newtons>;
  readonly lipWeightN: Range<Newtons>;
  readonly payloadN: Range<Newtons>;
  readonly preloadNm: Range<NewtonMetres>;
  readonly stiffnessNmPerRad: Range<SpringRate>;
  readonly resistanceNm: Range<NewtonMetres>;
  readonly limitNm: NewtonMetres;
  readonly maxDepth: number;
}
export type MomentBalanceAnswer = DeclaredGraphAnswer;

type Obj = Record<string, unknown>;
function object(v: unknown): v is Obj {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
const keys = ["deckAngleRad", "lipAngleRad", "lipDirection", "deckLengthM", "deckComM", "lipComM", "payloadOffsetM", "deckWeightN", "lipWeightN", "payloadN", "preloadNm", "stiffnessNmPerRad", "resistanceNm", "limitNm", "maxDepth"];
const num = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
function band(v: unknown, max: number): v is Band {
  return Array.isArray(v) && v.length === 2 && Object.keys(v).join(",") === "0,1" && num(v[0], 0, max) && num(v[1], v[0], max);
}
function input(v: unknown): v is MomentBalanceInput {
  return object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
    && band(v.deckAngleRad, 2) && band(v.lipAngleRad, 2)
    && (v.lipDirection === "up" || v.lipDirection === "down")
    && num(v.deckLengthM, 0.01, 10) && num(v.deckComM, 0, v.deckLengthM) && num(v.payloadOffsetM, 0, v.deckLengthM) && num(v.lipComM, 0, 10)
    && [v.deckWeightN, v.lipWeightN, v.payloadN, v.preloadNm, v.stiffnessNmPerRad, v.resistanceNm].every(b => band(b, 1e6))
    && num(v.limitNm, 0, 1e6) && num(v.maxDepth, 0, 8) && Number.isInteger(v.maxDepth);
}
const plus = (a: Scalar, b: Scalar): Scalar => ({ op: "+", a, b });
const minus = (a: Scalar, b: Scalar): Scalar => ({ op: "-", a, b });
const times = (a: Scalar, b: Scalar): Scalar => ({ op: "*", a, b });

/** Native graph inequality over the complete declared angle/load box, not a travel proof. */
function build(authored: unknown): GraphRequest | null {
  if (!input(authored)) return null;
  const deck = angleDegrees(authored.deckAngleRad), relative = angleDegrees(authored.lipAngleRad);
  if (deck[1] + relative[1] > 72) return null;
  const f = authored, q: Scalar = { d: 0 }, l: Scalar = { d: 1 };
  const load = (k: number): Scalar => ({ lash: k });
  const base = plus(plus(times(f.deckComM, load(0)), times(f.deckLengthM, load(1))), times(f.payloadOffsetM, load(2)));
  const lip = f.lipDirection === "up" ? plus(q, l) : minus(q, l);
  const demand = plus(plus(times(base, { op: "cos", a: q }), times(times(f.lipComM, load(1)), { op: "cos", a: lip })), load(5));
  const available = minus(load(3), times(load(4), { op: "rad", a: q }));
  return {
    graph: {
      drivers: [{ id: "deck-angle", range: deck }, { id: "lip-relative-angle", range: relative }],
      joints: [], seed: [], constraints: [], lash: [f.deckWeightN, f.lipWeightN, f.payloadN, f.preloadNm, f.stiffnessNmPerRad, f.resistanceNm].map(b => [b[0], b[1]]),
      bodies: [], pairs: [], excludeAdjacent: false, maxDepth: f.maxDepth, maxLeaves: 1024,
      rows: [{ id: "declared-opening-moment-margin", value: minus(available, demand), relation: ">=", limit: f.limitNm }],
    },
    motion: { kind: "box" },
  };
}
export const {
  question: momentBalanceQuestion, read: readMomentBalanceWitness, prove: proveMomentBalance,
} = declaredGraph<MomentBalanceInput>("moment-balance", build);
