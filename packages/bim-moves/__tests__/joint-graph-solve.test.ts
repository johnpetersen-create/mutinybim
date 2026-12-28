/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel — joint evidence must replay without installed add-ons.
// Search side of the joint graph: determinism, budgets, sampling and failure detail.
// Metres and degrees; solver axes east, north, up.
import { graphSampler, sampleGraph, solveGraph } from "../src/geometry/joint-graph";
import { auditGraph, readGraph, type GraphRequest, type GraphTree, type JointGraph, type Leaf3, type Motion3 } from "../src/geometry/joint-graph-witness";

type Leaf = Exclude<GraphTree, { split: number }>;
const leaves = (t: GraphTree): Leaf[] => "split" in t ? [...leaves(t.left), ...leaves(t.right)] : [t];
const depth = (t: GraphTree): number => "split" in t ? 1 + Math.max(depth(t.left), depth(t.right)) : 0;
const allLeaves = (proof: readonly GraphTree[]) => proof.flatMap(leaves);
const box = (center: readonly [number, number, number], h: number) =>
  ({ kind: "box" as const, center, half: [h, h, h] as const });

/** Solve, then replay a JSON copy against the retained question. */
function prove(request: GraphRequest) {
  const w = solveGraph(request);
  expect(readGraph(JSON.parse(JSON.stringify(w)), request)).toMatchObject({ status: "ok", summary: w.summary });
  return w;
}

/** Modelled on reading/bim-script/examples/lantern-crossing.ts: a 0.4 m lantern on two
 * orthogonal rails must get from east −2.5 to east +2.5 past a 1.2 m by 2 m tower. */
function lantern(attempts = 12): GraphRequest {
  return {
    graph: {
      drivers: [{ id: "east", range: [-3, 3] }, { id: "north", range: [-3, 3] }],
      joints: [{ id: "carriage", kind: "E", parent: -1, at: [0, 0, 0], axis: 2, q: [{ d: 0 }, { d: 1 }, 0] }],
      seed: [], constraints: [], rows: [],
      bodies: [
        { id: "lantern", frame: 0, shape: box([0, 0, 0], 0.2) },
        { id: "tower", frame: -1, shape: { kind: "box", center: [0, 0, 0], half: [0.6, 1, 1] } },
      ],
      pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 8, maxLeaves: 64,
    },
    motion: { kind: "reach", from: [-2.5, 0], to: [2.5, 0], tube: [0.02, 0.02], attempts },
  };
}

/** A part on a cylindric joint (spin about up, slide up) and a post. The overlap is a
 * small corner of the 0–120 by 0–120 driver box, so search runs out before deciding. */
function sweep(maxLeaves: number, maxDepth: number): GraphRequest {
  return {
    graph: {
      drivers: [{ id: "turn", range: [0, 120] }, { id: "lift", range: [0, 120] }],
      joints: [{ id: "column", kind: "C", parent: -1, at: [0, 0, 0], axis: 2, q: [{ d: 0 }, { d: 1 }] }],
      seed: [], constraints: [], rows: [],
      bodies: [{ id: "part", frame: 0, shape: box([1, 0, 0], 0.2) }, { id: "post", frame: -1, shape: box([0, 1, 0], 0.2) }],
      pairs: [[0, 1]], excludeAdjacent: false, maxDepth, maxLeaves,
    },
    motion: { kind: "box" },
  };
}

/** A 0.4 m block slides east 0–10 m along one straight path segment into a 1 m post at 7 m. */
function slide(): GraphRequest {
  const graph: JointGraph = {
    drivers: [{ id: "travel", range: [0, 10] }],
    joints: [{ id: "slide", kind: "P", parent: -1, at: [0, 0, 0], axis: 0, q: [{ d: 0 }] }],
    seed: [], constraints: [], rows: [],
    bodies: [{ id: "block", frame: 0, shape: box([0, 0, 0], 0.2) }, { id: "post", frame: -1, shape: box([7, 0, 0], 0.5) }],
    pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 8, maxLeaves: 64,
  };
  const motion: Motion3 = { kind: "path", segments: [[[0], [10]]], tube: [0] };
  return { graph, motion };
}

