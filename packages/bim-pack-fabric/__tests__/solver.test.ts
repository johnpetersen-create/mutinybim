/** @jest-environment node */
import { z } from "zod";
import fixturesJson from "./fixtures.json";
import {
  checkEquilibrium,
  checkPlanarity,
  solveCableNet,
  type CableNetInput,
  type Vec3,
} from "../src/solver";

const vec3Tuple = z.tuple([z.number(), z.number(), z.number()]);

const branchFixtureSchema = z.object({
  from: z.string(),
  to: z.string(),
  q_kN_per_m: z.number(),
});

const solveFixtureSchema = z.object({
  name: z.string(),
  anchors_m: z.record(z.string(), vec3Tuple),
  branches: z.array(branchFixtureSchema),
  loads_kN: z.record(z.string(), vec3Tuple).optional(),
  expect: z.object({
    free: z.record(z.string(), vec3Tuple),
    tension_kN: z.array(z.number()),
    pull_on_anchor_kN: z.record(z.string(), vec3Tuple),
    planar: z.boolean().optional(),
  }),
  note: z.string().optional(),
});

const refuseFixtureSchema = z.object({
  name: z.string(),
  anchors_m: z.record(z.string(), vec3Tuple),
  branches: z.array(branchFixtureSchema),
  loads_kN: z.record(z.string(), vec3Tuple).optional(),
});

const fixturesFileSchema = z.object({
  about: z.string(),
  solve: z.array(solveFixtureSchema),
  must_refuse: z.array(refuseFixtureSchema),
});

const parsedFixtures = fixturesFileSchema.parse(fixturesJson);
const SOLVE_FIXTURES = parsedFixtures.solve;
const REFUSE_FIXTURES = parsedFixtures.must_refuse;

function expectVec3Close(actual: Vec3 | undefined, expected: Vec3, digits = 9): void {
  expect(actual).toBeDefined();
  expect(actual![0]).toBeCloseTo(expected[0], digits);
  expect(actual![1]).toBeCloseTo(expected[1], digits);
  expect(actual![2]).toBeCloseTo(expected[2], digits);
}

