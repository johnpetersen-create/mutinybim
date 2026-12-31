/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// @mutinybim-bare-kernel — joint evidence must replay without installed add-ons.
// Couplings and closed loops the joint graph accepts. Every expected number is worked out by hand from the declared
// ratio or triangle, so a changed ratio or a lost equation shows up here. Metres and degrees; east, north, up.
import { solveGraph } from "../src/geometry/joint-graph";
import { readGraph, type Band, type Constraint3, type GraphVerdict, type Joint3, type JointGraph, type Reading3, type Scalar } from "../src/geometry/joint-graph-witness";

const O = [0, 0, 0] as const;
const d: Scalar = { d: 0 };
const x = (i: number): Scalar => ({ x: i });
const near = (v: number, r = 0.5): Band => [v - r, v + r];
const at = (frame: number, axis: 0 | 1 | 2, point: Joint3["at"] = O): Scalar => ({ op: "point", frame, point, axis });
/** The reading must lie within `slack` of `expected`: two one-sided rows. */
const reads = (id: string, value: Scalar, expected: number, slack = 1e-6): Reading3[] => [
  { id: `${id} at least`, value, relation: ">=", limit: expected - slack },
  { id: `${id} at most`, value, relation: "<=", limit: expected + slack },
];
const graph = (range: Band, over: Partial<JointGraph>): JointGraph => ({
  drivers: [{ id: "input", range }], joints: [], seed: [], constraints: [], rows: [], bodies: [], pairs: [],
  excludeAdjacent: false, maxDepth: 8, maxLeaves: 256, ...over,
});

/** Solve, then replay a JSON copy against the question that was asked. */
function verdict(g: JointGraph): GraphVerdict {
  const request = { graph: g, motion: { kind: "box" as const } }, w = solveGraph(request);
  expect(readGraph(JSON.parse(JSON.stringify(w)), request)).toMatchObject({ status: "ok", summary: w.summary });
  return w.summary.verdict;
}

describe("one coupling, driven to 90°", () => {
  const cases: [string, Constraint3, number][] = [
    ["20 teeth driving 40, turning the other way", { kind: "gear", input: d, output: x(0), factor: -20 / 40 }, -45],
    ["a 2:1 bevel pair", { kind: "bevel", input: d, output: x(0), factor: 2 }, 180],
    ["an 8 mm lead screw, a quarter turn", { kind: "screw", input: d, output: x(0), factor: 0.008 }, 0.002],
    ["a 300 mm roller, a quarter turn", { kind: "roll", input: d, output: x(0), factor: 0.3 }, 0.3 * Math.PI / 2],
  ];
  it.each(cases)("%s", (_, coupling, expected) => {
    const g = graph([90, 90], { seed: [near(expected)], constraints: [coupling] });
    expect(verdict({ ...g, rows: reads("output", x(0), expected) })).toBe("clear");
    expect(verdict({ ...g, rows: reads("output", x(0), expected * 1.01) })).toBe("blocked");
  });
});

describe("a chain of couplings with play", () => {
  // 0–90° in, halved by the bevel and reversed by the gear: the shaft reaches 45°, or 46° with the bevel's ±1° of play.
  // An 80 mm lead then travels 80 × 46 / 360 = 10.2 mm, and a 300 mm roller 0.3 × 46° = 241 mm.
  const chain = (play: number, maxDepth = 8) => graph([0, 90], {
    maxDepth, lash: [[-1, 1], [-play, play]], seed: [near(0, 2), near(0, 2), near(0, 0.1), near(0, 0.1)],
    constraints: [
      { kind: "bevel", input: d, output: x(0), factor: -0.5, lash: 0 },
      { kind: "gear", input: x(0), output: x(1), factor: -1 },
      { kind: "screw", input: x(1), output: x(2), factor: 0.08, lash: 1 },
      { kind: "roll", input: x(1), output: x(3), factor: 0.3 },
    ],
    rows: [{ id: "stroke", value: x(2), relation: "<=", limit: 0.012 }, { id: "track", value: x(3), relation: "<=", limit: 0.25 }],
  });
  it("keeps a 12 mm stroke with ±1 mm of play in the screw", () => expect(verdict(chain(0.001))).toBe("clear"));
  it("does not promise the stroke with ±20 mm of play", () => expect(verdict(chain(0.02, 2))).toBe("not_proven"));
});

