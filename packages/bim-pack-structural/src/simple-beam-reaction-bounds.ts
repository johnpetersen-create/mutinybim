// SPDX-License-Identifier: Apache-2.0
import { toSI, UNITS, type UnitFor } from "@permitzip/bim-units";
import { SIMPLE_BEAM_CALC_ID, SIMPLE_BEAM_CALC_VERSION, SimpleBeamInputError } from "./simple-beam";

/**
 * Producer-side outward-rounded reaction enclosures for simply supported beams.
 *
 * Keeps the scalar `simpleBeam` API unchanged while giving strict downstream
 * consumers (such as Moves `proveLoadedHandover`) a defensible `[lo, hi]` force
 * interval in newtons together with explicit provenance and stated limits.
 *
 * Every authored numeric input is treated as an exact IEEE-754 binary64 value
 * in its declared unit. Conversion to coherent SI (m, N, N/m), equilibrium
 * arithmetic and load-superposition accumulation are all rounded outward in
 * IEEE-754 binary64 so the returned interval encloses both the exact real
 * static reaction and the companion unrounded `simpleBeam` scalar.
 */

export const SIMPLE_BEAM_REACTION_BOUNDS_SCHEMA = "mutiny.structural.simple_beam_reaction_bounds/1" as const;

export type SimpleBeamLengthUnit = UnitFor<"length">;
export type SimpleBeamForceUnit = UnitFor<"force">;
export type SimpleBeamLineLoadUnit = UnitFor<"line_load">;
export type SimpleBeamReactionEnd = "start" | "end";

export interface AuthoredLength {
  readonly value: number;
  readonly unit: SimpleBeamLengthUnit;
}

export interface AuthoredForce {
  readonly value: number;
  readonly unit: SimpleBeamForceUnit;
}

export interface AuthoredLineLoad {
  readonly value: number;
  readonly unit: SimpleBeamLineLoadUnit;
}

export interface BoundedPointLoad {
  readonly load: AuthoredForce;
  /** Distance from the beam's start support. */
  readonly at: AuthoredLength;
  readonly label?: string;
}

export interface BoundedPartialLoad {
  readonly load: AuthoredLineLoad;
  readonly from: AuthoredLength;
  readonly to: AuthoredLength;
}

export interface SimpleBeamReactionBoundsInput {
  readonly span: AuthoredLength;
  readonly uniform: AuthoredLineLoad;
  readonly pointLoads?: readonly BoundedPointLoad[];
  readonly partialLoads?: readonly BoundedPartialLoad[];
}

export interface SimpleBeamReactionBound {
  readonly end: SimpleBeamReactionEnd;
  /** Outward-rounded reaction enclosure in newtons `[lo, hi]`, ready for Moves `loadN`. */
  readonly boundsN: readonly [number, number];
  /** Companion unrounded scalar reaction in newtons, always inside `boundsN`. */
  readonly scalarN: number;
  /** Width `boundsN[1] - boundsN[0]` in newtons. */
  readonly widthN: number;
}

export interface SimpleBeamReactionBoundsProvenance {
  readonly schema: typeof SIMPLE_BEAM_REACTION_BOUNDS_SCHEMA;
  readonly calcId: typeof SIMPLE_BEAM_CALC_ID;
  readonly calcVersion: typeof SIMPLE_BEAM_CALC_VERSION;
  readonly method: "outward_interval_ieee754_binary64";
  readonly inputAssumption: "exact_authored_ieee754_values_in_declared_units";
  readonly accountsFor: readonly [
    "unit_conversion_to_si",
    "equilibrium_arithmetic",
    "load_superposition_accumulation",
  ];
  readonly limits: readonly string[];
  readonly units: {
    readonly span: SimpleBeamLengthUnit;
    readonly uniform: SimpleBeamLineLoadUnit;
    readonly pointLoadForces: readonly SimpleBeamForceUnit[];
    readonly pointLoadPositions: readonly SimpleBeamLengthUnit[];
    readonly partialLoadRates: readonly SimpleBeamLineLoadUnit[];
    readonly partialLoadBounds: readonly SimpleBeamLengthUnit[];
  };
}

