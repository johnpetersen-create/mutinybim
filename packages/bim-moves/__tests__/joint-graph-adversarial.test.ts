// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel — joint evidence must replay without installed add-ons.
/** Adversarial probes against the claim "describe a mechanism as data ->
 * trustworthy Clear / Blocked / Not proven". Every probe lands in one of:
 * rejected input, unproven scope (not_proven), witnessed hit (blocked and the
 * replay is ok), or WRONG. WRONG cases are written as test.skip with the
 * behaviour they should have; the actual behaviour is recorded beside them.
 * Metres and degrees, solver axes east, north, up. */
import { solveGraph } from "../src/geometry/joint-graph";
import { readGraph, type Body3, type GraphRequest, type GraphTree, type GraphWitness, type Joint3, type JointGraph, type Triple } from "../src/geometry/joint-graph-witness";

type Verdict = "clear" | "blocked" | "not_proven" | "rejected";
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
/** Solve, serialize, parse and replay against an independently retained copy. */
function answer(q: GraphRequest): { verdict: Verdict; w?: GraphWitness; stop?: string | null; reason?: string } {
  const kept = copy(q);
  let w: GraphWitness;
  try { w = solveGraph(q); } catch (e) { return { verdict: "rejected", reason: String(e) }; }
  const read = readGraph(copy(w), kept);
  if (read.status !== "ok") throw Error("solver output failed its own replay: " + read.reason);
  expect(read.summary).toEqual(copy(w.summary)); // JSON equality: -0 and 0 are one wire value
  return { verdict: w.summary.verdict, w, stop: w.summary.stop };
}
function contactPin(w: GraphWitness): readonly number[] | undefined {
  const find = (t: GraphTree): readonly number[] | undefined => "split" in t ? find(t.left) ?? find(t.right) : t.contact?.pin;
  for (const t of w.proof) { const pin = find(t); if (pin) return pin; }
  return undefined;
}

