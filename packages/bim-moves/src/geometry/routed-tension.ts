// SPDX-License-Identifier: Apache-2.0
/** Tension over a declared routed member, compiled into native G5 readings. */
import { solveGraph } from "./joint-graph";
import { evaluateGraph, graphGrammar, inspectGraph, readGraph, type Band, type GraphRequest, type GraphWitness, type JointGraph } from "./joint-graph-witness";
import {
  snapshotRoutedTensionData, readRoutedTensionBinding, routeTensionQuestion, sameRoutedTensionFixture,
  type RoutedTensionFixture as Fixture, type RoutedTensionMember, type TensionAnchor,
} from "./routed-tension-witness";

export type RoutedTensionFixture = Fixture<JointGraph>;
export interface RoutedTensionReceipt {
  readonly model: "routed-tension/v1";
  readonly fixture: RoutedTensionFixture;
  readonly witness: GraphWitness;
}
export function solveRoutedTension(input: RoutedTensionFixture): RoutedTensionReceipt {
  const fixture = snapshotRoutedTensionData(input);
  // Authored references must resolve before the compiler appends its own material bands.
  graphGrammar(fixture.graph);
  const { request } = routeTensionQuestion(fixture);
  return { model: "routed-tension/v1", fixture, witness: solveGraph(request as GraphRequest) };
}
export function readRoutedTension(input: unknown, expected?: RoutedTensionFixture): ReturnType<typeof readGraph> {
  try {
    return readSnapshot(snapshotRoutedTensionData(input, true) as RoutedTensionReceipt,
      expected === undefined ? undefined : snapshotRoutedTensionData(expected));
  } catch {
    return { status: "rejected", reason: "invalid route receipt" };
  }
}

function readSnapshot(w: RoutedTensionReceipt, expected?: RoutedTensionFixture): ReturnType<typeof readGraph> {
  try {
    graphGrammar(w.fixture.graph);
    if (w?.model !== "routed-tension/v1" || typeof w !== "object" || Array.isArray(w) ||
      Object.keys(w).length !== 3 || !["model", "fixture", "witness"].every(k => Object.hasOwn(w, k)) || !w.witness ||
      !readRoutedTensionBinding(w.fixture, w.witness.request) ||
      expected !== undefined && !sameRoutedTensionFixture(w.fixture, expected)) {
      return { status: "rejected", reason: "route and native graph question differ" };
    }
    // A structurally valid receipt alone is unbound; never stand it in for
    // an independently supplied receiving question.
    if (expected === undefined) return readGraph(w.witness);
    const compiled = routeTensionQuestion(expected).request;
    return readGraph(w.witness, compiled as GraphRequest);
  } catch {
    return { status: "rejected", reason: "invalid route receipt" };
  }
}

const clampPositive = ([lo, hi]: Band): Band => [Math.max(0, lo), Math.max(0, hi)];
export function inspectRoutedTension(input: RoutedTensionReceipt, expected: RoutedTensionFixture) {
  const w = snapshotRoutedTensionData(input, true);
  const checked = readSnapshot(w, expected === undefined ? undefined : snapshotRoutedTensionData(expected));
  if (checked.status !== "ok") throw Error(checked.reason);
  const native = inspectGraph(w.witness);
  // This display entry point may inspect the fixture's explicit joints only.
  // Native graph still certifies implicit graphs, but its inspectGraph report
  // doesn't expose the per-leaf implicit enclosure to this layer.
  const graph = w.witness.request.graph;
  const { measurements } = routeTensionQuestion(w.fixture);
  const bands = graph.seed.length ? null : native.cells.map(cell => {
    const state = evaluateGraph(graph, cell.drivers, []);
    return { drivers: cell.drivers, members: measurements.map(m => {
      const ext = state.expr(m.extension).v;
      return { id: m.id, lengthM: state.expr(m.length).v, takeUpM: state.expr(m.takeUp).v,
        slackM: clampPositive([-ext[1], -ext[0]]), tensionN: clampPositive(state.expr(m.signedN).v) };
    }) };
  });
  return { ...native, bands };
}

