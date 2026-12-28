// SPDX-License-Identifier: Apache-2.0
import { isSteerArray } from "./steer-shape";
import { add, mul, neg, out, pt, recip, scale, sqr, sqrtI, ZERO, type I } from "./interval";
import type { DifferentialInput, MecanumInput, SteerDerivation, SteerGate, SteerRect, SteerStop, SteerTwist, WheelRates } from "./vehicle-steer-types";

/**
 * Ideal planar, low-speed rolling only. All wheels have the declared rolling radius.
 * Differential: fixed coaxial left/right wheels. Mecanum: symmetric rectangle, ideal
 * 45° X rollers, adequate contact/traction, no longitudinal slip. The free roller
 * direction is not a second no-slip constraint. Actual slip, load transfer, torque,
 * braking, motor slew and surface friction are not established by this calculation.
 */
export const MOBILE_STEER_ASSUMPTIONS = [
  "Ideal low-speed rolling with the declared equal wheel radii and no drive-direction slip.",
  "Mecanum uses symmetric wheel centres and ideal 45-degree X rollers. Traction, roller losses and load transfer are not checked.",
  "A wheel-rate limit is a kinematic limit, not a torque, stopping-distance or traction claim.",
  "The diameter describes the chassis reference point, not the swept body or its overhang.",
] as const;

const isFinite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const positive = (n: unknown): n is number => isFinite(n) && n > 0;
const finiteI = (v: I): boolean => isFinite(v[0]) && isFinite(v[1]) && v[0] <= v[1];
const isZero = (v: I): boolean => v[0] === 0 && v[1] === 0;
const absI = (v: I): I => v[0] >= 0 ? v : v[1] <= 0 ? neg(v) : [0, Math.max(-v[0], v[1])];
const sumI = (a: I, b: I): I => isZero(a) ? b : isZero(b) ? a : add(a, b);
const mulI = (a: I, b: I): I => (isZero(a) && finiteI(b)) || (isZero(b) && finiteI(a)) ? ZERO : mul(a, b);
const whole: I = [-Infinity, Infinity];

function validRect(r: SteerRect): boolean {
  return isSteerArray(r) && r.length === 4 && r.every(isFinite) && r[0] < r[1] && r[2] < r[3];
}

function wheelTuple(v: unknown): v is WheelRates {
  if (!Array.isArray(v) || v.length !== 4) return false;
  for (let i = 0; i < 4; i++) if (!isFinite(v[i])) return false;
  return true;
}

/**
 * Error-free addition under binary64 round-to-nearest, using Knuth's TwoSum.
 * The pair represents the *real* sum of the supplied doubles, not only its
 * rounded first word. If any operation doesn't stay finite, refuse to use it.
 */
function twoSum(a: number, b: number): I | null {
  const hi = a + b;
  const bv = hi - a;
  const av = hi - bv;
  const lo = (a - av) + (b - bv);
  return isFinite(hi) && isFinite(bv) && isFinite(av) && isFinite(lo) ? [hi, lo] : null;
}

function fromSum(s: I | null): I {
  if (!s) return whole;
  return s[1] === 0 ? pt(s[0]) : out(s[0], s[0]);
}

function sumFour(a: number, b: number, c: number, d: number): I {
  const ab = twoSum(a, b), cd = twoSum(c, d);
  if (!ab || !cd) return whole;
  if (ab[0] === -cd[0] && ab[1] === -cd[1]) return ZERO;
  return sumI(fromSum(ab), fromSum(cd));
}

/** The fourth wheel can impose an incompatible constraint, not just improve an estimate. */
function compatible(rates: WheelRates): boolean | null {
  const [fl, fr, rl, rr] = rates;
  const front = twoSum(fl, fr), rear = twoSum(rl, rr);
  return front && rear ? front[0] === rear[0] && front[1] === rear[1] : null;
}

/** Constant body twist makes the reference point describe a circle when yaw is nonzero. */
function turningDiameter(vx: I, vy: I, w: I): I | null | undefined {
  if (isZero(w)) return null; // Straight or stationary, not a zero-diameter spin.
  const absW = absI(w);
  if (!(absW[0] > 0)) return undefined; // May cross zero: no finite diameter was established.
  if (isZero(vx) && isZero(vy)) return ZERO;
  const speed = isZero(vy) ? absI(vx) : isZero(vx) ? absI(vy) : sqrtI(add(sqr(vx), sqr(vy)));
  const radius = mul(scale(2, speed), recip(absW));
  return finiteI(radius) ? [Math.max(0, radius[0]), radius[1]] : undefined;
}

const wheelNames = ["fl", "fr", "rl", "rr"] as const;
type BodyCommand = { readonly vx: number; readonly vy: number; readonly w: number };
function validCommand(v: unknown): v is BodyCommand {
  if (typeof v !== "object" || v === null) return false;
  const command = v as Partial<BodyCommand>;
  return isFinite(command.vx) && isFinite(command.vy) && isFinite(command.w);
}