// ---- Fixtures. The wheel copies holiday-wheel.ts through the cases.cjs conversion.
interface WheelOptions { count?: number; factor?: number; mirrorEast?: boolean; turnNorthToEast?: boolean; scale?: number; maxDepth?: number; maxLeaves?: number; crate?: { center: Triple; half: Triple } }
const crateEast = 10 * Math.sin(Math.PI / 12);
function wheel(north: number, range: [number, number] = [0, 360], o: WheelOptions = {}): GraphRequest {
  const s = o.scale ?? 1, mx = o.mirrorEast ? -1 : 1, t = !!o.turnNorthToEast;
  // turnNorthToEast rotates the whole scene +90 degrees about up: (e, n, u) -> (-n, e, u).
  const place = (v: Triple): Triple => t ? [-v[1], v[0], v[2]] : v;
  const size = (v: Triple): Triple => t ? [v[1], v[0], v[2]] : v;
  const joints: Joint3[] = [{ id: "Axle", parent: -1, kind: "R", axis: t ? 0 : 1, at: [0, 0, 13 * s],
    q: [{ op: "*", a: (o.factor ?? -1) * mx * (t ? -1 : 1), b: { d: 0 } }] }];
  const bodies: Body3[] = [];
  for (let i = 0; i < (o.count ?? 12); i++) {
    const a = 2 * Math.PI * i / 12, id = "Cabin " + String(i + 1).padStart(2, "0");
    joints.push({ id, parent: 0, kind: "plumb", axis: 2, at: place([mx * 10 * s * Math.sin(a), 0, -10 * s * Math.cos(a)]), q: [1.25 * s] });
    bodies.push({ id, frame: i + 1, shape: { kind: "box", center: [0, 0, 0], half: size([0.9 * s, 0.82 * s, 0.88 * s]) } });
  }
  const crate = o.crate ?? { center: place([mx * crateEast * s, north * s, 1.25 * s]), half: size([0.6 * s, 0.65 * s, 1.25 * s]) };
  const pairs = bodies.map((_, i): [number, number] => [i, bodies.length]);
  bodies.push({ id: "Market crate", frame: -1, shape: { kind: "box", ...crate } });
  return { graph: { drivers: [{ id: "Wheel", range }], joints, seed: [], constraints: [], rows: [], bodies, pairs,
    excludeAdjacent: false, maxDepth: o.maxDepth ?? 11, maxLeaves: o.maxLeaves ?? 2048 }, motion: { kind: "box" } };
}
/** Independent oracle for the unmirrored wheel: cabin k (0-based) at driver angle d. */
function cabinCentre(k: number, d: number): Triple {
  const a = (d + 30 * k) * Math.PI / 180;
  return [10 * Math.sin(a), 0, 11.75 - 10 * Math.cos(a)];
}
const boxesOverlap = (c1: Triple, h1: Triple, c2: Triple, h2: Triple) => c1.every((v, i) => Math.abs(v - c2[i]!) < h1[i]! + h2[i]!);
/** One block on an east slider, one ground wall. */
function slider(range: [number, number], center: Triple, half: Triple, extra: Partial<JointGraph> = {}): GraphRequest {
  return { graph: { drivers: [{ id: "s", range }], joints: [{ id: "carriage", parent: -1, kind: "P", axis: 0, at: [0, 0, 0], q: [{ d: 0 }] }],
    seed: [], constraints: [], rows: [],
    bodies: [{ id: "block", frame: 0, shape: { kind: "box", center: [0, 0, 0], half: [0.5, 0.5, 0.5] } }, { id: "wall", frame: -1, shape: { kind: "box", center, half } }],
    pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 10, maxLeaves: 256, ...extra }, motion: { kind: "box" } };
}
/** A 2 m arm (east of a vertical pivot) and a ground post. */
function arm(range: [number, number], post: Triple, extra: Partial<JointGraph> = {}): GraphRequest {
  return { graph: { drivers: [{ id: "a", range }], joints: [{ id: "pivot", parent: -1, kind: "R", axis: 2, at: [0, 0, 0], q: [{ d: 0 }] }],
    seed: [], constraints: [], rows: [],
    bodies: [{ id: "arm", frame: 0, shape: { kind: "box", center: [2, 0, 0], half: [1, 0.1, 0.1] } }, { id: "post", frame: -1, shape: { kind: "box", center: post, half: [0.2, 0.2, 0.2] } }],
    pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 10, maxLeaves: 256, ...extra }, motion: { kind: "box" } };
}

const wheelCases: [string, number, [number, number], Verdict][] = [
  ["start", 0, [0, 0], "clear"], ["end", 0, [30, 30], "clear"], ["step", 0, [0, 30], "blocked"],
  ["near", 1.2, [0, 360], "blocked"], ["away", 4, [0, 360], "clear"],
];

describe("mirrored and re-expressed axes give the same verdicts", () => {
  test.each(wheelCases)("%s", (_, north, r, expected) => {
    for (const count of [1, 12]) {
      const variants: [string, GraphRequest][] = [
        ["base", wheel(north, r, { count })],
        ["mirror east", wheel(north, r, { count, mirrorEast: true })],
        ["mirror north", wheel(-north, r, { count })],
        ["flipped axis sign, negated range", wheel(north, [-r[1], -r[0]], { count, factor: 1 })],
        ["scene turned 90 degrees, axis north -> east", wheel(north, r, { count, turnNorthToEast: true })],
        ["consistent millimetres", wheel(north, r, { count, scale: 1000 })],
      ];
      for (const [name, q] of variants) expect([name, count, answer(q).verdict]).toEqual([name, count, expected]);
    }
  });
  test("blocked pins are real overlaps by an independent pose formula", () => {
    for (const [, north, r, expected] of wheelCases) {
      if (expected !== "blocked") continue;
      const q = wheel(north, r), a = answer(q), pin = contactPin(a.w!)!;
      expect(pin).toBeDefined();
      const k = Number(a.w!.summary.failure!.slice(6, 8)) - 1;
      const crate = q.graph.bodies.at(-1)!.shape as { center: Triple; half: Triple };
      expect(boxesOverlap(cabinCentre(k, pin[0]!), [0.9, 0.82, 0.88], crate.center, crate.half)).toBe(true);
    }
  });
});

