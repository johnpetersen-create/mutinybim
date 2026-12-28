// SPDX-License-Identifier: Apache-2.0
/**
 * One exact special case of articulated-loader steering (Li et al., Sensors 25(4), 1135,
 * §2.1 Eq. 1, https://doi.org/10.3390/s25041135). Fixed front axle, equal axle-to-hinge
 * spans a, initially straight; γ = front yaw minus rear yaw (opposite vehicle-steer hinge).
 * At common hinge H = -a u(θ), rear axle B = H - a u(θ-γ). Rear non-slip constraint
 * n(θ-γ)·B' = -a cos(γ) θ' - a(θ'-γ') = 0; hence θ = tan(γ/2), rear yaw θ-γ.
 * Each leg has constant authored hinge rate over its given positive duration. Clearance
 * proof uses directional γ cells: the identical closed set of poses without clock rounding.
 * This does not prove arbitrary axle motion, uneven axle spans, tire or actuator behavior.
 */
import { sealSlewValue as sha, snapshotSlewData, slewKeys } from "./steer-slew-data";
import { isSteerArray } from "./steer-shape";
import { add, mul, pt, recip, scale, sub, type I } from "./interval";
import { steerCos, steerSin } from "./steer-sweep";
import type { SteerRect } from "./vehicle-steer-types";
import { checkSlewCellSeparation, checkSlewContact } from "./steer-slew-witness";

export const STEER_SLEW_ASSUMPTIONS = Object.freeze([
  "Planar ideal non-slip axle centers; fixed front axle at the origin, equal axle-to-hinge spans, initially straight.",
  "Gamma is front yaw minus rear yaw. Each positive-duration leg has constant hinge rate.",
  "Only declared rectangular bodies and static rectangular obstacles. No limiting actuator rates, loads, slip, turning circle, or chassis self-contact claims.",
] as const);
export interface SteerSlewInput {
  readonly axleSpanMm: number;
  /** Millimetres, relative to hinge with +x forward and +y left. */
  readonly frontBody: SteerRect;
  readonly rearBody: SteerRect;
  readonly hingeLimitRad: number;
  readonly legs: readonly { readonly toRad: number; readonly durationS: number }[];
  readonly obstacles: readonly { readonly id: string; readonly rect: SteerRect }[];
}
export type SteerSlewCell = { readonly leg: number; readonly fromRad: number; readonly toRad: number };
type Contact = { readonly leg: number; readonly atRad: number; readonly body: "front" | "rear"; readonly obstacle: string; readonly pointMm: readonly [number, number] };
type Hinge = { readonly status: "met" | "short" | "not proven"; readonly limitRad: number; readonly maximumRad: number | null; readonly firstRejectedLeg: number | null };
type Outcome = "clear" | "blocked" | "not proven";
type Stop = "unsupported-input" | "hinge-stop" | "overlap-unresolved" | "sweep-budget" | "contact" | null;
type Unsealed = {
  readonly schema: "mutiny.spatial/2"; readonly kind: "steer-slew"; readonly arithmetic: "outward-series-v1"; readonly assumes: typeof STEER_SLEW_ASSUMPTIONS;
  readonly travel: { readonly input: Omit<SteerSlewInput, "obstacles">; readonly requestedRange: readonly [0, number] | null;
    readonly verifiedRange: { readonly leg: number; readonly toRad: number } | null; readonly hinge: Hinge };
  readonly obstacles: { readonly items: SteerSlewInput["obstacles"]; readonly verdict: Outcome; readonly stop: Stop;
    readonly cells: readonly SteerSlewCell[]; readonly contact: Contact | null };
};
export type SteerSlewWitness = Unsealed & { readonly travelDigest: string; readonly obstacleDigest: string; readonly digest: string; readonly storedDigest: string };

const scalar = (x: unknown, cap: number): x is number => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= cap;
const rect = (x: unknown): x is SteerRect => {
  if (!Array.isArray(x) || x.length !== 4) return false;
  const [l, r, b, t] = Array.from<unknown>(x);
  return scalar(l, 1e7) && scalar(r, 1e7) && scalar(b, 1e7) && scalar(t, 1e7) && l < r && b < t;
};
const timeline = (x: SteerSlewInput["legs"]): readonly [0, number] | null =>
  isSteerArray(x) && x.length >= 1 && x.length <= 32 && x.every(a => a && scalar(a.durationS, 3600) && a.durationS > 0)
    ? [0, x.reduce((s, a) => s + a.durationS, 0)] : null;
