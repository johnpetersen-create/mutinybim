// SPDX-License-Identifier: Apache-2.0
/**
 * Round 20 planar vehicle proof. Speed programs are piecewise constant. An outer turning circle
 * is a steady-turn capability of a declared segment, not the extent of that finite trajectory.
 * All ranges are seconds from program start; transcript cell endpoints are segment-local seconds.
 */
import { isSteerArray } from "./steer-shape";
import { canonicalJson, sha256HexOf } from "@permitzip/bim-kernel";
import { add, mul, neg, out, recip, scale, sqr, sqrtI, sub, type I } from "./interval";
import { deriveRoad } from "./steer-road";
import { deriveMobile } from "./steer-mobile";
import { steerCos, steerSin, steerSweep } from "./steer-sweep";
import type {
  SteerDerivation, SteerRect, SteerStop, SteerTwist, SweepProof, VehicleSteerInput,
} from "./vehicle-steer-types";

export const VEHICLE_STEER_ASSUMPTIONS = [
  "Planar rigid rectangular footprints and exact static rectangular obstacles; no height or linked inventory claims.",
  "Piecewise constant speed programs and ideal instantaneous steering setpoints; steering actuator transitions and dynamics are not checked.",
  "Articulation is steady at one hinge angle per proved run; hinge transitions are not checked.",
  "Mecanum requires the declared X roller layout, ideal rolling in the driven direction, free rollers transverse to it, and adequate floor friction; unintended slip, forces and floor conditions are not proved.",
] as const;

type Range = readonly [0, number] | null;
type WithoutObstacles<T> = T extends unknown ? Omit<T, "obstacles"> : never;
export interface VehicleSteerTravel {
  readonly input: WithoutObstacles<VehicleSteerInput>;
  readonly requestedRange: Range;
  readonly verifiedRange: Range;
  readonly stop: SteerStop | null;
  readonly gates: SteerDerivation["gates"];
  readonly turning: { readonly status: "met" | "short" | "not proven"; readonly limit: number | null; readonly value: I | null };
  readonly offtrack?: readonly (I | null)[];
}
export interface VehicleSteerObstacles {
  readonly items: VehicleSteerInput["obstacles"];
  readonly cells: SweepProof["cells"];
  readonly contact: SweepProof["contact"];
  readonly clearRange: Range;
  readonly verdict: "Clear" | "Blocked" | "Not proven";
  readonly stop: SteerStop | SweepProof["stop"];
}
export interface VehicleSteerWitness {
  readonly schema: "mutiny.spatial/2";
  readonly kind: "vehicle-steer";
  readonly assumes: typeof VEHICLE_STEER_ASSUMPTIONS;
  readonly arithmetic: "outward-series-v1";
  readonly travel: VehicleSteerTravel;
  readonly obstacles: VehicleSteerObstacles;
  readonly travelDigest: string;
  readonly obstacleDigest: string;
  readonly digest: string;
  readonly storedDigest: string;
}

const finite = (n: number, cap: number) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= cap;
const positive = (n: number, cap: number) => finite(n, cap) && n > 0;
const id = (s: string) => typeof s === "string" && /^[a-zA-Z0-9_.-]{1,64}$/u.test(s);
const rect = (r: SteerRect) => isSteerArray(r) && r.length === 4 &&
  r.every(n => finite(n, 1e7)) && r[0] < r[1] && r[2] < r[3];
// Array.every skips holes. A typed JS array can be sparse even before any JSON
// import; a missing wheel/obstacle/segment cannot silently become a known scene.
const dense = (xs: readonly unknown[]) => {
  for (let i = 0; i < xs.length; i++) if (!Object.hasOwn(xs, i)) return false;
  return true;
};
const rates = (r: readonly number[], cap: number) =>
  isSteerArray(r) && r.length === 4 && dense(r) && r.every(n => finite(n, cap));
const durationOK = (x: { readonly duration: number }) => !!x && positive(x.duration, 600);
const hasDurations = (xs: readonly { readonly duration: number }[]) =>
  isSteerArray(xs) && xs.length > 0 && xs.length <= 64 && dense(xs) && xs.every(durationOK);