describe("reordered frames", () => {
  test("siblings in reverse order: same verdict", () => {
    const q = wheel(1.2), perm = [0, ...Array.from({ length: 12 }, (_, i) => 12 - i)], r = copy(q);
    r.graph = { ...r.graph, joints: perm.map(i => q.graph.joints[i]!),
      bodies: q.graph.bodies.map(b => b.frame < 0 ? b : { ...b, frame: perm.indexOf(b.frame) }) };
    expect(answer(r).verdict).toBe("blocked");
  });
  test("child before parent, or a forward parent reference, is rejected input", () => {
    const q = wheel(1.2);
    const swapped = copy(q);
    swapped.graph = { ...swapped.graph, joints: [q.graph.joints[1]!, q.graph.joints[0]!, ...q.graph.joints.slice(2)] };
    expect(answer(swapped).verdict).toBe("rejected");
    const forward = copy(q);
    forward.graph = { ...forward.graph, joints: q.graph.joints.map((j, i) => i === 1 ? { ...j, parent: 5 } : j) };
    expect(answer(forward).verdict).toBe("rejected");
  });
});

describe("changed bounds after solving", () => {
  const q = wheel(0, [0, 30], { count: 1 });
  test.each([[[0, 40]], [[5, 30]], [[0, 29.999]], [[-0.001, 30]]] as [[number, number]][])("replay against range %j is rejected", range => {
    const w = copy(solveGraph(copy(q))), expected = copy(q);
    expected.graph = { ...expected.graph, drivers: [{ id: "Wheel", range }] };
    expect(readGraph(w, expected)).toEqual({ status: "rejected", reason: "Error: different question" });
  });
  test("a range widened inside the witness fails coverage even without an expected request", () => {
    const w = copy(solveGraph(wheel(4)));
    (w.request.graph.drivers[0]!.range as unknown as number[])[1] = 720;
    expect(readGraph(w).status).toBe("rejected");
  });
  test("without an expected request the reader never says ok, and a no-pair forgery is rejected", () => {
    // Donor: this forged witness (only pair dropped) read "ok" with no expected request.
    // Integration reader: no-pair graphs with bodies are rejected; unbound reads are never "ok".
    const w = copy(solveGraph(copy(q)));
    w.request.graph = { ...w.request.graph, pairs: [] };
    w.proof = [{ inclusion: { box: [], inverse: [] }, planes: [] }];
    w.summary = { verdict: "clear", stop: null, failure: null, leaves: 1, prefix: 1, verified: [[0, 30]] };
    expect(readGraph(w).status).toBe("rejected");
    expect(readGraph(w, q).status).toBe("rejected");
    expect(readGraph(copy(solveGraph(copy(q)))).status).toBe("unbound");
  });
  test("solveGraph snapshots the request it answered, so later edits cannot re-label the witness", () => {
    // Donor stored the caller's object (w.request === live). Integration copy clones it.
    const live = slider([0, 1], [3, 0, 0], [0.5, 0.5, 0.5]), kept = copy(live), w = solveGraph(live);
    expect(w.request).not.toBe(live);
    (live.graph.drivers[0]!.range as unknown as number[])[0] = -5;
    expect(w.request.graph.drivers[0]!.range).toEqual([0, 1]);
    expect(readGraph(copy(w), kept).status).toBe("ok");
    expect(readGraph(copy(w), live).status).toBe("rejected");
  });
});

