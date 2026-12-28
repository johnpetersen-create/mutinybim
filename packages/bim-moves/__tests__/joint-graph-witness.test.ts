/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel — joint evidence must replay without installed add-ons.
// Reader-only: this file never imports the solver. Every witness comes from the
// stored fixture (see its "generated" note); every expected request is rebuilt
// here, independently, the way cases.cjs builds it from holiday-wheel.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  auditGraph, graphDrawing, inspectGraph, readGraph, sameGraphSolid,
  type GraphRequest, type GraphSummary, type GraphTree, type GraphWitness, type Joint3, type Leaf3,
} from "../src/geometry/joint-graph-witness";

function local(...parts: string[]) {
  for (const dir of [__dirname, join(process.cwd(), "__tests__"), join(process.cwd(), "packages/bim-moves/__tests__")]) {
    const file = join(dir, ...parts);
    if (existsSync(file)) return file;
  }
  throw Error("cannot find " + parts.join("/"));
}
const stored = JSON.parse(readFileSync(local("joint-graph-witness.fixture.json"), "utf8")) as { witnesses: Record<string, GraphWitness> };
// Parse the wire data inside Jest’s realm. Node structuredClone can supply
// a foreign Object.prototype, masking the validation error under test.
const wireCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const witness = (key: string): GraphWitness => wireCopy(stored.witnesses[key]!);
type Any = any;

// ---- Independent expected requests (holiday-wheel.ts + cases.cjs; metres, degrees, east/north/up).
const radius = 10, height = 13, drop = 1.25, cabinHalf = [0.9, 0.82, 0.88] as const;
type V3 = [number, number, number];
const centre = (min: number[], max: number[]) => [0, 1, 2].map(i => (min[i]! + max[i]!) / 2) as V3;
const halves = (min: number[], max: number[]) => [0, 1, 2].map(i => (max[i]! - min[i]!) / 2) as V3;
function wheel(cabins: number, northM: number, range: readonly [number, number], maxDepth = 11): GraphRequest {
  const joints: Joint3[] = [{ id: "Axle", parent: -1, kind: "R", axis: 1, at: [0, 0, height], q: [{ op: "*", a: -1, b: { d: 0 } }] }];
  const bodies = Array.from({ length: cabins }, (_, i) => {
    const a = 2 * Math.PI * i / 12, id = "Cabin " + String(i + 1).padStart(2, "0");
    joints.push({ id, parent: 0, kind: "plumb", axis: 2, q: [drop], at: [radius * Math.sin(a), 0, -radius * Math.cos(a)] });
    return { id, frame: i + 1, shape: { kind: "box" as const, center: [0, 0, 0] as const, half: cabinHalf } };
  });
  const x = radius * Math.sin(Math.PI / 12), min = [x - 0.6, northM - 0.65, 0], max = [x + 0.6, northM + 0.65, 2.5];
  const crate = { id: "Market crate", frame: -1, shape: { kind: "box" as const, center: centre(min, max), half: halves(min, max) } };
  return { graph: { drivers: [{ id: "Wheel", range }], joints, seed: [], constraints: [], rows: [],
    bodies: [...bodies, crate], pairs: bodies.map((_, i) => [i, cabins] as const), excludeAdjacent: false, maxDepth, maxLeaves: 2048 },
  motion: { kind: "box" } };
}
function lift(parked: boolean): GraphRequest {
  const north = parked ? 0.6 : -0.95, min = [-3.45, north - 0.14, 3.05], max = [3.45, north + 0.14, 3.45];
  return { graph: { drivers: [{ id: "Lift", range: [1.32, 5.34] }], seed: [], constraints: [], rows: [],
    joints: [{ id: "Batten", parent: -1, kind: "P", axis: 2, at: [0, -0.95, 0], q: [{ op: "*", a: 1, b: { d: 0 } }] }],
    bodies: [{ id: "Lighting bar", frame: 0, shape: { kind: "box", center: [0, 0, 0], half: [2.94, 0.12, 0.1] } },
      { id: "Transport brace", frame: -1, shape: { kind: "box", center: centre(min, max), half: halves(min, max) } }],
    pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 9, maxLeaves: 512 }, motion: { kind: "box" } };
}
const path = (maxDepth: number): GraphRequest => ({ graph: wheel(1, 0, [0, 30], maxDepth).graph, motion: { kind: "path", segments: [[[0], [30]]], tube: [0] } });
const expected: Record<string, GraphRequest> = {
  "start:1": wheel(1, 0, [0, 0]), "step:1": wheel(1, 0, [0, 30]), "lift:1": lift(false), "parked:1": lift(true),
  "start:12": wheel(12, 0, [0, 0]), "step-path-d3:1": path(3), "step-path-d2:1": path(2),
};
const verdicts: Record<string, Partial<GraphSummary>> = {
  "start:1": { verdict: "clear", verified: [[0, 0]] }, "parked:1": { verdict: "clear", verified: [[1.32, 5.34]] },
  "start:12": { verdict: "clear" },
  "step:1": { verdict: "blocked", stop: "contact", failure: "Cabin 01 / Market crate", prefix: 0, verified: null },
  "lift:1": { verdict: "blocked", stop: "contact", failure: "Lighting bar / Transport brace", prefix: 0 },
  "step-path-d3:1": { verdict: "blocked", stop: "contact", prefix: 1, leaves: 8, verified: [[0, 0.125]] },
  "step-path-d2:1": { verdict: "not_proven", stop: "clearance unresolved", prefix: 0, failure: null },
};
function rejected(r: { status: string; reason?: string }, why?: RegExp) {
  expect(r.status).toBe("rejected");
  if (why) expect(r.reason).toMatch(why);
}
const at = (t: GraphTree, route: string): Any => [...route].reduce((n: Any, c) => c === "L" ? n.left : n.right, t);

