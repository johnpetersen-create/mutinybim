// SPDX-License-Identifier: Apache-2.0
/**
 * M143 slew reader, reusing landed independent replay arithmetic (one IEEE
 * predecessor/successor), Taylor trig and corner projection recheck the submitted
 * coverage. Obstacle-centre/claimed-point interiors are actual contact, never an AABB hit.
 */
import { steerReplayMath } from "./vehicle-steer-witness";
import { sealSlewValue as sha, serializeSlew, snapshotSlewData, slewKeys } from "./steer-slew-data";
type Iv = readonly [number, number];
type V2 = readonly [Iv, Iv];
const { pt, add, sub, mul, div, neg, trig, rotate, apart, ZERO } = steerReplayMath;
const { isFinite: finite } = Number;
const { min, max, abs } = Math;

type Rect = readonly [number, number, number, number];
type Body = "front" | "rear";
type Obs = { readonly id: string; readonly rect: Rect };
type Leg = { readonly toRad: number; readonly durationS: number };
type Cell = { readonly leg: number; readonly fromRad: number; readonly toRad: number };
type Input = { readonly axleSpanMm: number; readonly frontBody: Rect; readonly rearBody: Rect;
  readonly hingeLimitRad: number; readonly legs: readonly Leg[] };
type Obj = Record<string, unknown>;

const assumesExpected = [
  "Planar ideal non-slip axle centers; fixed front axle at the origin, equal axle-to-hinge spans, initially straight.",
  "Gamma is front yaw minus rear yaw. Each positive-duration leg has constant hinge rate.",
  "Only declared rectangular bodies and static rectangular obstacles. No limiting actuator rates, loads, slip, turning circle, or chassis self-contact claims.",
];

const rec = (x: unknown): x is Obj => x !== null && typeof x === "object" && !Array.isArray(x);
const number = (x: unknown, cap: number): x is number => typeof x === "number" && finite(x) && abs(x) <= cap;
const rect = (x: unknown): x is Rect => {
  if (!Array.isArray(x) || x.length !== 4) return false;
  const [l, r, b, t] = Array.from<unknown>(x);
  return number(l, 1e7) && number(r, 1e7) && number(b, 1e7) && number(t, 1e7) && l < r && b < t;
};
const legs = (v: unknown): v is Leg[] => Array.isArray(v) && v.length >= 1 && v.length <= 32 &&
  v.every(l => rec(l) && slewKeys(l, ["toRad","durationS"]) && number(l.durationS, 3600) && l.durationS > 0);
const shape = (v: Obj): v is Input & Obj => slewKeys(v, ["axleSpanMm","frontBody","rearBody","hingeLimitRad","legs"]) && number(v.axleSpanMm, 1e7) && v.axleSpanMm > 0 &&
  number(v.hingeLimitRad, 1.25) && v.hingeLimitRad >= 0 && rect(v.frontBody) && rect(v.rearBody) &&
  legs(v.legs) && v.legs.every(l => number(l.toRad, 1.25));
const obstaclesOK = (v: unknown): v is Obs[] => Array.isArray(v) && v.length <= 32 &&
  v.every(o => rec(o) && slewKeys(o, ["id","rect"]) && typeof o.id === "string" && /^[\w.-]{1,64}$/u.test(o.id) && rect(o.rect)) &&
  new Set(Array.from<unknown>(v).map(o => rec(o) ? o.id : null)).size === v.length;
const same = (a: unknown, b: unknown) => serializeSlew(a) === serializeSlew(b);
const between = (n: number, a: number, b: number) => min(a, b) <= n && n <= max(a, b);
const strictlyInside = (x: Iv, a: number, b: number) => a < x[0] && x[1] < b;
const bad = (reason: "shape" | "seal" | "physics" | "receiving") => ({ ok: false, reason } as const);