describe("missing and wrong pairs", () => {
  test("a pair naming a non-existent body, or a self pair, is rejected input", () => {
    expect(answer(slider([0, 3], [2, 0, 0], [0.2, 0.2, 0.2], { pairs: [[0, 7]] })).verdict).toBe("rejected");
    expect(answer(slider([0, 3], [2, 0, 0], [0.2, 0.2, 0.2], { pairs: [[1, 1]] })).verdict).toBe("rejected");
  });
  test("pair order does not matter", () => {
    expect(answer(slider([0, 3], [2, 0, 0], [0.2, 0.2, 0.2], { pairs: [[1, 0]] })).verdict).toBe("blocked");
  });
  /** Host-side coverage check: bodies that no declared pair mentions. */
  const unpaired = (g: JointGraph) => g.bodies.map((b, i) => [b.id, i] as const).filter(([, i]) => !g.pairs.some(p => p.includes(i))).map(([id]) => id);
  test("an unpaired moving body answers 'clear for declared pairs'; only the request shows the gap", () => {
    const q = wheel(0, [0, 30], { count: 12 });
    q.graph = { ...q.graph, pairs: [[4, 12]] }; // Cabin 05 only. Cabin 01 hits the crate at 15 degrees.
    const a = answer(q);
    expect(a.verdict).toBe("clear");
    expect(Object.keys(a.w!.summary).sort()).toEqual(["failure", "leaves", "prefix", "stop", "verdict", "verified"]); // no coverage field
    expect(unpaired(q.graph)).toEqual(["Cabin 01", "Cabin 02", "Cabin 03", "Cabin 04", "Cabin 06", "Cabin 07", "Cabin 08", "Cabin 09", "Cabin 10", "Cabin 11", "Cabin 12"]);
  });
  // Minimal counterexample: two overlapping static boxes, no pairs.
  const empty: GraphRequest = { graph: { drivers: [{ id: "s", range: [0, 0] }], joints: [], seed: [], constraints: [], rows: [],
    bodies: [{ id: "a", frame: -1, shape: { kind: "box", center: [0, 0, 0], half: [1, 1, 1] } }, { id: "b", frame: -1, shape: { kind: "box", center: [0, 0, 0], half: [1, 1, 1] } }],
    pairs: [], excludeAdjacent: false, maxDepth: 0, maxLeaves: 1 }, motion: { kind: "box" } };
  test("an empty pair list with bodies is rejected input, never clear", () => {
    // Donor: verdict "clear", prefix 1 (against "an empty inventory cannot unlock").
    expect(answer(empty).verdict).toBe("rejected");
  });
  // Minimal counterexample: a declared parent/child pair silently dropped.
  const fold = (excludeAdjacent: boolean): GraphRequest => ({ graph: { drivers: [{ id: "fold", range: [0, 180] }],
    joints: [{ id: "base", parent: -1, kind: "fixed", axis: 2, at: [0, 0, 0], q: [] }, { id: "hinge", parent: 0, kind: "R", axis: 2, at: [1, 0, 0], q: [{ d: 0 }] }],
    seed: [], constraints: [], rows: [], bodies: [
      { id: "leaf A", frame: 0, shape: { kind: "box", center: [0.5, 0, 0], half: [0.5, 0.1, 0.1] } },
      { id: "leaf B", frame: 1, shape: { kind: "box", center: [0.5, 0, 0], half: [0.5, 0.1, 0.1] } }],
    pairs: [[0, 1]], excludeAdjacent, maxDepth: 8, maxLeaves: 64 }, motion: { kind: "box" } });
  test("a declared pair that excludeAdjacent would drop is rejected, not silently cleared", () => {
    expect(answer(fold(false)).verdict).toBe("blocked"); // leaf B folds back over leaf A at 180 degrees
    // Donor: verdict clear with no mention of the exclusion.
    expect(answer(fold(true))).toMatchObject({ verdict: "rejected", reason: expect.stringContaining("excluded as adjacent") });
  });
});

