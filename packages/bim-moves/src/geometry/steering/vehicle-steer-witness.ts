// SPDX-License-Identifier: Apache-2.0
/**
 * Independent planar steering witness verifier. No imports, solver calls, or
 * libm trigonometry. In particular, submitted intervals are not premises unless
 * the verification step has proved the necessary containment.
 */

type Iv = readonly [number, number];
type Pt = readonly [number, number];
type V2 = readonly [Iv, Iv];

// Only computed arrays, with their bounds already established by this reader,
// reach present. Submitted records are narrowed before access.
function present<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Missing internal steering proof value");
  return value;
}
const { isFinite: finite, isInteger } = Number;
const { min, max, abs, floor, ceil, round } = Math;
const f64 = new Float64Array(1), u64 = new BigUint64Array(f64.buffer);
function nextUp(x: number): number {
  if (Number.isNaN(x) || x === Infinity) return x;
  if (x === 0) return Number.MIN_VALUE;
  f64[0] = x;
  u64[0] = present(u64[0]) + (x > 0 ? 1n : -1n);
  return present(f64[0]);
}
const nextDown = (x: number) => -nextUp(-x);
const widen = (l: number, h: number): Iv => [nextDown(l), nextUp(h)];
const pt = (x: number): Iv => [x, x];
const ZERO: Iv = [0, 0], ONE: Iv = [1, 1], UNIT: Iv = [-1, 1];
const zero = (a: Iv) => a[0] === 0 && a[1] === 0;
const add = (a: Iv, b: Iv): Iv => zero(a) ? b : zero(b) ? a : widen(a[0] + b[0], a[1] + b[1]);
const neg = (a: Iv): Iv => [-a[1], -a[0]];
const sub = (a: Iv, b: Iv): Iv => add(a, neg(b));
function mul(a: Iv, b: Iv): Iv {
  if (zero(a) || zero(b)) return ZERO;
  if (a[0] === 1 && a[1] === 1) return b;
  if (b[0] === 1 && b[1] === 1) return a;
  const p = a[0] * b[0], q = a[0] * b[1], r = a[1] * b[0], s = a[1] * b[1];
  return widen(min(p, q, r, s), max(p, q, r, s));
}
function div(a: Iv, b: Iv): Iv {
  return b[0] > 0 || b[1] < 0 ? mul(a, widen(1 / b[1], 1 / b[0])) : [-Infinity, Infinity];
}
function sq(a: Iv): Iv {
  const l = a[0] * a[0], h = a[1] * a[1];
  return [a[0] <= 0 && a[1] >= 0 ? 0 : max(0, nextDown(min(l, h))), nextUp(max(l, h))];
}
const holds = (a: Iv, b: Iv) => a[0] <= b[0] && b[1] <= a[1];
const apart = (a: Iv, b: Iv) => a[1] < b[0] || b[1] < a[0];
const isPoint = (x: unknown): x is Pt => Array.isArray(x) && x.length === 2 && finite(x[0]) && finite(x[1]);
const isIv = (x: unknown): x is Iv => isPoint(x) && x[0] <= x[1];
const sum = (x: V2, y: V2): V2 => [add(x[0], y[0]), add(x[1], y[1])];

// The binary64 lower endpoint is the double below pi; its successor is above.
const PI: Iv = [3.141592653589793, 3.1415926535897936];
const QUARTER_TURN: Iv = [PI[0] / 2, PI[1] / 2];
const TRIG_LIMIT = 2 ** 20;
const TAYLOR_TAIL: Iv = [-(2 ** -60), 2 ** -60];

function trigReduced(x: Iv): V2 {
  // Through degree 19 (sin) and 20 (cos), evaluated with interval
  // coefficients in Horner form. At |x| <= 1 the alternating remainder
  // is <= 1/21! or 1/22!, respectively, both < 2^-60.
  const x2 = sq(x);
  let s = ONE, c = ONE;
  for (let i = 9; i >= 1; i--) s = sub(ONE, div(mul(x2, s), pt(2 * i * (2 * i + 1))));
  for (let i = 10; i >= 1; i--) c = sub(ONE, div(mul(x2, c), pt((2 * i - 1) * (2 * i))));
  return [add(mul(x, s), TAYLOR_TAIL), add(c, TAYLOR_TAIL)];
}
function trigPoint(x: number): V2 {
  if (x === 0) return [ZERO, ONE];
  if (!(abs(x) <= TRIG_LIMIT)) return [UNIT, UNIT];
  const q = round(x / QUARTER_TURN[0]), r = sub(pt(x), mul(pt(q), QUARTER_TURN));
  if (!(r[0] >= -1 && r[1] <= 1)) return [UNIT, UNIT];
  const [s, c] = trigReduced(r);
  switch (((q % 4) + 4) % 4) {
    case 0: return [s, c];
    case 1: return [c, neg(s)];
    case 2: return [neg(s), neg(c)];
    default: return [neg(c), s];
  }
}
function trig(t: Iv): V2 {
  // The steering wire format uses the full range from six radians onward.
  if (!(abs(t[0]) <= TRIG_LIMIT && abs(t[1]) <= TRIG_LIMIT && t[1] - t[0] < 6)) return [UNIT, UNIT];
  const [sl, cl] = trigPoint(t[0]), [sh, ch] = trigPoint(t[1]);
  const s = [max(-1, min(sl[0], sh[0])), min(1, max(sl[1], sh[1]))] as [number, number];
  const c = [max(-1, min(cl[0], ch[0])), min(1, max(cl[1], ch[1]))] as [number, number];
  // Divide by an enclosure of pi/2. Any critical quarter-turn k lies
  // at an integer in this quotient, including peaks at a closed endpoint.
  const q = div(t, QUARTER_TURN);
  for (let k = ceil(q[0]); k <= floor(q[1]); k++) {
    switch (((k % 4) + 4) % 4) {
      case 0: c[1] = 1; break;
      case 1: s[1] = 1; break;
      case 2: c[0] = -1; break;
      case 3: s[0] = -1; break;
    }
  }
  return [s, c];
}
function rotate(p: V2, heading: Iv): V2 {
  const [s, c] = trig(heading);
  return [sub(mul(p[0], c), mul(p[1], s)), add(mul(p[0], s), mul(p[1], c))];
}
const pointI = (p: Pt): V2 => [pt(p[0]), pt(p[1])];