describe("Force Density Method cable-net solver — fixtures", () => {
  it.each(SOLVE_FIXTURES.map((f) => [f.name, f] as const))(
    "solves %s with exact free positions, branch tensions, and all 3 components of every anchor pull",
    (_name, tc) => {
      const input: CableNetInput = {
        anchors_m: tc.anchors_m,
        branches: tc.branches,
        ...(tc.loads_kN ? { loads_kN: tc.loads_kN } : {}),
      };
      const res = solveCableNet(input);
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const sol = res.solution;

      // Every free node position, component by component.
      expect(Object.keys(sol.free_m).sort()).toEqual(Object.keys(tc.expect.free).sort());
      for (const [nodeId, expectedPos] of Object.entries(tc.expect.free)) {
        expectVec3Close(sol.free_m[nodeId], expectedPos, 9);
        expectVec3Close(sol.nodes_m[nodeId], expectedPos, 9);
      }

      // Every branch tension in input order.
      expect(sol.tension_kN).toHaveLength(tc.expect.tension_kN.length);
      for (let i = 0; i < tc.expect.tension_kN.length; i++) {
        expect(sol.tension_kN[i]).toBeCloseTo(tc.expect.tension_kN[i]!, 9);
        expect(sol.branches[i]!.tension_kN).toBeCloseTo(tc.expect.tension_kN[i]!, 9);
      }

      // ALL THREE components (fx, fy, fz) of EVERY anchor pull — never just the total magnitude.
      expect(Object.keys(sol.pull_on_anchor_kN).sort()).toEqual(
        Object.keys(tc.expect.pull_on_anchor_kN).sort(),
      );
      for (const [anchorId, expectedPull] of Object.entries(tc.expect.pull_on_anchor_kN)) {
        expectVec3Close(sol.pull_on_anchor_kN[anchorId], expectedPull, 9);
      }

      // Global equilibrium: sum of pulls on anchors equals sum of external loads, component by component.
      const sumPull: [number, number, number] = [0, 0, 0];
      for (const p of Object.values(sol.pull_on_anchor_kN)) {
        sumPull[0] += p[0];
        sumPull[1] += p[1];
        sumPull[2] += p[2];
      }
      const sumLoad: [number, number, number] = [0, 0, 0];
      for (const l of Object.values(tc.loads_kN ?? {})) {
        sumLoad[0] += l[0];
        sumLoad[1] += l[1];
        sumLoad[2] += l[2];
      }
      expectVec3Close(sumPull, sumLoad, 9);
      expectVec3Close(sol.equilibrium.globalBalance_kN, [0, 0, 0], 9);

      // Nodal equilibrium check passes at every free node.
      expect(sol.equilibrium.balanced).toBe(true);
      expect(sol.equilibrium.unbalancedNodes).toEqual([]);
      expect(sol.equilibrium.maxResidual_kN).toBeLessThan(1e-11);

      // Planarity flag when specified.
      if (tc.expect.planar !== undefined) {
        expect(sol.planar).toBe(tc.expect.planar);
      }
    },
  );

  it("saddle_raised_7m has identical tensions, identical 3D anchor pulls, and same out-of-plane depth as saddle", () => {
    const saddle = SOLVE_FIXTURES.find((f) => f.name === "saddle")!;
    const raised = SOLVE_FIXTURES.find((f) => f.name === "saddle_raised_7m")!;
    const r1 = solveCableNet(saddle);
    const r2 = solveCableNet(raised);
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;

    expect(r2.solution.planar).toBe(false);
    expect(r2.solution.outOfPlaneMax_m).toBeCloseTo(r1.solution.outOfPlaneMax_m, 9);
    for (let i = 0; i < r1.solution.tension_kN.length; i++) {
      expect(r2.solution.tension_kN[i]).toBeCloseTo(r1.solution.tension_kN[i]!, 12);
    }
    for (const id of Object.keys(r1.solution.pull_on_anchor_kN)) {
      expectVec3Close(r2.solution.pull_on_anchor_kN[id], r1.solution.pull_on_anchor_kN[id]!, 12);
    }
  });

  it.each(REFUSE_FIXTURES.map((f) => [f.name, f] as const))(
    "refuses %s with a clear reason",
    (name, tc) => {
      const res = solveCableNet({
        anchors_m: tc.anchors_m,
        branches: tc.branches,
        ...(tc.loads_kN ? { loads_kN: tc.loads_kN } : {}),
      });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.reason.length).toBeGreaterThan(10);
      if (name === "free_node_no_path_to_anchor") {
        expect(res.code).toBe("unanchored_free_node");
        expect(res.reason).toContain("D");
        expect(res.reason).toContain("E");
      }
      if (name === "zero_or_negative_q") {
        expect(res.code).toBe("non_positive_q");
      }
    },
  );
});

