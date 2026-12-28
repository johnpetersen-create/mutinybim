// SPDX-License-Identifier: Apache-2.0
/**
 * Standalone second reader for the ideal spring-return straight-slot proof. It imports
 * no solver or interval code. A matching seal alone is never evidence.
 */


import { canonicalJson, sha384Digest } from "@permitzip/bim-kernel";

function isArray(value: unknown): value is readonly unknown[] { return Array.isArray(value); }

// Checked internal array access. Missing proof data never becomes a number.
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Missing tier proof value");
  return value;
}
type Iv = readonly [number, number];
type Obj = Record<string, unknown>;
export const heldTrackDigest = (value: unknown) => sha384Digest(new TextEncoder().encode(canonicalJson(value)));

const keys = ["slot-end-gap", "slot-flank-gap", "lower-stroke-gap", "upper-stroke-gap", "spring-load", "return-torque"] as const;
type Key = typeof keys[number];
type State = "met" | "short" | "not proven";
type Stop = "unsupported-range" | "unsupported-input" | "subdivision-limit" | "witnessed-limit";
type Input = {
  range: Iv; radiusMm: number; pinRadiusMm: number; slotHalfLengthMm: number; slotHalfWidthMm: number;
  strokeMm: Iv; preloadN: number; rateNPerMm: number; maxReturnTorqueNm: number; maxDepth: number;
};
type Point = { t: number; row: Key; stored: Iv };
type Cell = { range: Iv; stored: Record<Key, Iv> };

function obj(x: unknown): x is Obj {
  return typeof x === "object" && x !== null && !isArray(x);
}
function num(x: unknown): x is number { return typeof x === "number" && Number.isFinite(x); }
function pair(x: unknown): x is Iv { return isArray(x) && x.length === 2 && num(x[0]) && num(x[1]); }
function shape(x: unknown, fields: readonly string[]): x is Obj {
  return obj(x) && Object.keys(x).length === fields.length
    && fields.every((k) => Object.prototype.hasOwnProperty.call(x, k));
}
const fields = ["range", "radiusMm", "pinRadiusMm", "slotHalfLengthMm", "slotHalfWidthMm", "strokeMm", "preloadN", "rateNPerMm", "maxReturnTorqueNm", "maxDepth"];
function data(x: unknown): x is Input {
  return shape(x, fields) && fields.every((k) => k === "range" || k === "strokeMm" ? pair(x[k]) : num(x[k]));
}
const bounded = (n: number, signed = false) => n >= (signed ? -1e6 : 0) && n <= 1e6;
function problem(i: Input): Stop | null {
  if (![i.radiusMm, i.pinRadiusMm, i.slotHalfLengthMm, i.slotHalfWidthMm].every((n) => bounded(n) && n > 0)
      || ![i.preloadN, i.rateNPerMm, i.maxReturnTorqueNm].every((n) => bounded(n))
      || !i.strokeMm.every((n) => bounded(n, true)) || i.strokeMm[0] > i.strokeMm[1]
      || !(i.maxDepth >= 0 && i.maxDepth <= 12 && Number.isInteger(i.maxDepth))) return "unsupported-input";
  return i.range[0] >= 0 && i.range[1] <= 1 && i.range[0] < i.range[1] ? null : "unsupported-range";
}

// Rump outward step, restated using IEEE 754 constants. No Math trig, epsilon tolerance, or shared arithmetic.
const u = 2 ** -53, epsilon = 2 ** -1074, pad = u * (1 + 2 * u);
function widen(a: number, b: number): Iv {
  return [a - (Math.abs(a) * pad + epsilon), b + (Math.abs(b) * pad + epsilon)];
}
const fixed = (n: number): Iv => [n, n];
const plus = ([a, b]: Iv, [c, d]: Iv) => widen(a + c, b + d);
const diff = ([a, b]: Iv, [c, d]: Iv) => widen(a - d, b - c);
const overPositive = ([a, b]: Iv): Iv => widen(1 / b, 1 / a);
function times([a, b]: Iv, [c, d]: Iv): Iv {
  const ac = a * c, ad = a * d, bc = b * c, bd = b * d;
  return widen(Math.min(ac, ad, bc, bd), Math.max(ac, ad, bc, bd));
}

