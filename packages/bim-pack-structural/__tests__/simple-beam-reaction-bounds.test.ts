// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import { qty, to } from "@permitzip/bim-units";
import {
  simpleBeam,
  SimpleBeamInputError,
  simpleBeamReactionBounds,
  SIMPLE_BEAM_CALC_ID,
  SIMPLE_BEAM_CALC_VERSION,
  SIMPLE_BEAM_REACTION_BOUNDS_SCHEMA,
  type SimpleBeamForceUnit,
  type SimpleBeamLengthUnit,
  type SimpleBeamLineLoadUnit,
  type SimpleBeamReactionBoundsInput,
} from "../src";

// ---------------------------------------------------------------------------
// Independent exact BigInt rational oracle (separate from production code).

type Q = { readonly n: bigint; readonly d: bigint };

const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
};

const norm = (n: bigint, d: bigint): Q => {
  if (d === 0n) throw new Error("zero denominator");
  const sign = d < 0n ? -1n : 1n;
  const g = gcd(n, d);
  return { n: (sign * n) / g, d: (sign * d) / g };
};

const addQ = (a: Q, b: Q): Q => norm(a.n * b.d + b.n * a.d, a.d * b.d);
const subQ = (a: Q, b: Q): Q => norm(a.n * b.d - b.n * a.d, a.d * b.d);
const mulQ = (a: Q, b: Q): Q => norm(a.n * b.n, a.d * b.d);
const divQ = (a: Q, b: Q): Q => norm(a.n * b.d, a.d * b.n);
const cmpQ = (a: Q, b: Q): -1 | 0 | 1 => {
  const lhs = a.n * b.d;
  const rhs = b.n * a.d;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
};

const BITS = new DataView(new ArrayBuffer(8));
function floatQ(x: number): Q {
  if (x === 0) return { n: 0n, d: 1n };
  BITS.setFloat64(0, x);
  const b = BITS.getBigUint64(0);
  const sign = (b >> 63n) === 1n ? -1n : 1n;
  const expBits = Number((b >> 52n) & 0x7ffn);
  const frac = b & ((1n << 52n) - 1n);
  const mant = expBits === 0 ? frac : (1n << 52n) | frac;
  const exp = expBits === 0 ? -1074 : expBits - 1075;
  return exp >= 0 ? { n: sign * (mant << BigInt(exp)), d: 1n } : norm(sign * mant, 1n << BigInt(-exp));
}

const LBF_Q = norm(45_359_237n * 980_665n, 10_000_000_000_000n);
const FT_Q = norm(3_048n, 10_000n);

const LEN_Q: Record<SimpleBeamLengthUnit, Q> = {
  m: { n: 1n, d: 1n },
  mm: { n: 1n, d: 1_000n },
  cm: { n: 1n, d: 100n },
  km: { n: 1_000n, d: 1n },
  in: norm(254n, 10_000n),
  ft: FT_Q,
  yd: norm(9_144n, 10_000n),
  mi: norm(1_609_344n, 1_000n),
  ftUS: norm(1_200n, 3_937n),
};

const FORCE_Q: Record<SimpleBeamForceUnit, Q> = {
  N: { n: 1n, d: 1n },
  kN: { n: 1_000n, d: 1n },
  lbf: LBF_Q,
  kip: mulQ(LBF_Q, { n: 1_000n, d: 1n }),
};

const LINE_Q: Record<SimpleBeamLineLoadUnit, Q> = {
  "N/m": { n: 1n, d: 1n },
  "kN/m": { n: 1_000n, d: 1n },
  plf: divQ(LBF_Q, FT_Q),
  klf: divQ(mulQ(LBF_Q, { n: 1_000n, d: 1n }), FT_Q),
};

function exactReactionsN(input: SimpleBeamReactionBoundsInput): { start: Q; end: Q } {
  const L = mulQ(floatQ(input.span.value), LEN_Q[input.span.unit]);
  const w = mulQ(floatQ(input.uniform.value), LINE_Q[input.uniform.unit]);
  const half = { n: 1n, d: 2n };
  let start = mulQ(mulQ(w, L), half);
  let end = start;
  for (const q of input.partialLoads ?? []) {
    const qLoad = mulQ(floatQ(q.load.value), LINE_Q[q.load.unit]);
    const from = mulQ(floatQ(q.from.value), LEN_Q[q.from.unit]);
    const toPos = mulQ(floatQ(q.to.value), LEN_Q[q.to.unit]);
    const total = mulQ(qLoad, subQ(toPos, from));
    const centre = mulQ(addQ(from, toPos), half);
    start = addQ(start, divQ(mulQ(total, subQ(L, centre)), L));
    end = addQ(end, divQ(mulQ(total, centre), L));
  }
  for (const p of input.pointLoads ?? []) {
    const P = mulQ(floatQ(p.load.value), FORCE_Q[p.load.unit]);
    const a = mulQ(floatQ(p.at.value), LEN_Q[p.at.unit]);
    start = addQ(start, divQ(mulQ(P, subQ(L, a)), L));
    end = addQ(end, divQ(mulQ(P, a), L));
  }
  return { start, end };
}