/** Internal independent arithmetic for continuous hinge-transition replay. */
export const steerReplayMath = Object.freeze({ pt, add, sub, mul, div, neg, trig, rotate, apart, ZERO });


type Rect = readonly [number, number, number, number];
type Wheels = readonly [number, number, number, number];
type Obstacle = { readonly id: string; readonly rect: Rect };
type Body = Obstacle & { readonly yaw: Iv };
type Twist = { readonly duration: number; readonly vx: Iv; readonly vy: Iv; readonly w: Iv; readonly bodies: readonly Body[] };
type Pose = { readonly xy: V2; readonly yaw: Iv };
type Common = { readonly start: { readonly x: number; readonly y: number; readonly yaw: number }; readonly maxTurningDiameter: number };
type Step = { readonly duration: number };
type Road = Common & { readonly kind: "all-wheel"; readonly body: Rect; readonly frontAxle: number; readonly rearAxle: number; readonly halfTrack: number; readonly steerLimit: number; readonly program: readonly (Step & { readonly mode: "crab" | "all-wheel"; readonly speed: number; readonly front: number; readonly rear: number })[] };
type Hinge = Common & { readonly kind: "articulated"; readonly frontBody: Rect; readonly rearBody: Rect; readonly frontAxle: number; readonly rearAxle: number; readonly hingeLimit: number; readonly program: readonly (Step & { readonly speed: number; readonly hinge: number })[] };
type Diff = Common & { readonly kind: "differential"; readonly body: Rect; readonly wheelRadius: number; readonly track: number; readonly program: readonly (Step & { readonly left: number; readonly right: number })[] };
type Omni = Common & { readonly kind: "mecanum"; readonly body: Rect; readonly wheelRadius: number; readonly halfLength: number; readonly halfWidth: number; readonly wheelLimit: Wheels; readonly program: readonly (Step & ({ readonly wheels: Wheels } | { readonly command: { readonly vx: number; readonly vy: number; readonly w: number } }))[] };
type Input = Road | Hinge | Diff | Omni;
type Stop = "invalid-input" | "steer-stop" | "hinge-stop" | "hinge-transition" | "wheel-saturation" | "incompatible-wheels" | "kinematics-unresolved";
type Status = "met" | "short" | "not proven";
type GateKind = "steering" | "hinge" | "wheels";
type Gate = { readonly kind: GateKind; readonly status: "met" | "short"; readonly value: Iv; readonly limit: number; readonly component: string }
  | { readonly kind: GateKind; readonly status: "not proven" };
type GateRow = { readonly segment: number; readonly gate: Gate };
type Derived = { twists: Twist[]; gates: GateRow[]; offtrack: (Iv | null)[]; stop: Stop | null };
type RecordOf = Record<string, unknown>;

const rec = (x: unknown): x is RecordOf => x !== null && typeof x === "object" && !Array.isArray(x);
const bounded = (x: unknown, cap = 1e12): x is number => typeof x === "number" && finite(x) && abs(x) <= cap;
const positive = (x: unknown, cap = 1e12): x is number => bounded(x, cap) && x > 0;
const name = (x: unknown): x is string => typeof x === "string" && /^[a-zA-Z0-9_.-]{1,64}$/u.test(x);
const rect = (x: unknown): x is Rect => {
  if (!Array.isArray(x) || x.length !== 4) return false;
  const [l, r, b, t] = Array.from<unknown>(x);
  return bounded(l, 1e7) && bounded(r, 1e7) && bounded(b, 1e7) && bounded(t, 1e7) && l < r && b < t;
};
const wheels = (x: unknown): x is Wheels => Array.isArray(x) && x.length === 4 && x.every((n) => bounded(n, 1e5));
const withinRightAngle = (x: unknown): x is number => bounded(x, 1.5);
const chassis = (r: Rect): readonly Body[] => [{ id: "chassis", rect: r, yaw: ZERO }];
const mag = (v: Iv): Iv => v[0] >= 0 ? v : v[1] <= 0 ? neg(v) : [0, max(-v[0], v[1])];

// sqrt is only a seed: the actual enclosure is verified with outward squares.
function rootBound(x: number, lower: boolean): number {
  if (x === 0) return 0;
  if (!(x > 0 && finite(x))) return lower ? 0 : Infinity;
  let y = Math.sqrt(x);
  for (let i = 0; i < 8; i++, y = lower ? nextDown(y) : nextUp(y)) {
    const s = sq(pt(y));
    if (lower ? s[1] <= x : s[0] >= x) return y;
  }
  return lower ? 0 : Infinity;
}
const hypot = (a: Iv, b: Iv): Iv => {
  if (zero(a)) return mag(b);
  if (zero(b)) return mag(a);
  const n = add(sq(a), sq(b));
  return [rootBound(max(0, n[0]), true), rootBound(n[1], false)];
};
const tan = (angle: Iv): Iv => {
  const [s, c] = trig(angle);
  return div(s, c);
};

