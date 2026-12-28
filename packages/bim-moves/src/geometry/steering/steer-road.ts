// SPDX-License-Identifier: Apache-2.0
/**
 * Rigid, no-slip planar steering, not tyre dynamics. x is forward, y left; yaw is CCW.
 * Each step holds its authored angles and signed body-reference x speed. Steering can change
 * between steps under a stop-to-steer assumption. A body articulation cannot: without a proven
 * hinge-motion sweep, changing the relative bodies' yaw would skip physical intermediate poses.
 * The turn circle is the reference-point orbit, not the outside diameter of the body sweep.
 */
import { isSteerArray } from "./steer-shape";
import { PI_I, ZERO, add, mul, neg, pt, recip, scale, sqr, sqrtI, sub, type I } from "./interval";
import { steerCos, steerSin } from "./steer-sweep";
import type { RoadCrabInput, RoadHingeInput, SteerDerivation, SteerGate, SteerRect, SteerStop, SteerTwist } from "./vehicle-steer-types";

const HALF_PI_UP = PI_I[1] / 2;
const finite = (x: I): boolean => Number.isFinite(x[0]) && Number.isFinite(x[1]);
const awayZero = (x: I): boolean => x[0] > 0 || x[1] < 0;
const absI = (x: I): I => x[0] >= 0 ? x : x[1] <= 0 ? neg(x) : [0, Math.max(-x[0], x[1])];
const sqrtNonnegative = (x: I): I => { const [lo, hi] = sqrtI(x); return [Math.max(0, lo), hi]; };
const positive = (value: number): boolean => Number.isFinite(value) && value > 0;
const inSteerDomain = (value: number): boolean => Number.isFinite(value) && Math.abs(value) < Math.PI / 2;
const rectValid = (r: SteerRect): boolean => isSteerArray(r) && r.length === 4 && r.every(Number.isFinite) && r[0] < r[1] && r[2] < r[3];
const steerTan = (angle: number): I => angle === 0 ? ZERO : mul(steerSin(pt(angle)), recip(steerCos(pt(angle))));

/**
 * |wheel angle| mod pi. For x,y >= 0, vy*cos(q)-vx*sin(q) decreases on [0,pi/2].
 * A positive lower bound proves q is below every angle; a negative upper bound proves it
 * is above every angle. Bisect the two certification boundaries separately if the sign is
 * ambiguous; never contract the enclosure across an ambiguous sign.
 */
function angleMagnitude(x: I, y: I): I | null {
  if (!(x[0] > 0 || y[0] > 0)) return null; // Both components could vanish; direction not established.
  if (y[1] === 0) return ZERO;
  const upper = (a: number, b: number): number => a + (b - a) / 2;
  const sign = (q: number): I => sub(mul(y, steerCos(pt(q))), mul(x, steerSin(pt(q))));
  let lo = 0, hi = HALF_PI_UP;
  for (let i = 0; i < 45; i++) {
    const q = upper(lo, hi), d = sign(q);
    if (d[0] > 0) lo = q;
    else if (d[1] < 0) hi = q;
    else {
      let a = lo, b = q;
      for (let j = i; j < 45; j++) {
        const m = upper(a, b);
        if (sign(m)[0] > 0) a = m;
        else b = m;
      }
      lo = a;
      a = q; b = hi;
      for (let j = i; j < 45; j++) {
        const m = upper(a, b);
        if (sign(m)[1] < 0) b = m;
        else a = m;
      }
      hi = b;
      break;
    }
  }
  return [lo, hi];
}

function wheelGate(front: number, rear: number, tangents: readonly [I, I], gradient: I, track: number, limit: number): SteerGate {
  if (front === rear) {
    const value = pt(Math.abs(front));
    return { kind: "steering", status: value[0] > limit ? "short" : "met", value, limit, component: "front-left" };
  }
  // For opposite steering, the front and rear on the same side share a magnitude.
  const rearTangent = front === -rear ? tangents[0] : tangents[1];
  const wheels = [
    { component: "front-left", lateral: track, tangent: tangents[0] },
    { component: "front-right", lateral: -track, tangent: tangents[0] },
    { component: "rear-left", lateral: track, tangent: rearTangent },
    { component: "rear-right", lateral: -track, tangent: rearTangent },
  ];
  let best: SteerGate | null = null, uncertain = false;
  // Test normalized contact velocity even if the authored speed is zero. A parked wheel's
  // steering setpoint must still be physically within its stop, regardless of motion direction.
  for (const wheel of wheels) {
    const value = angleMagnitude(absI(sub(pt(1), scale(wheel.lateral, gradient))), absI(wheel.tangent));
    if (!value) { uncertain = true; continue; }
    const { component } = wheel;
    if (value[0] > limit) return { kind: "steering", status: "short", value, limit, component };
    if (value[1] > limit) { uncertain = true; continue; }
    if (!best || !("value" in best) || value[1] > best.value[1]) best = { kind: "steering", status: "met", value, limit, component };
  }
  return uncertain || !best ? { kind: "steering", status: "not proven" } : best;
}

function orbit(gradient: I, lateral: I): I {
  // From p = (-vy/w, vx/w), the ICR relative to the body origin.
  return scale(2, mul(sqrtNonnegative(add(pt(1), sqr(lateral))), recip(absI(gradient))));
}