export interface BlindSettings { liftMax?: number; tiltMax?: number; capN?: number; stiffnessHi?: number; maxDepth?: number }
const p = (x: number, y: number, z: number, frame = -1): TensionAnchor => ({ frame, point: [x, y, z] });
const plain = (maxDepth: number, maxLeaves = 64) => ({
  seed: [], constraints: [], rows: [], bodies: [], pairs: [], excludeAdjacent: false, maxDepth, maxLeaves,
});
/** Synthetic two-cord + two ladder-leg blind. No stacking/slat bearing or
 * finite rollers. Can be opened as a G5-native graph fixture. */
export function tensionBlindFixture({
  liftMax = 0.4, tiltMax = 28, capN = 65, stiffnessHi = 150, maxDepth = 8,
}: BlindSettings = {}): RoutedTensionFixture {
  const graph: JointGraph = {
    ...plain(maxDepth), drivers: [{ id: "Rail lift m", range: [0.2, liftMax] }, { id: "Slat tilt °", range: [-tiltMax, tiltMax] }],
    joints: [
      { id: "Travel rail", parent: -1, at: [0, 0, 0], kind: "P", axis: 2, q: [{ d: 0 }] },
      { id: "Tilt leg", parent: 0, at: [0, 0, 0.075], kind: "R", axis: 0, q: [{ d: 1 }] },
    ],
  };
  const liftCord = (side: string, x: number): RoutedTensionMember => ({
    id: "Lift cord " + side,
    route: { kind: "eyes", anchors: [p(x, 0, 0, 0), p(x, 0, 1.2), p(x, 0.22, 1.2), p(x, 0.22, 0.85)] },
    freeM: [1.39, 1.40], stiffnessNPerM: [120,stiffnessHi],
    takeUp: { baseM: 0, driver: 0, mPerUnit: 1 }, takeUpLimitsM: [0.18,0.46],
    capN, mode: "taut",
  });
  const ladder = (side: string, y: number): RoutedTensionMember => ({
    id: "Ladder " + side, route: { kind: "eyes", anchors: [p(0, y, 1.2), p(0, y, 0, 1)] },
    freeM: [1.06, 1.07], stiffnessNPerM: [80, 100],
    takeUp: { baseM: 0, driver: 0, mPerUnit: 1 }, takeUpLimitsM: [0.18, 0.46], capN, mode: "taut",
  });
  return { graph, members: [liftCord("left",-0.4), liftCord("right",0.4), ladder("near",0.045), ladder("far",-0.045)] };
}

/** Two narrower, independent comparisons for the route primitive. Neither
 * supplies a full spring equilibrium nor certified belt traction/tracking. */
export function tensionTwoRailFixture(capN = 80): RoutedTensionFixture {
  const graph: JointGraph = {
    ...plain(8), drivers: [{ id: "Upper rail m", range: [0.65,0.75] }, { id: "Lower rail m", range: [0.3,0.4] }],
    joints: [0,1].map(d => ({ id: d === 0 ? "Upper" : "Lower", parent: -1, at: [0,0,0], kind: "P", axis: 2, q: [{d}] })),
  };
  return { graph, members: [
    { id: "Spring cord", route: { kind: "eyes", anchors: [p(0,0,0,0), p(0,0,1.2), p(0,0.2,1.2), p(0,0.2,0,1)] },
      freeM: [1.0,1.01], stiffnessNPerM: [20,22], takeUp: { baseM: 0 }, takeUpLimitsM: [0,0], capN, mode: "taut" },
  ] };
}

export function tensionBeltFixture(capN = 140): RoutedTensionFixture {
  const graph: JointGraph = {
    ...plain(8), drivers: [{ id: "Centre span m", range: [1,1.2] }],
    joints: [{ id: "Tail roller", parent: -1, at: [0,0,0], kind: "P", axis: 0, q: [{d:0}] }],
  };
  return { graph, members: [
    { id: "Conveyor belt", route: { kind: "convex-rollers", centers: [p(0,0,0), p(0,0,0,0), p(0.4,0.7,0)], radiusM: 0.1 },
      freeM: [3.12,3.13], stiffnessNPerM: [60,70], takeUp: { baseM: 1.02, driver: 0, mPerUnit: -1 },
      takeUpLimitsM: [-0.2,0.2], capN, mode: "taut" },
  ] };
}

export const ROUTED_TENSION_PRESETS = {
  met: tensionBlindFixture(),
  short: tensionBlindFixture({ capN: 1.0 }),
  unknown: tensionBlindFixture({ capN: 1000, maxDepth: 0 }),
} as const;