/** Angle of a normalized wheel velocity, by independent monotone
 * bracketing of y*cos(q)-x*sin(q), without atan or division by x. */
function absAngle(x: Iv, y: Iv): Iv | null {
  if (!(x[0] > 0 || y[0] > 0)) return null;
  if (zero(y)) return ZERO;
  if (zero(x)) return QUARTER_TURN;
  const edge = (lower: boolean): number => {
    const xx = pt(x[lower ? 1 : 0]), yy = pt(y[lower ? 0 : 1]);
    let lo = 0, hi = QUARTER_TURN[1];
    for (let j = 0; j < 51; j++) {
      const m = (lo + hi) / 2;
      if (!(m > lo && m < hi)) break;
      const [s, c] = trigPoint(m), d = sub(mul(yy, c), mul(xx, s));
      if (lower ? d[0] > 0 : !(d[1] < 0)) lo = m;
      else hi = m;
    }
    return lower ? lo : hi;
  };
  return [edge(true), edge(false)];
}
const checked = (kind: GateKind, value: Iv, limit: number, component: string): Gate =>
  value[0] > limit ? { kind, status: "short", value, limit, component } :
    value[1] <= limit ? { kind, status: "met", value, limit, component } : { kind, status: "not proven" };

const hasDurations = (xs: unknown): xs is readonly (Step & RecordOf)[] => Array.isArray(xs) && xs.length > 0 &&
  xs.length <= 64 && xs.every((k) => rec(k) && positive(k.duration, 600));
function shape(x: unknown): x is Input {
  if (!rec(x) || !rec(x.start) || !bounded(x.start.x, 1e7) || !bounded(x.start.y, 1e7) || !bounded(x.start.yaw, 6)
    || !positive(x.maxTurningDiameter, 1e8) || !hasDurations(x.program)) return false;
  const values = x.program;
  switch (x.kind) {
    case "all-wheel":
      return rect(x.body) && positive(x.frontAxle, 1e6) && positive(x.rearAxle, 1e6) && positive(x.halfTrack, 1e6) &&
        positive(x.steerLimit, 1.5) && values.every((s) => (s.mode === "crab" || s.mode === "all-wheel") &&
          bounded(s.speed, 1e5) && withinRightAngle(s.front) && withinRightAngle(s.rear));
    case "articulated":
      return rect(x.frontBody) && rect(x.rearBody) && positive(x.frontAxle, 1e6) && positive(x.rearAxle, 1e6) &&
        positive(x.hingeLimit, 1.5) && values.every((s) => bounded(s.speed, 1e5) && withinRightAngle(s.hinge));
    case "differential":
      return rect(x.body) && positive(x.wheelRadius, 1e6) && positive(x.track, 1e6) &&
        values.every((s) => bounded(s.left, 1e5) && bounded(s.right, 1e5));
    case "mecanum":
      return rect(x.body) && positive(x.wheelRadius, 1e6) && positive(x.halfLength, 1e6) && positive(x.halfWidth, 1e6) &&
        wheels(x.wheelLimit) && x.wheelLimit.every((n) => n >= 0) && values.every((s) => "wheels" in s
          ? !("command" in s) && wheels(s.wheels)
          : rec(s.command) && bounded(s.command.vx, 1e5) && bounded(s.command.vy, 1e5) && bounded(s.command.w, 1e5));
    default:
      return false;
  }
}

/** Binary64 inputs are dyadic rationals. Test a signed sum exactly, independently
 * of the solver's two-sum residual and without an arbitrary "close enough". */
function dyadic(n: number): readonly [bigint, number] {
  if (n === 0) return [0n, 0];
  f64[0] = n;
  const b = present(u64[0]);
  const e = Number((b >> 52n) & 2047n);
  const mantissa = ((1n << 52n) - 1n) & b;
  return [(b >> 63n ? -1n : 1n) * (mantissa + (e ? 1n << 52n : 0n)), (e || 1) - 1075];
}
function exactZero(ns: readonly number[]): boolean {
  const xs = ns.filter((n) => n !== 0).map(dyadic);
  if (xs.length === 0) return true;
  const e = min(...xs.map(([, p]) => p));
  return xs.reduce((total, [n, p]) => total + (n << BigInt(p - e)), 0n) === 0n;
}
function exactSum(ns: readonly number[]): Iv {
  return exactZero(ns) ? ZERO : ns.reduce((a, b) => add(a, pt(b)), ZERO);
}

