/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// Synthetic canopy, adapted from 5hyycjb77y/mutinybim 2b4b21b94,
// packages/bim-lint/src/geometry/r25-m146{,-witness}.ts.
// Checks only the declared two load paths and geometry, not fabric capacity.
import { solveRoutedTension, readRoutedTension, type RoutedTensionFixture } from "../src/geometry/routed-tension";

type Band = readonly [number, number];
type XYZ = readonly [number, number, number];
type Axis = 0 | 1 | 2;
type Point = { frame: number; point: XYZ };
type Expr = number | { op: "point"; axis: Axis; frame: number; point: XYZ }
  | { op: "axis"; frame: number; local: Axis; axis: Axis }
  | { op: "+" | "-" | "*"; a: Expr; b: Expr }
  | { op: "sqrt" | "square"; a: Expr };
type Row = { id: string; relation: ">" | ">=" | "<="; value: Expr; limit: number };
type BoardingInput = {
  maxTunnelM: number;
  motorSweepDeg: number;
  axialStrokeM: Band;
  seamLoadN: Band;
  freeM: Band;
  stiffnessNPerM: Band;
  soffitM: number;
  maxDepth: number;
};
const positive = (v: number, ceiling: number) => Number.isFinite(v) && v > 0 && v <= ceiling;
const band = (v: Band, limit: number) => Array.isArray(v) && v.length === 2 &&
  positive(v[0], limit) && v[0] <= v[1] && positive(v[1], limit);

function valid(f: BoardingInput) {
  return f && Object.keys(f).length === 8 && positive(f.maxTunnelM, 3) && f.maxTunnelM >= 1.25 &&
    positive(f.motorSweepDeg, 80) && band(f.axialStrokeM, 10) && band(f.seamLoadN, 5000) &&
    band(f.freeM, 4) && band(f.stiffnessNPerM, 1000) && positive(f.soffitM, 8) && f.soffitM >= 1.75 &&
    Number.isInteger(f.maxDepth) && f.maxDepth >= 0 && f.maxDepth <= 9;
}
const point = (p: Point, axis: Axis): Expr => ({ op: "point", ...p, axis });
const plus = (a: Expr, b: Expr): Expr => ({ op: "+", a, b });
const minus = (a: Expr, b: Expr): Expr => ({ op: "-", a, b });
const times = (a: Expr, b: Expr): Expr => ({ op: "*", a, b });
const axes = [0, 1, 2] as const;
const datum: XYZ = [0, 0, 0];
const header = (frame: number, id: string, center: XYZ) => ({
  frame, id, shape: { kind: "box", center, half: [0.0625, 0.375, 0.0625] },
} as const);
function eye({ frame, point: [x, y, z] }: Point, id: string) {
  // An integral boss at the outer header face, radius 1/64 m. Model its
  // barrel and rounded ends as a capsule. Load datum is the axis midpoint.
  return { frame, id, shape: { kind: "capsule", a: [x, y, z - 0.03125],
    b: [x, y, z + 0.03125], radius: 0.015625 } } as const;
}

/** Rebuild the mechanical question only. No sampling or verdicts here.
 * World terminal; rolling chassis → 20:40 gear → tilt → tunnel → 10 mm/rev
 * vertical jack. The terminal does NOT translate with the chassis. */