/** Standard X-roller inverse, +x forward, +y left, +yaw counterclockwise. */
function commandedWheelRates(command: BodyCommand, r: number, k: I): readonly I[] {
  const { vx, vy, w } = command;
  const plus = fromSum(twoSum(vx, vy)), minus = fromSum(twoSum(vx, -vy));
  const yaw = scale(w, k);
  const divR = recip(pt(r));
  return [sumI(minus, neg(yaw)), sumI(plus, yaw), sumI(plus, neg(yaw)), sumI(minus, yaw)].map((v) => mulI(v, divR));
}

function wheelGate(value: I, limit: number, component: string): SteerGate {
  if (!finiteI(value)) return { kind: "wheels", status: "not proven" };
  const magnitude = absI(value);
  if (magnitude[0] > limit) return { kind: "wheels", status: "short", value: magnitude, limit, component };
  if (magnitude[1] <= limit) return { kind: "wheels", status: "met", value: magnitude, limit, component };
  return { kind: "wheels", status: "not proven" };
}

export function deriveMobile(input: DifferentialInput | MecanumInput): SteerDerivation {
  const twists: SteerTwist[] = [];
  const gates: Array<{ segment: number; gate: SteerGate }> = [];
  const diameter: Array<I | null> = [];
  const result = (stop: SteerStop | null): SteerDerivation => ({ twists, gates, diameter, stop });
  if (!input || !validRect(input.body) || !positive(input.wheelRadius) ||
      !isSteerArray(input.program) || input.program.length === 0) return result("invalid-input");
  if (input.kind === "differential") {
    if (!positive(input.track)) return result("invalid-input");
  } else if (input.kind === "mecanum") {
    if (!(positive(input.halfLength) && positive(input.halfWidth) && wheelTuple(input.wheelLimit) &&
        input.wheelLimit.every((limit) => limit >= 0))) return result("invalid-input");
  } else return result("invalid-input");

  const r = input.wheelRadius;
  const k = input.kind === "mecanum" ? fromSum(twoSum(input.halfLength, input.halfWidth)) : ZERO;
  if (!finiteI(k)) return result("kinematics-unresolved");
  const bodies = [{ id: "chassis", rect: input.body, yaw: ZERO }] as const;
  for (let segment = 0; segment < input.program.length; segment++) {
    // Resolve one input branch at a time so untyped/malformed inputs never produce a twist.
    const step = input.program[segment];
    if (!step || !positive(step.duration)) return result("invalid-input");
    let vx: I, vy: I, w: I;
    if (input.kind === "differential") {
      if (!("left" in step && "right" in step && isFinite(step.left) && isFinite(step.right))) return result("invalid-input");
      vx = scale(r, scale(0.5, fromSum(twoSum(step.right, step.left))));
      vy = ZERO;
      w = mulI(scale(r, fromSum(twoSum(step.right, -step.left))), recip(pt(input.track)));
    } else {
      const wheels = "wheels" in step ? step.wheels : undefined;
      const command = "command" in step ? step.command : undefined;
      if (("wheels" in step) === ("command" in step)) return result("invalid-input");
      let bands: readonly I[];
      let consistent: boolean | null = true;
      if (wheelTuple(wheels)) {
        const [fl, fr, rl, rr] = wheels;
        bands = wheels.map(pt);
        consistent = compatible(wheels);
        vx = scale(r, scale(0.25, sumFour(fl, fr, rl, rr)));
        vy = scale(r, scale(0.25, sumFour(fr, rl, -fl, -rr)));
        w = mulI(scale(r, scale(0.25, sumFour(fr, rr, -fl, -rl))), recip(k));
      } else if (validCommand(command)) {
        vx = pt(command.vx);
        vy = pt(command.vy);
        w = pt(command.w);
        bands = commandedWheelRates(command, r, k);
      } else return result("invalid-input");
      let short = false, unknown = false;
      for (const [i, component] of wheelNames.entries()) {
        const band = bands[i], limit = input.wheelLimit[i];
        if (!band || limit === undefined) return result("invalid-input");
        const gate = wheelGate(band, limit, component);
        gates.push({ segment, gate });
        short ||= gate.status === "short";
        unknown ||= gate.status === "not proven";
      }
      if (short) return result("wheel-saturation");
      if (consistent === false) return result("incompatible-wheels");
      if (unknown || consistent === null) return result("kinematics-unresolved");
    }
    if (!(finiteI(vx) && finiteI(vy) && finiteI(w))) return result("kinematics-unresolved");
    const turning = turningDiameter(vx, vy, w);
    if (turning === undefined) return result("kinematics-unresolved");
    twists.push({ duration: step.duration, vx, vy, w, bodies });
    diameter.push(turning);
  }
  return result(null);
}