const ROAD_NAMES = ["front-left", "front-right", "rear-left", "rear-right"] as const;
const WHEEL_NAMES = ["fl", "fr", "rl", "rr"] as const;
function derive(input: Input): Derived {
  const result: Derived = { twists: [], gates: [], offtrack: [], stop: null };
  const fail = (reason: Stop): Derived => ({ ...result, stop: reason });
  const axles = input.kind === "all-wheel" || input.kind === "articulated"
    ? [pt(input.frontAxle), pt(input.rearAxle)] as const : [ZERO, ZERO] as const;
  const [a, b] = axles;
  let previousHinge: number | null = null;
  for (let i = 0; i < input.program.length; i++) {
    const duration = input.program[i]?.duration;
    if (!positive(duration)) return fail("invalid-input");
    let vx: Iv, vy: Iv, w: Iv, bodies: readonly Body[], offtrack: Iv | null = null;
    switch (input.kind) {
      case "all-wheel": {
        const step = input.program[i];
        if (!step) return fail("invalid-input");
        if (!bounded(step.speed) || !withinRightAngle(step.front) || !withinRightAngle(step.rear) || (step.mode !== "crab" && step.mode !== "all-wheel")) return fail("invalid-input");
        if (step.mode === "crab" && step.front !== step.rear) {
          result.gates.push({ segment: i, gate: { kind: "steering", status: "not proven" } });
          return fail("incompatible-wheels");
        }
        const f = step.front === 0 ? ZERO : tan(pt(step.front)), r = step.rear === 0 ? ZERO : tan(pt(step.rear));
        const g = step.front === step.rear ? ZERO : div(sub(f, r), add(a, b));
        const t = add(r, mul(b, g));
        const speed = pt(step.speed);
        [vx, vy, w, bodies] = [speed, mul(speed, t), mul(speed, g), [{ id: "body", rect: input.body, yaw: ZERO }]];
        let gate: Gate;
        if (zero(g)) {
          gate = checked("steering", pt(abs(step.front)), input.steerLimit, ROAD_NAMES[0]);
        } else {
          const left = sub(ONE, mul(pt(input.halfTrack), g)), right = add(ONE, mul(pt(input.halfTrack), g));
          // Opposite setpoints have equal tangent magnitudes. Keep front first on an exact tie.
          const front = mag(f), rear = step.front === -step.rear ? front : mag(r);
          const vs = [absAngle(mag(left), front), absAngle(mag(right), front), absAngle(mag(left), rear), absAngle(mag(right), rear)];
          gate = limitGate(vs, "steering", ROAD_NAMES, vs.map(() => input.steerLimit));
        }
        result.gates.push({ segment: i, gate });
        if (gate.status !== "met") return fail(gate.status === "short" ? "steer-stop" : "kinematics-unresolved");
        break;
      }
      case "articulated": {
        const step = input.program[i];
        if (!step) return fail("invalid-input");
        if (!bounded(step.speed) || !bounded(step.hinge)) return fail("invalid-input");
        const gate = checked("hinge", pt(abs(step.hinge)), input.hingeLimit, "hinge");
        if (gate.status === "short") {
          result.gates.push({ segment: i, gate });
          return fail("hinge-stop");
        }
        if (previousHinge !== null && step.hinge !== previousHinge) {
          result.gates.push({ segment: i, gate: { kind: "hinge", status: "not proven" } });
          return fail("hinge-transition");
        }
        result.gates.push({ segment: i, gate });
        previousHinge = step.hinge;
        const alpha = pt(step.hinge), [s, c] = trig(alpha);
        const g = zero(alpha) ? ZERO : div(neg(s), add(b, mul(a, c)));
        vx = pt(step.speed);
        w = mul(vx, g);
        vy = neg(mul(a, w));
        bodies = [{ id: "front", rect: input.frontBody, yaw: ZERO }, { id: "rear", rect: input.rearBody, yaw: alpha }];
        if (!zero(w)) {
          if (!apart(w, ZERO)) return fail("kinematics-unresolved");
          // Axis no-slip gives radii (b+a*cos)/|sin| and (a+b*cos)/|sin|.
          // Their difference factors to (b−a)*sin/(1+cos), avoiding cancellation.
          offtrack = input.frontAxle === input.rearAxle ? ZERO : mag(div(mul(sub(b, a), s), add(ONE, c)));
        }
        break;
      }
      case "differential": {
        const step = input.program[i];
        if (!step) return fail("invalid-input");
        if (!bounded(step.left) || !bounded(step.right)) return fail("invalid-input");
        const r = pt(input.wheelRadius);
        vx = div(mul(r, exactSum([step.right, step.left])), pt(2));
        vy = ZERO;
        w = div(mul(r, exactSum([step.right, -step.left])), pt(input.track));
        bodies = chassis(input.body);
        break;
      }
      case "mecanum": {
        const step = input.program[i];
        if (!step) return fail("invalid-input");
        const r = pt(input.wheelRadius), k = add(pt(input.halfLength), pt(input.halfWidth));
        let rates: readonly Iv[], compatible = true;
        if ("command" in step) {
          if ("wheels" in step || !rec(step.command) || !bounded(step.command.vx) || !bounded(step.command.vy) || !bounded(step.command.w)) return fail("invalid-input");
          ({ vx, vy, w } = { vx: pt(step.command.vx), vy: pt(step.command.vy), w: pt(step.command.w) });
          const s = mul(k, w);
          // A diagonal translation leaves two wheels still. Preserve exact cancellation before widening.
          const plus = exactSum([step.command.vx, step.command.vy]), minus = exactSum([step.command.vx, -step.command.vy]);
          rates = [sub(minus, s), add(plus, s), sub(plus, s), add(minus, s)].map((n) => div(n, r));
        } else {
          if (!wheels(step.wheels)) return fail("invalid-input");
          const [fl, fr, rl, rr] = step.wheels;
          compatible = exactZero([fl, fr, -rl, -rr]);
          vx = div(mul(r, exactSum([fl, fr, rl, rr])), pt(4));
          vy = div(mul(r, exactSum([-fl, fr, rl, -rr])), pt(4));
          w = div(mul(r, exactSum([-fl, fr, -rl, rr])), mul(pt(4), k));
          rates = step.wheels.map(pt);
        }
        const gates = rates.map((r0, j) => checked("wheels", mag(r0), present(input.wheelLimit[j]), present(WHEEL_NAMES[j])));
        result.gates.push(...gates.map((gate) => ({ segment: i, gate })));
        if (gates.some((gate) => gate.status === "short")) return fail("wheel-saturation");
        if (!compatible) return fail("incompatible-wheels");
        if (gates.some((gate) => gate.status === "not proven")) return fail("kinematics-unresolved");
        bodies = chassis(input.body);
        break;
      }
    }
    if (![vx, vy, w].every(isIv) || (!zero(w) && !apart(w, ZERO))) return fail("kinematics-unresolved");
    result.twists.push({ duration, vx, vy, w, bodies });
    result.offtrack.push(offtrack);
  }
  return result;
}
function limitGate(values: readonly (Iv | null)[], kind: GateKind, names: readonly string[], limits: readonly number[]): Gate {
  for (let j = 0; j < values.length; j++) {
    const v = values[j];
    if (v && v[0] > present(limits[j])) return checked(kind, v, present(limits[j]), present(names[j]));
  }
  if (values.some((v, j) => !v || !(v[1] <= present(limits[j])))) return { kind, status: "not proven" };
  let j = 0;
  for (let i = 1; i < values.length; i++) if (present(values[i])[1] > present(values[j])[1]) j = i;
  return checked(kind, present(values[j]), present(limits[j]), present(names[j]));
}