describe("wrong units at the input boundary", () => {
  test("radians passed as degrees answer the literal tiny sweep", () => {
    // The solver is unit-blind: [0, pi/6] is read as 0..0.52 degrees and is clear.
    // The intended 0..30 degree sweep is blocked. Only the request shows it.
    expect(answer(wheel(0, [0, Math.PI / 6], { count: 1 })).verdict).toBe("clear");
    expect(answer(wheel(0, [0, 30], { count: 1 })).verdict).toBe("blocked");
    expect(answer(arm([0, Math.PI / 2], [2, 2, 0])).verdict).toBe("clear");
    expect(answer(arm([0, 90], [2, 2, 0])).verdict).toBe("blocked");
  });
  test("consistent millimetres scale out; mixed units change the question", () => {
    expect(answer(wheel(0, [0, 30], { count: 1, scale: 1000 })).verdict).toBe("blocked");
    // Crate in millimetres beside a wheel in metres: the crate lands 2.6 km east,
    // so the step that really hits it reads clear. Nothing in the data is invalid.
    const mixed = wheel(0, [0, 30], { count: 1, crate: { center: [crateEast * 1000, 0, 1250], half: [600, 650, 1250] } });
    expect(answer(mixed).verdict).toBe("clear");
  });
  test.todo("design: a host-side plausibility check flags revolute ranges under ~6.3 and lengths over ~1 km before solving");
});

describe("invalid numeric data is rejected input", () => {
  const hit = (extra: Partial<JointGraph> = {}, range: [number, number] = [0, 3], c: Triple = [2, 0, 0], h: Triple = [0.2, 0.2, 0.2]) => slider(range, c, h, extra);
  test.each([
    ["NaN range", hit({}, [NaN, 3])], ["Infinity range", hit({}, [0, Infinity])], ["inverted range", hit({}, [3, 0])],
    ["NaN centre", hit({}, [0, 3], [NaN, 0, 0])], ["-Infinity centre", hit({}, [0, 3], [-Infinity, 0, 0])],
    ["negative half", hit({}, [0, 3], [2, 0, 0], [-0.2, 0.2, 0.2])], ["zero half", hit({}, [0, 3], [2, 0, 0], [0, 0.2, 0.2])],
    ["maxDepth -1", hit({ maxDepth: -1 })], ["maxDepth 1.5", hit({ maxDepth: 1.5 })], ["maxDepth 31", hit({ maxDepth: 31 })],
    ["maxLeaves 0", hit({ maxLeaves: 0 })], ["maxLeaves 4097", hit({ maxLeaves: 4097 })],
  ] as [string, GraphRequest][])("%s", (_, q) => expect(answer(q).verdict).toBe("rejected"));
  test("the reader rejects non-finite or null-for-number values on the wire", () => {
    const q = slider([0, 3], [5, 0, 0], [0.2, 0.2, 0.2]), w = solveGraph(copy(q));
    const nan = copy(w); (nan.request.graph.drivers[0]!.range as unknown as number[])[1] = NaN;
    expect(readGraph(nan).status).toBe("rejected");
    const nul = JSON.parse(JSON.stringify(w).replace('"range":[0,3]', '"range":[null,3]'));
    expect(readGraph(nul).status).toBe("rejected");
  });
  test("zero-length ranges are legal single stops", () => {
    expect(answer(hit({}, [2, 2])).verdict).toBe("blocked");
    expect(answer(hit({}, [0, 0])).verdict).toBe("clear");
  });
  test("angles beyond the 1e8 degree trig domain end not_proven, never clear", () => {
    // Unproven scope, after spending the whole leaf budget. Rejecting up front would be clearer.
    const a = answer(arm([1e8 + 350, 1e8 + 360], [0, -2, 0], { maxLeaves: 32 }));
    expect([a.verdict, a.stop]).toEqual(["not_proven", "leaf-budget: depth-limit: closure or domain"]);
    expect(answer(arm([1e8 - 10, 1e8], [0, -2, 0])).verdict).toBe("blocked"); // same pose as [260, 270]
  });
});