export interface SimpleBeamReactionBoundsResult {
  readonly start: SimpleBeamReactionBound;
  readonly end: SimpleBeamReactionBound;
  /** Convenience alias of `start.boundsN` for Moves `LoadHandoverInput.loadN`. */
  readonly startReactionN: readonly [number, number];
  /** Convenience alias of `end.boundsN` for Moves `LoadHandoverInput.loadN`. */
  readonly endReactionN: readonly [number, number];
  readonly provenance: SimpleBeamReactionBoundsProvenance;
}

type Interval = readonly [number, number];
type Rational = { readonly num: bigint; readonly den: bigint };

const UNIT = 2 ** -53;
const TINY = 2 ** -1074;
const WIDEN = UNIT * (1 + 2 * UNIT);

const LIMITS: readonly string[] = Object.freeze([
  "Synthetic simply-supported static equilibrium only; one unfactored service-level load case.",
  "No load factors, load combinations, dynamic support amplification, real equipment ratings, or field/design approval claims.",
  "A reaction interval straddling a declared holder capacity yields not_proven in strict downstream checks unless a separate exact proof resolves equality.",
]);

const ACCOUNTS_FOR = Object.freeze([
  "unit_conversion_to_si",
  "equilibrium_arithmetic",
  "load_superposition_accumulation",
] as const);

// Exact rational SI conversion factors for every supported length, force, and line-load unit,
// matching the definitions in `@permitzip/bim-units` (NIST SP 811 / ISO 80000-3).
const LB_NUM = 45_359_237n;
const LB_DEN = 100_000_000n;
const G_NUM = 980_665n;
const G_DEN = 100_000n;
const LBF_NUM = LB_NUM * G_NUM;
const LBF_DEN = LB_DEN * G_DEN;
const FT_NUM = 3_048n;
const FT_DEN = 10_000n;

const LENGTH_FACTORS: Readonly<Record<SimpleBeamLengthUnit, Rational>> = {
  m: { num: 1n, den: 1n },
  mm: { num: 1n, den: 1_000n },
  cm: { num: 1n, den: 100n },
  km: { num: 1_000n, den: 1n },
  in: { num: 254n, den: 10_000n },
  ft: { num: FT_NUM, den: FT_DEN },
  yd: { num: 9_144n, den: 10_000n },
  mi: { num: 1_609_344n, den: 1_000n },
  ftUS: { num: 1_200n, den: 3_937n },
};

const FORCE_FACTORS: Readonly<Record<SimpleBeamForceUnit, Rational>> = {
  N: { num: 1n, den: 1n },
  kN: { num: 1_000n, den: 1n },
  lbf: { num: LBF_NUM, den: LBF_DEN },
  kip: { num: LBF_NUM * 1_000n, den: LBF_DEN },
};

const LINE_LOAD_FACTORS: Readonly<Record<SimpleBeamLineLoadUnit, Rational>> = {
  "N/m": { num: 1n, den: 1n },
  "kN/m": { num: 1_000n, den: 1n },
  plf: { num: LBF_NUM * FT_DEN, den: LBF_DEN * FT_NUM },
  klf: { num: LBF_NUM * FT_DEN * 1_000n, den: LBF_DEN * FT_NUM },
};

const FLOAT_BITS = new DataView(new ArrayBuffer(8));

function nextUp(x: number): number {
  if (!Number.isFinite(x)) return x;
  if (x === 0) return Number.MIN_VALUE;
  FLOAT_BITS.setFloat64(0, x);
  const bits = FLOAT_BITS.getBigUint64(0);
  FLOAT_BITS.setBigUint64(0, x > 0 ? bits + 1n : bits - 1n);
  return FLOAT_BITS.getFloat64(0);
}

function nextDown(x: number): number {
  return -nextUp(-x);
}