/** Independent integral of a constant body-local twist on [0,t].  Near zero
 * use sinc and the odd (1-cos)/u series, not division or cancellation. */
function advance(p: Pose, tw: Twist, t: Iv): Pose {
  if (zero(t)) return p;
  const u = mul(tw.w, t);
  let m: Iv, n: Iv;
  if (zero(tw.w)) {
    m = t; n = ZERO;
  } else if (u[0] >= -1 && u[1] <= 1) {
    const q = sq(u);
    let sinc = ONE, cosc = ONE;
    for (let j = 9; j >= 1; j--) {
      sinc = sub(ONE, div(mul(q, sinc), pt((2 * j) * (2 * j + 1))));
      cosc = sub(ONE, div(mul(q, cosc), pt((2 * j + 1) * (2 * j + 2))));
    }
    m = mul(t, add(sinc, TAYLOR_TAIL));
    n = mul(t, add(mul(div(u, pt(2)), cosc), TAYLOR_TAIL));
  } else if (apart(tw.w, ZERO)) {
    const [su, cu] = trig(u);
    m = div(su, tw.w);
    n = div(sub(ONE, cu), tw.w);
  } else {
    // Both integrands bounded by one, without reading a near-zero inverse.
    m = [-t[1], t[1]]; n = m;
  }
  const unrotated: V2 = [sub(mul(m, tw.vx), mul(n, tw.vy)), add(mul(n, tw.vx), mul(m, tw.vy))];
  return { xy: sum(p.xy, rotate(unrotated, p.yaw)), yaw: add(p.yaw, u) };
}
type RectData = { readonly center: V2; readonly half: V2 };
function rectData(r: Rect): RectData {
  const l = pt(r[0]), h = pt(r[1]), b = pt(r[2]), t = pt(r[3]), half = pt(0.5);
  return {
    center: [mul(half, add(l, h)), mul(half, add(b, t))],
    half: [mul(half, sub(h, l)), mul(half, sub(t, b))],
  };
}
const dot = (x: V2, y: V2): Iv => add(mul(x[0], y[0]), mul(x[1], y[1]));
const minus = (x: V2, y: V2): V2 => [sub(x[0], y[0]), sub(x[1], y[1])];
function compareRectangle(p: Pose, body: RectData, localYaw: Iv, wall: RectData, seeking: "separate" | "overlap"): boolean {
  const yaw = add(p.yaw, localYaw);
  const [s, c] = trig(yaw), ac = mag(c), as = mag(s);
  const d = minus(sum(p.xy, rotate(body.center, yaw)), wall.center);
  const dU = dot(d, [c, s]), dV = dot(d, [neg(s), c]);
  const [hx, hy] = body.half, [ox, oy] = wall.half;
  const axes: readonly (readonly [Iv, Iv])[] = [
    [d[0], add(ox, add(mul(hx, ac), mul(hy, as)))],
    [d[1], add(oy, add(mul(hx, as), mul(hy, ac)))],
    [dU, add(hx, add(mul(ox, ac), mul(oy, as)))],
    [dV, add(hy, add(mul(ox, as), mul(oy, ac)))],
  ];
  // Two world axes and two body axes are a complete SAT for rectangles.
  // Contact means strictly positive overlap on all four axes at a time,
  // not equality, a possible enclosure overlap, or earliest contact.
  return seeking === "separate"
    ? axes.some(([d0, r]) => isIv(d0) && isIv(r) && mag(d0)[0] > r[1])
    : axes.every(([d0, r]) => isIv(d0) && isIv(r) && mag(d0)[1] < r[0]);
}
function footprintDiameter(result: Derived): Iv | null {
  if (result.stop) return null;
  let diameter: Iv | null = null;
  for (const tw of result.twists) {
    if (zero(tw.w)) continue;
    if (!apart(tw.w, ZERO)) return null;
    const icr: V2 = [div(neg(tw.vy), tw.w), div(tw.vx, tw.w)];
    let farL = 0, farH = 0;
    for (const body of tw.bodies) {
      const r = body.rect;
      for (const x of [r[0], r[1]]) {
        for (const y of [r[2], r[3]]) {
          const d = minus(rotate(pointI([x, y]), body.yaw), icr);
          const h = hypot(d[0], d[1]);
          if (!isIv(h)) return null;
          farL = max(farL, h[0]); farH = max(farH, h[1]);
        }
      }
    }
    const whole = mul(pt(2), [farL, farH]);
    diameter = diameter === null ? whole : [min(whole[0], diameter[0]), min(whole[1], diameter[1])];
  }
  return diameter;
}