describe("Nodal equilibrium check — 10 mm nudge detection", () => {
  it("names an inner node nudged by 10 mm even when every anchor force is unchanged and still sums to zero", () => {
    // 3x3 interior-node hypar net: center node M connects ONLY to free neighbors (N, S, E, W).
    // Nudging M leaves every anchor-connected branch untouched, so all anchor pulls are identical
    // and global balance stays [0, 0, 0] — yet local equilibrium fails at M.
    const net: CableNetInput = {
      anchors_m: {
        A_NW: [-2, 2, 1],
        A_N: [0, 2, 0],
        A_NE: [2, 2, -1],
        A_W: [-2, 0, 0],
        A_E: [2, 0, 0],
        A_SW: [-2, -2, -1],
        A_S: [0, -2, 0],
        A_SE: [2, -2, 1],
      },
      branches: [
        // Anchor-to-inner-ring branches
        { from: "A_N", to: "N", q_kN_per_m: 2 },
        { from: "A_NW", to: "N", q_kN_per_m: 1 },
        { from: "A_NE", to: "N", q_kN_per_m: 1 },
        { from: "A_S", to: "S", q_kN_per_m: 2 },
        { from: "A_SW", to: "S", q_kN_per_m: 1 },
        { from: "A_SE", to: "S", q_kN_per_m: 1 },
        { from: "A_W", to: "W", q_kN_per_m: 2 },
        { from: "A_NW", to: "W", q_kN_per_m: 1 },
        { from: "A_SW", to: "W", q_kN_per_m: 1 },
        { from: "A_E", to: "E", q_kN_per_m: 2 },
        { from: "A_NE", to: "E", q_kN_per_m: 1 },
        { from: "A_SE", to: "E", q_kN_per_m: 1 },
        // Center node M connected only to free nodes N, S, W, E
        { from: "M", to: "N", q_kN_per_m: 3 },
        { from: "M", to: "S", q_kN_per_m: 3 },
        { from: "M", to: "W", q_kN_per_m: 3 },
        { from: "M", to: "E", q_kN_per_m: 3 },
      ],
    };

    const solved = solveCableNet(net);
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    expect(solved.solution.equilibrium.balanced).toBe(true);
    expect(solved.solution.planar).toBe(false);

    // Nudge inner node M by 10 mm (0.010 m) in +z.
    const mOrig = solved.solution.free_m["M"]!;
    const nudgedFree: Record<string, Vec3> = {
      ...solved.solution.free_m,
      M: [mOrig[0], mOrig[1], mOrig[2] + 0.01],
    };

    const check = checkEquilibrium(net, nudgedFree);

    // Global anchor forces still add up to zero!
    expectVec3Close(check.globalBalance_kN, [0, 0, 0], 12);

    // Yet the balance check catches the nudge and names node M first.
    expect(check.balanced).toBe(false);
    expect(check.maxResidualNode).toBe("M");
    expect(check.unbalancedNodes).toContain("M");
    expect(check.unbalancedNodes[0]).toBe("M");
    // Analytical residual at M: 4 branches * q=3 * (-0.01 m) = -0.12 kN in z.
    expectVec3Close(check.perNode_kN["M"], [0, 0, -0.12], 12);
    expect(check.perNodeMagnitude_kN["M"]).toBeCloseTo(0.12, 12);
  });

  it("also flags a 10 mm nudge of C in the four-spoke saddle with exact 0.08 kN residual", () => {
    const saddle = SOLVE_FIXTURES.find((f) => f.name === "saddle")!;
    const solved = solveCableNet(saddle);
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;

    const c = solved.solution.free_m["C"]!;
    const check = checkEquilibrium(saddle, { C: [c[0], c[1], c[2] + 0.01] });
    expect(check.balanced).toBe(false);
    expect(check.maxResidualNode).toBe("C");
    expect(check.unbalancedNodes).toEqual(["C"]);
    expectVec3Close(check.perNode_kN["C"], [0, 0, -0.08], 12);
  });
});