function assertEncloses(bounds: readonly [number, number], exact: Q, scalar: number): void {
  expect(bounds[0]).toBeLessThanOrEqual(bounds[1]);
  expect(cmpQ(floatQ(bounds[0]), exact)).toBeLessThanOrEqual(0);
  expect(cmpQ(exact, floatQ(bounds[1]))).toBeLessThanOrEqual(0);
  expect(bounds[0]).toBeLessThanOrEqual(scalar);
  expect(scalar).toBeLessThanOrEqual(bounds[1]);
}

describe("simpleBeamReactionBounds (#3977)", () => {
  it("encloses exact 2,700 N and scalar for both mirrored 185 mm and 555 mm loads on a 740 mm span", () => {
    for (const atMm of [185, 555] as const) {
      const input: SimpleBeamReactionBoundsInput = {
        span: { value: 740, unit: "mm" },
        uniform: { value: 0, unit: "N/m" },
        pointLoads: [{ load: { value: 3600, unit: "N" }, at: { value: atMm, unit: "mm" } }],
      };
      const bounded = simpleBeamReactionBounds(input);
      const scalar = simpleBeam({
        span: qty("length", 740, "mm"),
        uniform: qty("line_load", 0, "N/m"),
        pointLoads: [{ load: qty("force", 3600, "N"), at: qty("length", atMm, "mm") }],
      });
      const exact = exactReactionsN(input);
      assertEncloses(bounded.startReactionN, exact.start, to(scalar.startReaction, "N"));
      assertEncloses(bounded.endReactionN, exact.end, to(scalar.endReaction, "N"));
      expect(bounded.start.scalarN).toBe(to(scalar.startReaction, "N"));
      expect(bounded.end.scalarN).toBe(to(scalar.endReaction, "N"));

      const heavy = atMm === 185 ? bounded.start : bounded.end;
      expect(heavy.boundsN[0]).toBeLessThan(2700);
      expect(heavy.boundsN[1]).toBeGreaterThan(2700);
      expect(heavy.widthN).toBeLessThan(1e-10);

      // Provenance contract is explicit and complete.
      expect(bounded.provenance).toEqual({
        schema: SIMPLE_BEAM_REACTION_BOUNDS_SCHEMA,
        calcId: SIMPLE_BEAM_CALC_ID,
        calcVersion: SIMPLE_BEAM_CALC_VERSION,
        method: "outward_interval_ieee754_binary64",
        inputAssumption: "exact_authored_ieee754_values_in_declared_units",
        accountsFor: [
          "unit_conversion_to_si",
          "equilibrium_arithmetic",
          "load_superposition_accumulation",
        ],
        limits: expect.arrayContaining([
          expect.stringContaining("simply-supported"),
          expect.stringContaining("No load factors"),
          expect.stringContaining("not_proven"),
        ]),
        units: {
          span: "mm",
          uniform: "N/m",
          pointLoadForces: ["N"],
          pointLoadPositions: ["mm"],
          partialLoadRates: [],
          partialLoadBounds: [],
        },
      });
    }
  });

  it("encloses exact rational and emitted scalar across 360 reflected pairs (12 spans x 10 loads x 3 eighths)", () => {
    const spansMm = [240, 360, 480, 560, 640, 740, 880, 960, 1120, 1240, 1480, 1960];
    const loadsN = [800, 1200, 1600, 2400, 3200, 3600, 4800, 6400, 7200, 9600];
    const eighths = [1, 2, 3]; // paired with 7, 6, 5

    let maxWidth = 0;
    let count = 0;
    for (const spanMm of spansMm) {
      for (const loadN of loadsN) {
        for (const k of eighths) {
          for (const atMm of [(spanMm * k) / 8, (spanMm * (8 - k)) / 8]) {
            const input: SimpleBeamReactionBoundsInput = {
              span: { value: spanMm, unit: "mm" },
              uniform: { value: 0, unit: "N/m" },
              pointLoads: [{ load: { value: loadN, unit: "N" }, at: { value: atMm, unit: "mm" } }],
            };
            const bounded = simpleBeamReactionBounds(input);
            const scalar = simpleBeam({
              span: qty("length", spanMm, "mm"),
              uniform: qty("line_load", 0, "N/m"),
              pointLoads: [{ load: qty("force", loadN, "N"), at: qty("length", atMm, "mm") }],
            });
            const exact = exactReactionsN(input);
            assertEncloses(bounded.startReactionN, exact.start, to(scalar.startReaction, "N"));
            assertEncloses(bounded.endReactionN, exact.end, to(scalar.endReaction, "N"));
            maxWidth = Math.max(maxWidth, bounded.start.widthN, bounded.end.widthN);
            count++;
          }
        }
      }
    }
    expect(count).toBe(720);
    expect(maxWidth).toBeLessThan(1e-9);
  });

  it("accounts for unit conversion across every supported length, force, and line-load unit", () => {
    const cases: readonly SimpleBeamReactionBoundsInput[] = [
      {
        span: { value: 30, unit: "ft" },
        uniform: { value: 526, unit: "plf" },
        pointLoads: [{ load: { value: 2, unit: "kip" }, at: { value: 120, unit: "in" }, label: "RTU-1" }],
      },
      {
        span: { value: 12, unit: "yd" },
        uniform: { value: 1.5, unit: "klf" },
        pointLoads: [{ load: { value: 4500, unit: "lbf" }, at: { value: 10, unit: "ftUS" } }],
      },
      {
        span: { value: 0.01, unit: "km" },
        uniform: { value: 4.2, unit: "kN/m" },
        pointLoads: [{ load: { value: 15, unit: "kN" }, at: { value: 250, unit: "cm" } }],
      },
      {
        span: { value: 0.005, unit: "mi" },
        uniform: { value: 250, unit: "N/m" },
        pointLoads: [{ load: { value: 500, unit: "N" }, at: { value: 4, unit: "m" } }],
      },
    ];

    for (const input of cases) {
      const bounded = simpleBeamReactionBounds(input);
      const scalar = simpleBeam({
        span: qty("length", input.span.value, input.span.unit),
        uniform: qty("line_load", input.uniform.value, input.uniform.unit),
        pointLoads: (input.pointLoads ?? []).map((p) => ({
          load: qty("force", p.load.value, p.load.unit),
          at: qty("length", p.at.value, p.at.unit),
          ...(p.label ? { label: p.label } : {}),
        })),
      });
      const exact = exactReactionsN(input);
      assertEncloses(bounded.startReactionN, exact.start, to(scalar.startReaction, "N"));
      assertEncloses(bounded.endReactionN, exact.end, to(scalar.endReaction, "N"));
    }
  });

  it("handles exact support-endpoint equality across mixed units (3 ft on a 1 yd span)", () => {
    const input: SimpleBeamReactionBoundsInput = {
      span: { value: 1, unit: "yd" },
      uniform: { value: 0, unit: "N/m" },
      pointLoads: [{ load: { value: 1000, unit: "lbf" }, at: { value: 3, unit: "ft" } }],
    };
    const bounded = simpleBeamReactionBounds(input);
    const exact = exactReactionsN(input);
    expect(bounded.startReactionN).toEqual([0, 0]);
    assertEncloses(bounded.endReactionN, exact.end, bounded.end.scalarN);
  });

  it("handles uniform, partial-span, coincident, support-seated, and signed/cancelling loads", () => {
    const input: SimpleBeamReactionBoundsInput = {
      span: { value: 20, unit: "ft" },
      uniform: { value: 300, unit: "plf" },
      partialLoads: [
        { load: { value: 200, unit: "plf" }, from: { value: 2, unit: "ft" }, to: { value: 12, unit: "ft" } },
        { load: { value: -150, unit: "plf" }, from: { value: 10, unit: "ft" }, to: { value: 20, unit: "ft" } },
      ],
      pointLoads: [
        { load: { value: 1500, unit: "lbf" }, at: { value: 0, unit: "ft" } },
        { load: { value: 2000, unit: "lbf" }, at: { value: 5, unit: "ft" } },
        { load: { value: -2000, unit: "lbf" }, at: { value: 5, unit: "ft" } },
        { load: { value: -500, unit: "lbf" }, at: { value: 20, unit: "ft" } },
      ],
    };
    const bounded = simpleBeamReactionBounds(input);
    const scalar = simpleBeam({
      span: qty("length", 20, "ft"),
      uniform: qty("line_load", 300, "plf"),
      partialLoads: input.partialLoads!.map((q) => ({
        load: qty("line_load", q.load.value, q.load.unit),
        from: qty("length", q.from.value, q.from.unit),
        to: qty("length", q.to.value, q.to.unit),
      })),
      pointLoads: input.pointLoads!.map((p) => ({
        load: qty("force", p.load.value, p.load.unit),
        at: qty("length", p.at.value, p.at.unit),
      })),
    });
    const exact = exactReactionsN(input);
    assertEncloses(bounded.startReactionN, exact.start, to(scalar.startReaction, "N"));
    assertEncloses(bounded.endReactionN, exact.end, to(scalar.endReaction, "N"));
  });

  it("handles zero loads cleanly with exact [0, 0] bounds and preserves extreme finite magnitudes", () => {
    const empty = simpleBeamReactionBounds({
      span: { value: 10, unit: "m" },
      uniform: { value: 0, unit: "N/m" },
    });
    expect(empty.startReactionN).toEqual([0, 0]);
    expect(empty.endReactionN).toEqual([0, 0]);

    const huge: SimpleBeamReactionBoundsInput = {
      span: { value: 1e6, unit: "m" },
      uniform: { value: 1e-12, unit: "N/m" },
      pointLoads: [
        { load: { value: 1e12, unit: "N" }, at: { value: 250_000, unit: "m" } },
        { load: { value: -1e12, unit: "N" }, at: { value: 750_000, unit: "m" } },
      ],
    };
    const hugeRes = simpleBeamReactionBounds(huge);
    const hugeExact = exactReactionsN(huge);
    assertEncloses(hugeRes.startReactionN, hugeExact.start, hugeRes.start.scalarN);
    assertEncloses(hugeRes.endReactionN, hugeExact.end, hugeRes.end.scalarN);
  });

  it("refuses malformed, getter-bearing, out-of-span, unknown-unit, and overflowing inputs", () => {
    const getterSpy = jest.fn(() => 740);
    const getterSpan = Object.defineProperty({ unit: "mm" }, "value", { get: getterSpy, enumerable: true });
    const inherited = Object.assign(Object.create({ extra: 1 }), {
      span: { value: 740, unit: "mm" },
      uniform: { value: 0, unit: "N/m" },
    });
    const extraArray = Object.assign([{ load: { value: 100, unit: "N" }, at: { value: 10, unit: "mm" } }], { tag: true });

    const invalidInputs: unknown[] = [
      null,
      undefined,
      {},
      { span: getterSpan, uniform: { value: 0, unit: "N/m" } },
      inherited,
      { span: { value: 740, unit: "mm" }, uniform: { value: 0, unit: "N/m" }, extraClaim: true },
      { span: { value: 740, unit: "mm", extra: 1 }, uniform: { value: 0, unit: "N/m" } },
      { span: { value: 0, unit: "mm" }, uniform: { value: 0, unit: "N/m" } },
      { span: { value: -5, unit: "m" }, uniform: { value: 0, unit: "N/m" } },
      { span: { value: Number.NaN, unit: "m" }, uniform: { value: 0, unit: "N/m" } },
      { span: { value: Number.POSITIVE_INFINITY, unit: "m" }, uniform: { value: 0, unit: "N/m" } },
      { span: { value: 10, unit: "lbf" }, uniform: { value: 0, unit: "N/m" } },
      { span: { value: 10, unit: "m" }, uniform: { value: 10, unit: "psi" } },
      { span: { value: 10, unit: "m" }, uniform: { value: 0, unit: "N/m" }, pointLoads: extraArray },
      {
        span: { value: 740, unit: "mm" },
        uniform: { value: 0, unit: "N/m" },
        pointLoads: [{ load: { value: 100, unit: "N" }, at: { value: -1, unit: "mm" } }],
      },
      {
        span: { value: 740, unit: "mm" },
        uniform: { value: 0, unit: "N/m" },
        pointLoads: [{ load: { value: 100, unit: "N" }, at: { value: 741, unit: "mm" } }],
      },
      {
        span: { value: 10, unit: "m" },
        uniform: { value: 0, unit: "N/m" },
        partialLoads: [{ load: { value: 10, unit: "N/m" }, from: { value: 5, unit: "m" }, to: { value: 5, unit: "m" } }],
      },
      {
        span: { value: 10, unit: "m" },
        uniform: { value: 0, unit: "N/m" },
        partialLoads: [{ load: { value: 10, unit: "N/m" }, from: { value: 6, unit: "m" }, to: { value: 4, unit: "m" } }],
      },
      {
        span: { value: Number.MAX_VALUE, unit: "m" },
        uniform: { value: 10, unit: "N/m" },
      },
      {
        span: { value: Number.MIN_VALUE, unit: "mm" },
        uniform: { value: 0, unit: "N/m" },
        pointLoads: [{ load: { value: 100, unit: "N" }, at: { value: 0, unit: "mm" } }],
      },
    ];

    for (const bad of invalidInputs) {
      expect(() => simpleBeamReactionBounds(bad as SimpleBeamReactionBoundsInput)).toThrow(SimpleBeamInputError);
    }
    expect(getterSpy).not.toHaveBeenCalled();
  });
});
