/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel — joint evidence must replay without installed add-ons.
// Finding a contact point when two bodies overlap away from their centres. The reader has always
// been able to check such a point; the solver used to miss it and run out of leaves (not_proven).
// Metres and degrees. Expected overlap comes from separating-axis arithmetic written here, not
// from the solver or the reader.
import { solveGraph } from "../src/geometry/joint-graph";
import { readGraph, type GraphRequest, type Joint3, type Shape3, type Triple } from "../src/geometry/joint-graph-witness";

type Box = Extract<Shape3, { kind: "box" }>;
const box = (center: Triple, half: Triple): Box => ({ kind: "box", center, half });
/** One short straight move (2e-6 m along x) of a posed shape against a fixed one, one leaf only:
 * either this leaf shows a contact, or the answer is not_proven. */
function ask(moving: Shape3, still: Shape3, at: Triple = [0, 0, 0], turn: Triple = [0, 0, 0], maxLeaves = 1): GraphRequest {
  const joints: Joint3[] = [
    { id: "nudge", kind: "P", parent: -1, at, axis: 0, q: [{ d: 0 }] },
    ...([0, 1, 2] as const).map((axis): Joint3 => ({ id: "turn " + axis, kind: "R", parent: axis, at: [0, 0, 0], axis, q: [turn[axis]] })),
  ];
  return {
    graph: {
      drivers: [{ id: "travel", range: [-1e-6, 1e-6] }], joints, seed: [], constraints: [], rows: [],
      bodies: [{ id: "moving", frame: 3, shape: moving }, { id: "still", frame: -1, shape: still }],
      pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 12, maxLeaves,
    },
    motion: { kind: "path", segments: [[[-1e-6], [1e-6]]], tube: [0] },
  };
}
function answer(q: GraphRequest) {
  const w = solveGraph(q);
  expect(readGraph(JSON.parse(JSON.stringify(w)), q)).toMatchObject({ status: "ok", summary: w.summary });
  return w.summary.verdict;
}

