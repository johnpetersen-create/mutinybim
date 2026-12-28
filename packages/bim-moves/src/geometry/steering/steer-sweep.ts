// SPDX-License-Identifier: Apache-2.0
/**
 * Continuous planar clearance for constant body twists. Every class of steering
 * hands this routine the same velocity at its reference point and one or two
 * solid footprints. As for swept-path.ts the proof is about the supplied
 * obstacles only. A separating axis must work over a CLOSED time cell, but
 * different cells and different pairs may use different axes. Neither a swept
 * AABB intersection nor a grazing pose is a collision witness.
 */
import { isSteerArray } from "./steer-shape";
import { add, mul, neg, ONE, pt, recip, scale, sqr, sub, ZERO, type I } from "./interval";
import type { SteerBody, SteerCell, SteerContact, SteerRect, SteerTwist, SweepProof, VehicleSteerInput } from "./vehicle-steer-types";

const UNIT: I = [-1, 1], HALF_PI: I = [1.5707963267948966, 1.5707963267948968];
const mag = (v: I) => Math.max(Math.abs(v[0]), Math.abs(v[1]));
const absolute = (v: I): I => [Math.max(0, v[0], -v[1]), mag(v)];
const clamp = (v: I): I => [Math.max(-1, v[0]), Math.min(1, v[1])];
const valid = (v: I) => isSteerArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && v[0] <= v[1];
const zero = (v: I) => v[0] === 0 && v[1] === 0;

/**
 * sin(u)/u and 2(1−cos u)/u², continuously extended to 0. For |u| ≤ 1
 * after the u^20 term the alternating tails are at most 1/23! and 2/24!,
 * both below 10^-21. No near-zero division, even when w straddles zero.
 */
function small(u: I): [I, I] {
  const u2 = sqr(u), tail: I = [-1e-21, 1e-21];
  let a = ONE, b = ONE;
  for (let k = 10; k >= 1; k--) {
    a = sub(ONE, mul(mul(u2, a), recip(pt(2 * k * (2 * k + 1)))));
    b = sub(ONE, mul(mul(u2, b), recip(pt((2 * k + 1) * (2 * k + 2)))));
  }
  return [add(a, tail), add(b, tail)];
}

// Reduce by a quarter-turn interval enclosing the true π/2, not a rounded
// period. The chosen integer need not be exact: we check the reduced range.
function atAngle(x: number): [I, I] {
  if (x === 0) return [ZERO, ONE];
  const k = Math.round(x / HALF_PI[0]), r = sub(pt(x), scale(k, HALF_PI));
  if (!(mag(r) <= 1)) return [UNIT, UNIT];
  const [a, b] = small(r);
  const s = clamp(mul(r, a)), c = clamp(sub(ONE, scale(0.5, mul(sqr(r), b))));
  switch ((k % 4 + 4) % 4) {
    case 0: return [s, c];
    case 1: return [c, neg(s)];
    case 2: return [neg(s), neg(c)];
    default: return [neg(c), s];
  }
}

function trig(x: I): [I, I] {
  if (!valid(x) || mag(x) > 2 ** 20 || x[1] - x[0] >= 6) return [UNIT, UNIT];
  const [s0, c0] = atAngle(x[0]);
  if (x[0] === x[1]) return [s0, c0];
  const [s1, c1] = atAngle(x[1]);
  let s: I = [Math.min(s0[0], s1[0]), Math.max(s0[1], s1[1])];
  let c: I = [Math.min(c0[0], c1[0]), Math.max(c0[1], c1[1])];
  // All interior extrema are quarter turns. Use the outward quotient to
  // retain peaks even when a boundary rounds onto a critical angle.
  const q = mul(x, recip(HALF_PI));
  for (let k = Math.ceil(q[0]); k <= q[1]; k++) {
    switch ((k % 4 + 4) % 4) {
      case 0: c = [c[0], 1]; break;
      case 1: s = [s[0], 1]; break;
      case 2: c = [-1, c[1]]; break;
      case 3: s = [-1, s[1]]; break;
    }
  }
  return [s, c];
}
export const steerSin = (angle: I): I => trig(angle)[0];
export const steerCos = (angle: I): I => trig(angle)[1];

interface Pose { x: I; y: I; yaw: I }
const initial = ({ start }: VehicleSteerInput): Pose => ({ x: pt(start.x), y: pt(start.y), yaw: pt(start.yaw) });

/**
 * exp of a constant planar body twist: integrate R(w·t) from 0 to each
 * t ∈ T. The integral has columns (a,b), (−b,a). Always start from the
 * previous segment's END POSE, never from an interval over its travel.
 */
