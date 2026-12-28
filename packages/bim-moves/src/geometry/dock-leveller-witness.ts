// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { UnitInput } from "@permitzip/bim-units";
/** M132. Physical question binder and seam reader (no solver imports). Pair with
 * joint-graph-witness for the outward arithmetic on all closed cells.
 * Synthetic section in X,Z. Angles in degrees, geometry in metres. */
type B = readonly [number, number];
export interface DockLevellerFixture {
  liftDeg: UnitInput<"deg">;
  springNmRad: B;
  pivotMu: B;
  lipWeightN: B;
  camThroughDeg: UnitInput<"deg">;
  anchorChartEnd: number;
  footLimitN: number;
  deckSeatLimitN: number;
  lipSeatLimitN: number;
  camLimitN: number;
  depth: number;
}
const bounded = (lo: number, hi: number) => z.number().min(lo).max(hi);
const boundedBand = (lo: number, hi: number) => z.tuple([bounded(lo, hi), bounded(lo, hi)])
  .refine(([a, b]) => a <= b);
export const dockLevellerFixtureSchema = z.strictObject({
  liftDeg: bounded(1, 15), springNmRad: boundedBand(500, 1800), pivotMu: boundedBand(0, 1),
  lipWeightN: boundedBand(100, 600), camThroughDeg: bounded(0, 18), anchorChartEnd: bounded(1, 2),
  footLimitN: bounded(1, 5000), deckSeatLimitN: bounded(1, 5000), lipSeatLimitN: bounded(1, 5000),
  camLimitN: bounded(1, 5000), depth: z.number().int().min(0).max(8),
}) satisfies z.ZodType<DockLevellerFixture>;

export type DockLevellerPhase = "walk" | "transfer";
type E = number | { d: 0 } | { lash: number }
  | { op: "point"; frame: number; point: readonly [number, number, number]; axis: 0 | 2 }
  | { op: "+" | "-" | "*" | "/"; a: E; b: E }
  | { op: "sin" | "cos" | "rad" | "sqrt" | "square"; a: E };
const binary = (op: "+" | "-" | "*" | "/") => (a: E, b: E): E => ({ op, a, b });
const unary = (op: "sin" | "cos" | "rad" | "sqrt" | "square") => (a: E): E => ({ op, a });
const add = binary("+"), sub = binary("-"), mul = binary("*"), div = binary("/");
const sin = unary("sin"), cos = unary("cos"), rad = unary("rad"), root = unary("sqrt"), sq = unary("square");
const at = (frame: number, x: number, z: number, axis: 0 | 2): E => ({ op: "point", frame, point: [x, 0, z], axis });
const fit = (n: number, a: number, b: number) => Number.isFinite(n) && n >= a && n <= b;
const band = (v: B, a: number, b: number) => Array.isArray(v) && v.length === 2 && fit(v[0], a, b) && fit(v[1], v[0], b);
const row = (id: string, value: E, relation: ">" | "<=" | ">=", limit: number) => ({ id, value, relation, limit });
const L = 1.25, toe = .375, a = .0625, b = .25, centre = .1875;

/** For q descending to zero, lip angle relative to deck is -4q. Its
 * eccentric point traces the ACTUAL fixed cam profile:
 * F(q) = L e(q) + Rot(-3q) (a,b). With T=dF/dq (radians), a compressive
 * reaction along (-T.z,T.x) has moment arm (unscaled) H about the lip pin.
 * T.x>0 excludes doubled-back profiles; H>0 is transversality of this
 * contact branch and allows the point to lift the lip. No independent lip
 * driver or lookup torque. All forces act on the very same geometry. */