const stopAngle = (x: number) => positive(x, 1.5);
const angle = (x: number) => finite(x, 1.5);

function valid(x: VehicleSteerInput) {
  if (!x || !hasDurations(x.program) || !x.start || !finite(x.start.x, 1e7) ||
      !finite(x.start.y, 1e7) || !finite(x.start.yaw, 6) || !positive(x.maxTurningDiameter, 1e8) ||
      !isSteerArray(x.obstacles) || x.obstacles.length > 128 || !dense(x.obstacles) ||
      !x.obstacles.every(o => !!o && id(o.id) && rect(o.rect)) ||
      new Set(x.obstacles.map(o => o.id)).size !== x.obstacles.length) return false;
  switch (x.kind) {
    case "all-wheel":
      return rect(x.body) && positive(x.frontAxle, 1e6) && positive(x.rearAxle, 1e6) &&
        positive(x.halfTrack, 1e6) && stopAngle(x.steerLimit) &&
        x.program.every(s => (s.mode === "crab" || s.mode === "all-wheel") &&
          finite(s.speed, 1e5) && angle(s.front) && angle(s.rear));
    case "articulated":
      return rect(x.frontBody) && rect(x.rearBody) && positive(x.frontAxle, 1e6) &&
        positive(x.rearAxle, 1e6) && stopAngle(x.hingeLimit) &&
        x.program.every(s => finite(s.speed, 1e5) && angle(s.hinge));
    case "differential":
      return rect(x.body) && positive(x.wheelRadius, 1e6) && positive(x.track, 1e6) &&
        x.program.every(s => finite(s.left, 1e5) && finite(s.right, 1e5));
    case "mecanum":
      return rect(x.body) && positive(x.wheelRadius, 1e6) && positive(x.halfLength, 1e6) &&
        positive(x.halfWidth, 1e6) && rates(x.wheelLimit, 1e5) && x.wheelLimit.every(n => n >= 0) &&
        x.program.every(s => "wheels" in s
          ? !("command" in s) && rates(s.wheels, 1e5)
          : !!s.command && finite(s.command.vx, 1e5) && finite(s.command.vy, 1e5) && finite(s.command.w, 1e5));
    default: return false;
  }
}

export function deriveVehicleSteer(x: VehicleSteerInput): SteerDerivation {
  if (!valid(x)) return { twists: [], gates: [], diameter: [], stop: "invalid-input" };
  return x.kind === "all-wheel" || x.kind === "articulated" ? deriveRoad(x) : deriveMobile(x);
}

/** Full steady turning circle of the outermost corner, not the reference-point orbit. */
export function steerTurningDiameter(t: SteerTwist): I | null {
  if (t.w[0] <= 0 && t.w[1] >= 0) return null;
  const icrX = mul(neg(t.vy), recip(t.w)), icrY = mul(t.vx, recip(t.w));
  let lo = 0, hi = 0;
  for (const b of t.bodies) {
    const c = steerCos(b.yaw), s = steerSin(b.yaw);
    for (const x of [b.rect[0], b.rect[1]]) {
      for (const y of [b.rect[2], b.rect[3]]) {
        const dx = sub(sub(scale(x, c), scale(y, s)), icrX);
        const dy = sub(add(scale(x, s), scale(y, c)), icrY);
        const d = scale(2, sqrtI(add(sqr(dx), sqr(dy))));
        lo = Math.max(lo, d[0]); hi = Math.max(hi, d[1]);
      }
    }
  }
  return Number.isFinite(hi) ? [lo, hi] : null;
}

const display = (i: I): I => {
  if (i[0] === i[1]) return i;
  const eps = 1e-12 * Math.max(1, Math.abs(i[0]), Math.abs(i[1]));
  const [a, b] = out(i[0] - eps, i[1] + eps);
  return [Math.max(0, a), b];
};