describe("solveGraph", () => {
  it.each(["hermite", "cycloidal", "harmonic"] as const)("encloses the entire %s cam across a non-dyadic transition", law => {
    const { motion, graph } = slide();
    const cam = { op: "cam", driver: 0, law, knots: [[0, 0, 0], [3, 2, 0], [10, 0, 0]] } as const;
    function check(limit: number, depth: number, at?: number, m = motion) {
      const value = at === undefined ? cam : { ...cam, at };
      return prove({ motion: m, graph: { ...graph, bodies: [], pairs: [], maxDepth: depth,
        rows: [{ id: "travel", relation: "<=", limit, value }] } }).summary;
    }
    expect(check(2.1, 0)).toMatchObject({ verdict: "clear", leaves: 1 });
    const tube: Motion3 = { kind: "path", segments: [[[2], [4]]], tube: [0.5] };
    expect(check(2.1, 0, undefined, tube)).toMatchObject({ verdict: "clear" });
    expect(check(1.5, 0, undefined, tube).verdict).not.toBe("clear");
    // Both ends are zero. The peak at 30% exceeds the limit. Never skip it.
    expect(check(1.5, 0)).toMatchObject({ verdict: "not_proven", prefix: 0 });
    expect(check(1.5, 8)).toMatchObject({ verdict: "blocked", failure: "travel" });
    expect(check(1.5, 0, 1)).toMatchObject({ verdict: "clear" });
    expect(check(1.5, 0, 1, { kind: "box" })).toMatchObject({ verdict: "clear" });
  });

  it("keeps an implicit solution outside the selected assembly seed open in the audit", () => {
    const { motion, graph } = slide();
    const request: GraphRequest = { motion, graph: { ...graph, bodies: [], pairs: [], seed: [[5, 6]], constraints: [{ kind: "zero", value: { x: 0 } }] } };
    const w = prove(request);
    expect(w.summary.verdict).toBe("not_proven");
    expect(auditGraph(w, request)).toMatchObject({ status: "ok", hit: null, open: [0], cells: [
      { connected: false, outcome: "uncertified", stop: "assembly seed not certified" },
    ] });
  });

  it("swaps the zero leading pivot and refuses a singular closure", () => {
    const graph: JointGraph = {
      ...slide().graph, bodies: [], pairs: [], maxDepth: 0,
      seed: [[-1, 1], [-1, 1]],
      constraints: [{ kind: "zero", value: { x: 1 } }, { kind: "zero", value: { x: 0 } }],
    };
    const motion = { kind: "box" } as const;
    const solved = prove({ graph, motion });
    expect(solved.summary.verdict).toBe("clear");
    expect(solved.proof).toMatchObject([{ inclusion: { inverse: [[0, 1], [1, 0]] } }]);

    const singular = prove({ motion, graph: { ...graph, constraints: [
      { kind: "zero", value: { x: 0 } }, { kind: "zero", value: { x: 0 } },
    ] } });
    expect(singular.summary.verdict).toBe("not_proven");
    expect(singular.proof).toMatchObject([{ inclusion: null, reason: "singular pivot" }]);
  });

  it("gives byte-identical JSON for the same request, and the copy replays", () => {
    const a = JSON.stringify(prove(lantern())), b = JSON.stringify(solveGraph(lantern()));
    expect(a).toBe(b);
    const s = JSON.stringify(prove(sweep(64, 6)));
    expect(JSON.stringify(solveGraph(sweep(64, 6)))).toBe(s);
  });

  it("never spends more than maxLeaves leaves", () => {
    const free = prove(sweep(64, 6));
    expect(free.summary.verdict).toBe("not_proven");
    expect(allLeaves(free.proof).length).toBeGreaterThan(5);
    for (const cap of [1, 2, 5]) {
      const w = prove(sweep(cap, 6));
      const count = allLeaves(w.proof).length;
      expect(count).toBeLessThanOrEqual(cap);
      expect(count).toBe(w.summary.leaves);
      expect(w.summary.verdict).toBe("not_proven");
    }
    expect(prove(sweep(5, 6)).summary.stop).toMatch(/^leaf-budget: /);
  });

  it("never splits deeper than maxDepth", () => {
    for (const cap of [0, 1, 3]) {
      const w = prove(sweep(64, cap));
      expect(Math.max(...w.proof.map(depth))).toBeLessThanOrEqual(cap);
      expect(w.summary.leaves).toBeLessThanOrEqual(2 ** cap);
    }
  });

  it("finds a dogleg when the straight reach collides, and the straight-only answer is not proven", () => {
    const w = prove(lantern());
    expect(w.summary.verdict).toBe("clear");
    expect(w.route.length).toBe(3);
    expect(w.route[0]![0]).toEqual([-2.5, 0]);
    expect(w.route.at(-1)!.at(-1)).toEqual([2.5, 0]);
    // The middle leg runs at a fixed north offset that clears the tower (1 + 0.2 m).
    expect(Math.abs(sampleGraph(w, 0.5).drivers[1]!)).toBeGreaterThan(1.2);
    expect(readGraph({ ...w, route: w.route.slice(1) }, lantern()).status).toBe("rejected");
    const straight = prove(lantern(0));
    expect(straight.route.length).toBe(1);
    expect(straight.summary.verdict).toBe("not_proven");
  });
});

