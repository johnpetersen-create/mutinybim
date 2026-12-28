/** @jest-environment node
 * @mutinybim-bare-kernel
 */
import { solveLoopNetwork, type NetworkSolveProblem } from "../src/connections/solve";

const straight: NetworkSolveProblem = {
  nodes: [{ id: "S", demand: -5 }, { id: "T", demand: 5 }],
  edges: [{ id: "one", from: "S", to: "T" }],
  drop: (_edge, flow) => ({ drop: flow, slope: 1 }),
  reference: { nodeId: "S", potential: 100 },
};
const parallel: NetworkSolveProblem = {
  ...straight,
  edges: [...straight.edges, { id: "two", from: "S", to: "T" }],
};
const malformedProblems: readonly [string, NetworkSolveProblem][] = [
  ["invalid final chord after a below-tolerance correction", { ...parallel, reference: undefined, drop: (edge, flow) => ({ drop: edge.id === "two" && flow !== 0 ? NaN : flow * 1e-7, slope: 1 }) }],
  ["NaN tree drop", { ...straight, drop: () => ({ drop: NaN, slope: 1 }) }],
  ["infinite loop slope", { ...parallel, drop: (_edge, flow) => ({ drop: flow, slope: Infinity }) }],
  ["negative loop slope", { ...parallel, drop: (_edge, flow) => ({ drop: flow, slope: -1 }) }],
  ["non-finite initial flow", { ...parallel, edges: [straight.edges[0]!, { id: "two", from: "S", to: "T", initialFlow: Infinity }] }],
  ["non-finite reference", { ...straight, reference: { nodeId: "S", potential: NaN } }],
  ["missing singleton reference", { nodes: [{ id: "real" }], edges: [], drop: straight.drop, reference: { nodeId: "ghost", potential: 100 } }],
  ["overflowing loop slope", { ...parallel, drop: (_edge, flow) => ({ drop: flow, slope: Number.MAX_VALUE }) }],
  ["overflowing potential", { ...straight, reference: { nodeId: "S", potential: -Number.MAX_VALUE }, drop: () => ({ drop: Number.MAX_VALUE, slope: 1 }) }],
];
describe("loop solver numerical input and output boundaries", () => {
  it.each(malformedProblems)("refuses %s without returning a numeric result", (_label, problem) => {
    const result = solveLoopNetwork(problem);
    expect(result.status).toBe("invalid");
    expect(result).not.toHaveProperty("flows");
    expect(result).not.toHaveProperty("potentials");
  });
  it("refuses convergence when a finite starting flow rounds away the demand", () => {
    const solve = (initialFlow: number) => solveLoopNetwork({
      ...parallel,
      edges: [straight.edges[0]!, { id: "two", from: "S", to: "T", initialFlow }],
    });
    // 5 - 1e18 rounds to -1e18. One correction then leaves both flows zero and the next correction is zero.
    const lost = solve(1e18);
    expect(lost).toMatchObject({ status: "invalid", message: expect.stringContaining("do not balance") });
    expect(lost).not.toHaveProperty("flows");
    expect(lost).not.toHaveProperty("potentials");
    expect(solve(1e6)).toMatchObject({
      status: "converged", flows: { one: 2.5, two: 2.5 }, potentials: { S: 100, T: 97.5 },
    });
  });
  it.each(["S", "T"])("checks small branches independently of the largest demand with %s as reference", (nodeId) => {
    const solve = (initialFlow: number) => solveLoopNetwork({
      ...parallel,
      nodes: [{ id: "S", demand: -10_000_000_005 }, { id: "B", demand: 10_000_000_000 }, { id: "T", demand: 5 }],
      edges: [straight.edges[0]!, { id: "two", from: "S", to: "T", initialFlow }, { id: "bulk", from: "S", to: "B" }],
      reference: { nodeId, potential: 100 },
    });
    expect(solve(1e18)).toMatchObject({ status: "invalid", message: expect.stringContaining("do not balance") });
    expect(solve(1e6)).toMatchObject({ status: "converged", flows: { one: 2.5, two: 2.5, bulk: 10_000_000_000 } });
  });
  it("keeps valid tree and parallel results, including negative potential", () => {
    expect(solveLoopNetwork({ ...straight, reference: { nodeId: "S", potential: -100 } })).toMatchObject({
      status: "converged", loops: 0, flows: { one: 5 }, potentials: { S: -100, T: -105 },
    });
    expect(solveLoopNetwork(parallel)).toMatchObject({
      status: "converged", loops: 1, flows: { one: 2.5, two: 2.5 }, potentials: { S: 100, T: 97.5 },
    });
  });
  it("keeps zero total slope divergent and flow-only trees independent of drop", () => {
    expect(solveLoopNetwork({ ...parallel, drop: () => ({ drop: 0, slope: 0 }) }).status).toBe("diverged");
    expect(solveLoopNetwork({ ...straight, reference: undefined, drop: () => { throw new Error("unused drop"); } })).toMatchObject({
      status: "converged", flows: { one: 5 }, potentials: null,
    });
  });
});
