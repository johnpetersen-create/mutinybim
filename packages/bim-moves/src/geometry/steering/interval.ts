// SPDX-License-Identifier: Apache-2.0
/**
 * Outward-rounded interval arithmetic for the chain certifiers (fold.ts, chain.ts).
 *
 * Every operation widens its round-to-nearest result by u(1+2u)|c| + η (Rump's
 * fixed-rounding enclosure), so the true result of the real operation on any reals
 * inside the inputs lies inside the output. Math.cos and Math.sin are also widened by
 * 4 ulps each way. That hardens them, but ECMA-262 bounds neither: the trig enclosures
 * are as good as the engine's libm, no better.
 */
export type I = readonly [number, number];
// Local bindings: under Jest's vm context every Math.x / Number.x is a global-interceptor lookup.
const { abs, min, max, cos, sin, sqrt, floor, ceil, atan, exp, log, PI } = Math;
const { EPSILON } = Number;
const isFin = Number.isFinite;
const INF = Number.POSITIVE_INFINITY;
const U = 2 ** -53, ETA = 2 ** -1074, PHI = U * (1 + 2 * U);
export const out = (lo: number, hi: number): I => [lo - (PHI * abs(lo) + ETA), hi + (PHI * abs(hi) + ETA)];
export const pt = (x: number): I => [x, x];
export const ZERO: I = [0, 0];
export const ONE: I = [1, 1];
export const add = (x: I, y: I): I => out(x[0] + y[0], x[1] + y[1]);
export const sub = (x: I, y: I): I => out(x[0] - y[1], x[1] - y[0]);
export const neg = (x: I): I => [-x[1], -x[0]];
export const mid = (x: I) => (x[0] + x[1]) / 2;
export function mul(x: I, y: I): I {
  const x0 = x[0], x1 = x[1], y0 = y[0], y1 = y[1];
  const p0 = x0 * y0, p1 = x0 * y1, p2 = x1 * y0, p3 = x1 * y1;
  return out(min(p0, p1, p2, p3), max(p0, p1, p2, p3));
}
/**
 * Scalar s times interval x: exact ZERO for 0 × finite, outward-rounded otherwise. For s ≠ 0 and
 * x ≠ [0, 0] it is bit for bit mul(pt(s), x); the two zero cases are tighter, and exact.
 */
export function scale(s: number, x: I): I {
  const x0 = x[0], x1 = x[1];
  if (s === 0 && isFin(x0) && isFin(x1)) return ZERO;
  if (x0 === 0 && x1 === 0 && isFin(s)) return ZERO;
  if (s > 0) return out(s * x0, s * x1);
  if (s < 0) return out(s * x1, s * x0);
  return mul([s, s], x);
}
export function sqr(x: I): I {
  const x0 = x[0], x1 = x[1];
  if (x0 >= 0) return out(x0 * x0, x1 * x1);
  if (x1 <= 0) return out(x1 * x1, x0 * x0);
  return out(0, max(x0 * x0, x1 * x1));
}
/** √x over x ∩ [0, ∞). Math.sqrt is correctly rounded (IEEE 754), and `out` steps outward. */
export const sqrtI = (x: I): I => out(sqrt(max(0, x[0])), sqrt(max(0, x[1])));
/** 1/y for y clear of zero; otherwise the whole line. */
export function recip(y: I): I {
  if (!(y[0] > 0 || y[1] < 0)) return [-INF, INF];
  return out(1 / y[1], 1 / y[0]);
}
/** Strictly inside: a ⊂ int b. */
export const inside = (a: I, b: I) => a[0] > b[0] && a[1] < b[1];

const TRIG_TINY = 2 * U * 2 ** -40;
const trig = (f: (t: number) => number, t: number): I => {
  const v = f(t), w = 4 * (abs(v) * EPSILON + ETA) + TRIG_TINY;
  return [v - w, v + w];
};
const TAU = 2 * PI;
/** Whether some at + 2kπ may lie in t, by the rounded period: a quick yes only (it can miss far out). */
const reaches = (t: I, at: number) => floor((t[1] - at) / TAU + 1e-9) >= ceil((t[0] - at) / TAU - 1e-9);
/** π ∈ [Math.PI, Math.PI + 2^-51]: Math.PI is the double just below π, one ulp there is 2^-51. */
const PI_ENC: I = [PI, PI + 2 ** -51];
/** Past |t| = 2^40 rad (175 billion turns) cos and sin say [−1, 1]: the k guess below stays well inside one. */
export const TRIG_DOMAIN = 2 ** 40;
/**
 * Whether some a + 2kπ, a ∈ at, may lie in t, for every finite t: each candidate k's peak is
 * enclosed outward with π's enclosure and met against t, so a "no" is proved, not rounded.
 * Within TRIG_DOMAIN the float guess of k is off by far less than 1, and ±2 covers it.
 * Non-finite or out-of-domain t: yes.
 */