describe("Edge cases — deliberate refusal and handling", () => {
  const baseSaddle = SOLVE_FIXTURES.find((f) => f.name === "saddle")!;

  it("refuses zero force density (q = 0)", () => {
    const res = solveCableNet({
      anchors_m: baseSaddle.anchors_m,
      branches: [
        ...baseSaddle.branches.slice(0, 3),
        { from: "A4", to: "C", q_kN_per_m: 0 },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("non_positive_q");
  });

  it.each([
    ["NaN in anchor coordinate", { anchors_m: { ...baseSaddle.anchors_m, A1: [Number.NaN, 2, 1] as Vec3 }, branches: baseSaddle.branches }],
    ["+Infinity in anchor coordinate", { anchors_m: { ...baseSaddle.anchors_m, A2: [-2, Number.POSITIVE_INFINITY, -1] as Vec3 }, branches: baseSaddle.branches }],
    ["-Infinity in anchor coordinate", { anchors_m: { ...baseSaddle.anchors_m, A3: [-2, -2, Number.NEGATIVE_INFINITY] as Vec3 }, branches: baseSaddle.branches }],
    ["NaN in branch force density", { anchors_m: baseSaddle.anchors_m, branches: [{ from: "A1", to: "C", q_kN_per_m: Number.NaN }, ...baseSaddle.branches.slice(1)] }],
    ["Infinity in branch force density", { anchors_m: baseSaddle.anchors_m, branches: [{ from: "A1", to: "C", q_kN_per_m: Number.POSITIVE_INFINITY }, ...baseSaddle.branches.slice(1)] }],
    ["NaN in nodal load", { anchors_m: baseSaddle.anchors_m, branches: baseSaddle.branches, loads_kN: { C: [0, 0, Number.NaN] as Vec3 } }],
    ["Infinity in nodal load", { anchors_m: baseSaddle.anchors_m, branches: baseSaddle.branches, loads_kN: { C: [Number.NEGATIVE_INFINITY, 0, 0] as Vec3 } }],
  ])("refuses %s", (_label, input) => {
    const res = solveCableNet(input);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("non_finite");
  });

  it("refuses when no anchors are provided at all", () => {
    const res = solveCableNet({ anchors_m: {}, branches: baseSaddle.branches });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("missing_anchors");
  });

  it("refuses when a referenced anchor is missing from anchors_m (dangling unloaded spoke collapses to zero length)", () => {
    const { A4: _omitted, ...onlyThreeAnchors } = baseSaddle.anchors_m;
    const res = solveCableNet({
      anchors_m: onlyThreeAnchors,
      branches: baseSaddle.branches,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("zero_length_branch");
      expect(res.reason).toContain("A4");
    }
  });

  it("handles an unused declared anchor on purpose with zero pull and reports it in unusedAnchors", () => {
    const res = solveCableNet({
      anchors_m: { ...baseSaddle.anchors_m, A_UNUSED: [10, 10, 5] },
      branches: baseSaddle.branches,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.solution.unusedAnchors).toEqual(["A_UNUSED"]);
    expectVec3Close(res.solution.pull_on_anchor_kN["A_UNUSED"], [0, 0, 0], 12);
    expect(res.solution.pullMagnitude_kN["A_UNUSED"]).toBe(0);
  });

  it("refuses two anchors in the same spot (coincident anchors)", () => {
    const res = solveCableNet({
      anchors_m: {
        A1: [2, 2, 1],
        A2: [2, 2, 1],
        A3: [-2, -2, 1],
        A4: [2, -2, -1],
      },
      branches: baseSaddle.branches,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("coincident_anchors");
      expect(res.reason).toContain("A1");
      expect(res.reason).toContain("A2");
    }
  });

  it("refuses a self-loop zero-length branch (from === to)", () => {
    const res = solveCableNet({
      anchors_m: baseSaddle.anchors_m,
      branches: [...baseSaddle.branches, { from: "C", to: "C", q_kN_per_m: 1 }],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("self_loop_branch");
      expect(res.reason).toContain("C");
    }
  });

  it("refuses a branch that collapses to zero length because a load pushes a free node onto an anchor", () => {
    // Two anchors A=(0,0,0), B=(2,0,0), free node M connected to both with q=1.
    // Unloaded M is at (1,0,0). A load p_M = (-2, 0, 0) pulls M to (0,0,0) = A,
    // collapsing branch A -> M to length 0.
    const res = solveCableNet({
      anchors_m: { A: [0, 0, 0], B: [2, 0, 0] },
      branches: [
        { from: "A", to: "M", q_kN_per_m: 1 },
        { from: "M", to: "B", q_kN_per_m: 1 },
      ],
      loads_kN: { M: [-2, 0, 0] },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("zero_length_branch");
      expect(res.reason).toContain("M");
    }
  });

  it("refuses a load applied directly to an anchor or to a node not in any branch", () => {
    const onAnchor = solveCableNet({
      anchors_m: baseSaddle.anchors_m,
      branches: baseSaddle.branches,
      loads_kN: { A1: [0, 0, -1] },
    });
    expect(onAnchor.ok).toBe(false);
    if (!onAnchor.ok) expect(onAnchor.code).toBe("load_on_invalid_node");

    const onGhost = solveCableNet({
      anchors_m: baseSaddle.anchors_m,
      branches: baseSaddle.branches,
      loads_kN: { GHOST: [0, 0, -1] },
    });
    expect(onGhost.ok).toBe(false);
    if (!onGhost.ok) expect(onGhost.code).toBe("load_on_invalid_node");
  });

  it("handles a direct anchor-to-anchor cable with zero free nodes cleanly", () => {
    const res = solveCableNet({
      anchors_m: { A: [0, 0, 0], B: [3, 4, 0] },
      branches: [{ from: "A", to: "B", q_kN_per_m: 2 }],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.solution.free_m).toEqual({});
    expect(res.solution.tension_kN).toEqual([10]);
    expectVec3Close(res.solution.pull_on_anchor_kN["A"], [6, 8, 0], 12);
    expectVec3Close(res.solution.pull_on_anchor_kN["B"], [-6, -8, 0], 12);
    expect(res.solution.equilibrium.balanced).toBe(true);
    expect(res.solution.planar).toBe(true);
  });

  it("handles parallel branches between the same pair of nodes", () => {
    const res = solveCableNet({
      anchors_m: baseSaddle.anchors_m,
      branches: [
        { from: "A1", to: "C", q_kN_per_m: 1 },
        { from: "A1", to: "C", q_kN_per_m: 1 },
        { from: "A2", to: "C", q_kN_per_m: 2 },
        { from: "A3", to: "C", q_kN_per_m: 2 },
        { from: "A4", to: "C", q_kN_per_m: 2 },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expectVec3Close(res.solution.free_m["C"], [0, 0, 0], 12);
    expect(res.solution.tension_kN).toEqual([3, 3, 6, 6, 6]);
    expectVec3Close(res.solution.pull_on_anchor_kN["A1"], [-4, -4, -2], 12);
  });

  it("detects vertical and arbitrarily tilted planes accurately via checkPlanarity", () => {
    const vertical = checkPlanarity([
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 3],
      [0, 0, 3],
      [2, 0, 1.5],
    ]);
    expect(vertical.planar).toBe(true);
    expect(vertical.outOfPlaneMax_m).toBeLessThan(1e-12);

    const warped = checkPlanarity([
      [2, 2, 1],
      [-2, 2, -1],
      [-2, -2, 1],
      [2, -2, -1],
      [0, 0, 0],
    ]);
    expect(warped.planar).toBe(false);
    expect(warped.outOfPlaneMax_m).toBeCloseTo(1.0, 9);
  });
});

describe("Survey / UTM coordinates (local-origin solve)", () => {
  const OX = 630_000;
  const OY = 5_526_000;
  const OZ = 142.5;

  it("solves a saddle near x=630000, y=5526000 without relaxing balance tolerance, and still catches a 10 mm nudge", () => {
    const surveySaddle: CableNetInput = {
      anchors_m: {
        A1: [OX + 2, OY + 2, OZ + 1],
        A2: [OX - 2, OY + 2, OZ - 1],
        A3: [OX - 2, OY - 2, OZ + 1],
        A4: [OX + 2, OY - 2, OZ - 1],
      },
      branches: [
        { from: "A1", to: "C", q_kN_per_m: 2 },
        { from: "A2", to: "C", q_kN_per_m: 2 },
        { from: "A3", to: "C", q_kN_per_m: 2 },
        { from: "A4", to: "C", q_kN_per_m: 2 },
      ],
    };

    const res = solveCableNet(surveySaddle);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const sol = res.solution;
    expectVec3Close(sol.free_m["C"], [OX, OY, OZ], 9);
    expect(sol.tension_kN).toEqual([6, 6, 6, 6]);
    expectVec3Close(sol.pull_on_anchor_kN["A1"], [-4, -4, -2], 12);
    expectVec3Close(sol.pull_on_anchor_kN["A2"], [4, -4, 2], 12);
    expectVec3Close(sol.pull_on_anchor_kN["A3"], [4, 4, -2], 12);
    expectVec3Close(sol.pull_on_anchor_kN["A4"], [-4, 4, 2], 12);
    expect(sol.planar).toBe(false);
    expect(sol.equilibrium.balanced).toBe(true);
    expect(sol.equilibrium.maxResidual_kN).toBeLessThan(1e-12);

    // Independent global equilibrium check passes on the solved survey position.
    const unnudgedGlobal = checkEquilibrium(surveySaddle, sol.free_m);
    expect(unnudgedGlobal.balanced).toBe(true);
    expect(unnudgedGlobal.maxResidual_kN).toBeLessThan(1e-12);

    // Nudging C by 10 mm in y at survey coordinates (5,526,000 m) is caught immediately.
    // Note: Float64(5526000 + 0.01) - 5526000 = 0.009999999776482582 (~0.24 ULP), so -8*dy = -0.0799999982 kN.
    const c = sol.free_m["C"]!;
    const nudged = checkEquilibrium(surveySaddle, { C: [c[0], c[1] + 0.01, c[2]] });
    expect(nudged.balanced).toBe(false);
    expect(nudged.maxResidualNode).toBe("C");
    expect(nudged.unbalancedNodes).toEqual(["C"]);
    expectVec3Close(nudged.perNode_kN["C"], [0, -0.08, 0], 7);
  });

  it("solves an uneven saddle and catches an interior 10 mm nudge on a 3x3 net at x=630000, y=5526000", () => {
    const unevenSurvey: CableNetInput = {
      anchors_m: {
        A1: [OX + 2, OY + 2, 1],
        A2: [OX - 2, OY + 2, -1],
        A3: [OX - 2, OY - 2, 1],
        A4: [OX + 2, OY - 2, -1],
      },
      branches: [
        { from: "A1", to: "C", q_kN_per_m: 2 },
        { from: "A2", to: "C", q_kN_per_m: 2 },
        { from: "A3", to: "C", q_kN_per_m: 2 },
        { from: "A4", to: "C", q_kN_per_m: 6 },
      ],
    };
    const unevenRes = solveCableNet(unevenSurvey);
    expect(unevenRes.ok).toBe(true);
    if (!unevenRes.ok) return;
    expectVec3Close(unevenRes.solution.free_m["C"], [OX + 2 / 3, OY - 2 / 3, -1 / 3], 8);
    expectVec3Close(unevenRes.solution.pull_on_anchor_kN["A4"], [-8, 8, 4], 12);
    expect(unevenRes.solution.equilibrium.balanced).toBe(true);
    expect(unevenRes.solution.equilibrium.maxResidual_kN).toBeLessThan(1e-12);

    // 3x3 net at survey coordinates: nudge interior node M by 10 mm in x; anchor forces stay balanced, M is named first.
    const gridSurvey: CableNetInput = {
      anchors_m: {
        A_NW: [OX - 2, OY + 2, 1],
        A_N: [OX, OY + 2, 0],
        A_NE: [OX + 2, OY + 2, -1],
        A_W: [OX - 2, OY, 0],
        A_E: [OX + 2, OY, 0],
        A_SW: [OX - 2, OY - 2, -1],
        A_S: [OX, OY - 2, 0],
        A_SE: [OX + 2, OY - 2, 1],
      },
      branches: [
        { from: "A_N", to: "N", q_kN_per_m: 2 },
        { from: "A_NW", to: "N", q_kN_per_m: 1 },
        { from: "A_NE", to: "N", q_kN_per_m: 1 },
        { from: "A_S", to: "S", q_kN_per_m: 2 },
        { from: "A_SW", to: "S", q_kN_per_m: 1 },
        { from: "A_SE", to: "S", q_kN_per_m: 1 },
        { from: "A_W", to: "W", q_kN_per_m: 2 },
        { from: "A_NW", to: "W", q_kN_per_m: 1 },
        { from: "A_SW", to: "W", q_kN_per_m: 1 },
        { from: "A_E", to: "E", q_kN_per_m: 2 },
        { from: "A_NE", to: "E", q_kN_per_m: 1 },
        { from: "A_SE", to: "E", q_kN_per_m: 1 },
        { from: "M", to: "N", q_kN_per_m: 3 },
        { from: "M", to: "S", q_kN_per_m: 3 },
        { from: "M", to: "W", q_kN_per_m: 3 },
        { from: "M", to: "E", q_kN_per_m: 3 },
      ],
    };
    const gridRes = solveCableNet(gridSurvey);
    expect(gridRes.ok).toBe(true);
    if (!gridRes.ok) return;

    const m = gridRes.solution.free_m["M"]!;
    const check = checkEquilibrium(gridSurvey, {
      ...gridRes.solution.free_m,
      M: [m[0] + 0.01, m[1], m[2]],
    });
    expectVec3Close(check.globalBalance_kN, [0, 0, 0], 9);
    expect(check.balanced).toBe(false);
    expect(check.maxResidualNode).toBe("M");
    expect(check.unbalancedNodes[0]).toBe("M");
    expect(check.perNodeMagnitude_kN["M"]).toBeCloseTo(0.12, 9);
  });
});