function poses(x: Input, g: Iv) {
  const [s, c] = trig(mul(pt(.5), g));
  const theta = div(s, c), back = sub(theta, g);
  const h = rotate([pt(-x.axleSpanMm), ZERO], theta);
  return { h, front: theta, rear: back };
}
export function checkSlewCellSeparation(x: Input, obs: readonly Obs[], a: number, b: number): boolean {
  const p = poses(x, [min(a, b), max(a, b)]);
  for (const body of ["front", "rear"] as const) {
    const [l, r, d, u] = body === "front" ? x.frontBody : x.rearBody;
    const corners = [[l, d], [l, u], [r, d], [r, u]] as const;
    const intervals: V2[] = corners.map(([xi, yi]) => {
      const [rx, ry] = rotate([pt(xi), pt(yi)], p[body]);
      return [add(p.h[0], rx), add(p.h[1], ry)];
    });
    const span = (i: 0 | 1): Iv => [min(...intervals.map(p => p[i][0])), max(...intervals.map(p => p[i][1]))];
    const iX = span(0), iY = span(1);
    if (obs.some(({ rect: [l, r, d, u] }) => !(apart(iX, [l, r]) || apart(iY, [d, u])))) return false;
  }
  return true;
}

export function checkSlewContact(x: Input, items: readonly Obs[], c: Obj, ranges: readonly Cell[]): boolean {
  if (!number(c.leg, 32) || !Number.isInteger(c.leg) || !number(c.atRad, 1.25) || !Array.isArray(c.pointMm) ||
      c.pointMm.length !== 2 || !c.pointMm.every(q => number(q, 1e7)) ||
      (c.body !== "front" && c.body !== "rear")) return false;
  const leg = ranges[c.leg], obstacle = items.find(i => i.id === c.obstacle);
  if (!leg || !obstacle || !between(c.atRad, leg.fromRad, leg.toRad)) return false;
  const [mx, my] = c.pointMm as [number, number], [ox0, ox1, oy0, oy1] = obstacle.rect;
  if (!(ox0 < mx && mx < ox1 && oy0 < my && my < oy1)) return false;
  const p = poses(x, pt(c.atRad));
  const transformed = rotate([sub(pt(mx), p.h[0]), sub(pt(my), p.h[1])], neg(p[c.body as Body]));
  const [l, r, d, u] = c.body === "front" ? x.frontBody : x.rearBody;
  return strictlyInside(transformed[0], l, r) && strictlyInside(transformed[1], d, u);
}