// Independent check: rotation Rx·Ry·Rz (each joint turns inside the one before it), then the 15
// separating axes of two boxes. Positive = overlap depth along the tightest axis, metres.
type M = number[][];
const mul = (a: M, b: M): M => a.map(r => b[0]!.map((_, j) => r.reduce((s, x, k) => s + x * b[k]![j]!, 0)));
function rotation(turn: Triple): M {
  const [x, y, z] = turn.map(d => d * Math.PI / 180) as [number, number, number], c = Math.cos, s = Math.sin;
  return mul(mul([[1, 0, 0], [0, c(x), -s(x)], [0, s(x), c(x)]], [[c(y), 0, s(y)], [0, 1, 0], [-s(y), 0, c(y)]]), [[c(z), -s(z), 0], [s(z), c(z), 0], [0, 0, 1]]);
}
function overlapDepth(a: Box, b: Box, at: Triple, turn: Triple): number {
  const R = rotation(turn), col = [0, 1, 2].map(j => R.map(r => r[j]!)), unit = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const cross = (u: number[], v: number[]) => [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const dot = (u: number[], v: readonly number[]) => u.reduce((s, x, k) => s + x * v[k]!, 0);
  const between = R.map((r, k) => at[k]! + dot(r, a.center) - b.center[k]!);
  let depth = Infinity;
  for (const n of [...unit, ...col, ...unit.flatMap(u => col.map(v => cross(u, v)))]) {
    const len = Math.hypot(...n);
    if (len < 1e-9) continue;
    const reach = col.reduce((s, c, k) => s + Math.abs(dot(n, c)) * a.half[k]!, 0) + unit.reduce((s, u, k) => s + Math.abs(dot(n, u)) * b.half[k]!, 0);
    depth = Math.min(depth, (reach - Math.abs(dot(n, between))) / len);
  }
  return depth;
}

describe("contact away from the centres", () => {
  // A 4.88 m wide door section, 45 mm thick, meeting a small block near one end.
  const panel = box([0, 0, 0], [2.44, 0.0225, 0.25]);
  const cases: [string, Shape3, Shape3, Triple, Triple][] = [
    ["a wide thin panel clips a small block near its end", panel, box([1.4, 0, 0], [0.2, 0.1, 0.1]), [0, 0.1, 0.3], [0, 0, 0]],
    ["a tilted panel corner is just inside a block", panel, box([2.0, 0.2, 0.42], [0.2, 0.1, 0.1]), [0, 0, 0.1], [-25, 0, 0]],
    ["two thin strips cross away from both centres", box([0, 0, 0], [2, 0.02, 0.01]), box([1.3, 0.9, 0.012], [0.02, 1.5, 0.01]), [0, 0, 0], [0, 0, 0]],
    ["a panel edge meets a round post off centre", panel, { kind: "cylinder", center: [1.7, 0.1], radius: 0.09, height: [0.2, 3] }, [0, 0, 0], [0, 0, 0]],
    ["a panel edge only just reaches the bottom end of a round post", panel, { kind: "cylinder", center: [1.7, 0], radius: 0.09, height: [0.24, 3] }, [0, 0, 0], [0, 0, 0]],
    ["an endless round post meets a panel edge, listed first", { kind: "cylinder", center: [1.7, 0.1], radius: 0.09 }, panel, [0, 0, 0], [0, 0, 0]],
    ["a panel meets a slanted pipe off centre", panel, { kind: "capsule", a: [1.1, -0.4, 0.05], b: [2.3, 0.9, 0.3], radius: 0.03 }, [0, 0, 0], [0, 0, 0]],
  ];
  it.each(cases)("%s: blocked in one leaf", (_, a, b, at, turn) => {
    expect(answer(ask(a, b, at, turn))).toBe("blocked");
    if (a.kind === "box" && b.kind === "box") expect(overlapDepth(a, b, at, turn)).toBeGreaterThan(0);
  });

  it("the same panel 1 mm away from each block is clear, not blocked", () => {
    expect(answer(ask(panel, box([1.4, 0, 0], [0.2, 0.1, 0.1]), [0, 0.1235, 0.3]))).toBe("clear");
    expect(answer(ask(panel, box([1.4, 0, 0], [0.2, 0.1, 0.1]), [0, 0.1, 0.351]))).toBe("clear");
    expect(answer(ask(panel, { kind: "cylinder", center: [1.7, 0.1135], radius: 0.09, height: [0.2, 3] }))).toBe("clear");
  });

  // The reader's length of a direction along a cylinder that leans about two axes can round to just
  // below zero, and it throws. That used to cost the leaf every pair, found or not.
  describe("a cylinder that leans about two axes", () => {
    const post: Shape3 = { kind: "cylinder", center: [0, 0], radius: 0.05, height: [-1, 1] };
    const flipped = (q: GraphRequest): GraphRequest => ({ ...q, graph: { ...q.graph, pairs: [[1, 0]] } });
    // 0.8 m up the post's own axis, in the world: the third column of the rotation.
    const lean: Triple = [5, 5, 0], up = rotation(lean).map(r => 0.8 * r[2]!) as unknown as Triple;
    it.each<[string, Shape3]>([["a block", box(up, [0.1, 0.1, 0.1])], ["a pipe", { kind: "capsule", a: up, b: [up[0] + 1, up[1], up[2]], radius: 0.05 }], ["an upright post", { kind: "cylinder", center: [up[0], up[1]], radius: 0.05, height: [0.7, 2] }]])(
      "is blocked by %s on its axis, in both pair orders", (_, still) => {
        const q = ask(post, still, [0, 0, 0], lean);
        expect([answer(q), answer(flipped(q))]).toEqual(["blocked", "blocked"]);
      });
    it("is clear of a block 1 m away, in both pair orders", () => {
      const q = ask(post, box([1.5, 0, 0], [0.1, 0.1, 0.1]), [0, 0, 0], lean);
      expect([answer(q), answer(flipped(q))]).toEqual(["clear", "clear"]);
    });
    it("does not hide a hit on another pair", () => {
      const q = ask(panel, box([0, 0, 0], [0.1, 0.1, 0.1]), [0, 0, 0], [25, 0, 30]);
      const post: Shape3 = { kind: "cylinder", center: [0, 0], radius: 0.05, height: [0, 1] };
      const both: GraphRequest = { ...q, graph: { ...q.graph, bodies: [...q.graph.bodies, { id: "post", frame: -1, shape: post }], pairs: [[0, 1], [0, 2]] } };
      expect([answer(q), answer(both)]).toEqual(["blocked", "blocked"]);
    });
  });

  it("keeps splitting while a guard is undecided, then shows the hit where the guard holds", () => {
    const q: GraphRequest = {
      graph: {
        drivers: [{ id: "lift", range: [0, 0.2] }], joints: [{ id: "lift", kind: "P", parent: -1, at: [0, 0, 0], axis: 2, q: [{ d: 0 }] }],
        seed: [], constraints: [], rows: [], guards: [{ id: "raised", value: { d: 0 }, relation: ">=", limit: 0.049 }],
        bodies: [{ id: "moving", frame: 0, shape: box([0, 0, 0], [1.846, 1.646, 0.118]) }, { id: "still", frame: -1, shape: box([1.44, -0.918, 0.24], [0.755, 0.033, 0.599]) }],
        pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 12, maxLeaves: 64,
      },
      motion: { kind: "path", segments: [[[0], [0.2]]], tube: [0] },
    };
    expect(answer(q)).toBe("blocked");
    expect(answer({ ...q, motion: { kind: "box" } })).toBe("blocked");
    // Never raised enough: the guard is false everywhere, so nothing is proven and few leaves are spent on it.
    const never: GraphRequest = { ...q, graph: { ...q.graph, guards: [{ id: "raised", value: { d: 0 }, relation: ">=", limit: 1 }] } };
    expect(answer(never)).toBe("not_proven");
    expect(solveGraph(never).summary.leaves).toBe(1);
  });

  it("does not spend its leaves where a guard rests exactly at its limit", () => {
    // A crate slides 1 m on its saddle at rest height, overlapping it, then lifts 1 m into a beam.
    const rest = 0.3, q: GraphRequest = {
      graph: {
        drivers: [{ id: "slide", range: [0, 1] }, { id: "lift", range: [rest, 1.4] }],
        joints: [{ id: "slide", kind: "P", parent: -1, at: [0, 0, 0], axis: 0, q: [{ d: 0 }] }, { id: "lift", kind: "P", parent: 0, at: [0, 0, 0], axis: 2, q: [{ d: 1 }] }],
        seed: [], constraints: [], rows: [], guards: [{ id: "off the saddle", value: { op: "point", frame: 1, point: [0, 0, -0.1], axis: 2 }, relation: ">=", limit: rest - 0.1 }],
        bodies: [{ id: "crate", frame: 1, shape: box([0, 0, 0], [0.2, 0.2, 0.1]) }, { id: "saddle", frame: -1, shape: box([0.5, 0, 0.1], [1, 0.3, 0.15]) }, { id: "beam", frame: -1, shape: box([1, 0, 1.2], [0.3, 0.3, 0.1]) }],
        pairs: [[0, 1], [0, 2]], excludeAdjacent: false, maxDepth: 12, maxLeaves: 128,
      },
      motion: { kind: "path", segments: [[[0, rest], [1, rest]], [[1, rest], [1, rest + 1]]], tube: [0, 0] },
    };
    expect(answer(q)).toBe("blocked");
  });

  it("spends one leaf when one guard is undecided and another fails everywhere", () => {
    const q = ask(panel, box([0, 0, 0], [0.1, 0.1, 0.1]), [0, 0, 0], [0, 0, 0], 256);
    const guards: GraphRequest["graph"]["guards"] = [{ id: "undecided", value: { d: 0 }, relation: ">=", limit: 0 }, { id: "never", value: { d: 0 }, relation: ">=", limit: 1 }];
    expect(solveGraph({ ...q, graph: { ...q.graph, guards } }).summary).toMatchObject({ verdict: "not_proven", leaves: 1 });
  });

  it("finds one colliding setting of a wide sweep when the overlap is far from both centres", () => {
    const q = ask(panel, box([2.3, 1, 0], [0.1, 0.1, 0.1]));
    const wide: GraphRequest = { ...q, graph: { ...q.graph, drivers: [{ id: "travel", range: [0, 2] }], joints: q.graph.joints.map((j, i) => i ? j : { ...j, axis: 1 }), maxLeaves: 1 }, motion: { kind: "box" } };
    expect(answer(wide)).toBe("blocked");
    const leaf = solveGraph(wide).proof[0]!;
    const pin = "split" in leaf ? undefined : leaf.contact?.pin?.[0];
    expect(Math.abs((pin ?? 0) - 1)).toBeLessThan(0.1225); // the block's half-size plus the panel's half-thickness
  });

  it("600 seeded box pairs: never blocked when an axis separates them, and every overlap over 1 mm is found", () => {
    let seed = 20261221;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const span = (lo: number, hi: number) => lo + (hi - lo) * next();
    const size = () => Math.exp(span(Math.log(0.01), Math.log(2.5))); // 10 mm to 2.5 m
    const triple = (f: () => number): Triple => [f(), f(), f()];
    const seen = { apart: 0, thin: 0, over: 0 }, wrong: unknown[] = [];
    for (let k = 0; k < 600; k++) {
      const a = box([0, 0, 0], triple(size)), b = box([0, 0, 0], triple(size)), turn = triple(() => span(-90, 90));
      const way = triple(() => span(-1, 1)), far = Math.hypot(...a.half) + Math.hypot(...b.half), t = span(0, 0.7) * far / Math.hypot(...way);
      const at: Triple = [way[0] * t, way[1] * t, way[2] * t];
      const depth = overlapDepth(a, b, at, turn), v = answer(ask(a, b, at, turn));
      seen[depth <= 0 ? "apart" : depth <= 1e-3 ? "thin" : "over"]++;
      if (depth <= 0 ? v === "blocked" : v === "clear" || (depth > 1e-3 && v !== "blocked")) wrong.push({ k, depth, v });
    }
    console.log("CONTACT-FUZZ " + JSON.stringify({ seen, wrong: wrong.length }));
    expect(wrong).toEqual([]);
    expect(seen.apart).toBeGreaterThan(100);
    expect(seen.over).toBeGreaterThan(100);
  });

  it("300 seeded box and pipe pairs, in both orders: same rule, by distance from the pipe's axis", () => {
    let seed = 20261222;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const span = (lo: number, hi: number) => lo + (hi - lo) * next();
    const triple = (f: () => number): Triple => [f(), f(), f()];
    const seen = { apart: 0, over: 0 }, wrong: unknown[] = [];
    for (let k = 0; k < 300; k++) {
      const a = box([0, 0, 0], triple(() => Math.exp(span(Math.log(0.02), Math.log(1.5)))));
      const mid = triple(() => span(-0.9, 0.9)), way = triple(() => span(-1, 1)), radius = span(0.02, 0.3);
      const end = (s: number): Triple => [mid[0] + s * way[0], mid[1] + s * way[1], mid[2] + s * way[2]];
      // Distance from the box is convex along the axis: narrow in on its minimum by thirds.
      const away = (s: number) => Math.hypot(...end(s).map((x, i) => Math.max(0, Math.abs(x) - a.half[i]!)));
      let lo = -1, hi = 1;
      for (let i = 0; i < 80; i++) { const p = lo + (hi - lo) / 3, q = hi - (hi - lo) / 3; if (away(p) <= away(q)) hi = q; else lo = p; }
      const depth = radius - away((lo + hi) / 2), pipe: Shape3 = { kind: "capsule", a: end(-1), b: end(1), radius };
      seen[depth <= 0 ? "apart" : "over"]++;
      for (const v of [answer(ask(a, pipe)), answer(ask(pipe, a))])
        if (depth <= 0 ? v === "blocked" : v === "clear" || (depth > 1e-3 && v !== "blocked")) wrong.push({ k, depth, v });
    }
    console.log("CONTACT-FUZZ-ROUND " + JSON.stringify({ seen, wrong: wrong.length }));
    expect(wrong).toEqual([]);
    expect(Math.min(seen.apart, seen.over)).toBeGreaterThan(50);
  });
});