type Cell = { readonly segment: number; readonly from: number; readonly to: number; readonly state: "clear" };
type Contact = { readonly segment: number; readonly at: number; readonly body: string; readonly obstacle: string };
const isContact = (x: unknown): x is Contact => rec(x) && bounded(x.segment) && isInteger(x.segment) &&
  bounded(x.at) && typeof x.body === "string" && typeof x.obstacle === "string";
type Verdict = "Clear" | "Blocked" | "Not proven";
type SweepStop = "sweep-unresolved" | "sweep-budget" | "contact";
type SweepValidation = { readonly ok: true; readonly clearTo: number; readonly full: boolean }
  | { readonly ok: false; readonly reason: "cell" | "contact"; readonly index?: number };

function obstaclesShape(xs: unknown): xs is readonly Obstacle[] {
  if (!Array.isArray(xs) || xs.length > 128) return false;
  const ids = new Set<string>();
  for (const x of xs) {
    if (!rec(x) || !name(x.id) || !rect(x.rect) || ids.has(x.id)) return false;
    ids.add(x.id);
  }
  return true;
}
function validateSweep(input: Input, obstacles: readonly Obstacle[], derivation: Derived, cells: readonly Cell[], contact: Contact | null): SweepValidation {
  const oo = obstacles.map(({ id, rect: r }) => ({ id, shape: rectData(r) }));
  const twists = derivation.twists;
  const bb = twists.map((tw) => tw.bodies.map(({ id, rect: r, yaw }) => ({ id, shape: rectData(r), yaw })));
  const start: Pose[] = [{ xy: pointI([input.start.x, input.start.y]), yaw: pt(input.start.yaw) }];
  const offset = [0];
  for (let j = 0; j < twists.length; j++) {
    const tw = present(twists[j]);
    start.push(advance(present(start[j]), tw, pt(tw.duration)));
    offset.push(present(offset[j]) + tw.duration);
  }
  let seg = 0, cursor = 0;
  for (let j = 0; j < cells.length; j++) {
    const cell = cells[j], tw = twists[seg];
    if (!rec(cell) || !tw || cell.state !== "clear" || cell.segment !== seg || cell.from !== cursor ||
      !bounded(cell.to) || !(cell.to > cursor && cell.to <= tw.duration)) return { ok: false, reason: "cell", index: j };
    const p = advance(present(start[seg]), tw, [cursor, cell.to]);
    if (!present(bb[seg]).every((b) => oo.every((o) => compareRectangle(p, b.shape, b.yaw, o.shape, "separate")))) return { ok: false, reason: "cell", index: j };
    cursor = cell.to;
    if (cursor === tw.duration) { seg++; cursor = 0; }
  }
  const full = seg === twists.length, clearTo = present(offset[seg]) + cursor;
  if (contact !== null) {
    if (!rec(contact) || !isInteger(contact.segment) || contact.segment < seg || contact.segment >= twists.length ||
        !bounded(contact.at) || !(contact.at >= 0 && contact.at <= present(twists[contact.segment]).duration) ||
        (contact.segment === seg && contact.at < cursor)) return { ok: false, reason: "contact" };
    const b = present(bb[contact.segment]).find((x) => x.id === contact.body), o = oo.find((x) => x.id === contact.obstacle);
    if (!b || !o) return { ok: false, reason: "contact" };
    const p = advance(present(start[contact.segment]), present(twists[contact.segment]), pt(contact.at));
    if (!compareRectangle(p, b.shape, b.yaw, o.shape, "overlap")) return { ok: false, reason: "contact" };
  }
  return { ok: true, clearTo, full };
}


function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (rec(value)) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([k, x]) => [k, sortKeys(x)]));
  return value;
}
const canonical = (value: unknown) => JSON.stringify(sortKeys(value));
const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
function sha256Hex(s: string): string {
  const msg = new TextEncoder().encode(s), n = ((msg.length + 9 + 63) >> 6) << 6, b = new Uint8Array(n);
  b.set(msg); b[msg.length] = 0x80;
  const dv = new DataView(b.buffer), bits = msg.length * 8;
  dv.setUint32(n - 8, Math.floor(bits / 2 ** 32)); dv.setUint32(n - 4, bits >>> 0);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Uint32Array(64);
  const rot = (x: number, r: number) => (x >>> r) | (x << (32 - r));
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + 4 * i);
    for (let i = 16; i < 64; i++) {
      const x = present(w[i - 15]), y = present(w[i - 2]);
      w[i] = (present(w[i - 16]) + (rot(x, 7) ^ rot(x, 18) ^ (x >>> 3)) + present(w[i - 7]) + (rot(y, 17) ^ rot(y, 19) ^ (y >>> 10))) >>> 0;
    }
    let [a, bb, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + present(K256[i]) + present(w[i])) >>> 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & bb) ^ (a & c) ^ (bb & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (present(h[0]) + a) >>> 0; h[1] = (present(h[1]) + bb) >>> 0; h[2] = (present(h[2]) + c) >>> 0; h[3] = (present(h[3]) + d) >>> 0;
    h[4] = (present(h[4]) + e) >>> 0; h[5] = (present(h[5]) + f) >>> 0; h[6] = (present(h[6]) + g) >>> 0; h[7] = (present(h[7]) + hh) >>> 0;
  }
  return h.map((x) => x.toString(16).padStart(8, "0")).join("");
}

