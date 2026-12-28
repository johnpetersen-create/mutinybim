/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel — joint evidence must replay without installed add-ons.
import {
  auditGraph, graphRoute, readGraph, type GraphRequest, type GraphWitness, type Segment3,
} from "../src/geometry/joint-graph-witness";

const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function reach(): GraphWitness {
  // Driver 0, axis 0, a zero-width domain, zero endpoints and tube, zero
  // attempts, maxDepth 0, and false are all valid declarations, not missing values.
  return {
    schema: "mutiny.spatial/3", kind: "joint-graph",
    request: {
      graph: {
        drivers: [{ id: "travel", range: [0, 0] }],
        joints: [{ id: "slide", kind: "P", parent: -1, at: [0, 0, 0], axis: 0, q: [{ d: 0 }] }],
        seed: [], constraints: [], rows: [],
        bodies: [], pairs: [], excludeAdjacent: false, maxDepth: 0, maxLeaves: 1,
      },
      motion: { kind: "reach", from: [0], to: [0], tube: [0], attempts: 0 },
    },
    route: [[[0], [0]]],
    proof: [{ inclusion: { box: [], inverse: [] }, planes: [] }],
    summary: { verdict: "clear", stop: null, failure: null, leaves: 1, prefix: 1, verified: [[0, 1]] },
  };
}

describe("reader lookup boundaries", () => {
  it("keeps zero and false, but never authorizes a read without an expected request", () => {
    const w = wire(reach()), q = wire(w.request);
    expect(readGraph(w, q)).toEqual({ status: "ok", summary: w.summary, unpaired: [] });
    expect(readGraph(w)).toMatchObject({ status: "unbound", reason: "no expected request" });
    const absent: GraphRequest | undefined = undefined;
    expect(readGraph(w, absent)).toMatchObject({ status: "unbound", reason: "no expected request" });
    expect(Reflect.apply(auditGraph, undefined, [w, absent])).toEqual({ status: "rejected", reason: "Error: no expected request" });
  });

  it("rejects a different retained question", () => {
    const w = wire(reach()), expected = wire(w.request);
    expect(readGraph(w, { ...expected, graph: { ...expected.graph, excludeAdjacent: true } }))
      .toEqual({ status: "rejected", reason: "Error: different question" });
  });

  it.each(["from", "to"] as const)("rejects an absent %s endpoint", endpoint => {
    const w = reach();
    if (w.request.motion.kind !== "reach") throw Error("expected reach fixture");
    const { [endpoint]: omitted, ...motion } = w.request.motion;
    expect(omitted).toEqual([0]);
    expect(readGraph(wire({ ...w, request: { ...w.request, motion } })))
      .toEqual({ status: "rejected", reason: "Error: wrong endpoints" });
  });

  it("rejects a reach route missing its first and last controls", () => {
    const w = reach();
    expect(readGraph(wire({ ...w, route: [[]] }), wire(w.request)))
      .toEqual({ status: "rejected", reason: "Error: wrong endpoints" });
  });

  it("refuses a non-array reach segment without a member-call error", () => {
    const w = reach();
    expect(readGraph(wire({ ...w, route: [{}] }), wire(w.request)))
      .toEqual({ status: "rejected", reason: "Error: wrong endpoints" });
  });

  it("rejects sparse routes and control vectors before domain evaluation", () => {
    const w = reach();
    const route = new Array<Segment3>(2);
    route[0] = [[0], [0]];
    const q: GraphRequest = { graph: { ...w.request.graph, maxLeaves: 2 }, motion: { kind: "path", segments: route, tube: [0] } };
    expect(() => graphRoute(q, route)).toThrow("disconnected path");
    const sparse = new Array<number>(1);
    const controls = [[[0], sparse, [0]]];
    expect(() => graphRoute(w.request, controls)).toThrow("outside driver limits");
    expect(readGraph({ ...w, route: controls }, w.request)).toEqual({ status: "rejected", reason: "Error: sparse receipt" });
  });

  it.each([0, 2])("refuses %i proof roots for a one-root route", n => {
    const w = reach();
    const proof = Array.from({ length: n }, () => ({ inclusion: { box: [], inverse: [] }, planes: [] }));
    expect(readGraph(wire({ ...w, proof }), wire(w.request)))
      .toEqual({ status: "rejected", reason: "Error: missing segment" });
  });
});