function floatToRational(x: number): Rational {
  if (x === 0) return { num: 0n, den: 1n };
  FLOAT_BITS.setFloat64(0, x);
  const bits = FLOAT_BITS.getBigUint64(0);
  const sign = (bits >> 63n) === 1n ? -1n : 1n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  const mantissa = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  if (exp >= 0) return { num: sign * (mantissa << BigInt(exp)), den: 1n };
  return { num: sign * mantissa, den: 1n << BigInt(-exp) };
}

function cmpRational(a: Rational, b: Rational): -1 | 0 | 1 {
  const lhs = a.num * b.den;
  const rhs = b.num * a.den;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

function mulRational(a: Rational, b: Rational): Rational {
  return { num: a.num * b.num, den: a.den * b.den };
}

function computeFactorBounds<U extends SimpleBeamLengthUnit | SimpleBeamForceUnit | SimpleBeamLineLoadUnit>(
  exactTable: Readonly<Record<U, Rational>>,
): Readonly<Record<U, Interval>> {
  const out = {} as Record<U, Interval>;
  for (const unit of Object.keys(exactTable) as U[]) {
    const exact = exactTable[unit];
    const jsFactor = UNITS[unit].factor;
    let lo = jsFactor;
    let hi = jsFactor;
    while (cmpRational(floatToRational(lo), exact) > 0) lo = nextDown(lo);
    while (cmpRational(floatToRational(hi), exact) < 0) hi = nextUp(hi);
    out[unit] = [lo, hi];
  }
  return out;
}

const LENGTH_FACTOR_BOUNDS = computeFactorBounds(LENGTH_FACTORS);
const FORCE_FACTOR_BOUNDS = computeFactorBounds(FORCE_FACTORS);
const LINE_LOAD_FACTOR_BOUNDS = computeFactorBounds(LINE_LOAD_FACTORS);

const cleanZero = (x: number): number => (x === 0 ? 0 : x);

function failNonRepresentable(): never {
  throw new SimpleBeamInputError("The calculated reaction bounds are not representable as finite numbers");
}

function outward(lo: number, hi: number): Interval {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(lo <= hi)) failNonRepresentable();
  const nextLo = lo - (WIDEN * Math.abs(lo) + TINY);
  const nextHi = hi + (WIDEN * Math.abs(hi) + TINY);
  if (!Number.isFinite(nextLo) || !Number.isFinite(nextHi) || !(nextLo <= nextHi)) failNonRepresentable();
  return [cleanZero(nextLo), cleanZero(nextHi)];
}

function addI(x: Interval, y: Interval): Interval {
  return outward(x[0] + y[0], x[1] + y[1]);
}

function addOrSet(acc: Interval, term: Interval): Interval {
  return acc[0] === 0 && acc[1] === 0 ? term : addI(acc, term);
}

function subI(x: Interval, y: Interval): Interval {
  return outward(x[0] - y[1], x[1] - y[0]);
}

function mulI(x: Interval, y: Interval): Interval {
  const a = x[0] * y[0];
  const b = x[0] * y[1];
  const c = x[1] * y[0];
  const d = x[1] * y[1];
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) {
    failNonRepresentable();
  }
  return outward(Math.min(a, b, c, d), Math.max(a, b, c, d));
}

function divPosI(x: Interval, y: Interval): Interval {
  if (!(y[0] > 0) || !Number.isFinite(y[0]) || !Number.isFinite(y[1])) failNonRepresentable();
  const a = x[0] / y[0];
  const b = x[0] / y[1];
  const c = x[1] / y[0];
  const d = x[1] / y[1];
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) {
    failNonRepresentable();
  }
  return outward(Math.min(a, b, c, d), Math.max(a, b, c, d));
}

function clampLow0(x: Interval): Interval {
  return [cleanZero(Math.max(0, x[0])), cleanZero(Math.max(0, x[1]))];
}

function toSIBounds(value: number, factorBounds: Interval): Interval {
  if (value === 0) return [0, 0];
  if (factorBounds[0] === 1 && factorBounds[1] === 1) return [cleanZero(value), cleanZero(value)];
  return mulI([value, value], factorBounds);
}

