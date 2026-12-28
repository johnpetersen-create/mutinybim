// SPDX-License-Identifier: Apache-2.0
/**
 * Ideal centred planar Scotch-yoke: the circular crank pin is prescribed on the centreline of
 * a closed transverse slot. Proves pin fit and actuator stroke, not contact forces at its flanks.
 * Nonzero flank clearance permits play: the proof is only for the centred nominal branch.
 * A linear spring pushes the yoke towards decreasing stroke. Over 0 <= t = tan(theta/2) <= 1,
 * x = R cos(theta), y = R sin(theta), and spring assistance about the crank is
 * (preload + rate * x) * R sin(theta) by virtual work. Return torque is quasi-static and
 * excludes all external resisting loads, flank reactions, friction, impact, and structural sizing.
 *
 * This is a form-closed path, not a force-closed camHoldAt branch. The same interval
 * algebra underlies both, but no positive spring reaction is used to establish slot retention.
 */
import { isPlainData, canonicalJson } from "@permitzip/bim-kernel";
import { z } from "zod";
import { add, mul, exactly as pt, reciprocal as recip, square as sqr, sub, type Interval as I } from "../interval";
import { checkHeldTrackWitness, heldTrackDigest, type HeldTrackReader } from "./held-track-witness";

function isArray(value: unknown): value is readonly unknown[] { return Array.isArray(value); }

// Checked internal array access. Missing proof data never becomes a number.
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing tier proof value");
  return value;
}


const SPATIAL_SCHEMA = "mutiny.spatial/2" as const;

export interface HeldTrackInput {
  /** Dimensionless tangent-half-angle, not degrees. Supported quarter-turn from 0 to 1. */
  readonly range: I;
  readonly radiusMm: number;
  readonly pinRadiusMm: number;
  /** Rectangular closed slot, centred on the transverse pin path. */
  readonly slotHalfLengthMm: number;
  readonly slotHalfWidthMm: number;
  readonly strokeMm: I;
  /** Force towards x=0 at x=0. Rate is nonnegative. */
  readonly preloadN: number;
  readonly rateNPerMm: number;
  readonly maxReturnTorqueNm: number;
  readonly maxDepth: number;
}

const KINDS = ["slot-end-gap", "slot-flank-gap", "lower-stroke-gap", "upper-stroke-gap", "spring-load", "return-torque"] as const;
type Key = typeof KINDS[number];
type Values = Record<Key, I>;
type Cell = { readonly range: I; readonly stored: Values };
type Point = { readonly t: number; readonly row: Key; readonly stored: I };
type Stop = "unsupported-range" | "unsupported-input" | "subdivision-limit" | "witnessed-limit";
type Verdict = "met" | "short" | "not proven";
type Row = {
  readonly key: Key;
  readonly relation: "≥" | "≤";
  readonly limit: number;
  readonly units: "mm" | "N" | "N·m";
  readonly status: Verdict;
};
export interface HeldTrackWitness {
  readonly schema: typeof SPATIAL_SCHEMA;
  readonly kind: "held-track";
  readonly travel: {
    readonly input: HeldTrackInput;
    /** Empty is null, never a fabricated zero-width success. */
    readonly verifiedRange: I | null;
    readonly stored: readonly Cell[];
  };
  readonly obstacles: {
    readonly verdict: Verdict;
    readonly stop: Stop | null;
    readonly rows: readonly Row[];
    readonly failure: Point | null;
  };
  readonly travelDigest: string;
  readonly obstacleDigest: string;
  readonly digest: string;
  readonly storedDigest: string;
}