export function deriveRoad(input: RoadCrabInput | RoadHingeInput): SteerDerivation {
  const a = input.frontAxle, b = input.rearAxle;
  const twists: SteerTwist[] = [], gates: { segment: number; gate: SteerGate }[] = [];
  const diameter: (I | null)[] = [], offtrack: (I | null)[] = [];
  const result = (stop: SteerStop | null): SteerDerivation => ({
    twists, gates, diameter, ...(input.kind === "articulated" ? { offtrack } : {}), stop,
  });
  if (input.kind !== "all-wheel" && input.kind !== "articulated") return result("invalid-input");
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 || !positive(a + b) || !isSteerArray(input.program) || !input.program.length) {
    return result("invalid-input");
  }
  const lock = input.kind === "all-wheel" ? input.steerLimit : input.hingeLimit;
  if (!positive(lock) || !inSteerDomain(lock)) return result("invalid-input");
  if (input.kind === "all-wheel") {
    if (!rectValid(input.body) || !positive(input.halfTrack)) return result("invalid-input");
  } else if (!positive(a) || !positive(b) || !rectValid(input.frontBody) || !rectValid(input.rearBody)) return result("invalid-input");

  let lastHinge: number | undefined;
  for (let segment = 0; segment < input.program.length; segment++) {
    const step = input.program[segment];
    if (!step || !positive(step.duration) || !Number.isFinite(step.speed)) return result("invalid-input");
    let gradient: I, lateral: I, steadyOffset: I | null = null;
    let bodies: SteerTwist["bodies"];
    if (input.kind === "all-wheel") {
      const move = input.program[segment];
      if (!move) return result("invalid-input");
      if (!inSteerDomain(move.front) || !inSteerDomain(move.rear) || (move.mode !== "crab" && move.mode !== "all-wheel")) return result("invalid-input");
      if (move.mode === "crab" && move.front !== move.rear) {
        gates.push({ segment, gate: { kind: "steering", status: "not proven" } });
        return result("incompatible-wheels");
      }
      const front = steerTan(move.front), rear = steerTan(move.rear);
      const length = add(pt(a), pt(b));
      gradient = move.front === move.rear ? ZERO : mul(sub(front, rear), recip(length));
      lateral = move.front === move.rear ? front : mul(add(scale(b, front), scale(a, rear)), recip(length));
      if (!finite(gradient) || !finite(lateral)) return result("kinematics-unresolved");
      const gate = wheelGate(move.front, move.rear, [front, rear], gradient, input.halfTrack, lock);
      gates.push({ segment, gate });
      if (gate.status !== "met") return result(gate.status === "short" ? "steer-stop" : "kinematics-unresolved");
      bodies = [{ id: "body", rect: input.body, yaw: ZERO }];
    } else {
      const move = input.program[segment];
      if (!move) return result("invalid-input");
      const { hinge } = move;
      if (!Number.isFinite(hinge)) return result("invalid-input");
      const value = pt(Math.abs(hinge));
      if (value[0] > lock) {
        gates.push({ segment, gate: { kind: "hinge", component: "hinge", status: "short", value, limit: lock } });
        return result("hinge-stop");
      }
      if (lastHinge !== undefined && hinge !== lastHinge) {
        gates.push({ segment, gate: { kind: "hinge", status: "not proven" } });
        return result("hinge-transition");
      }
      lastHinge = hinge;
      // The fixed axles must both have zero local lateral velocity. With alpha = rear
      // heading - front heading, v_y + a*w=0 and -v_x*sin(alpha)+v_y*cos(alpha)-b*w=0.
      const sin = hinge === 0 ? ZERO : steerSin(pt(hinge)), cos = hinge === 0 ? pt(1) : steerCos(pt(hinge));
      gradient = hinge === 0 ? ZERO : mul(neg(sin), recip(add(pt(b), scale(a, cos))));
      lateral = scale(-a, gradient);
      if (hinge !== 0) {
        // Radii (b+a*cos(alpha))/|sin(alpha)| and (a+b*cos(alpha))/|sin(alpha)|.
        // Factor their difference: |b-a|*|sin(alpha)|/(1+cos(alpha)), stable near zero.
        steadyOffset = a === b ? ZERO : mul(mul(absI(sub(pt(b), pt(a))), absI(sin)), recip(add(pt(1), cos)));
      }
      gates.push({ segment, gate: { kind: "hinge", component: "hinge", status: "met", value, limit: lock } });
      bodies = [{ id: "front", rect: input.frontBody, yaw: ZERO }, { id: "rear", rect: input.rearBody, yaw: pt(hinge) }];
    }
    const vy = scale(step.speed, lateral), w = scale(step.speed, gradient);
    const rotates = step.speed !== 0 && gradient !== ZERO;
    if (!finite(w) || !finite(vy) || (rotates && (!awayZero(w) || !awayZero(gradient)))) return result("kinematics-unresolved");
    const loop = rotates ? orbit(gradient, lateral) : null;
    if ((loop && !finite(loop)) || (steadyOffset && !finite(steadyOffset))) return result("kinematics-unresolved");
    twists.push({ duration: step.duration, vx: pt(step.speed), vy, w, bodies });
    diameter.push(loop);
    if (input.kind === "articulated") offtrack.push(rotates ? steadyOffset : null);
  }
  return result(null);
}