const sha = (x: unknown) => `sha256:${sha256Hex(canonical(x))}`;
/** The witness is a JSON record, not a callable object. Cap verification input
 * before canonicalizing; cycles, sparse arrays, non-finite and untyped numbers
 * cannot enter the checker as somebody's claimed enclosure. */
function jsonShape(x: unknown): boolean {
  let budget = 100_000;
  const visit = (v: unknown, depth: number): boolean => {
    if (--budget < 0 || depth > 16) return false;
    if (typeof v === "boolean" || v === null) return true;
    if (typeof v === "number") return finite(v);
    if (typeof v === "string") return v.length <= 4096;
    if (Array.isArray(v)) {
      if (v.length > 8192) return false;
      for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i) || !visit(v[i], depth + 1)) return false;
      return true;
    }
    if (!rec(v)) return false;
    const pairs = Object.entries(v);
    return pairs.length <= 64 && pairs.every(([k, val]) => k.length <= 256 && visit(val, depth + 1));
  };
  return visit(x, 0);
}

const ASSUMES = [
  "Planar rigid rectangular footprints and exact static rectangular obstacles; no height or linked inventory claims.",
  "Piecewise constant speed programs and ideal instantaneous steering setpoints; steering actuator transitions and dynamics are not checked.",
  "Articulation is steady at one hinge angle per proved run; hinge transitions are not checked.",
  "Mecanum requires the declared X roller layout, ideal rolling in the driven direction, free rollers transverse to it, and adequate floor friction; unintended slip, forces and floor conditions are not proved.",
] as const;
type Range = readonly [0, number] | null;
export type VehicleSteerWitnessError = "shape" | "schema" | "digest" | "stale" | "travel" | "gate" | "turning" | "offtrack" | "cell" | "contact" | "prefix" | "verdict";
export type VehicleSteerWitnessCheck =
  | { readonly ok: true; readonly verdict: Verdict; readonly verifiedRange: Range; readonly clearRange: Range;
      readonly turning: Status }
  | { readonly ok: false; readonly reason: VehicleSteerWitnessError; readonly index?: number };
const reject = (reason: VehicleSteerWitnessError, index?: number): VehicleSteerWitnessCheck =>
  index === undefined ? { ok: false, reason } : { ok: false, reason, index };
const span = (n: number): Range => n > 0 ? [0, n] : null;
const isRange = (x: unknown): x is Range => x === null || (isPoint(x) && x[0] === 0 && x[1] > 0);
const sameRange = (a: Range, b: Range) => a === null || b === null ? a === b : a[1] === b[1];
const sumDuration = (steps: readonly Step[]) => steps.reduce((total, step) => total + step.duration, 0);
const sameKeys = (obj: RecordOf, names: readonly string[]) =>
  Object.keys(obj).length === names.length && names.every((k) => Object.hasOwn(obj, k));
const knownStatuses = ["met", "short", "not proven"];
const knownStops = [null, "invalid-input", "steer-stop", "hinge-stop", "hinge-transition", "wheel-saturation",
  "incompatible-wheels", "kinematics-unresolved", "sweep-unresolved", "sweep-budget", "contact"];
const knownVerdicts = ["Clear", "Blocked", "Not proven"];

/** Verify exact scene binding (when supplied), both independent kinematic and
 * continuous geometric evidence, and all four hashes. A passing check is not
 * a safety certification: it covers only the rectangle/rolling model. */