describe("exhausted budgets give not_proven, never clear", () => {
  // The arm's swept interval box covers the post, but the arm never reaches it.
  const miss: Triple = [2.6, 2.6, 0];
  test("full budget proves the corner miss", () => expect(answer(arm([0, 90], miss)).verdict).toBe("clear"));
  test.each([[{ maxLeaves: 1 }], [{ maxLeaves: 2 }], [{ maxDepth: 0 }], [{ maxDepth: 1 }]] as [Partial<JointGraph>][])("%j", extra => {
    const a = answer(arm([0, 90], miss, extra));
    expect(a.verdict).toBe("not_proven");
    expect(a.w!.summary.prefix).toBe(0);
  });
  test("a twenty-turn sweep with three leaves", () => {
    expect(answer(arm([-3600, 3600], [3.4, 0, 0], { maxLeaves: 3 })).verdict).toBe("not_proven");
  });
  test("a witnessed hit needs no budget", () => {
    expect(answer(wheel(0, [0, 30], { count: 1, maxDepth: 0 })).verdict).toBe("blocked");
    expect(answer(wheel(1.2, [0, 360], { maxLeaves: 1 })).verdict).toBe("blocked");
  });
});

describe("tangency", () => {
  test("a crate touching the cabin's east face at a stop is not_proven", () => {
    // Cabin 01 at 0 degrees spans east -0.9..0.9. The crate starts at east 0.9.
    const q = wheel(0, [0, 0], { count: 1, crate: { center: [1.5, 0, 1.25], half: [0.6, 0.65, 1.25] } });
    expect(answer(q).verdict).toBe("not_proven");
  });
  test("slider faces touching at the stop, at the end of a sweep, and one ulp apart", () => {
    expect(answer(slider([1, 1], [2, 0, 0], [0.5, 0.5, 0.5])).verdict).toBe("not_proven");
    const end = answer(slider([0, 1], [2, 0, 0], [0.5, 0.5, 0.5]));
    expect(end.verdict).toBe("not_proven");
    expect(end.w!.summary.prefix).toBeGreaterThan(0); // the travel before the touch is verified
    expect(answer(slider([0, 1], [2 + 4.5e-16, 0, 0], [0.5, 0.5, 0.5])).verdict).toBe("not_proven");
    expect(answer(slider([0, 1], [2 + 1e-9, 0, 0], [0.5, 0.5, 0.5])).verdict).toBe("clear");
  });
});

describe("thin obstacles between samples", () => {
  test.each([[1e-6], [1e-12]])("a plate %p m thick mid-travel is a witnessed hit", t => {
    const q = slider([0, 10], [5.123, 0, 0], [t, 2, 2]);
    expect(answer(slider([0, 0], [5.123, 0, 0], [t, 2, 2])).verdict).toBe("clear");
    expect(answer(slider([10, 10], [5.123, 0, 0], [t, 2, 2])).verdict).toBe("clear");
    const a = answer(q), pin = contactPin(a.w!)!;
    expect(a.verdict).toBe("blocked");
    expect(boxesOverlap([pin[0]!, 0, 0], [0.5, 0.5, 0.5], [5.123, 0, 0], [t, 2, 2])).toBe(true);
  });
  test("a sub-micron graze is never clear; a witnessed graze must really overlap", () => {
    // ran: actual overlap ~1e-6 x 2e-6 m in section. The donor found no witness (not_proven);
    // the integration copy's body probes can witness it. Either is honest, clear is not.
    const a = answer(slider([0, 10], [5.123, 0.5 + 1e-7, 0], [1e-6, 1e-6, 2]));
    expect(["not_proven", "blocked"]).toContain(a.verdict);
  });
});

