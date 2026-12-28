/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel — joint evidence must replay without installed add-ons.
// Mechanisms as data: a wheel, a stage lift and a bent tube, each a plain
// GraphRequest from joint-graph-fixtures.ts. No solver code changes. Every
// answer is replayed from JSON against an independently built request.
import { sampleGraph, solveGraph } from "../src/geometry/joint-graph";
import { evaluateGraph, readGraph, type GraphRequest, type GraphTree, type GraphWitness, type Leaf3, type Shape3 } from "../src/geometry/joint-graph-witness";
import { COLUMN, COLUMN_NORTH_M, LIFT, TUBE, WHEEL, bentTube, stageLift, toDisplay, wheel, wheelCases } from "./joint-graph-fixtures";

type V3 = [number, number, number];
const deg = Math.PI / 180;

/** Solve, then replay a JSON copy against a separately built expected request. */
function prove(make: () => GraphRequest): GraphWitness {
  const w = solveGraph(make());
  const read = readGraph(JSON.parse(JSON.stringify(w)), make());
  expect(read).toMatchObject({ status: "ok", summary: w.summary, unpaired: [] });
  return w;
}
function leaves(t: GraphTree): Leaf3[] { return "split" in t ? [...leaves(t.left), ...leaves(t.right)] : [t]; }
function contactOf(w: GraphWitness) {
  const hit = w.proof.flatMap(leaves).find(l => l.contact);
  expect(hit?.contact).toBeDefined();
  return hit!.contact!;
}
/** World poses as plain floats (interval midpoints) at one driver setting. */
function poses(q: GraphRequest, drivers: readonly number[]) {
  const s = evaluateGraph(q.graph, drivers.map(v => [v, v] as const), []);
  return s.frames.map(f => ({
    r: f.r.map(row => row.map(c => c.v[0] / 2 + c.v[1] / 2)),
    t: f.t.map(c => c.v[0] / 2 + c.v[1] / 2) as V3,
  }));
}
const I3 = { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] as V3 };
const toWorld = (f: typeof I3, v: readonly number[]): V3 =>
  [0, 1, 2].map(i => f.t[i]! + f.r[i]!.reduce((s, x, j) => s + x * v[j]!, 0)) as V3;
const toLocal = (f: typeof I3, v: readonly number[]): V3 =>
  [0, 1, 2].map(j => [0, 1, 2].reduce((s, i) => s + f.r[i]![j]! * (v[i]! - f.t[i]!), 0)) as V3;
function strictlyInside(shape: Shape3, p: V3) {
  if (shape.kind === "box") return p.every((v, i) => Math.abs(v - shape.center[i]!) < shape.half[i]!);
  if (shape.kind !== "capsule") throw Error("test helper handles boxes and capsules");
  const u = shape.b.map((v, i) => v - shape.a[i]!), w = p.map((v, i) => v - shape.a[i]!);
  const t = Math.max(0, Math.min(1, u.reduce((s, x, i) => s + x * w[i]!, 0) / u.reduce((s, x) => s + x * x, 0)));
  return Math.hypot(...w.map((v, i) => v - t * u[i]!)) < shape.radius;
}
/** Independent float check of a reported hit: the point is inside both bodies at the pin. */
function checkContact(q: GraphRequest, w: GraphWitness) {
  const c = contactOf(w), g = q.graph, [ia, ib] = g.pairs[c.pair]!, a = g.bodies[ia]!, b = g.bodies[ib]!;
  expect(c.pin).toBeDefined();
  const f = poses(q, c.pin!), fa = a.frame < 0 ? I3 : f[a.frame]!, fb = b.frame < 0 ? I3 : f[b.frame]!;
  const world = toWorld(fa, c.point);
  expect(strictlyInside(a.shape, [...c.point] as V3)).toBe(true);
  expect(strictlyInside(b.shape, toLocal(fb, world))).toBe(true);
  return { pair: [a.id, b.id], pin: c.pin!, local: c.point, world };
}
const overlap = (c1: readonly number[], h1: readonly number[], c2: readonly number[], h2: readonly number[]) =>
  c1.map((v, i) => h1[i]! + h2[i]! - Math.abs(v - c2[i]!));
const near = (a: readonly number[], b: readonly number[], tol = 1e-9) =>
  a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThanOrEqual(tol));