function move(p: Pose, { vx, vy, w }: SteerTwist, t: I): Pose {
  if (zero(t)) return p;
  const u = zero(w) ? ZERO : mul(t, w);
  let a: I, b: I;
  if (zero(u)) {
    a = t; b = ZERO;
  } else if (mag(u) <= 1) {
    const [sinc, phi] = small(u);
    a = mul(t, sinc);
    b = scale(0.5, mul(mul(t, u), phi));
  } else if (w[0] > 0 || w[1] < 0) {
    const [s, c] = trig(u), inv = recip(w);
    a = mul(s, inv); b = mul(sub(ONE, c), inv);
  } else {
    // The integrands are bounded by 1, also for intervals containing a
    // stationary orientation. Conservative until the cell can be split.
    a = b = [-t[1], t[1]];
  }
  const x = sub(mul(a, vx), mul(b, vy)), y = add(mul(b, vx), mul(a, vy));
  const [s, c] = trig(p.yaw);
  return { x: add(p.x, sub(mul(c, x), mul(s, y))), y: add(p.y, add(mul(s, x), mul(c, y))), yaw: add(p.yaw, u) };
}

interface Box { id: string; x: I; y: I; hx: I; hy: I }
interface Footprint extends Box { yaw: I }
interface Placed extends Box { c: I; s: I; rx: I; ry: I }
function box({ id, rect: [l, r, b, t] }: { id: string; rect: SteerRect }): Box {
  return {
    id, x: scale(0.5, add(pt(l), pt(r))), y: scale(0.5, add(pt(b), pt(t))),
    hx: scale(0.5, sub(pt(r), pt(l))), hy: scale(0.5, sub(pt(t), pt(b))),
  };
}
const footprint = (body: SteerBody): Footprint => ({ ...box(body), yaw: body.yaw });
const support = (x: I, y: I, b: Box) => add(mul(absolute(x), b.hx), mul(absolute(y), b.hy));

function place(p: Pose, body: Footprint): Placed {
  const [s, c] = trig(add(p.yaw, body.yaw));
  return {
    ...body, c, s,
    x: add(p.x, sub(mul(c, body.x), mul(s, body.y))),
    y: add(p.y, add(mul(s, body.x), mul(c, body.y))),
    rx: support(c, s, body), ry: support(s, c, body),
  };
}

/**
 * Separating axis theorem for an oriented rectangle and a world box: project
 * centre displacement and BOTH half-extents onto the two pairs of axes.
 * One strictly positive gap proves separation throughout the cell. Four
 * strictly negative gaps at the same time prove penetration, even for a
 * cross with no embedded corners. A guard leaves room for reader rounding;
 * it never turns a possible touch into clearance.
 */
const GUARD = 1e-7; // mm
function relation(a: Placed, b: Box): "apart" | "overlap" | "unknown" {
  const dx = sub(b.x, a.x), dy = sub(b.y, a.y);
  const gx = sub(absolute(dx), add(a.rx, b.hx)), gy = sub(absolute(dy), add(a.ry, b.hy));
  if (gx[0] > GUARD || gy[0] > GUARD) return "apart";
  const fx = absolute(add(mul(a.c, dx), mul(a.s, dy)));
  const fy = absolute(sub(mul(a.c, dy), mul(a.s, dx)));
  const gu = sub(fx, add(a.hx, support(a.c, a.s, b)));
  const gv = sub(fy, add(a.hy, support(a.s, a.c, b)));
  if (gu[0] > GUARD || gv[0] > GUARD) return "apart";
  return Math.max(gx[1], gy[1], gu[1], gv[1]) < -GUARD ? "overlap" : "unknown";
}

const MAX_CELLS = 8192, MAX_DEPTH = 28, MAX_YAW_TRAVEL = 4096;
function validBox(b: { id: string; rect: SteerRect }): boolean {
  if (!b || typeof b.id !== "string" || !b.id.length || !isSteerArray(b.rect) || b.rect.length !== 4) return false;
  const [l, r, y, t] = b.rect;
  return [l, r, y, t].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) && l < r && y < t;
}
function validTwist(t: SteerTwist, first: SteerTwist): boolean {
  if (!t || !(t.duration > 0 && t.duration <= 600 && Number.isFinite(t.duration)) ||
      ![t.vx, t.vy, t.w].every(v => valid(v) && mag(v) <= 1e15) ||
      !isSteerArray(t.bodies) || !(t.bodies.length > 0 && t.bodies.length <= 2) ||
      t.bodies.length !== first.bodies.length) return false;
  const ids = new Set<string>();
  for (const [i, b] of t.bodies.entries()) {
    if (!validBox(b) || !valid(b.yaw) || mag(b.yaw) > 7 || ids.has(b.id)) return false;
    ids.add(b.id);
    // No silent teleport at a join: a change of hinge angle needs its own
    // continuous proof. The road gate normally halts before this guard.
    const prev = first.bodies[i];
    if (!prev || b.id !== prev.id || b.yaw[0] !== prev.yaw[0] || b.yaw[1] !== prev.yaw[1] ||
        b.rect.some((v: number, j: number) => v !== prev.rect[j])) return false;
  }
  return true;
}

/**
 * Recompute conservative world envelopes for displaying verified cells. Each
 * returned row corresponds to one cell, with one box per rigid footprint. This
 * drawing data isn't in the receipt and is never trusted by the proof reader.
 */