describe("sampleGraph", () => {
  it("never marks a hit known because someone edited the prefix", () => {
    const w = prove(slide());
    const sample = graphSampler(w);
    expect(sample(0.7).known).toBe(false);
    w.summary.prefix = w.summary.leaves;
    expect(sample(0.7).known).toBe(false);
    expect(() => sampleGraph(w, 0.7)).toThrow(/coverage mismatch/);
  });

  it("interpolates a quadratic segment and refuses a missing proof root", () => {
    const w = prove({ graph: slide().graph, motion: { kind: "path", segments: [[[0], [2], [10]]], tube: [0] } });
    expect(sampleGraph(w, 0.5).drivers).toEqual([3.5]);
    expect(() => sampleGraph({ ...w, proof: [] }, 0.5)).toThrow(/missing segment/);
  });

  it("evaluates the normalised range end to end and refuses any other t", () => {
    const w = prove(slide());
    expect(sampleGraph(w, 0).drivers).toEqual([0]);
    expect(sampleGraph(w, 1).drivers).toEqual([10]);
    expect(sampleGraph(w, 0.25).origins[0]![0]).toBeCloseTo(2.5, 12);
    for (const t of [-1e-9, 1 + 1e-9, NaN, Infinity, -Infinity, "0.5" as unknown as number])
      expect(() => sampleGraph(w, t)).toThrow(/sample time/);
  });

  it("marks samples beyond the verified prefix as not known, even where they draw the hit", () => {
    const w = prove(slide());
    expect(w.summary).toMatchObject({ verdict: "blocked", stop: "contact", failure: "block / post" });
    expect(w.summary.prefix).toBeGreaterThan(0);
    const verified = w.summary.verified![0]![1];
    expect(verified).toBeGreaterThan(0);
    expect(verified).toBeLessThan(0.7);
    expect(sampleGraph(w, 0).known).toBe(true);
    expect(sampleGraph(w, verified / 2).known).toBe(true);
    // 7 m is inside the post: drawn for illustration, never evidence.
    const hit = sampleGraph(w, 0.7);
    expect(hit.known).toBe(false);
    expect(hit.origins[0]![0]).toBeCloseTo(7, 12);
    expect(sampleGraph(w, 1).known).toBe(false);
  });
});

describe("contact and failure detail", () => {
  it("blocks via the pin search, and the reader re-checks the pin", () => {
    // Slide up 0–2 m; the part overlaps the post only below 0.4 m.
    const req: GraphRequest = {
      graph: {
        drivers: [{ id: "lift", range: [0, 2] }],
        joints: [{ id: "slide", kind: "P", parent: -1, at: [0, 0, 0], axis: 2, q: [{ d: 0 }] }],
        seed: [], constraints: [], rows: [],
        bodies: [{ id: "part", frame: 0, shape: box([1, 0, 0], 0.2) }, { id: "post", frame: -1, shape: box([1, 0, 0], 0.2) }],
        pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 6, maxLeaves: 64,
      },
      motion: { kind: "box" },
    };
    const w = prove(req);
    expect(w.summary).toMatchObject({ verdict: "blocked", leaves: 1, prefix: 0 });
    const contact = leaves(w.proof[0]!)[0]!.contact!;
    expect(contact.pin).toHaveLength(1);
    expect(contact.pin![0]!).toBeLessThan(0.4);
    const moved = (pin: number[]) => {
      const bad = JSON.parse(JSON.stringify(w)) as typeof w;
      leaves(bad.proof[0]!)[0]!.contact!.pin = pin;
      return readGraph(bad, req);
    };
    expect(moved([1.5])).toMatchObject({ status: "rejected", reason: expect.stringContaining("outside pinned body") });
    expect(moved([3])).toMatchObject({ status: "rejected", reason: expect.stringContaining("invalid contact pin") });
  });

  it("keeps a throwing leaf unresolved and tells the caller why", () => {
    // Dividing by a driver whose range spans zero throws inside the search.
    const req: GraphRequest = {
      graph: {
        drivers: [{ id: "gap", range: [-1, 1] }],
        joints: [{ id: "slide", kind: "P", parent: -1, at: [0, 0, 0], axis: 0, q: [{ op: "/", a: 1, b: { d: 0 } }] }],
        seed: [], constraints: [], rows: [], bodies: [], pairs: [], excludeAdjacent: false, maxDepth: 2, maxLeaves: 64,
      },
      motion: { kind: "box" },
    };
    const w = prove(req);
    // What a caller sees in the summary: not proven, a generic stop and no failure text.
    expect(w.summary).toMatchObject({ verdict: "not_proven", stop: "depth-limit: closure or domain", failure: null, prefix: 1 });
    // The cause rides on the unresolved leaves that threw, and only on those.
    const all = allLeaves(w.proof) as (Leaf3 & { reason?: string })[];
    expect(all.map(l => l.reason ?? null)).toEqual([null, "zero divisor", "zero divisor", null]);
    expect(all.filter(l => l.reason).every(l => l.inclusion === null && l.planes.length === 0)).toBe(true);
    // The reason is a diagnostic, not evidence: rewriting it changes nothing the reader decides.
    const forged = JSON.parse(JSON.stringify(w));
    forged.proof[0].left.right.reason = "clear";
    expect(readGraph(forged, req)).toMatchObject({ status: "ok", summary: w.summary });
  });

  it("throws on rejected input instead of returning a witness", () => {
    const bad = lantern();
    expect(() => solveGraph({ ...bad, graph: { ...bad.graph, maxLeaves: 0 } })).toThrow(/invalid graph/);
    expect(() => solveGraph({ ...bad, motion: { ...bad.motion, from: [-9, 0] } as Motion3 })).toThrow(/outside driver limits/);
  });
});