export function dockLevellerQuestion(f: DockLevellerFixture, phase: DockLevellerPhase, seam?: "arrival" | "settled") {
  const fields = ["liftDeg", "springNmRad", "pivotMu", "lipWeightN", "camThroughDeg", "anchorChartEnd",
    "footLimitN", "deckSeatLimitN", "lipSeatLimitN", "camLimitN", "depth"];
  if (!f || typeof f !== "object" || Array.isArray(f) || Object.keys(f).length !== fields.length ||
      !fields.every(key => Object.hasOwn(f, key)) || !fit(f.liftDeg, 1, 15) ||
      !band(f.springNmRad, 500, 1800) || !band(f.pivotMu, 0, 1) || !band(f.lipWeightN, 100, 600) ||
      !fit(f.camThroughDeg, 0, 18) || !fit(f.anchorChartEnd, 1, 2) ||
      ![f.footLimitN, f.deckSeatLimitN, f.lipSeatLimitN, f.camLimitN].every(x => fit(x, 1, 5000)) ||
      !Number.isInteger(f.depth) || !fit(f.depth, 0, 8)) throw Error("unsupported M132 input");
  const dwell = phase === "transfer", t: E = { d: 0 };
  const q = dwell ? 0 : mul(f.liftDeg, sub(1, t));
  const phi = mul(-4, q), angle = mul(-3, q), c = cos(q);
  const W: E = { lash: 0 }, k: E = { lash: 1 }, mu: E = { lash: 2 };
  const paid = seam ? Number(seam === "settled") : dwell ? sub(t, 1) : 0;
  const held = seam ? Number(seam === "arrival") : dwell ? sub(2, t) : 1;
  const rx = sub(mul(a, cos(angle)), mul(b, sin(angle)));
  const rz = add(mul(a, sin(angle)), mul(b, cos(angle)));
  const tx = sub(mul(3, rz), mul(L, sin(q))), tz = sub(mul(L, c), mul(3, rx));
  const H = mul(L, add(mul(a, sin(phi)), mul(b, cos(phi))));
  const lipMoment = mul(mul(W, centre), cos(angle));
  const scale = div(lipMoment, H);
  const camN = mul(scale, root(add(sq(tx), sq(tz))));
  // Virtual work: velocities wrt q yield potential slope
  // (960*.625 + W*L) cos(q) - 3 W*.1875 cos(3q); the cam does no work.
  // Nominal Coulomb pivot: 500 N clamping, .05 m effective radius.
  const gravity = sub(mul(add(600, mul(W, L)), c), mul(3, lipMoment));
  const spring = mul(k, rad(sub(65, q))), drag = mul(mu, 25);
  const footN = div(sub(add(spring, drag), gravity), mul(.75, c));
  // At both seats unwind the anchor from 65° to 0. Take the convex
  // combination of the arrival equilibrium and the stop-only equilibrium.
  // Contact loads are feasible, not claimed unique in a redundant support.
  const lipEnd = div(mul(W, centre), toe);
  const deckEnd = add(600, mul(sub(W, lipEnd), L)); // deck shoe at 1 m
  const metrics = {
    deckDeg: q, relativeLipDeg: phi, anchorDeg: mul(held, 65),
    deckGapM: at(0, 1, 0, 2), lipGapM: at(1, toe, 0, 2),
    followerXM: at(1, a, b, 0), followerZM: at(1, a, b, 2),
    camXN: mul(held, mul(scale, sub(0, tz))), camZN: mul(held, mul(scale, tx)),
    camN: mul(held, camN), springNm: mul(held, spring), pivotNm: mul(held, drag),
    footN: mul(held, footN), deckSeatN: mul(paid, deckEnd), lipSeatN: mul(paid, lipEnd),
  };
  // g(0)=0 for both shoes by construction. Positive derivatives on the
  // closed approach prove strictly positive gaps until BOTH seats close.
  // This avoids testing near zero with a contact epsilon.
  const guards = [row("cam profile ends °", q, "<=", f.camThroughDeg),
    ...(dwell ? [row("anchor chart ends", t, "<=", f.anchorChartEnd)] : [])];
  const require = [
    row("cam tangent X m/rad", tx, ">", 0),
    row("cam moment coefficient m²", H, ">", 0),
    row("deck gap slope m/rad", c, ">", 0),
    row("lip gap slope m/rad", sub(mul(L, c), mul(3 * toe, cos(angle))), ">", 0),
    row("deck shoe X min m", at(0, 1, 0, 0), ">=", .94),
    row("deck shoe X max m", at(0, 1, 0, 0), "<=", 1.06),
    row("lip shoe X min m", at(1, toe, 0, 0), ">=", 1.45),
    row("lip shoe X max m", at(1, toe, 0, 0), "<=", 1.75),
    row("compressive cam on walk N", camN, ">", 0),
    row("downward walk force N", footN, ">", 0),
    row("walk force limit N", metrics.footN, "<=", f.footLimitN),
    row("anchor torque Nm", metrics.springNm, "<=", 1650),
    row("cam load N", metrics.camN, "<=", f.camLimitN),
    ...(dwell ? [
      row("deck seat compression at finish N", deckEnd, ">", 0),
      row("lip seat compression at finish N", lipEnd, ">", 0),
      row("deck seat load N", metrics.deckSeatN, "<=", f.deckSeatLimitN),
      row("lip seat load N", metrics.lipSeatN, "<=", f.lipSeatLimitN),
    ] : []),
  ];
  const request = {
    motion: { kind: "box" }, graph: {
      drivers: [{ id: phase, range: (dwell ? [1, 2] : [0, 1]) as B }],
      joints: [
        { id: "deck", parent: -1, kind: "R", at: [0, 0, 0], axis: 1, q: [mul(-1, q)] },
        { id: "cam-driven lip", parent: 0, kind: "R", at: [L, 0, 0], axis: 1, q: [mul(-1, phi)] },
        { id: "torsion anchor", parent: -1, kind: "R", at: [0, 0, 0], axis: 1, q: [mul(-1, metrics.anchorDeg)] },
      ],
      seed: [], constraints: [], lash: [f.lipWeightN, f.springNmRad, f.pivotMu], guards, rows: [],
      bodies: [
        { id: "deck plate", frame: 0, shape: { kind: "box", center: [.625, 0, .02], half: [.625, .5, .02] } },
        { id: "lip plate", frame: 1, shape: { kind: "box", center: [.1875, 0, .02], half: [.1875, .5, .02] } },
        { id: "pit floor", frame: -1, shape: { kind: "box", center: [1, 0, -.3], half: [2, 1, .05] } },
      ],
      pairs: [[0, 2], [1, 2]], excludeAdjacent: false, hooks: { inflate: [], require },
      maxDepth: f.depth, maxLeaves: 64,
    },
  } as const;
  return { request, metrics };
}