const intervalSchema = z.tuple([z.number(), z.number()]);
const inputSchema: z.ZodType<HeldTrackInput> = z.looseObject({
  range: intervalSchema, radiusMm: z.number(), pinRadiusMm: z.number(),
  slotHalfLengthMm: z.number(), slotHalfWidthMm: z.number(), strokeMm: intervalSchema,
  preloadN: z.number(), rateNPerMm: z.number(), maxReturnTorqueNm: z.number(), maxDepth: z.number(),
});
const rowKey = z.enum(KINDS);
const verdictSchema = z.enum(["met", "short", "not proven"]);
const heldTrackWitnessSchema: z.ZodType<HeldTrackWitness> = z.looseObject({
  schema: z.literal(SPATIAL_SCHEMA), kind: z.literal("held-track"),
  travel: z.looseObject({
    input: inputSchema, verifiedRange: intervalSchema.nullable(),
    stored: z.array(z.looseObject({ range: intervalSchema, stored: z.record(rowKey, intervalSchema) })).max(2 ** 12),
  }),
  obstacles: z.looseObject({
    verdict: verdictSchema, stop: z.enum(["unsupported-range", "unsupported-input", "subdivision-limit", "witnessed-limit"]).nullable(),
    rows: z.array(z.looseObject({
      key: rowKey, relation: z.enum(["≥", "≤"]), limit: z.number(), units: z.enum(["mm", "N", "N·m"]), status: verdictSchema,
    })).length(KINDS.length),
    failure: z.looseObject({ t: z.number(), row: rowKey, stored: intervalSchema }).nullable(),
  }),
  travelDigest: z.string(), obstacleDigest: z.string(), digest: z.string(), storedDigest: z.string(),
});

const KEYS = ["range", "radiusMm", "pinRadiusMm", "slotHalfLengthMm", "slotHalfWidthMm", "strokeMm", "preloadN", "rateNPerMm", "maxReturnTorqueNm", "maxDepth"] as const;
function interval(v: unknown): v is I {
  return isArray(v) && v.length === 2 && Array.from(v).every(Number.isFinite);
}
function shape(v: HeldTrackInput): boolean {
  return v !== null && typeof v === "object" && Object.keys(v).length === KEYS.length
    && KEYS.every((k) => Object.prototype.hasOwnProperty.call(v, k)
      && (k === "range" || k === "strokeMm" ? interval(v[k]) : Number.isFinite(v[k])));
}
function preflight(v: HeldTrackInput): Stop | null {
  const nonnegative = [v.preloadN, v.rateNPerMm, v.maxReturnTorqueNm];
  const positive = [v.radiusMm, v.pinRadiusMm, v.slotHalfWidthMm, v.slotHalfLengthMm];
  if (positive.some((n) => !(n > 0) || n > 1e6) || nonnegative.some((n) => n < 0 || n > 1e6)
      || v.strokeMm[0] > v.strokeMm[1] || v.strokeMm.some((n) => Math.abs(n) > 1e6)
      || !Number.isInteger(v.maxDepth) || v.maxDepth < 0 || v.maxDepth > 12) return "unsupported-input";
  if (v.range[0] < 0 || v.range[0] >= v.range[1] || v.range[1] > 1) return "unsupported-range";
  return null;
}

function position(radius: number, t: number): readonly [I, I] {
  if (t === 0) return [pt(radius), pt(0)];
  if (t === 1) return [pt(0), pt(radius)];
  const tt = sqr(pt(t)), inv = recip(add(pt(1), tt));
  return [mul(pt(radius), mul(sub(pt(1), tt), inv)), mul(pt(radius), mul(pt(2 * t), inv))];
}
function evaluate(v: HeldTrackInput, t: I): Values {
  const a = position(v.radiusMm, t[0]), b = position(v.radiusMm, t[1]);
  // cos decreases and sin increases on [0,pi/2]; exact analytic monotonicity,
  // not sampling. Clamp the known nonnegative values (including signed zero).
  const x: I = [Math.max(0, b[0][0]), Math.min(v.radiusMm, a[0][1])];
  const y: I = [Math.max(0, a[1][0]), Math.min(v.radiusMm, b[1][1])];
  const spring = v.rateNPerMm === 0 ? pt(v.preloadN) : add(pt(v.preloadN), mul(pt(v.rateNPerMm), x));
  const torque = (spring[1] === 0 || y[1] === 0) ? pt(0) : mul(mul(spring, y), recip(pt(1000)));
  const flank = sub(pt(v.slotHalfWidthMm), pt(v.pinRadiusMm));
  const low = sub(x, pt(v.strokeMm[0])), high = sub(pt(v.strokeMm[1]), x);
  return {
    "slot-end-gap": sub(pt(v.slotHalfLengthMm), add(pt(v.pinRadiusMm), y)),
    "slot-flank-gap": v.slotHalfWidthMm === v.pinRadiusMm ? pt(0) : flank,
    "lower-stroke-gap": x[0] === v.strokeMm[0] ? [0, low[1]] : low,
    "upper-stroke-gap": x[1] === v.strokeMm[1] ? [0, high[1]] : high,
    "spring-load": [Math.max(0, spring[0]), spring[1]],
    "return-torque": [Math.max(0, torque[0]), torque[1]],
  };
}
function passed(k: Key, x: I, v: HeldTrackInput): boolean {
  return k === "return-torque" ? x[1] <= v.maxReturnTorqueNm : x[0] >= 0;
}
function failed(k: Key, x: I, v: HeldTrackInput): boolean {
  return k === "return-torque" ? x[0] > v.maxReturnTorqueNm : x[1] < 0;
}