function boardingModel(f: BoardingInput): RoutedTensionFixture {
  if (!valid(f)) throw Error("M146 missing or invalid dimensional or material band");
  const drivers = [
    { id: "Wheel deg", range: [0, 72] }, { id: "Ring motor deg", range: [-f.motorSweepDeg, f.motorSweepDeg] },
    { id: "Tilt deg", range: [-4, 6] }, { id: "Tunnel m", range: [1.25, f.maxTunnelM] },
    { id: "Jack screw deg", range: [0, 720] },
  ] as const;
  const joints = [
    { id: "Wheel travel", parent: -1, at: datum, kind: "P", axis: 0,
      q: [{ op: "*", a: 0.25, b: { op: "rad", a: { d: 0 } } }] },
    { id: "Rotunda", parent: 0, at: [0, 0, 1.5], kind: "R", axis: 2, q: [{ op: "*", a: 0.5, b: { d: 1 } }] },
    { id: "Tilt", parent: 1, at: datum, kind: "R", axis: 1, q: [{ d: 2 }] },
    { id: "Tunnel", parent: 2, at: datum, kind: "P", axis: 0, q: [{ d: 3 }] },
    { id: "Cabin", parent: 3, at: datum, kind: "P", axis: 2,
      q: [{ op: "/", a: { op: "*", a: 0.01, b: { d: 4 } }, b: 360 }] },
  ] as const;
  const bodies: (ReturnType<typeof header> | ReturnType<typeof eye>)[] = [
    header(-1, "Terminal header", [0.0625, 0, 1.625]), header(4, "Cabin header", [-0.0625, 0, 0.125]),
  ];
  const require: Row[] = [], guards: Row[] = [];
  const members = ([-0.3125, 0.3125] as const).map(y => {
    const id = y < 0 ? "Port" : "Starboard";
    const base: Point = { frame: -1, point: [0.125, y, 1.625] };
    const end: Point = { frame: 4, point: [-0.125, y, 0.125] };
    bodies.push(eye(base, id + " terminal pin"), eye(end, id + " cabin pin"));
    const offset = (axis: Axis) => minus(point(end, axis), point(base, axis));
    const length: Expr = { op: "sqrt", a: axes.map((k): Expr => ({ op: "square", a: offset(k) })).reduce(plus) };
    // The load line must leave the front of each mounting plate. The
    // cabin face normal points along -local X; its load direction is -offset.
    const projection = axes.map(axis => times(offset(axis), { op: "axis", frame: 4, local: 0, axis })).reduce(plus);
    require.push(
      { id: id + " terminal departure m", relation: ">", value: offset(0), limit: 0 },
      { id: id + " cabin departure m", relation: ">", value: projection, limit: 0 },
      { id: id + " minimum span m", relation: ">=", value: length, limit: f.axialStrokeM[0] },
      { id: id + " maximum span m", relation: "<=", value: length, limit: f.axialStrokeM[1] });
    // For a strictly positive minimum, the longest free length and lowest
    // stiffness give the limiting case in tension. A non-positive extension
    // fails that minimum too. No take-up, no compiler-owned lash indices.
    require.push({ id: id + " preload N", relation: ">=", limit: f.seamLoadN[0],
      value: times(minus(length, f.freeM[1]), f.stiffnessNPerM[0]) });
    // A ruled surface between the two straight seams is a convex combination
    // of four points. The whole canopy, including its declared 100 mm
    // displacement allowance, then lies in the same two open half-spaces.
    // Guard only: an outer hull overlap is NOT a material contact witness.
    for (const p of [base, end]) {
      const label = id + (p.frame === -1 ? " terminal" : " cabin");
      guards.push(
        { id: label + " above apron", relation: ">", value: minus(point(p, 2), 0.1), limit: 0 },
        { id: label + " below soffit", relation: ">", value: minus(f.soffitM, plus(point(p, 2), 0.1)), limit: 0 });
    }
    return { id, route: { kind: "eyes", anchors: [base, end] }, freeM: f.freeM,
      stiffnessNPerM: f.stiffnessNPerM, takeUp: { baseM: 0 }, takeUpLimitsM: [0, 0],
      mode: "taut", capN: f.seamLoadN[1] } as const;
  });
  // Terminal versus cabin pairs only; integral pin/header intersections on
  // the same side are intentional. 5 mm additional radial keep-out per body.
  const pairs = [0, 2, 4].flatMap(i => [1, 3, 5].map(j => [i, j] as const));
  return { graph: { drivers, joints, bodies, pairs, guards, excludeAdjacent: false, seed: [], constraints: [],
    rows: [], maxDepth: f.maxDepth, maxLeaves: 128, hooks: {
      require, inflate: bodies.map((_, body) => ({ body, radius: 0.005 })),
    } }, members };
}