export function sameDockLeveller(a: unknown, b: unknown): boolean {
  if (typeof a === "number") return Number.isFinite(a) && a === b;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (Array.isArray(a) && (keys.length !== a.length || a.length !== (b as unknown[]).length)) return false;
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) &&
    sameDockLeveller((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Direct flat-state moments independent of the solver's virtual-work
 * expression: at q=0, cam vertical = 3*.1875*W/1.25; its horizontal
 * component is -(1.25 - 3*.0625)*.1875*W/(1.25*.25).
 * Corner evaluations cross-check the outward enclosures. No solver imports. */
export function readDockLevellerSeat(f: DockLevellerFixture, seam: {
  deckGapM: B; lipGapM: B; lipSeatN: B; deckSeatN: B; camZN: B; springNm: B; footN: B;
}, settled: typeof seam) {
  const zero = (v: B) => v[0] === 0 && v[1] === 0;
  const contains = (v: B, n: number) => v[0] <= n && n <= v[1];
  return [seam, settled].every(m => zero(m.lipGapM) && zero(m.deckGapM))
    && zero(seam.lipSeatN) && zero(seam.deckSeatN) && zero(settled.camZN)
    && zero(settled.springNm) && zero(settled.footN)
    && f.lipWeightN.every(w => contains(seam.camZN, 9 * w / 20)
      && contains(settled.lipSeatN, w / 2) && contains(settled.deckSeatN, 600 + 5 * w / 8));
}