function supported(x: SteerSlewInput): boolean {
  return scalar(x.axleSpanMm, 1e7) && x.axleSpanMm > 0 &&
    rect(x.frontBody) && rect(x.rearBody) && scalar(x.hingeLimitRad, 1.25) && x.hingeLimitRad >= 0 &&
    !!timeline(x.legs) && x.legs.every(a => scalar(a.toRad, 1.25)) &&
    isSteerArray(x.obstacles) && x.obstacles.length <= 32 &&
    x.obstacles.every(o => o && typeof o.id === "string" && /^[\w.-]{1,64}$/u.test(o.id) && rect(o.rect)) &&
    new Set(x.obstacles.map(o => o.id)).size === x.obstacles.length;
}
const range = (a: number, b: number): I => [Math.min(a, b), Math.max(a, b)];
const apart = (a: I, b: I) => a[1] < b[0] || b[1] < a[0];
const interior = (a: I, lo: number, hi: number) => lo < a[0] && a[1] < hi;
const mid = (a: number, b: number) => (a + b) / 2;

function frames(a: number, gamma: I) {
  const half = scale(.5, gamma), theta = mul(steerSin(half), recip(steerCos(half)));
  const frontCos = steerCos(theta), frontSin = steerSin(theta), psi = sub(theta, gamma);
  return {
    x: scale(-a, frontCos), y: scale(-a, frontSin),
    front: [frontCos, frontSin] as const,
    rear: [steerCos(psi), steerSin(psi)] as const,
  };
}

function separate(x: SteerSlewInput, g: I): boolean {
  const pose = frames(x.axleSpanMm, g);
  return (["front", "rear"] as const).every(body => {
    const [c, s] = pose[body], [x0, x1, y0, y1] = body === "front" ? x.frontBody : x.rearBody;
    const dx: I = [x0, x1], dy: I = [y0, y1];
    const wx = add(pose.x, sub(mul(dx, c), mul(dy, s)));
    const wy = add(pose.y, add(mul(dx, s), mul(dy, c)));
    return x.obstacles.every(o => apart(wx, [o.rect[0], o.rect[1]]) || apart(wy, [o.rect[2], o.rect[3]]));
  });
}

function strictContact(x: SteerSlewInput, leg: number, atRad: number): Contact | null {
  const pose = frames(x.axleSpanMm, pt(atRad));
  for (const item of x.obstacles) {
    const [x0, x1, y0, y1] = item.rect;
    const mx = mid(x0, x1), my = mid(y0, y1);
    if (!(x0 < mx && mx < x1 && y0 < my && my < y1)) continue;
    const dx = sub(pt(mx), pose.x), dy = sub(pt(my), pose.y);
    for (const body of ["front", "rear"] as const) {
      const [c, s] = pose[body], [l, r, b, t] = body === "front" ? x.frontBody : x.rearBody;
      const localX = add(mul(c, dx), mul(s, dy)), localY = sub(mul(c, dy), mul(s, dx));
      if (interior(localX, l, r) && interior(localY, b, t)) return { leg, atRad, body, obstacle: item.id, pointMm: [mx, my] };
    }
  }
  return null;
}

export function sealSteerSlew(w: Unsealed): SteerSlewWitness {
  const { input, ...travelClaim } = w.travel;
  const { cells: _cells, contact, ...obstacleClaim } = w.obstacles;
  const travelDigest = sha({ input, ...travelClaim });
  const obstacleDigest = sha({ ...obstacleClaim, contact: contact ? { leg: contact.leg, body: contact.body, obstacle: contact.obstacle } : null });
  const digest = sha({ schema: w.schema, kind: w.kind, arithmetic: w.arithmetic, assumes: w.assumes, travelDigest, obstacleDigest });
  const storedDigest = sha({ ...w, travelDigest, obstacleDigest });
  return { ...w, travelDigest, obstacleDigest, digest, storedDigest };
}