export function checkSteerSlewWitness(value: unknown, options?: { readonly receiving?: unknown }) {
  try {
    value = snapshotSlewData(value);
    // The binding itself must be data. Never ask a getter which declaration
    // this receipt belongs to, or accept a declaration from a prototype.
    const field = options && Object.getOwnPropertyDescriptor(options, "receiving");
    if (!field?.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) return bad("receiving");
    const expected = snapshotSlewData(field.value as unknown);
  if (!rec(value) || !slewKeys(value, ["schema","kind","arithmetic","assumes","travel","obstacles","travelDigest","obstacleDigest","digest","storedDigest"]) ||
      value.arithmetic !== "outward-series-v1" || value.schema !== "mutiny.spatial/2" || value.kind !== "steer-slew" ||
      !same(value.assumes, assumesExpected) || !rec(value.travel) || !rec(value.obstacles)) return bad("shape");
  const w = value, travel = value.travel, o = value.obstacles;
  if (!slewKeys(travel, ["input","requestedRange","verifiedRange","hinge"]) || !slewKeys(o, ["items","verdict","stop","cells","contact"]) || !rec(travel.input) || !rec(travel.hinge) || !Array.isArray(o.cells) || o.cells.length > 2048 ||
      !(o.contact === null || rec(o.contact))) return bad("shape");
  const { schema, kind, arithmetic, assumes, travelDigest, obstacleDigest, digest, storedDigest } = w;
  const { cells: _cells, contact, ...obstacleClaim } = o;
  if (!(contact === null || rec(contact) && slewKeys(contact, ["leg","atRad","body","obstacle","pointMm"]))) return bad("shape");
  if (travelDigest !== sha(travel) ||
      obstacleDigest !== sha({ ...obstacleClaim, contact: contact ? { leg: contact.leg, body: contact.body, obstacle: contact.obstacle } : null }) ||
      digest !== sha({ schema, kind, arithmetic, assumes, travelDigest, obstacleDigest }) ||
      storedDigest !== sha({ schema, kind, arithmetic, assumes, travel, obstacles: o, travelDigest, obstacleDigest })) return bad("seal");
  const x = travel.input, items = o.items;
  if (!same(expected, { ...x, obstacles: items })) return bad("receiving");
  const requested = legs(x.legs) ? [0, x.legs.reduce((a, t) => a + t.durationS, 0)] : null;
  if (!same(requested, travel.requestedRange)) return bad("physics");
  if (!shape(x) || !obstaclesOK(items)) {
    if (o.verdict !== "not proven" || o.stop !== "unsupported-input" || o.cells.length || o.contact ||
        travel.verifiedRange !== null || !same(travel.hinge, {
          status: "not proven", limitRad: x.hingeLimitRad, maximumRad: null, firstRejectedLeg: null,
        })) return bad("physics");
    return { ok: true, verdict: "not proven", checkedRange: null } as const;
  }

  // The affine driver reaches every angle between waypoints exactly once (except
  // dwell, which is a point). Reachable travel ends on the first hard-stop crossing.
  const ranges: Cell[] = [];
  let rejected: number | null = null;
  for (let i = 0, from = 0; i < x.legs.length; i++) {
    const step = x.legs[i];
    if (!step) return bad("shape");
    const goal = step.toRad, can = abs(goal) <= x.hingeLimitRad;
    const to = can ? goal : goal > 0 ? x.hingeLimitRad : -x.hingeLimitRad;
    ranges.push({ leg: i, fromRad: from, toRad: to });
    if (!can) { rejected = i; break; }
    from = to;
  }
  const hinge = { status: rejected === null ? "met" : "short", limitRad: x.hingeLimitRad,
    maximumRad: max(...x.legs.map(l => abs(l.toRad))), firstRejectedLeg: rejected };
  if (!same(travel.hinge, hinge)) return bad("physics");

  let nextLeg = 0, cursor = 0, checkedRange: { leg: number; toRad: number } | null = null;
  for (const cell of o.cells as unknown[]) {
    const segment = ranges[nextLeg];
    if (!segment || !rec(cell) || !slewKeys(cell, ["leg","fromRad","toRad"]) || cell.leg !== nextLeg || cell.fromRad !== cursor ||
        !number(cell.toRad, 1.25) || !between(cell.toRad, cursor, segment.toRad) ||
        (cursor === cell.toRad && cursor !== segment.toRad)) return bad("physics");
    if (!checkSlewCellSeparation(x, items, cursor, cell.toRad)) return bad("physics");
    checkedRange = { leg: nextLeg, toRad: cell.toRad };
    cursor = cell.toRad;
    if (cursor === segment.toRad) { nextLeg++; cursor = ranges[nextLeg]?.fromRad ?? cursor; }
  }
  if (!same(travel.verifiedRange, checkedRange)) return bad("physics");
  const full = nextLeg === ranges.length;
  if (contact !== null) {
    if (o.verdict !== "blocked" || o.stop !== "contact" || full || !checkSlewContact(x, items, contact, ranges)) return bad("physics");
  } else if (full) {
    if (rejected === null ? o.verdict !== "clear" || o.stop !== null : o.verdict !== "not proven" || o.stop !== "hinge-stop") return bad("physics");
  } else if (o.verdict !== "not proven" || (o.stop !== "overlap-unresolved" && o.stop !== "sweep-budget")) return bad("physics");
  return { ok: true, verdict: o.verdict as "clear" | "blocked" | "not proven", checkedRange } as const;
  } catch { return bad("shape"); }
}