// ---------------------------------------------------------------------------
describe.each([1, 12] as const)("holiday wheel, %i cabin(s)", count => {
  it("start and end stops are clear for the declared pairs", () => {
    for (const make of [wheelCases.start, wheelCases.end]) {
      const w = prove(() => make(count));
      expect(w.summary).toMatchObject({ verdict: "clear", stop: null, failure: null, prefix: 1 });
    }
  });
  it("the 0–30° step is blocked, with the hit Cabin 01 over the crate", () => {
    const q = () => wheelCases.step(count), w = prove(q);
    expect(w.summary).toMatchObject({ verdict: "blocked", stop: "contact", failure: "Cabin 01 / Market crate", prefix: 0 });
    const hit = checkContact(q(), w);
    expect(hit.pin[0]).toBeGreaterThan(0);
    expect(hit.pin[0]).toBeLessThan(30);
  });
  it("near (crate at north 1.2, full turn) is blocked with a replayable hit", () => {
    const q = () => wheelCases.near(count), w = prove(q);
    expect(w.summary).toMatchObject({ verdict: "blocked", stop: "contact" });
    expect(w.summary.failure).toMatch(/^Cabin \d\d \/ Market crate$/);
    checkContact(q(), w);
  });
  it("away (crate at north 4, full turn) is clear for the declared pairs only", () => {
    const w = prove(() => wheelCases.away(count));
    expect(w.summary).toMatchObject({ verdict: "clear", verified: [[0, 360]] });
    expect(w.request.graph.pairs).toHaveLength(count);
  });
  it("limited (depth zero) is still decided by a direct, verified hit", () => {
    const q = () => wheelCases.limited(count), w = prove(q);
    expect(w.summary).toMatchObject({ verdict: "blocked", stop: "contact", failure: "Cabin 01 / Market crate", leaves: 1 });
    checkContact(q(), w);
  });
});

describe("wheel geometry", () => {
  const { radiusM: r } = WHEEL, centre = (a: number): V3 => [r * Math.sin(a * deg), 0, 11.75 - r * Math.cos(a * deg)];
  it("at 15° Cabin 01 sits at [10 sin 15°, 0, 11.75 − 10 cos 15°]; endpoints miss the crate", () => {
    const q = wheelCases.step(12), w = solveGraph(q), mid = sampleGraph(w, 0.5);
    expect(mid.drivers).toEqual([15]);
    near(mid.origins[1]!, centre(15));
    // Beyond the verified prefix: an illustration of the hit, never evidence.
    expect(mid.known).toBe(false);
    const crate = q.graph.bodies[12]!.shape as Extract<Shape3, { kind: "box" }>;
    const hits = (a: number) => overlap(poses(q, [a])[1]!.t, WHEEL.cabinHalfM, crate.center, crate.half).every(v => v > 0);
    expect([hits(0), hits(15), hits(30)]).toEqual([false, true, false]);
  });
  it("near: overlap at 15° is 1.5 m east, 0.27 m north, 1.289 m up", () => {
    const q = wheelCases.near(1), crate = q.graph.bodies[1]!.shape as Extract<Shape3, { kind: "box" }>;
    const o = overlap(poses(q, [15])[1]!.t, WHEEL.cabinHalfM, crate.center, crate.half);
    near(o, [1.5, 0.82 + 0.65 - 1.2, 0.88 + 1.25 - (10.5 - 10 * Math.cos(15 * deg))], 1e-12);
  });
  it("centre/half conversion moves crate bounds by at most a few ulps, far from any tangency", () => {
    const x = r * Math.sin(Math.PI / 12), worst: number[] = [];
    for (const n of [0, 1.2, 4]) {
      const lo = [x - 0.6, n - 0.65, 0], hi = [x + 0.6, n + 0.65, 2.5], box = wheel(n).graph.bodies[12]!.shape as Extract<Shape3, { kind: "box" }>;
      worst.push(...lo.map((v, i) => Math.abs(box.center[i]! - box.half[i]! - v)), ...hi.map((v, i) => Math.abs(box.center[i]! + box.half[i]! - v)));
    }
    expect(Math.max(...worst)).toBeLessThanOrEqual(4.5e-16);
    expect(Math.max(...worst)).toBeGreaterThan(0); // measured: 1.1e-16 at north 1.2, 4.4e-16 at north 4
    // Smallest decided separations: stops at 0°/30° (east) and away (north) are metres, not ulps.
    const q0 = wheel(0), crate = q0.graph.bodies[12]!.shape as Extract<Shape3, { kind: "box" }>;
    expect(-overlap(poses(q0, [0])[1]!.t, WHEEL.cabinHalfM, crate.center, crate.half)[0]!).toBeGreaterThan(1);
    expect(-overlap(poses(q0, [30])[1]!.t, WHEEL.cabinHalfM, crate.center, crate.half)[0]!).toBeGreaterThan(0.5);
    expect(4 - 0.65 - 0.82).toBeGreaterThan(2.5);
  });
  it("display seam: [east, up, −north], upright cabins 30° apart, distinct angles at 0/360", () => {
    const q = wheelCases.away(12), w = solveGraph(q);
    const display = (a: number) => {
      const s = sampleGraph(w, a / 360);
      expect(s.known).toBe(true);
      return { angleDeg: s.drivers[0]!, cabins: s.origins.slice(1).map((o, i) => ({ id: q.graph.bodies[i]!.id, centerM: toDisplay(o) })) };
    };
    const at = (a: number) => [r * Math.sin(a * deg), 11.75 - r * Math.cos(a * deg), 0];
    near(display(0).cabins[0]!.centerM, [0, 1.75, 0]);
    near(display(90).cabins[0]!.centerM, [10, 11.75, 0]);
    for (const a of [0, 15, 30, 90, 360]) {
      const pose = display(a);
      expect(pose.cabins.map(c => c.id)).toEqual(Array.from({ length: 12 }, (_, i) => "Cabin " + String(i + 1).padStart(2, "0")));
      pose.cabins.forEach((c, i) => near(c.centerM, at(a + 30 * i)));
      poses(q, [a]).slice(1).forEach(f => expect(f.r).toEqual(I3.r));
    }
    const [zero, full] = [display(0), display(360)];
    expect(zero.angleDeg).toBe(0);
    expect(full.angleDeg).toBe(360);
    zero.cabins.forEach((c, i) => near(c.centerM, full.cabins[i]!.centerM));
  });
  it("sense: axle factor −1 sends Cabin 01 east as the wheel angle grows; +1 sends it west", () => {
    expect(WHEEL.axleFactor).toBe(-1);
    const q = wheel(4), flipped: GraphRequest = { ...q, graph: { ...q.graph,
      joints: q.graph.joints.map((j, i) => i ? j : { ...j, q: [{ op: "*" as const, a: 1, b: { d: 0 } }] }) } };
    near(poses(q, [90])[1]!.t, [10, 0, 11.75]);
    near(poses(flipped, [90])[1]!.t, [-10, 0, 11.75]);
  });
});