export function proveSteerSlew(x: SteerSlewInput): SteerSlewWitness {
  // Evidence owns its persistent inputs; later slider changes must not mutate an issued witness.
  x = snapshotSlewData(x);
  if (!slewKeys(x, ["axleSpanMm","frontBody","rearBody","hingeLimitRad","legs","obstacles"]) ||
      !isSteerArray(x.legs) || !x.legs.every(l => slewKeys(l, ["toRad","durationS"])) ||
      !isSteerArray(x.obstacles) || !x.obstacles.every(o => slewKeys(o, ["id","rect"]))) {
    throw new TypeError("Unsupported slew input fields");
  }
  const { obstacles: items, ...input } = x;
  const cells: SteerSlewCell[] = [];
  const finish = (hinge: Hinge, stop: Stop, contact: Contact | null) => {
    const last = cells[cells.length - 1];
    return sealSteerSlew({ schema: "mutiny.spatial/2", kind: "steer-slew", arithmetic: "outward-series-v1", assumes: [...STEER_SLEW_ASSUMPTIONS],
      travel: { input, requestedRange: timeline(input.legs), verifiedRange: last ? { leg: last.leg, toRad: last.toRad } : null, hinge },
      obstacles: { items, verdict: contact ? "blocked" : stop === null ? "clear" : "not proven", stop, cells, contact } });
  };
  if (!supported(x)) return finish({ status: "not proven", limitRad: x.hingeLimitRad, maximumRad: null, firstRejectedLeg: null }, "unsupported-input", null);
  const index = x.legs.findIndex(l => Math.abs(l.toRad) > x.hingeLimitRad);
  const hinge: Hinge = { status: index < 0 ? "met" : "short", limitRad: x.hingeLimitRad,
    maximumRad: Math.max(...x.legs.map(l => Math.abs(l.toRad))), firstRejectedLeg: index < 0 ? null : index };
  const reachable: SteerSlewCell[] = [];
  for (let leg = 0, fromRad = 0; leg < x.legs.length; leg++) {
    const step = x.legs[leg];
    if (step === undefined) throw new Error("Missing admitted slew leg");
    const demand = step.toRad;
    const toRad = Math.min(x.hingeLimitRad, Math.max(-x.hingeLimitRad, demand));
    reachable.push({ leg, fromRad, toRad });
    if (toRad !== demand) break;
    fromRad = toRad;
  }
  let probeBudget = 2048, exhausted = false;
  const split = (cell: SteerSlewCell, depth: number): boolean => {
    if (--probeBudget < 0) { exhausted = true; return false; }
    if (separate(x, range(cell.fromRad, cell.toRad)) && checkSlewCellSeparation(x, items, cell.fromRad, cell.toRad)) { cells.push(cell); return true; }
    const m = mid(cell.fromRad, cell.toRad);
    if (depth >= 16 || m === cell.fromRad || m === cell.toRad) return false;
    return split({ ...cell, toRad: m }, depth + 1) && split({ ...cell, fromRad: m }, depth + 1);
  };
  if (reachable.every(cell => split(cell, 0))) return finish(hinge, index < 0 ? null : "hinge-stop", null);
  // A distinct strict witness may exist after an unresolved interval; no earliest-contact claim.
  // A sample is never evidence for clearance.
  for (const leg of reachable) {
    for (let i = 0; i <= 32; i++) {
      const q = i === 32 ? leg.toRad : leg.fromRad + (leg.toRad - leg.fromRad) * i / 32;
      const g = range(leg.fromRad, leg.toRad);
      if (q < g[0] || q > g[1]) continue;
      const c = strictContact(x, leg.leg, q);
      if (c && checkSlewContact(x, items, c, reachable)) return finish(hinge, "contact", c);
    }
  }
  return finish(hinge, exhausted ? "sweep-budget" : "overlap-unresolved", null);
}

const base: SteerSlewInput = {
  axleSpanMm: 500, frontBody: [0, 1600, -50, 50], rearBody: [-850, 0, -50, 50], hingeLimitRad: .61,
  legs: [{ toRad: .5235987755982988, durationS: 2 }, { toRad: 0, durationS: 2 }], obstacles: [],
};
export const STEER_SLEW_PRESETS = {
  met: base,
  short: { ...base, obstacles: [{ id: "post", rect: [954.316, 974.316, 254.754, 274.754] }] },
  unknown: { ...base, obstacles: [{ id: "grazing", rect: [980, 1010, 50, 70] }], legs: [{ toRad: 0, durationS: 2 }] },
  stopShort: { ...base, hingeLimitRad: .4363323129985824 },
} as const satisfies Record<string, SteerSlewInput>;