export function checkVehicleSteerWitness(witness: unknown, expectedInput?: unknown): VehicleSteerWitnessCheck {
  if (!rec(witness) || !jsonShape(witness)) return reject("shape");
  const { schema, kind, assumes, arithmetic, travel, obstacles, digest, storedDigest, travelDigest, obstacleDigest, ...unknown } = witness;
  if (Object.keys(unknown).length || schema !== "mutiny.spatial/2" || kind !== "vehicle-steer" ||
    arithmetic !== "outward-series-v1" || canonical(assumes) !== canonical(ASSUMES)) return reject("schema");
  if (!rec(travel) || !rec(obstacles)) return reject("shape");
  const { input, gates, turning, offtrack, requestedRange, verifiedRange, stop: travelStop } = travel;
  const { items, cells, contact, clearRange, verdict, stop: obstacleStop } = obstacles;
  if (!sameKeys(travel, ["input", "gates", "turning", "requestedRange", "verifiedRange", "stop", ...(offtrack === undefined ? [] : ["offtrack"])]) ||
      !sameKeys(obstacles, ["items", "cells", "contact", "clearRange", "verdict", "stop"]) ||
      !rec(input) || "obstacles" in input || !Array.isArray(gates) || gates.length > 256 ||
      !isRange(requestedRange) || !isRange(verifiedRange) || !isRange(clearRange) || !Array.isArray(cells) ||
      !rec(turning) || !sameKeys(turning, ["status", "limit", "value"]) ||
      !knownStatuses.some((x) => x === turning.status) || (turning.value !== null && !isIv(turning.value)) ||
      !knownStops.some((x) => x === travelStop) || !knownStops.some((x) => x === obstacleStop) ||
      !knownVerdicts.some((x) => x === verdict)) return reject("shape");
  if (contact !== null && (!rec(contact) || !sameKeys(contact, ["segment", "at", "body", "obstacle"]))) return reject("shape");
  const gateDec: { segment: unknown; gate: RecordOf }[] = [];
  for (const [i, row] of gates.entries()) {
    if (!rec(row) || !sameKeys(row, ["segment", "gate"]) || !rec(row.gate)) return reject("gate", i);
    const { value: _value, ...dec } = row.gate;
    gateDec.push({ segment: row.segment, gate: dec });
  }
  const declaredTravel = { input, requestedRange, verifiedRange, stop: travelStop, gates: gateDec,
    turning: { status: turning.status, limit: turning.limit } };
  const declaredObstacles = { items, clearRange, verdict, stop: obstacleStop,
    contact: contact === null ? null : { segment: contact.segment, body: contact.body, obstacle: contact.obstacle } };
  if (sha(declaredTravel) !== travelDigest || sha(declaredObstacles) !== obstacleDigest ||
    sha({ schema, kind, assumes, arithmetic, travelDigest, obstacleDigest }) !== digest ||
    sha({ schema, kind, assumes, arithmetic, travel, obstacles, travelDigest, obstacleDigest }) !== storedDigest) return reject("digest");
  if (expectedInput !== undefined && (!jsonShape(expectedInput) || canonical({ ...input, obstacles: items }) !== canonical(expectedInput))) return reject("stale");

  const requested = hasDurations(input.program) ? span(sumDuration(input.program)) : null;
  if (!sameRange(requestedRange, requested)) return reject("travel");
  const limit = positive(input.maxTurningDiameter, 1e8) ? input.maxTurningDiameter : null;
  if (turning.limit !== limit) return reject("turning");
  if (!shape(input) || !obstaclesShape(items)) {
    if (travelStop !== "invalid-input" || obstacleStop !== "invalid-input" || verifiedRange !== null ||
      gates.length || offtrack !== undefined || cells.length || contact !== null || clearRange !== null ||
      turning.status !== "not proven" || turning.value !== null || verdict !== "Not proven") return reject("travel");
    return { ok: true, verdict, verifiedRange, clearRange, turning: "not proven" };
  }
  const own = derive(input);
  const verified = span(sumDuration(own.twists));
  if (!sameRange(verified, verifiedRange) || travelStop !== own.stop) return reject("travel");
  if (gates.length !== own.gates.length) return reject("gate");
  for (const [j, known] of own.gates.entries()) {
    const row = gates[j] as GateRow, actual = known.gate, sent = row.gate;
    if (row.segment !== known.segment || sent.kind !== actual.kind) return reject("gate", j);
    if (sent.status === "not proven") {
      if (!sameKeys(sent, ["kind", "status"])) return reject("gate", j);
      continue;
    }
    if (sent.status !== actual.status ||
      !sameKeys(sent, ["kind", "status", "component", "value", "limit"]) ||
      sent.component !== actual.component || sent.limit !== actual.limit || !isIv(sent.value) || sent.value[0] < 0 ||
      !holds(sent.value, actual.value) || (sent.status === "met" ? sent.value[1] > sent.limit : sent.value[0] <= sent.limit)) return reject("gate", j);
  }
  if (input.kind === "articulated") {
    if (!Array.isArray(offtrack) || offtrack.length !== own.offtrack.length) return reject("offtrack");
    for (const [i, expected] of own.offtrack.entries()) {
      const actual: unknown = offtrack[i];
      if (expected === null ? actual !== null : (!isIv(actual) || actual[0] < 0 || !holds(actual, expected))) return reject("offtrack", i);
    }
  } else if (offtrack !== undefined) return reject("offtrack");

  if (turning.status === "not proven") {
    if (turning.value !== null) return reject("turning");
  } else {
    const expected = footprintDiameter(own);
    if (limit === null || expected === null || !isIv(turning.value) || turning.value[0] < 0 ||
      !holds(turning.value, expected) || (turning.status === "met" ? turning.value[1] > limit : turning.value[0] <= limit)) return reject("turning");
  }
  if (contact !== null && (!isContact(contact))) return reject("contact");
  const sweep = validateSweep(input, items, own, cells, contact);
  if (!sweep.ok) return reject(sweep.reason, sweep.index);
  if (!sameRange(clearRange, span(sweep.clearTo))) return reject("prefix");
  if (contact !== null) {
    if (verdict !== "Blocked" || obstacleStop !== "contact") return reject("verdict");
  } else if (verdict === "Clear") {
    if (!sweep.full || own.stop !== null || verified === null || obstacleStop !== null) return reject("verdict");
  } else {
    if (verdict !== "Not proven") return reject("verdict");
    const unknownStop: SweepStop = obstacleStop as SweepStop;
    if (sweep.full ? (own.stop === null || obstacleStop !== own.stop) :
      (unknownStop !== "sweep-unresolved" && unknownStop !== "sweep-budget")) return reject("verdict");
  }
  return { ok: true, verdict: verdict as Verdict, verifiedRange, clearRange, turning: turning.status as Status };
}


/** Public receipt-friendly view of the independent verification result. */
export function readVehicleSteerWitness(witness: unknown, expectedInput?: unknown) {
  const result = checkVehicleSteerWitness(witness, expectedInput);
  return result.ok
    ? { ...result, accepted: true, reason: "verified" } as const
    : { ...result, accepted: false } as const;
}