// ---------------------------------------------------------------------------
// Strict plain-data validation (no getters, no prototype inheritance, no extra keys).

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return false;
  if (Object.getOwnPropertySymbols(v).length > 0) return false;
  for (const key of Object.keys(v)) {
    const desc = Object.getOwnPropertyDescriptor(v, key);
    if (!desc || !("value" in desc)) return false;
  }
  return true;
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every((key) => allowed.includes(key));
}

function isPlainArray(v: unknown): v is readonly unknown[] {
  if (!Array.isArray(v)) return false;
  if (Object.getOwnPropertySymbols(v).length > 0) return false;
  const keys = Object.keys(v);
  if (keys.length !== v.length) return false;
  for (let i = 0; i < v.length; i++) {
    const desc = Object.getOwnPropertyDescriptor(v, i);
    if (!desc || !("value" in desc)) return false;
  }
  return true;
}

function readAuthored<U extends string>(
  raw: unknown,
  label: string,
  allowedUnits: Readonly<Record<U, Rational>>,
): { readonly value: number; readonly unit: U } {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, ["value", "unit"]) || !Object.hasOwn(raw, "value") || !Object.hasOwn(raw, "unit")) {
    throw new SimpleBeamInputError(`${label} must be a plain { value, unit } quantity`);
  }
  const { value, unit } = raw;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SimpleBeamInputError(`${label}.value must be a finite number`);
  }
  if (typeof unit !== "string" || !Object.hasOwn(allowedUnits, unit)) {
    throw new SimpleBeamInputError(`${label}.unit "${String(unit)}" is not a supported unit`);
  }
  return { value, unit: unit as U };
}

function readPointLoads(raw: unknown): readonly BoundedPointLoad[] {
  if (raw === undefined) return [];
  if (!isPlainArray(raw)) throw new SimpleBeamInputError("pointLoads must be a plain array");
  const out: BoundedPointLoad[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item) || !hasOnlyKeys(item, ["load", "at", "label"])) {
      throw new SimpleBeamInputError(`pointLoads[${i}] must be a plain { load, at, label? } object`);
    }
    const load = readAuthored(item.load, `pointLoads[${i}].load`, FORCE_FACTORS);
    const at = readAuthored(item.at, `pointLoads[${i}].at`, LENGTH_FACTORS);
    const label = item.label;
    if (label !== undefined && typeof label !== "string") {
      throw new SimpleBeamInputError(`pointLoads[${i}].label must be a string when supplied`);
    }
    out.push(label === undefined ? { load, at } : { load, at, label });
  }
  return out;
}

function readPartialLoads(raw: unknown): readonly BoundedPartialLoad[] {
  if (raw === undefined) return [];
  if (!isPlainArray(raw)) throw new SimpleBeamInputError("partialLoads must be a plain array");
  const out: BoundedPartialLoad[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item) || !hasOnlyKeys(item, ["load", "from", "to"])) {
      throw new SimpleBeamInputError(`partialLoads[${i}] must be a plain { load, from, to } object`);
    }
    const load = readAuthored(item.load, `partialLoads[${i}].load`, LINE_LOAD_FACTORS);
    const from = readAuthored(item.from, `partialLoads[${i}].from`, LENGTH_FACTORS);
    const to = readAuthored(item.to, `partialLoads[${i}].to`, LENGTH_FACTORS);
    out.push({ load, from, to });
  }
  return out;
}

function exactLengthM(q: AuthoredLength): Rational {
  return mulRational(floatToRational(q.value), LENGTH_FACTORS[q.unit]);
}

function makeReactionBound(end: SimpleBeamReactionEnd, boundsN: Interval, scalarN: number): SimpleBeamReactionBound {
  const lo = cleanZero(boundsN[0]);
  const hi = cleanZero(boundsN[1]);
  const scalar = cleanZero(scalarN);
  const width = cleanZero(hi - lo);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(scalar) || !Number.isFinite(width) || !(lo <= hi)) {
    failNonRepresentable();
  }
  if (scalar < lo || scalar > hi) {
    failNonRepresentable();
  }
  return { end, boundsN: [lo, hi], scalarN: scalar, widthN: width };
}