// ---------------------------------------------------------------------------
describe("stage lift", () => {
  it("1.32 → 5.34 m is blocked before parking the brace and clear after, same travel", () => {
    const before = prove(() => stageLift(false)), after = prove(() => stageLift(true));
    expect(before.request.graph.drivers).toEqual(after.request.graph.drivers);
    expect(before.request.graph.drivers[0]!.range).toEqual([LIFT.lowM, LIFT.highM]);
    expect(before.summary).toMatchObject({ verdict: "blocked", stop: "contact", failure: "Lighting bar / Transport brace" });
    checkContact(stageLift(false), before);
    expect(after.summary).toMatchObject({ verdict: "clear", verified: [[LIFT.lowM, LIFT.highM]] });
  });
});

// ---------------------------------------------------------------------------
// Bent tube: an independent 2D float model of the same geometry (the column
// spans the tube's height), used to cross-check the solver, never as evidence.
function tubeGap(swingDeg: number, columnNorthM: number, tailLegM: number) {
  const th = swingDeg * deg, [px, py] = TUBE.pivot;
  const bend: [number, number] = [px + TUBE.clampLegM * Math.cos(th), py + TUBE.clampLegM * Math.sin(th)];
  const tb = th + TUBE.bendDeg * deg, tip: [number, number] = [bend[0] + tailLegM * Math.cos(tb), bend[1] + tailLegM * Math.sin(tb)];
  const lo = [COLUMN.eastM - COLUMN.halfM[0], columnNorthM - COLUMN.halfM[1]], hi = [COLUMN.eastM + COLUMN.halfM[0], columnNorthM + COLUMN.halfM[1]];
  const segRect = (a: readonly number[], b: readonly number[]) => {
    let t0 = 0, t1 = 1; // Liang–Barsky: does the segment enter the rectangle?
    for (let i = 0; i < 2; i++) {
      const d = b[i]! - a[i]!;
      for (const [p, q] of [[-d, a[i]! - lo[i]!], [d, hi[i]! - a[i]!]] as const) {
        if (p === 0) { if (q < 0) t0 = 2; } else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
      }
    }
    if (t0 <= t1) return 0;
    const ptSeg = (c: readonly number[]) => {
      const u = [b[0]! - a[0]!, b[1]! - a[1]!], t = Math.max(0, Math.min(1, ((c[0]! - a[0]!) * u[0]! + (c[1]! - a[1]!) * u[1]!) / (u[0]! ** 2 + u[1]! ** 2)));
      return Math.hypot(c[0]! - a[0]! - t * u[0]!, c[1]! - a[1]! - t * u[1]!);
    };
    const ptRect = (c: readonly number[]) => Math.hypot(Math.max(lo[0]! - c[0]!, 0, c[0]! - hi[0]!), Math.max(lo[1]! - c[1]!, 0, c[1]! - hi[1]!));
    return Math.min(ptRect(a), ptRect(b), ...[[lo[0]!, lo[1]!], [lo[0]!, hi[1]!], [hi[0]!, lo[1]!], [hi[0]!, hi[1]!]].map(ptSeg));
  };
  return Math.min(segRect([px, py], bend), segRect(bend, tip)) - TUBE.odM / 2;
}
/** First swing angle (0.01° grid) at which the float model touches, or null. */
function firstTouch(columnNorthM: number, tailLegM: number) {
  for (let k = 0; k <= 9000; k++) if (tubeGap(k / 100, columnNorthM, tailLegM) <= 0) return k / 100;
  return null;
}
const MOVED_COLUMN_NORTH_M = 2.3, LONG_TAIL_M = 2.6, UNWITNESSED_TAIL_M = 1.8;