export function mayReach(t: I, at: I): boolean {
  if (!(abs(t[0]) <= TRIG_DOMAIN && abs(t[1]) <= TRIG_DOMAIN && abs(at[0]) <= 8 && abs(at[1]) <= 8)) return true;
  const k0 = floor((t[0] - at[1]) / TAU) - 2, k1 = ceil((t[1] - at[0]) / TAU) + 2;
  if (!(k1 - k0 < 64)) return true;
  for (let k = k0; k <= k1; k++) {
    const p = add(at, mul(pt(2 * k), PI_ENC));
    if (p[1] >= t[0] && p[0] <= t[1]) return true;
  }
  return false;
}
function periodic(f: (t: number) => number, t: I, maxAt: number, minAt: number, maxEnc: I, minEnc: I): I {
  if (!(t[1] - t[0] < TAU) || !(abs(t[0]) <= TRIG_DOMAIN && abs(t[1]) <= TRIG_DOMAIN)) return [-1, 1];
  const a = trig(f, t[0]), b = trig(f, t[1]);
  // The rounded test stays as an extra yes, so every result holds the one before it.
  const lo = reaches(t, minAt) || mayReach(t, minEnc) ? -1 : min(a[0], b[0]);
  const hi = reaches(t, maxAt) || mayReach(t, maxEnc) ? 1 : max(a[1], b[1]);
  return [max(-1, lo), min(1, hi)];
}
const HALF_PI: I = [PI_ENC[0] / 2, PI_ENC[1] / 2];
/** cos over any interval of radians: the endpoints, plus ±1 where a peak may fall inside. */
export const cosI = (t: I): I => periodic(cos, t, 0, PI, [0, 0], PI_ENC);
/** sin over any interval of radians. */
export const sinI = (t: I): I => periodic(sin, t, PI / 2, -PI / 2, HALF_PI, [-HALF_PI[1], -HALF_PI[0]]);

/** π/180 and 180/π as intervals that hold the real constants (Math.PI is within 1.3e-16 of π). */
export const DEG_TO_RAD: I = [(PI / 180) * (1 - 4e-16), (PI / 180) * (1 + 4e-16)];
export const RAD_TO_DEG: I = [(180 / PI) * (1 - 4e-16), (180 / PI) * (1 + 4e-16)];
/** π as an interval that holds it. */
export const PI_I: I = out(PI, PI);
/** atan over any interval: it is increasing, so the ends, each widened by 4 ulps (Math.atan is not correctly rounded). */
export const atanI = (t: I): I => {
  const lo = atan(t[0]), hi = atan(t[1]);
  return [lo - 4 * (abs(lo) * EPSILON + ETA), hi + 4 * (abs(hi) * EPSILON + ETA)];
};

// --- ln, exp and pow (round 18: Basquin S–N, Marin's ka = a·Sut^b, Smith's notch Kt) ------------------------------
// Math.exp and Math.log are monotone but not correctly rounded (ECMA-262 bounds neither), so each end is widened by
// 4 ulps each way, as cos and sin are: the enclosures are as good as the engine's libm, no better.
const widenLo = (v: number) => v - 4 * (abs(v) * EPSILON + ETA);
const widenHi = (v: number) => v + 4 * (abs(v) * EPSILON + ETA);
/** e^x over any interval: increasing, so the ends, widened; the lower end is never below 0. */
export const expI = (x: I): I => [max(0, widenLo(exp(x[0]))), x[1] === INF ? INF : widenHi(exp(x[1]))];
/**
 * ln x over x ∩ (0, ∞): increasing, so the ends, widened. A lower end at or below 0 gives −∞ there. An x with no
 * positive point has no logarithm: the whole line, the "unknown" answer (as recip's for a y holding 0).
 */
export function lnI(x: I): I {
  if (!(x[1] > 0)) return [-INF, INF];
  return [x[0] > 0 ? widenLo(log(x[0])) : -INF, x[1] === INF ? INF : widenHi(log(x[1]))];
}
/**
 * x^y for x ∩ [0, ∞) and any y, as e^(y·ln x). y = [0, 0] gives exactly [1, 1] (0^0 = 1 by convention); x touching 0
 * with y > 0 reaches 0. An x with no point ≥ 0, or y straddling 0 with x touching 0, gives the whole line.
 */
export function powI(x: I, y: I): I {
  if (y[0] === 0 && y[1] === 0 && isFin(x[0]) && isFin(x[1])) return ONE;
  if (!(x[1] >= 0)) return [-INF, INF];
  if (x[0] <= 0) {
    if (!(y[0] > 0)) return [-INF, INF];
    if (x[1] === 0) return ZERO;
    return [0, expI(mul(y, lnI([x[1], x[1]])))[1]];
  }
  return expI(mul(y, lnI(x)));
}