describe("joints that turn about more than one axis, or turn and slide", () => {
  it.each<[string, Pick<Joint3, "kind" | "axis" | "q" | "lead">, Joint3["at"], readonly [number, number, number]]>([
    // A quarter turn about up takes an east arm to north; an 80 mm lead lifts it 20 mm.
    ["a helix", { kind: "H", axis: 2, q: [d], lead: 0.08 }, [1, 0, 0], [0, 1, 0.02]],
    // About east then north: the second turn sends an east arm down, and the first swings down to north.
    ["a universal joint", { kind: "U", axis: 0, q: [d, d] }, [1, 0, 0], [0, 1, 0]],
    // About east, north, then up: the last turn sends an east arm north, the middle one leaves it, the first lifts it.
    ["a ball joint", { kind: "S", axis: 0, q: [d, d, d] }, [1, 0, 0], [0, 0, 1]],
  ])("%s at 90°", (_, joint, arm, tip) => {
    const g = graph([90, 90], { joints: [{ id: "joint", parent: -1, at: O, ...joint }] });
    expect(verdict({ ...g, rows: ([0, 1, 2] as const).flatMap(i => reads(`axis ${i}`, at(0, i, arm), tip[i])) })).toBe("clear");
    expect(verdict({ ...g, rows: reads("axis", at(0, 1, arm), tip[1] + 0.01) })).toBe("blocked");
  });
});

describe("closed loops", () => {
  it("holds a rod's length: 3 m along and a 5 m rod put the slider 4 m up", () => {
    const g = graph([3, 3], {
      joints: [{ id: "along", parent: -1, at: O, kind: "P", axis: 0, q: [d] }, { id: "up", parent: -1, at: O, kind: "P", axis: 2, q: [x(0)] }],
      seed: [near(4)], constraints: [{ kind: "distance", a: 0, b: 1, from: O, to: O, length: 5 }],
    });
    expect(verdict({ ...g, rows: reads("height", at(1, 2), 4) })).toBe("clear");
    expect(verdict({ ...g, rows: reads("height", at(1, 2), 4.01) })).toBe("blocked");
  });

  // Two hinged legs on crossed axes (a Sarrus lift) hold the top level: each 1 m pair rises 2 sin(angle).
  const lift = (range: Band, limit: number, start = range[0]): JointGraph => {
    const leg = (axis: 0 | 1, first: number, turns: readonly Scalar[]): Joint3[] => turns.map((q, i) => {
      const out = i === 0 ? 0 : i === 1 ? 1 : -1; // foot, then a metre out to the knee, and a metre back to the top
      return { id: `leg ${axis} hinge ${i}`, parent: i ? first + i - 1 : -1, axis, kind: "R", q: [q], at: axis === 1 ? [out, 0, 0] : [0, out, 0] };
    });
    return graph(range, {
      joints: [...leg(1, 0, [{ op: "*", a: -1, b: d }, x(0), x(1)]), ...leg(0, 3, [x(2), x(3), x(4)])],
      seed: [2, -1, 1, -2, 1].map(k => near(k * start)),
      constraints: [{ kind: "planar-pack", a: 2, b: 5, normal: 1, otherNormal: 0 }],
      rows: [{ id: "top", value: at(2, 2), relation: "<=", limit }],
    });
  };
  it("raises a crossed-leg lift through its whole stroke", () => {
    expect(verdict({ ...lift([30, 30], 2), rows: reads("top", at(2, 2), 1) })).toBe("clear");
    expect(verdict(lift([20, 60], 1.74))).toBe("clear"); // 2 sin 60° = 1.732
    expect(verdict(lift([20, 60], 1.72))).toBe("blocked");
    expect(verdict(lift([20, 60], 1.74, 40))).toBe("not_proven"); // the legs don't start where the seed says
  });

  it.each(["SE3", "SO3"] as const)("closes %s across a half turn", kind => {
    const slides = kind === "SE3" ? ([0, 1, 2] as const) : [], n = slides.length;
    const g = graph([179, 181], {
      joints: [
        { id: "reference", parent: -1, at: O, kind: "R", axis: 1, q: [d] },
        ...slides.map((axis, i): Joint3 => ({ id: `slide ${i}`, parent: i || -1, at: O, kind: "P", axis, q: [x(i)] })),
        { id: "wrist", parent: n || -1, at: O, kind: "S", axis: 0, q: [x(n), x(n + 1), x(n + 2)] },
      ],
      constraints: [{ kind, a: 0, b: n + 1 }],
      seed: [...slides.map(() => 0), 0, 179, 0].map(v => near(v, 0.1)),
    });
    const tilt: Scalar = { op: "axis", frame: n + 1, local: 2, axis: 2 };
    expect(verdict({ ...g, rows: [{ id: "upside down", value: tilt, relation: "<=", limit: -0.99 }] })).toBe("clear");
    expect(verdict({ ...g, rows: [{ id: "upright", value: tilt, relation: ">=", limit: 0.99 }] })).toBe("blocked");
  });
});