/**
 * Compute outward-rounded support reaction bounds in newtons for a simply
 * supported beam under uniform, partial-span uniform, and concentrated point
 * loads. Throws `SimpleBeamInputError` on malformed, out-of-span, unsupported,
 * or non-representable inputs.
 */
export function simpleBeamReactionBounds(input: SimpleBeamReactionBoundsInput): SimpleBeamReactionBoundsResult {
  if (!isPlainObject(input) || !hasOnlyKeys(input, ["span", "uniform", "pointLoads", "partialLoads"])) {
    throw new SimpleBeamInputError("Simple beam reaction bounds input must be a plain { span, uniform, pointLoads?, partialLoads? } object");
  }
  const span = readAuthored(input.span, "span", LENGTH_FACTORS);
  const uniform = readAuthored(input.uniform, "uniform", LINE_LOAD_FACTORS);
  const rawPointLoads = readPointLoads(input.pointLoads);
  const partialLoads = readPartialLoads(input.partialLoads);

  if (!(span.value > 0)) {
    throw new SimpleBeamInputError("A simple beam needs a span longer than zero");
  }

  const zeroM: Rational = { num: 0n, den: 1n };
  const spanExactM = exactLengthM(span);
  const spanBounds = toSIBounds(span.value, LENGTH_FACTOR_BOUNDS[span.unit]);
  const spanSi = toSI(span.value, span.unit);
  if (!(spanBounds[0] > 0) || !Number.isFinite(spanSi) || !(spanSi > 0)) {
    failNonRepresentable();
  }

  // Validate partial loads on exact authored geometry.
  for (const q of partialLoads) {
    const fromExact = exactLengthM(q.from);
    const toExact = exactLengthM(q.to);
    if (cmpRational(fromExact, zeroM) < 0 || cmpRational(toExact, spanExactM) > 0 || cmpRational(fromExact, toExact) >= 0) {
      throw new SimpleBeamInputError("A load over part of the span must start and end on the span, in that order");
    }
  }

  // Validate point loads on exact authored geometry and sort in the same order as `simpleBeam`.
  const pointLoads = rawPointLoads.map((p, index) => {
    const atExact = exactLengthM(p.at);
    const cmpZero = cmpRational(atExact, zeroM);
    const cmpSpan = cmpRational(atExact, spanExactM);
    if (cmpZero < 0 || cmpSpan > 0) {
      throw new SimpleBeamInputError(
        `A point load${p.label ? ` (${p.label})` : ""} sits at ${p.at.value} ${p.at.unit}, outside the ${span.value} ${span.unit} span`,
      );
    }
    return { p, index, atSi: toSI(p.at.value, p.at.unit), atZero: cmpZero === 0, atSpan: cmpSpan === 0 };
  }).sort((a, b) => a.atSi - b.atSi || a.index - b.index);

  // Uniform load contribution: w * L / 2 to each support.
  let rStart: Interval = [0, 0];
  let rEnd: Interval = [0, 0];
  let scalarStart = 0;
  let scalarEnd = 0;
  if (uniform.value !== 0) {
    const wBounds = toSIBounds(uniform.value, LINE_LOAD_FACTOR_BOUNDS[uniform.unit]);
    const halfTotal = divPosI(mulI(wBounds, spanBounds), [2, 2]);
    rStart = halfTotal;
    rEnd = halfTotal;
    const wSi = toSI(uniform.value, uniform.unit);
    scalarStart = (wSi * spanSi) / 2;
    scalarEnd = scalarStart;
  }

  // Partial-span uniform loads: R_start += total * (L - centre) / L, R_end += total * centre / L.
  for (const q of partialLoads) {
    if (q.load.value === 0) continue;
    const qLoadBounds = toSIBounds(q.load.value, LINE_LOAD_FACTOR_BOUNDS[q.load.unit]);
    const fromBounds = toSIBounds(q.from.value, LENGTH_FACTOR_BOUNDS[q.from.unit]);
    const toBounds = toSIBounds(q.to.value, LENGTH_FACTOR_BOUNDS[q.to.unit]);
    const lengthBounds = clampLow0(subI(toBounds, fromBounds));
    const totalBounds = mulI(qLoadBounds, lengthBounds);
    const centreBounds = divPosI(addI(fromBounds, toBounds), [2, 2]);
    const armStartBounds = clampLow0(subI(spanBounds, centreBounds));
    rStart = addOrSet(rStart, divPosI(mulI(totalBounds, armStartBounds), spanBounds));
    rEnd = addOrSet(rEnd, divPosI(mulI(totalBounds, centreBounds), spanBounds));

    const qLoadSi = toSI(q.load.value, q.load.unit);
    const fromSi = toSI(q.from.value, q.from.unit);
    const toSi = Math.min(spanSi, toSI(q.to.value, q.to.unit));
    const totalSi = qLoadSi * (toSi - fromSi);
    const centreSi = (fromSi + toSi) / 2;
    scalarStart += (totalSi * (spanSi - centreSi)) / spanSi;
    scalarEnd += (totalSi * centreSi) / spanSi;
  }

  // Point loads: R_start += P * (L - a) / L, R_end += P * a / L.
  for (const { p, atSi, atZero, atSpan } of pointLoads) {
    if (p.load.value === 0) continue;
    const pLoadBounds = toSIBounds(p.load.value, FORCE_FACTOR_BOUNDS[p.load.unit]);
    const pLoadSi = toSI(p.load.value, p.load.unit);
    if (atZero) {
      rStart = addOrSet(rStart, divPosI(mulI(pLoadBounds, spanBounds), spanBounds));
      scalarStart += (pLoadSi * spanSi) / spanSi;
    } else if (atSpan) {
      const atBounds = toSIBounds(p.at.value, LENGTH_FACTOR_BOUNDS[p.at.unit]);
      rEnd = addOrSet(rEnd, divPosI(mulI(pLoadBounds, atBounds), spanBounds));
      const clampedAtSi = Math.min(spanSi, atSi);
      scalarEnd += (pLoadSi * clampedAtSi) / spanSi;
    } else {
      const atBounds = toSIBounds(p.at.value, LENGTH_FACTOR_BOUNDS[p.at.unit]);
      const armStartBounds = clampLow0(subI(spanBounds, atBounds));
      rStart = addOrSet(rStart, divPosI(mulI(pLoadBounds, armStartBounds), spanBounds));
      rEnd = addOrSet(rEnd, divPosI(mulI(pLoadBounds, atBounds), spanBounds));
      scalarStart += (pLoadSi * (spanSi - atSi)) / spanSi;
      scalarEnd += (pLoadSi * atSi) / spanSi;
    }
  }

  const start = makeReactionBound("start", rStart, scalarStart);
  const end = makeReactionBound("end", rEnd, scalarEnd);

  const uniqueUnits = <U extends string>(items: readonly U[]): readonly U[] => [...new Set(items)];
  return {
    start,
    end,
    startReactionN: start.boundsN,
    endReactionN: end.boundsN,
    provenance: {
      schema: SIMPLE_BEAM_REACTION_BOUNDS_SCHEMA,
      calcId: SIMPLE_BEAM_CALC_ID,
      calcVersion: SIMPLE_BEAM_CALC_VERSION,
      method: "outward_interval_ieee754_binary64",
      inputAssumption: "exact_authored_ieee754_values_in_declared_units",
      accountsFor: ACCOUNTS_FOR,
      limits: LIMITS,
      units: {
        span: span.unit,
        uniform: uniform.unit,
        pointLoadForces: uniqueUnits(rawPointLoads.map((p) => p.load.unit)),
        pointLoadPositions: uniqueUnits(rawPointLoads.map((p) => p.at.unit)),
        partialLoadRates: uniqueUnits(partialLoads.map((q) => q.load.unit)),
        partialLoadBounds: uniqueUnits(partialLoads.flatMap((q) => [q.from.unit, q.to.unit])),
      },
    },
  };
}