export function proveHeldTrack(input: HeldTrackInput): HeldTrackWitness {
  if (!shape(input)) throw new TypeError("Held track requires all finite typed input fields");
  // Own the receipt bytes; later editing a caller's slider must not mutate yesterday's proof.
  const v: HeldTrackInput = { ...input, range: [...input.range], strokeMm: [...input.strokeMm] };
  const cells: Cell[] = [];
  let failure: Point | null = null;
  function walk(range: I, depth: number): Stop | null {
    const stored = evaluate(v, range);
    if (KINDS.every((k) => passed(k, stored[k], v))) {
      cells.push({ range, stored });
      return null;
    }
    const middle = range[0] + (range[1] - range[0]) / 2;
    for (const t of [range[0], middle, range[1]]) {
      const point = evaluate(v, [t, t]);
      const row = KINDS.find((k) => failed(k, point[k], v));
      if (row) {
        failure = { t, row, stored: point[row] };
        return "witnessed-limit";
      }
    }
    if (depth >= v.maxDepth || middle <= range[0] || middle >= range[1]) return "subdivision-limit";
    return walk([range[0], middle], depth + 1) ?? walk([middle, range[1]], depth + 1);
  }
  const stop = preflight(v) ?? walk(v.range, 0);
  const point = failure as Point | null;
  const verdict = stop === null ? "met" : stop === "witnessed-limit" ? "short" : "not proven";
  const rows: Row[] = KINDS.map((key) => ({
    key,
    relation: key === "return-torque" ? "≤" : "≥",
    limit: key === "return-torque" ? v.maxReturnTorqueNm : 0,
    units: key === "return-torque" ? "N·m" : key === "spring-load" ? "N" : "mm",
    status: verdict === "met" ? "met" : point?.row === key ? "short" : "not proven",
  }));
  const verifiedRange: I | null = cells.length ? [v.range[0], present(cells[cells.length - 1]).range[1]] : null;
  const travel = { input: v, verifiedRange, stored: cells };
  const obstacles = { verdict, stop, rows, failure: point } as const;
  const schema = SPATIAL_SCHEMA, kind = "held-track" as const;
  const travelDigest = heldTrackDigest({ input: v, verifiedRange });
  const obstacleDigest = heldTrackDigest({ verdict, stop, rows, failure: point ? { t: point.t, row: point.row } : null });
  const head = { schema, kind, travelDigest, obstacleDigest };
  return { ...head, travel, obstacles, digest: heldTrackDigest(head), storedDigest: heldTrackDigest({ ...head, travel, obstacles }) };
}

/** Verify the independent receipt against the declared receiving question. */
export function checkDeclaredHeldTrackWitness(input: unknown, receiving: HeldTrackInput): HeldTrackReader | { readonly ok: false; readonly reason: "receiving fixture required" | "stale" } {
  if (!receiving || !shape(receiving)) return { ok: false, reason: "receiving fixture required" };
  if (!isPlainData(input)) return { ok: false, reason: "shape" };
  const parsed = heldTrackWitnessSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "shape" };
  const witness = parsed.data;
  const checked = checkHeldTrackWitness(witness);
  if (!checked.ok) return checked;
  return canonicalJson(witness.travel.input) === canonicalJson(receiving) ? checked : { ok: false, reason: "stale" };
}