describe("seeded cross-check against an independent planar oracle", () => {
  test("clear is never contradicted by dense samples; blocked pins really overlap", () => {
    let s = 12345;
    const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    const U = (a: number, b: number) => a + (b - a) * rnd();
    type V2 = readonly [number, number];
    const obb = (c: V2, ax: V2, hx: number, hy: number, oc: V2, oh: V2, margin: number) => {
      const ay: V2 = [-ax[1], ax[0]];
      return ([[1, 0], [0, 1], ax, ay] as V2[]).every(n => Math.abs(n[0] * (c[0] - oc[0]) + n[1] * (c[1] - oc[1])) <=
        hx * Math.abs(n[0] * ax[0] + n[1] * ax[1]) + hy * Math.abs(n[0] * ay[0] + n[1] * ay[1]) + oh[0] * Math.abs(n[0]) + oh[1] * Math.abs(n[1]) - margin);
    };
    const tally: Record<string, number> = {};
    for (let it = 0; it < 160; it++) {
      const l1 = U(1, 3), l2 = U(0.5, 2), wd = U(0.05, 0.3), two = rnd() < 0.5;
      const r0: [number, number] = [U(-180, 180), 0]; r0[1] = r0[0] + U(0, 120);
      const r1: [number, number] = [U(-90, 90), 0]; r1[1] = r1[0] + U(0, 90);
      const oc: Triple = [U(-4, 4), U(-4, 4), U(-0.3, 0.3)], oh: Triple = [U(0.02, 0.6), U(0.02, 0.6), U(0.1, 0.5)];
      const q: GraphRequest = { graph: { drivers: two ? [{ id: "a", range: r0 }, { id: "b", range: r1 }] : [{ id: "a", range: r0 }],
        joints: [{ id: "j1", parent: -1, kind: "R", axis: 2, at: [0, 0, 0], q: [{ d: 0 }] }, { id: "j2", parent: 0, kind: "R", axis: 2, at: [l1, 0, 0], q: [two ? { d: 1 } : 30] }],
        seed: [], constraints: [], rows: [], bodies: [
          { id: "A", frame: 0, shape: { kind: "box", center: [l1 / 2, 0, 0], half: [l1 / 2, wd, 0.1] } },
          { id: "B", frame: 1, shape: { kind: "box", center: [l2 / 2, 0, 0], half: [l2 / 2, wd, 0.1] } },
          { id: "O", frame: -1, shape: { kind: "box", center: oc, half: oh } }],
        pairs: [[0, 2], [1, 2]], excludeAdjacent: false, maxDepth: 9, maxLeaves: 128 }, motion: { kind: "box" } };
      const hits = (a: number, b: number, margin: number) => {
        const t1 = a * Math.PI / 180, t2 = t1 + b * Math.PI / 180, x1: V2 = [Math.cos(t1), Math.sin(t1)], x2: V2 = [Math.cos(t2), Math.sin(t2)];
        return Math.abs(oc[2]) < 0.1 + oh[2] && (obb([x1[0] * l1 / 2, x1[1] * l1 / 2], x1, l1 / 2, wd, [oc[0], oc[1]], [oh[0], oh[1]], margin) ||
          obb([l1 * x1[0] + x2[0] * l2 / 2, l1 * x1[1] + x2[1] * l2 / 2], x2, l2 / 2, wd, [oc[0], oc[1]], [oh[0], oh[1]], margin));
      };
      const a = answer(q);
      tally[a.verdict] = (tally[a.verdict] ?? 0) + 1;
      if (a.verdict === "clear") {
        for (let k = 0; k <= 120; k++) for (let m = 0; m <= (two ? 12 : 0); m++) {
          const x = r0[0] + (r0[1] - r0[0]) * k / 120, y = two ? r1[0] + (r1[1] - r1[0]) * m / 12 : 30;
          if (hits(x, y, 1e-9)) throw Error("clear contradicted at " + x + ", " + y + ": " + JSON.stringify(q));
        }
      } else if (a.verdict === "blocked") {
        const pin = contactPin(a.w!);
        if (pin) expect(hits(pin[0]!, two ? pin[1]! : 30, -1e-9)).toBe(true);
      }
    }
    expect(Object.keys(tally).sort()).toEqual(["blocked", "clear", "not_proven"]);
  });
});