function pin(r: number, t: number): { x: Iv; y: Iv } {
  if (t === 0) return { x: [r, r], y: [0, 0] };
  if (t === 1) return { x: [0, 0], y: [r, r] };
  const square = widen(t * t, t * t);
  const inv = overPositive(plus([1, 1], square));
  // tan(theta/2) circle chart. Each operand encloses the closed form independently.
  return {
    x: times([r, r], times(diff([1, 1], square), inv)),
    y: times([r, r], times([t + t, t + t], inv)),
  };
}
function rowsFor(i: Input, [lo, hi]: Iv): Record<Key, Iv> {
  const a = pin(i.radiusMm, lo), b = pin(i.radiusMm, hi);
  const stroke: Iv = [Math.max(0, b.x[0]), Math.min(i.radiusMm, a.x[1])];
  const ordinate: Iv = [Math.max(0, a.y[0]), Math.min(i.radiusMm, b.y[1])];
  const load = i.rateNPerMm === 0 ? fixed(i.preloadN) : plus(fixed(i.preloadN), times(fixed(i.rateNPerMm), stroke));
  const moment = load[1] === 0 || ordinate[1] === 0 ? fixed(0) : times(times(load, ordinate), overPositive([1000, 1000]));
  const aGap = diff(stroke, fixed(i.strokeMm[0])), bGap = diff(fixed(i.strokeMm[1]), stroke);
  return {
    "slot-end-gap": diff(fixed(i.slotHalfLengthMm), plus(fixed(i.pinRadiusMm), ordinate)),
    "slot-flank-gap": i.slotHalfWidthMm === i.pinRadiusMm ? fixed(0) : diff(fixed(i.slotHalfWidthMm), fixed(i.pinRadiusMm)),
    "lower-stroke-gap": stroke[0] === i.strokeMm[0] ? [0, aGap[1]] : aGap,
    "upper-stroke-gap": stroke[1] === i.strokeMm[1] ? [0, bGap[1]] : bGap,
    "spring-load": [Math.max(0, load[0]), load[1]],
    "return-torque": [Math.max(0, moment[0]), moment[1]],
  };
}
function rederive(i: Input) {
  const cells: Cell[] = [];
  let failure: Point | null = null;
  const early = problem(i);
  const stack: { range: Iv; depth: number }[] = early ? [] : [{ range: i.range, depth: 0 }];
  let stop = early;
  while (stack.length) {
    const next = present(stack.pop());
    const [a, b] = next.range;
    const vals = rowsFor(i, next.range);
    if (keys.every((k) => k === "return-torque" ? vals[k][1] <= i.maxReturnTorqueNm : vals[k][0] >= 0)) {
      cells.push({ range: next.range, stored: vals });
      continue;
    }
    const m = a + (b - a) / 2;
    for (const t of [a, m, b]) {
      const p = rowsFor(i, [t, t]);
      const k = keys.find((key) => key === "return-torque" ? p[key][0] > i.maxReturnTorqueNm : p[key][1] < 0);
      if (k) {
        failure = { t, row: k, stored: p[k] };
        break;
      }
    }
    if (failure) { stop = "witnessed-limit"; break; }
    if (next.depth >= i.maxDepth || m <= a || m >= b) { stop = "subdivision-limit"; break; }
    stack.push({ range: [m, b], depth: next.depth + 1 }, { range: [a, m], depth: next.depth + 1 });
  }
  const state: State = stop === null ? "met" : failure ? "short" : "not proven";
  const verifiedRange: Iv | null = cells.length ? [i.range[0], present(cells[cells.length - 1]).range[1]] : null;
  const rows = keys.map((key) => ({
    key,
    relation: key === "return-torque" ? "≤" : "≥",
    limit: key === "return-torque" ? i.maxReturnTorqueNm : 0,
    units: key === "return-torque" ? "N·m" : key === "spring-load" ? "N" : "mm",
    status: state === "met" ? "met" : failure?.row === key ? "short" : "not proven",
  }));
  return { state, stop, verifiedRange, cells, rows, failure };
}