function turning(x: VehicleSteerInput, d: SteerDerivation): VehicleSteerTravel["turning"] {
  const limit = positive(x.maxTurningDiameter, 1e8) ? x.maxTurningDiameter : null;
  const unknown = { status: "not proven", limit, value: null } as const;
  if (limit === null || d.stop || !d.twists.length) return unknown;
  let lo = Infinity, hi = Infinity;
  for (const t of d.twists) {
    if (t.w[0] === 0 && t.w[1] === 0) continue;
    const v = steerTurningDiameter(t);
    if (!v) return unknown;
    lo = Math.min(lo, v[0]); hi = Math.min(hi, v[1]);
  }
  if (!Number.isFinite(hi)) return unknown;
  const shown = display([lo, hi]);
  if (shown[1] <= limit) return { status: "met", limit, value: shown };
  if (shown[0] > limit) return { status: "short", limit, value: shown };
  return unknown;
}

const sum = (durations: readonly { readonly duration: number }[]) =>
  durations.reduce((total, step) => total + step.duration, 0);
const sha = (x: unknown) => `sha256:${sha256HexOf(canonicalJson(x))}`;

type Unsealed = Omit<VehicleSteerWitness, "travelDigest" | "obstacleDigest" | "digest" | "storedDigest">;
export function sealVehicleSteer(w: Unsealed): VehicleSteerWitness {
  const { offtrack: _offtrack, gates, turning: t, ...rest } = w.travel;
  const gateDec = gates.map(g => {
    if (!("value" in g.gate)) return g;
    const { value: _value, ...gate } = g.gate;
    return { segment: g.segment, gate };
  });
  const { cells: _cells, contact, ...claim } = w.obstacles;
  const travelDigest = sha({ ...rest, gates: gateDec, turning: { status: t.status, limit: t.limit } });
  const obstacleDigest = sha({ ...claim, contact: contact ? { segment: contact.segment, body: contact.body, obstacle: contact.obstacle } : null });
  const { schema, kind, assumes, arithmetic } = w;
  const digest = sha({ schema, kind, assumes, arithmetic, travelDigest, obstacleDigest });
  const storedDigest = sha({ ...w, travelDigest, obstacleDigest });
  return { ...w, travelDigest, obstacleDigest, digest, storedDigest };
}

export function solveVehicleSteer(x: VehicleSteerInput): VehicleSteerWitness {
  const d = deriveVehicleSteer(x);
  const { obstacles: items, ...input } = x;
  const requestedRange = hasDurations(x.program) ? [0, sum(x.program)] as const : null;
  const verifiedRange = d.twists.length ? [0, sum(d.twists)] as const : null;
  const s: SweepProof = d.twists.length ? steerSweep(x, d.twists) : { cells: [], contact: null, stop: null };
  const last = s.cells[s.cells.length - 1];
  const clearRange = last ? [0, sum(d.twists.slice(0, last.segment)) + last.to] as const : null;
  const stop = s.stop ?? d.stop;
  const verdict = s.contact ? "Blocked" : !stop && verifiedRange && clearRange &&
    clearRange[1] === verifiedRange[1] ? "Clear" : "Not proven";
  const gates = d.gates.map(g => {
    const gate = g.gate;
    if (!("value" in gate)) return g;
    const [lo, hi] = display(gate.value);
    // Presentation widening cannot cross a requirement boundary the original enclosure proved.
    const value: I = gate.status === "met" ? [lo, Math.min(hi, gate.limit)]
      : [lo > gate.limit ? lo : gate.value[0], hi];
    return { segment: g.segment, gate: { ...gate, value } };
  });
  return sealVehicleSteer({
    schema: "mutiny.spatial/2", kind: "vehicle-steer", arithmetic: "outward-series-v1", assumes: VEHICLE_STEER_ASSUMPTIONS,
    travel: { input, requestedRange, verifiedRange, stop: d.stop, gates, turning: turning(x, d),
      ...(d.offtrack ? { offtrack: d.offtrack.map(r => r ? display(r) : null) } : {}) },
    obstacles: { items, cells: s.cells, contact: s.contact, clearRange, verdict, stop },
  });
}