describe("reader-only process", () => {
  it("stays import-free, uses no host math and never names the solver", () => {
    const source = readFileSync(local("..", "src", "geometry", "joint-graph-witness.ts"), "utf8");
    expect(source).not.toMatch(/\bimport\s*(?:[{"'*]|type|\()|\brequire\(|Math\.(?:sin|cos|asin|acos|tan|atan|sqrt|exp|log|hypot)\b/);
    expect(source).not.toMatch(/["'`][^"'`]*\/joint-graph["'`]|\bsolveGraph\b|\bsampleGraph\b/);
    const self = readFileSync(local("joint-graph-witness.test.ts"), "utf8");
    expect(self).not.toMatch(/from\s+["'][^"']*\/joint-graph["']/);
  });
  it.each(Object.keys(expected))("replays stored %s against its own retained question", key => {
    const w = witness(key);
    expect(readGraph(w, expected[key]!)).toEqual({ status: "ok", summary: w.summary, unpaired: [] });
    expect(w.summary).toMatchObject(verdicts[key]!);
  });
  it("never trusts a witness read without the receiving question", () => {
    const w = witness("start:1");
    expect(readGraph(w)).toEqual({ status: "unbound", summary: w.summary, unpaired: [], reason: "no expected request" });
    rejected(readGraph(w, null as unknown as GraphRequest), /different question/);
    rejected(auditGraph(w, undefined as unknown as GraphRequest), /no expected request/);
  });
});

describe("binding to the question and the inventory", () => {
  it("rejects a changed crate, and a proof cannot be carried to the moved crate", () => {
    const w = witness("step:1");
    rejected(readGraph(w, wheel(1, 4, [0, 30])), /different question/);
    rejected(readGraph({ ...w, request: wheel(1, 4, [0, 30]) }, wheel(1, 4, [0, 30])), /pinned body/);
  });
  it("rejects a dropped pair even when the witness is internally consistent", () => {
    const w = witness("start:12");
    (w.request.graph as Any).pairs.splice(5, 1);
    (w.proof[0] as Any).planes.splice(5, 1);
    expect(readGraph(w)).toMatchObject({ status: "unbound", unpaired: ["Cabin 06"] });
    rejected(readGraph(w, expected["start:12"]!), /different question/);
    // Even a host that retained the short list is told which moving body is unchecked.
    expect(readGraph(w, wireCopy(w.request))).toMatchObject({ status: "ok", unpaired: ["Cabin 06"] });
  });
  it("rejects an empty pair list when bodies are declared", () => {
    const w = witness("start:1");
    (w.request.graph as Any).pairs = [];
    (w.proof[0] as Any).planes = [];
    rejected(readGraph(w), /no pairs declared/);
    rejected(readGraph(w, wireCopy(w.request)), /no pairs declared/);
  });
  it("rejects a declared pair that excludeAdjacent would silently drop", () => {
    const request: GraphRequest = { graph: { drivers: [{ id: "hinge", range: [0, 90] }], seed: [], constraints: [], rows: [],
      joints: [{ id: "base", parent: -1, kind: "R", axis: 2, at: [0, 0, 0], q: [{ d: 0 }] },
        { id: "leaf", parent: 0, kind: "R", axis: 2, at: [1, 0, 0], q: [{ d: 0 }] }],
      bodies: [{ id: "arm", frame: 0, shape: { kind: "box", center: [0.5, 0, 0], half: [0.6, 0.1, 0.1] } },
        { id: "flap", frame: 1, shape: { kind: "box", center: [0.5, 0, 0], half: [0.6, 0.1, 0.1] } }],
      pairs: [[0, 1]], excludeAdjacent: true, maxDepth: 4, maxLeaves: 16 }, motion: { kind: "box" } };
    const w = { schema: "mutiny.spatial/3", kind: "joint-graph", request, route: [],
      proof: [{ inclusion: { box: [], inverse: [] }, planes: [null] }],
      summary: { verdict: "clear", stop: null, failure: null, leaves: 1, prefix: 1, verified: [[0, 90]] } };
    rejected(readGraph(w, request), /pair 0 excluded as adjacent: arm \/ flap/);
  });
});

describe("forged summary, one field at a time", () => {
  const cases: [string, (s: Any) => void][] = [
    ["verdict", s => { s.verdict = "clear"; }], ["stop", s => { s.stop = null; }], ["failure", s => { s.failure = "Cabin 02 / Market crate"; }],
    ["leaves", s => { s.leaves += 1; }], ["prefix", s => { s.prefix += 1; }], ["verified", s => { s.verified = [[0, 0.25]]; }],
    ["extra field", s => { s.earliest = 15; }],
  ];
  it.each(cases)("rejects a forged %s", (_, forge) => {
    const w = witness("step-path-d3:1");
    forge(w.summary);
    rejected(readGraph(w, expected["step-path-d3:1"]!), /mismatch/);
  });
});

describe("broken proof", () => {
  const key = "step-path-d3:1";
  const cases: [string, (p: Any) => void, RegExp][] = [
    ["missing partition child", p => { delete p.left.right; }, /./],
    ["swapped split children", p => { [p.left, p.right] = [p.right, p.left]; }, /./],
    ["moved cut", p => { p.cut = 0.6; }, /./],
    ["cut outside the box", p => { p.left.cut = 0.75; }, /partition/],
    ["split on a missing axis", p => { p.split = 1; }, /split/],
    ["altered inclusion box", p => { at(p, "LLL").inclusion.box = [[0, 1]]; }, /inclusion/],
    ["altered inverse", p => { at(p, "LLL").inclusion.inverse = [[1]]; }, /inclusion/],
    ["missing inclusion", p => { delete at(p, "LLL").inclusion; }, /field|unproved/],
    ["wrong separating plane", p => { at(p, "LLL").planes = [[0, 1, 0]]; }, /plane/],
    ["dropped plane", p => { at(p, "LLL").planes = []; }, /missing pair/],
    ["contact on the wrong pair", p => { at(p, "LRL").contact.pair = 1; }, /contact index/],
    ["contact point outside the bodies", p => { at(p, "LRL").contact.point = [50, 0, 0]; }, /outside body/],
    ["pin on a path leaf", p => { at(p, "LRL").contact.pin = [0.3]; }, /contact pin/],
    ["claimed contact dropped", p => { for (const r of ["LRL", "LRR", "RLL", "RLR"]) delete at(p, r).contact; }, /mismatch/],
    ["depth beyond the budget", p => { const leaf = at(p, "LLL"); at(p, "LL").left = { split: 0, cut: 0.0625, left: leaf, right: wireCopy(leaf) }; }, /depth cap/],
  ];
  it.each(cases)("rejects a %s", (_, forge, why) => {
    const w = witness(key);
    forge(w.proof[0]);
    rejected(readGraph(w, expected[key]!), why);
  });
  it("rejects a missing segment root and an unexpected route", () => {
    rejected(readGraph({ ...witness(key), proof: [] }, expected[key]!), /segment/);
    rejected(readGraph({ ...witness("step:1"), route: [[[0], [30]]] }, expected["step:1"]!), /route/);
  });
});

describe("depth-0 pinned contact is re-evaluated at the pinned pose", () => {
  function pinned(key: string, pin: unknown, why: RegExp) {
    const w = witness(key);
    (w.proof[0] as Any).contact.pin = pin;
    rejected(readGraph(w, expected[key]!), why);
  }
  it("keeps the stored pins", () => {
    expect((witness("step:1").proof[0] as Leaf3).contact).toEqual({ pair: 0, point: [0, 0, 0], pin: [15] });
    expect((witness("lift:1").proof[0] as Leaf3).contact?.pin).toEqual([3.33]);
  });
  it("rejects a pin moved to a clear pose", () => {
    pinned("step:1", [0], /pinned body/);
    pinned("step:1", [30], /pinned body/);
    pinned("lift:1", [1.32], /pinned body/);
  });
  it("rejects a pin outside the leaf box or with the wrong arity or type", () => {
    pinned("step:1", [31], /contact pin/);
    pinned("step:1", [15, 0], /contact pin/);
    pinned("step:1", ["15"], /contact pin/);
  });
});

describe("malformed data fails closed", () => {
  const cases: [string, (w: Any) => unknown, RegExp][] = [
    ["NaN", w => { w.summary.leaves = NaN; return w; }, /invalid receipt value/],
    ["Infinity", w => { w.proof[0].contact.point[0] = Infinity; return w; }, /invalid receipt value/],
    ["a string number", w => { w.proof[0].contact.pair = "0"; return w; }, /contact index/],
    ["a missing schema", w => { delete w.schema; return w; }, /schema/],
    ["an older schema", w => { w.schema = "mutiny.spatial/2"; return w; }, /schema/],
    ["a wrong kind", w => { w.kind = "tier"; return w; }, /schema/],
    ["a junk top-level field", w => { w.verdict = "clear"; return w; }, /receipt field/],
    ["a junk leaf field", w => { w.proof[0].verdict = "clear"; return w; }, /proof field/],
    ["a junk contact field", w => { w.proof[0].contact.time = 15; return w; }, /proof field/],
    ["a sparse array", w => { w.proof[0].planes = new Array(1); return w; }, /sparse/],
    ["a cycle", w => { w.proof[0].contact.self = w.proof[0]; return w; }, /cyclic/],
    ["a class instance", w => { w.proof[0].contact.point = new Float64Array([0, 0, 0]); return w; }, /invalid receipt value/],
    ["a function", w => { w.summary.verdict = () => "clear"; return w; }, /invalid receipt value/],
    ["a null witness", () => null, /schema/],
    ["an array witness", () => [], /schema/],
    ["very deep nesting", w => { let v: Any = 0; for (let i = 0; i < 400; i++) v = [v]; w.proof[0].contact.point = v; return w; }, /too large/],
    ["a shared-reference blow-up", w => { let t: Any = w.proof[0]; for (let i = 0; i < 40; i++) t = { split: 0, cut: 15, left: t, right: t }; w.proof = [t]; return w; }, /too large/],
  ];
  it.each(cases)("rejects %s", (_, forge, why) => {
    rejected(readGraph(forge(witness("step:1")), expected["step:1"]!), why);
  });
  it("rejects NaN in the host's own expected request", () => {
    const q = wireCopy(expected["step:1"]!) as Any;
    q.graph.bodies[0].shape.half = [NaN, 1, 1];
    rejected(readGraph(witness("step:1"), q), /invalid receipt value/);
  });
  it.each([
    ["maxLeaves as a string", (g: Any) => { g.maxLeaves = "2048"; }],
    ["excludeAdjacent as a string", (g: Any) => { g.excludeAdjacent = "false"; }],
    ["a huge depth budget", (g: Any) => { g.maxDepth = 1e9; }],
    ["a pair index as a string", (g: Any) => { g.pairs = [[0, "1"]]; }],
    ["a missing body list", (g: Any) => { delete g.bodies; }],
  ])("rejects %s in the request even when the host retained the same bytes", (_, forge) => {
    const w = witness("step:1");
    forge(w.request.graph);
    rejected(readGraph(w, wireCopy(w.request)));
  });
});

describe("solver diagnostics on unresolved leaves", () => {
  const key = "step-path-d2:1";
  function withReason(reason: unknown, inclusion: boolean) {
    const w = witness(key), leaf = at(w.proof[0]!, "LL");
    if (!inclusion) { leaf.inclusion = null; leaf.planes = []; }
    leaf.reason = reason;
    w.summary = { ...w.summary, stop: "depth-limit: closure or domain" };
    return readGraph(w, expected[key]!);
  }
  it("accepts a short reason on a leaf without inclusion, as unverified text", () => {
    expect(withReason("zero divisor", false)).toEqual({ status: "ok", unpaired: [], summary: {
      verdict: "not_proven", stop: "depth-limit: closure or domain", failure: null, leaves: 4, prefix: 0, verified: null } });
  });
  it("rejects a reason on a certified leaf, an over-long reason and a non-string reason", () => {
    rejected(withReason("zero divisor", true), /leaf reason/);
    rejected(withReason("x".repeat(201), false), /leaf reason/);
    rejected(withReason(7, false), /leaf reason/);
  });
});

describe("known hit and earlier open stretch stay separate", () => {
  it("shows the unresolved cell the Blocked summary hides", () => {
    const audit = auditGraph(witness("step-path-d3:1"), expected["step-path-d3:1"]!) as Any;
    expect(audit.status).toBe("ok");
    expect(audit.summary).toMatchObject({ verdict: "blocked", prefix: 1, verified: [[0, 0.125]] });
    expect(audit.cells.map((c: Any) => c.outcome)).toEqual(["clear", "unresolved", "contact", "contact", "contact", "contact", "unresolved", "clear"]);
    expect(audit.hit).toBe(2);
    expect(audit.open).toEqual([1]);
    expect(audit.cells[1]).toMatchObject({ box: [[0.125, 0.25]], stop: "clearance unresolved", decides: false });
    expect(audit.cells[2]).toMatchObject({ box: [[0.25, 0.375]], decides: true, pair: 0, pin: null });
  });
  it("shows the witnessed hits a Not proven summary does not count", () => {
    const w = witness("step-path-d3:1"), q = expected["step-path-d3:1"]!;
    const leaf = at(w.proof[0]!, "LLR");
    leaf.inclusion = null; leaf.planes = [];
    rejected(readGraph(w, q), /mismatch/);
    w.summary = { verdict: "not_proven", stop: "depth-limit: closure or domain", failure: null, leaves: 8, prefix: 1, verified: [[0, 0.125]] };
    const audit = auditGraph(w, q) as Any;
    expect(audit.status).toBe("ok");
    expect(audit.hit).toBeNull();
    expect(audit.cells.filter((c: Any) => c.outcome === "contact" && !c.decides)).toHaveLength(4);
    expect(audit.open).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("keeps display inspection to the verified prefix", () => {
    expect(inspectGraph(witness("step-path-d3:1")).cells).toHaveLength(1);
  });
});

describe("replayed drawing geometry", () => {
  it("rejects a slide whose kind would coerce to a valid key but evaluate as fixed", () => {
    const w = witness("parked:1");
    const malformed = { ...w.request.graph.joints[0], kind: ["P"] };
    const request = { ...w.request, graph: { ...w.request.graph, joints: [malformed] } };
    rejected(readGraph({ ...w, request }), /invalid joint kind/);
  });

  it("does not trust an edited prefix to draw an unverified lift pose", () => {
    const w = witness("lift:1");
    w.summary.prefix = 1;
    expect(() => graphDrawing(w)).toThrow("verdict or coverage mismatch");
  });

  it("matches every drawing vertex in millimetres, including elevation", () => {
    const vertices = graphDrawing(witness("parked:1"))[0]!;
    const points = vertices.map(v => ({ x: v[0]![0], y: v[1]![0], z: v[2]![0] }));
    expect(points).toHaveLength(8);
    expect(sameGraphSolid(vertices, points, 0.01)).toBe(true);
    const lifted = points.map(q => ({ ...q, z: q.z + 10 }));
    expect(sameGraphSolid(vertices, lifted, 0.01)).toBe(false);
    expect(sameGraphSolid(vertices.map(v => v.slice(0, 2)), lifted, 0.01)).toBe(false);
    expect(sameGraphSolid(vertices, points.slice(1), 0.01)).toBe(false);
    expect(sameGraphSolid(vertices.slice(1), points, 0.01)).toBe(false);
    expect(sameGraphSolid([[]], lifted, 0.01)).toBe(false);
  });
});