export function steerEnvelope(input: VehicleSteerInput, twists: readonly SteerTwist[], cells: readonly SteerCell[]): { id: string; rect: SteerRect }[][] {
  let p = initial(input);
  const starts = twists.map(t => {
    const start = p;
    p = move(p, t, pt(t.duration));
    return start;
  });
  return cells.map(cell => {
    const t = twists[cell.segment], start = starts[cell.segment];
    if (!t || !start) throw new Error("A display cell needs its verified segment");
    const pose = move(start, t, [cell.from, cell.to]);
    return t.bodies.map(body => {
      const a = place(pose, footprint(body));
      return { id: a.id, rect: [sub(a.x, a.rx)[0], add(a.x, a.rx)[1], sub(a.y, a.ry)[0], add(a.y, a.ry)[1]] };
    });
  });
}

/**
 * Ordered, non-overlapping (except closed endpoints) proof cells. Retain
 * only a contiguous clear prefix. A witness may lie AFTER its end: this is
 * evidence of collision, not a claim about the time of first contact.
 */
export function steerSweep(input: VehicleSteerInput, twists: readonly SteerTwist[]): SweepProof {
  const cells: SteerCell[] = [];
  const halt = (stop: SweepProof["stop"]): SweepProof => ({ cells, stop, contact: null });
  if (!input?.start || !isSteerArray(input.obstacles) || !isSteerArray(twists)) return halt("sweep-unresolved");
  if (twists.length > 64 || input.obstacles.length > 128) return halt("sweep-budget");
  const ids = new Set<string>();
  for (const o of input.obstacles) {
    if (!validBox(o) || ids.has(o.id)) return halt("sweep-unresolved");
    ids.add(o.id);
  }
  let p = initial(input), yawTravel = ZERO, visited = 0;
  const first = twists[0];
  if (!first || ![p.x, p.y, p.yaw].every(valid) ||
      mag(p.x) > 1e7 || mag(p.y) > 1e7 || mag(p.yaw) > 6) return halt("sweep-unresolved");
  const obstacles = input.obstacles.map(box);
  let unresolved = false;
  for (const [segment, t] of twists.entries()) {
    if (!validTwist(t, first)) return halt("sweep-unresolved");
    yawTravel = add(yawTravel, scale(t.duration, absolute(t.w)));
    if (!(yawTravel[1] <= MAX_YAW_TRAVEL)) return halt("sweep-budget");
    const bodies: Footprint[] = t.bodies.map(footprint);
    const pose = (time: I) => move(p, t, time);
    const append = (from: number, to: number) => cells.push({ segment, from, to, state: "clear" });
    // Each leaf must replay independently: do not inherit separation from a
    // parent (the two exponential formulas can differ in interval width).
    function candidates(from: number, to: number): Box[][] {
      const state = pose([from, to]);
      return bodies.map(b => {
        if (!obstacles.length) return [];
        const placed = place(state, b);
        return obstacles.filter(o => relation(placed, o) !== "apart");
      });
    }
    function witness(at: number, pairs: Box[][]): SteerContact | null {
      const state = pose(pt(at));
      for (const [i, b] of bodies.entries()) {
        const pair = pairs[i];
        if (!pair?.length) continue;
        const placed = place(state, b);
        const hit = pair.find(o => relation(placed, o) === "overlap");
        if (hit) return { segment, at, body: b.id, obstacle: hit.id };
      }
      return null;
    }

    function seek(from: number, to: number, depth: number): SteerContact | null {
      if (++visited > MAX_CELLS) return null;
      const possible = candidates(from, to);
      if (possible.every(a => !a.length)) {
        if (!unresolved) append(from, to);
        return null;
      }
      const mid = (from + to) / 2;
      const hit = witness(from, possible) ?? witness(mid, possible) ?? witness(to, possible);
      if (hit) {
        // Preserve useful positive progress without mistaking the witnessed
        // time for the end of safe travel. Never append a cell past a gap.
        let left = from, right = hit.at;
        for (let k = depth; !unresolved && k < MAX_DEPTH && visited < MAX_CELLS; k++) {
          const probe = (left + right) / 2;
          if (!(left < probe && probe < right)) break;
          visited++;
          if (candidates(left, probe).every(a => !a.length)) {
            append(left, probe);
            left = probe;
          } else right = probe;
        }
        return hit;
      }
      // Once a cell can't be settled, keep checking the remaining sibling
      // intervals and segments for positive witnesses, not further clearance.
      if (unresolved || depth >= MAX_DEPTH || !(from < mid && mid < to)) {
        unresolved = true;
        return null;
      }
      return seek(from, mid, depth + 1) ?? seek(mid, to, depth + 1);
    }
    const contact = seek(0, t.duration, 0);
    if (contact) return { cells, contact, stop: "contact" };
    if (visited > MAX_CELLS) return halt("sweep-budget");
    p = pose(pt(t.duration));
  }
  return halt(unresolved ? "sweep-unresolved" : null);
}