describe("bent tube tail past a column (synthetic, metres)", () => {
  it("(a) both single-angle stops are clear", () => {
    for (const a of TUBE.swingDeg) {
      const w = prove(() => bentTube({ range: [a, a] }));
      expect(w.summary).toMatchObject({ verdict: "clear", verified: [[a, a]] });
      expect(tubeGap(a, COLUMN_NORTH_M, TUBE.tailLegM)).toBeGreaterThan(0.1);
    }
  });
  it("(b) the continuous 0–90° sweep between them is blocked mid-sweep by the tail", () => {
    const w = prove(() => bentTube());
    expect(w.summary).toMatchObject({ verdict: "blocked", stop: "contact", failure: "Tail leg / Column", prefix: 0 });
    const hit = checkContact(bentTube(), w);
    // Measured with the donor: pin 45°, point at the tail's midpoint [0.5, 0, 0]
    // in the tail frame, i.e. about [0.931, 1.544, 1.0] in world east/north/up.
    expect(hit.pin[0]).toBeGreaterThan(0);
    expect(hit.pin[0]).toBeLessThan(90);
    expect(tubeGap(hit.pin[0]!, COLUMN_NORTH_M, TUBE.tailLegM)).toBeLessThan(0);
    expect(hit.world[2]).toBeCloseTo(TUBE.pivot[2], 9);
  });
  it("(c) moving the column north to 2.3 m clears the same sweep", () => {
    const w = prove(() => bentTube({ columnNorthM: MOVED_COLUMN_NORTH_M }));
    expect(w.summary).toMatchObject({ verdict: "clear", verified: [[0, 90]] });
    expect(w.request.graph.drivers).toEqual(bentTube().graph.drivers);
    expect(firstTouch(MOVED_COLUMN_NORTH_M, TUBE.tailLegM)).toBeNull();
  });
  it("(d) at the moved column, lengthening the tail 1.0 → 2.6 m flips clear → blocked; stops stay clear", () => {
    const w = prove(() => bentTube({ columnNorthM: MOVED_COLUMN_NORTH_M, tailLegM: LONG_TAIL_M }));
    expect(w.summary).toMatchObject({ verdict: "blocked", failure: "Tail leg / Column" });
    const hit = checkContact(bentTube({ columnNorthM: MOVED_COLUMN_NORTH_M, tailLegM: LONG_TAIL_M }), w);
    expect(hit.pin[0]).toBeGreaterThan(0);
    expect(hit.pin[0]).toBeLessThan(90);
    for (const a of TUBE.swingDeg)
      expect(prove(() => bentTube({ columnNorthM: MOVED_COLUMN_NORTH_M, tailLegM: LONG_TAIL_M, range: [a, a] })).summary.verdict).toBe("clear");
  });
  it("a true hit away from the tail midpoint is witnessed by body probes (donor left it Not proven)", () => {
    // Donor (centre-line contact search only): not_proven, "clearance unresolved", verified [0, 32.87°].
    // Integration copy also probes points along each capsule, so the reader can verify the hit.
    for (const tail of [1.4, 1.6, UNWITNESSED_TAIL_M, 2.0, 2.2]) {
      const q = () => bentTube({ columnNorthM: MOVED_COLUMN_NORTH_M, tailLegM: tail });
      const w = prove(q), touch = firstTouch(MOVED_COLUMN_NORTH_M, tail);
      expect(touch).not.toBeNull();
      expect(w.summary).toMatchObject({ verdict: "blocked", failure: "Tail leg / Column" });
      const hit = checkContact(q(), w);
      expect(tubeGap(hit.pin[0]!, MOVED_COLUMN_NORTH_M, tail)).toBeLessThan(0);
    }
  });
});
