/**
 * Interval arithmetic, rounded outward: the true result for any reals inside the inputs lies inside the output.
 * Each step widens its rounded result (Rump's enclosure). Math.sin and Math.cos have no error bound in the
 * language standard, so they are widened by 4 units in the last place: as good as the engine's own library.
 */
export type Interval = readonly [number, number];

const { abs, min, max, cos, sin, sqrt, floor, ceil, PI } = Math;
const UNIT = 2 ** -53, TINY = 2 ** -1074, WIDEN = UNIT * (1 + 2 * UNIT);

export const outward = (lo: number, hi: number): Interval => [lo - (WIDEN * abs(lo) + TINY), hi + (WIDEN * abs(hi) + TINY)];
export const exactly = (x: number): Interval => [x, x];
export const add = (x: Interval, y: Interval): Interval => outward(x[0] + y[0], x[1] + y[1]);
export const sub = (x: Interval, y: Interval): Interval => outward(x[0] - y[1], x[1] - y[0]);
export const neg = (x: Interval): Interval => [-x[1], -x[0]];
export const middle = (x: Interval) => (x[0] + x[1]) / 2;
export function mul(x: Interval, y: Interval): Interval {
  const a = x[0] * y[0], b = x[0] * y[1], c = x[1] * y[0], d = x[1] * y[1];
  return outward(min(a, b, c, d), max(a, b, c, d));
}
export function square(x: Interval): Interval {
  if (x[0] >= 0) return outward(x[0] * x[0], x[1] * x[1]);
  if (x[1] <= 0) return outward(x[1] * x[1], x[0] * x[0]);
  return outward(0, max(x[0] * x[0], x[1] * x[1]));
}
/** The root of the part of x that isn't negative. */
export const root = (x: Interval): Interval => outward(sqrt(max(0, x[0])), sqrt(max(0, x[1])));
/** 1/x, or the whole line when x may be zero. */
export function reciprocal(x: Interval): Interval {
  return x[0] > 0 || x[1] < 0 ? outward(1 / x[1], 1 / x[0]) : [-Infinity, Infinity];
}

/** Math.PI is the double just below π. */
const PI_BOUNDS: Interval = [PI, PI + 2 ** -51];
export const DEG_TO_RAD: Interval = [(PI / 180) * (1 - 4e-16), (PI / 180) * (1 + 4e-16)];

function trig(f: (t: number) => number, t: number): Interval {
  const v = f(t), w = 4 * (abs(v) * Number.EPSILON + TINY) + 2 ** -92;
  return [v - w, v + w];
}
/** Whether t may hold some peak + 2kπ. A "no" is proved. */
function mayReach(t: Interval, peak: Interval): boolean {
  const first = floor((t[0] - peak[1]) / (2 * PI)) - 2, last = ceil((t[1] - peak[0]) / (2 * PI)) + 2;
  for (let k = first; k <= last; k++) {
    const p = add(peak, mul(exactly(2 * k), PI_BOUNDS));
    if (p[1] >= t[0] && p[0] <= t[1]) return true;
  }
  return false;
}
function wave(f: (t: number) => number, t: Interval, top: Interval, bottom: Interval): Interval {
  // Past 2^40 radians, and for anything not finite, all that's known is the range.
  if (!(t[1] - t[0] < 2 * PI) || !(abs(t[0]) <= 2 ** 40 && abs(t[1]) <= 2 ** 40)) return [-1, 1];
  const a = trig(f, t[0]), b = trig(f, t[1]);
  return [mayReach(t, bottom) ? -1 : max(-1, min(a[0], b[0])), mayReach(t, top) ? 1 : min(1, max(a[1], b[1]))];
}
const HALF_PI: Interval = [PI_BOUNDS[0] / 2, PI_BOUNDS[1] / 2];
export const cosine = (t: Interval): Interval => wave(cos, t, [0, 0], PI_BOUNDS);
export const sine = (t: Interval): Interval => wave(sin, t, HALF_PI, neg(HALF_PI));