function sameRange(a: unknown, b: Iv | null): boolean {
  if (b === null) return a === null;
  return pair(a) && a[0] === b[0] && a[1] === b[1];
}
function enclosed(given: unknown, own: Iv): given is Iv {
  return pair(given) && given[0] <= own[0] && given[1] >= own[1];
}
export type HeldTrackReader =
  | { readonly ok: true; readonly verdict: State; readonly checkedRange: Iv | null }
  | { readonly ok: false; readonly reason: "shape" | "seal" | "physics" };

export function checkHeldTrackWitness(w: unknown): HeldTrackReader {
  const shapeBad = { ok: false, reason: "shape" } as const;
  const physicsBad = { ok: false, reason: "physics" } as const;
  if (!shape(w, ["schema", "kind", "travel", "obstacles", "travelDigest", "obstacleDigest", "digest", "storedDigest"])
      || w.schema !== "mutiny.spatial/2" || w.kind !== "held-track") return shapeBad;
  const { travel, obstacles, schema, kind, travelDigest, obstacleDigest, digest, storedDigest } = w;
  if (!shape(travel, ["input", "stored", "verifiedRange"]) || !data(travel.input)
      || !isArray(travel.stored) || travel.stored.length > 2 ** 12
      || !(travel.verifiedRange === null || pair(travel.verifiedRange))
      || !shape(obstacles, ["verdict", "stop", "rows", "failure"]) || !isArray(obstacles.rows)
      || obstacles.rows.length !== keys.length) return shapeBad;
  const f = obstacles.failure;
  if (f !== null && (!shape(f, ["t", "row", "stored"]) || !num(f.t) || !pair(f.stored)
      || !keys.some((k) => k === f.row))) return shapeBad;
  for (const r of obstacles.rows) {
    if (!shape(r, ["key", "relation", "limit", "units", "status"]) || typeof r.key !== "string" || typeof r.relation !== "string"
        || !num(r.limit) || typeof r.units !== "string" || typeof r.status !== "string") return shapeBad;
  }
  for (const c of travel.stored) {
    if (!shape(c, ["range", "stored"]) || !pair(c.range) || !shape(c.stored, keys)) return shapeBad;
    const values = c.stored;
    if (!keys.every((k) => pair(values[k]))) return shapeBad;
  }
  if (typeof obstacles.verdict !== "string" || !(obstacles.stop === null || typeof obstacles.stop === "string")) return shapeBad;

  const header = { schema, kind, travelDigest, obstacleDigest };
  const declaration = {
    verdict: obstacles.verdict, stop: obstacles.stop, rows: obstacles.rows,
    failure: f ? { t: f.t, row: f.row } : null,
  };
  if (travelDigest !== heldTrackDigest({ input: travel.input, verifiedRange: travel.verifiedRange })
      || obstacleDigest !== heldTrackDigest(declaration) || digest !== heldTrackDigest(header)
      || storedDigest !== heldTrackDigest({ ...header, travel, obstacles })) return { ok: false, reason: "seal" };
  const independent = rederive(travel.input);
  if (!sameRange(travel.verifiedRange, independent.verifiedRange) || travel.stored.length !== independent.cells.length
      || obstacles.verdict !== independent.state || obstacles.stop !== independent.stop
      || heldTrackDigest(obstacles.rows) !== heldTrackDigest(independent.rows)) return physicsBad;
  const cap = travel.input.maxReturnTorqueNm;
  if (f ? (!independent.failure || f.t !== independent.failure.t || f.row !== independent.failure.row
      || !enclosed(f.stored, independent.failure.stored)
      || !(f.row === "return-torque" ? f.stored[0] > cap : f.stored[1] < 0)) : independent.failure !== null) return physicsBad;
  for (let k = 0; k < independent.cells.length; k++) {
    const cell = present(independent.cells[k]);
    const given = travel.stored[k] as { range: Iv; stored: Record<Key, Iv> };
    if (!sameRange(given.range, cell.range) || keys.some((j) => {
      const bounds = given.stored[j];
      return !enclosed(bounds, cell.stored[j]) || !(j === "return-torque" ? bounds[1] <= cap : bounds[0] >= 0);
    })) return physicsBad;
  }
  return { ok: true, verdict: independent.state, checkedRange: independent.verifiedRange };
}