const preset: BoardingInput = {
  maxTunnelM: 2.75, motorSweepDeg: 20, axialStrokeM: [0.8, 3], seamLoadN: [10, 275],
  freeM: [0.65, 0.7], stiffnessNPerM: [100, 120], soffitM: 2.125, maxDepth: 6,
};
const replay = (changes: Partial<BoardingInput>) => {
  const input = { ...preset, ...changes };
  const proof = JSON.parse(JSON.stringify(solveRoutedTension(boardingModel(input))));
  return readRoutedTension(proof, boardingModel(input));
};

it("keeps two loaded seams, guides and their four pins bound to the moving headers", () => {
  expect(replay({})).toMatchObject({ status: "ok", summary: { verdict: "clear" } });
  expect(replay({ seamLoadN: [10, 15] })).toMatchObject({
    status: "ok", summary: { verdict: "blocked", failure: "Port: tension cap N" },
  });
  expect(replay({ axialStrokeM: [0.4, 0.6] })).toMatchObject({
    status: "ok", summary: { verdict: "blocked", failure: "Port maximum span m" },
  });
  expect(replay({ seamLoadN: [250, 275] })).toMatchObject({
    status: "ok", summary: { verdict: "blocked", failure: "Port preload N" },
  });
});

it("withholds unresolved soffit and tension cells", () => {
  expect(replay({ soffitM: 1.9, maxDepth: 0 })).toMatchObject({ status: "ok", summary: { verdict: "not_proven" } });
  expect(replay({ seamLoadN: [10, 265] })).toMatchObject({ status: "ok", summary: { verdict: "not_proven" } });
});

it("requires the current mounting and preload question after serialization", () => {
  const proof = JSON.parse(JSON.stringify(solveRoutedTension(boardingModel(preset))));
  expect(readRoutedTension(proof).status).toBe("unbound");
  expect(readRoutedTension(proof, boardingModel({ ...preset, soffitM: 2.3 })).status).toBe("rejected");
  expect(readRoutedTension(proof, boardingModel({ ...preset, seamLoadN: [11, 275] })).status).toBe("rejected");
});

it("keeps the middle of the stroke even when both end bands are taut", () => {
  const free = 2 * Math.hypot(2, 0.5) - Math.sqrt(17) / 100;
  const check = (range: Band) => {
    const q: RoutedTensionFixture = {
      graph: {
        drivers: [{ id: "Eye m", range }],
        joints: [{ id: "Eye", parent: -1, kind: "P", axis: 2, at: [0, 0, 0], q: [{ d: 0 }] }],
        seed: [], constraints: [], rows: [], bodies: [], pairs: [], excludeAdjacent: false, maxDepth: 10, maxLeaves: 256,
      },
      members: [{
        id: "Line", mode: "taut", capN: 5000, freeM: [free, free], stiffnessNPerM: [100000, 100000],
        takeUp: { baseM: 0 }, takeUpLimitsM: [0, 0], route: { kind: "eyes", anchors: [
          { frame: -1, point: [-2, 0, 0] }, { frame: 0, point: [0, 0, 0] }, { frame: -1, point: [2, 0, 0] },
        ] },
      }],
    };
    return readRoutedTension(solveRoutedTension(q), q);
  };
  for (const range of [[-0.51, -0.49], [0.49, 0.51]] as const) {
    expect(check(range)).toMatchObject({ status: "ok", summary: { verdict: "clear" } });
  }
  expect(check([-0.5, 0.5])).toMatchObject({ status: "ok", summary: { verdict: "blocked" } });
});

it("checks a Starboard-only limit independently of Port, bound to that new question", () => {
  const fixture = boardingModel(preset);
  const question: RoutedTensionFixture = { ...fixture, members: fixture.members.map(m => m.id === "Starboard" ? { ...m, capN: 15 } : m) };
  expect(readRoutedTension(solveRoutedTension(question), question)).toMatchObject({ status: "ok", summary: { verdict: "blocked", failure: "Starboard: tension cap N" } });
  expect(readRoutedTension(solveRoutedTension(fixture), question).status).toBe("rejected");
});
