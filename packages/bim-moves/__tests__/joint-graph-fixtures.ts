// SPDX-License-Identifier: Apache-2.0
/** Mechanisms as plain data for the joint-graph solver. Not a test file.
 *
 * Each fixture is an ordinary function that returns a GraphRequest. Nothing
 * here touches solver code: swap in your own joints, bodies and pairs and the
 * same solveGraph / readGraph pair answers Clear, Blocked or Not proven.
 *
 * Units are metres and degrees. Solver axes are east, north, up (x, y, z).
 * Display axes are [east, up, -north]. Frames are listed parents first; -1 is
 * ground. Every body in a pair list is checked against every other body in
 * that pair; nothing else is checked.
 *
 * The wheel and the stage lift are the two pinned box examples from the tier
 * engine (holiday-wheel.ts), converted the way cases.cjs converts them: a
 * `plumb` joint with no terms becomes q:[offset], an R or P joint with one
 * direct term becomes q:[factor * driver], and an obstacle's min/max becomes
 * a box centre/half. The bent tube is original and synthetic.
 */
import type { Body3, GraphRequest, Joint3, Triple } from "../src/geometry/joint-graph-witness";

/** min/max corners to the box centre/half the graph uses (cases.cjs). */
export function boxFromMinMax(min: Triple, max: Triple): { kind: "box"; center: Triple; half: Triple } {
  const center = min.map((v, i) => (v + max[i]!) / 2), half = min.map((v, i) => (max[i]! - v) / 2);
  return { kind: "box", center: [center[0]!, center[1]!, center[2]!], half: [half[0]!, half[1]!, half[2]!] };
}
/** One driver term, as cases.cjs writes it: q = factor * driver. */
const direct = (factor: number, driver = 0) => ({ op: "*" as const, a: factor, b: { d: driver } });
/** Solver axes [east, north, up] to display axes [east, up, -north]. */
export const toDisplay = ([e, n, u]: readonly number[]): [number, number, number] => [e!, u!, -n!];

// ---------------------------------------------------------------------------
// 1. Holiday wheel. EDITABLE INPUT: `crateNorthM`, the crate's northing.
//    Expected transition: crate at north 0 with a 0–30° step is Blocked
//    (Cabin 01 passes over it near 15°); move it to north 4 and the full turn
//    is Clear for the declared pairs. North 1.2 still overlaps by 0.27 m.
// ---------------------------------------------------------------------------
export const WHEEL = {
  count: 12, radiusM: 10, axleHeightM: 13, dropM: 1.25,
  cabinHalfM: [0.9, 0.82, 0.88] as Triple,
  crateHalfEastM: 0.6, crateHalfNorthM: 0.65, crateTopM: 2.5,
  /** -1: a positive wheel angle turns the axle negatively about +north. */
  axleFactor: -1,
} as const;

export function wheel(crateNorthM: number, range: readonly [number, number] = [0, 360], count: 1 | 12 = 12): GraphRequest {
  if (!Number.isFinite(crateNorthM)) throw Error("Expected a finite northing");
  const { radiusM: r, axleHeightM, dropM, cabinHalfM } = WHEEL;
  const joints: Joint3[] = [
    { id: "Axle", parent: -1, kind: "R", axis: 1, at: [0, 0, axleHeightM], q: [direct(WHEEL.axleFactor)] },
  ];
  const bodies: Body3[] = [];
  for (let i = 0; i < WHEEL.count; i++) {
    const a = 2 * Math.PI * i / WHEEL.count, id = "Cabin " + String(i + 1).padStart(2, "0");
    // The hanger point sits on the rim; plumb keeps the cabin upright and hangs it dropM below.
    joints.push({ id, parent: 0, kind: "plumb", axis: 2, at: [r * Math.sin(a), 0, -r * Math.cos(a)], q: [dropM] });
    bodies.push({ id, frame: i + 1, shape: { kind: "box", center: [0, 0, 0], half: cabinHalfM } });
  }
  const moving = bodies.slice(0, count), frames = joints.slice(0, count + 1);
  // The crate sits under the boarding step, at the midpoint between Cabin 01 at 0° and 30°.
  const x = r * Math.sin(Math.PI / WHEEL.count);
  const crate = boxFromMinMax(
    [x - WHEEL.crateHalfEastM, crateNorthM - WHEEL.crateHalfNorthM, 0],
    [x + WHEEL.crateHalfEastM, crateNorthM + WHEEL.crateHalfNorthM, WHEEL.crateTopM]);
  const all: Body3[] = [...moving, { id: "Market crate", frame: -1, shape: crate }];
  return {
    graph: {
      drivers: [{ id: "Wheel", range: [range[0], range[1]] }], joints: frames,
      seed: [], constraints: [], rows: [], bodies: all,
      pairs: moving.map((_, i) => [i, moving.length] as const), excludeAdjacent: false,
      maxDepth: 11, maxLeaves: 2048,
    },
    motion: { kind: "box" },
  };
}

/** The six common wheel questions from 01-CONTRACT.md. */
export const wheelCases = {
  start: (count: 1 | 12) => wheel(0, [0, 0], count),
  end: (count: 1 | 12) => wheel(0, [30, 30], count),
  step: (count: 1 | 12) => wheel(0, [0, 30], count),
  near: (count: 1 | 12) => wheel(1.2, [0, 360], count),
  away: (count: 1 | 12) => wheel(4, [0, 360], count),
  limited: (count: 1 | 12) => {
    const q = wheel(0, [0, 30], count);
    return { ...q, graph: { ...q.graph, maxDepth: 0 } };
  },
} as const;

// ---------------------------------------------------------------------------
// 2. Stage lift. EDITABLE INPUT: `parked`, whether the transport brace is
//    moved off the batten line. Expected transition: the 1.32 → 5.34 m lift is
//    Blocked with the brace in place and Clear once it is parked, same travel.
//    These boxes are puzzle pieces, not a model of lifting hardware.
// ---------------------------------------------------------------------------
export const LIFT = { lowM: 1.32, highM: 5.34, battenNorthM: -0.95, parkedNorthM: 0.6 } as const;

export function stageLift(parked: boolean, range: readonly [number, number] = [LIFT.lowM, LIFT.highM]): GraphRequest {
  const north = parked ? LIFT.parkedNorthM : LIFT.battenNorthM;
  return {
    graph: {
      drivers: [{ id: "Lift", range: [range[0], range[1]] }],
      joints: [{ id: "Batten", parent: -1, kind: "P", axis: 2, at: [0, LIFT.battenNorthM, 0], q: [direct(1)] }],
      seed: [], constraints: [], rows: [],
      bodies: [
        { id: "Lighting bar", frame: 0, shape: { kind: "box", center: [0, 0, 0], half: [2.94, 0.12, 0.1] } },
        { id: "Transport brace", frame: -1, shape: boxFromMinMax([-3.45, north - 0.14, 3.05], [3.45, north + 0.14, 3.45]) },
      ],
      pairs: [[0, 1]], excludeAdjacent: false, maxDepth: 9, maxLeaves: 512,
    },
    motion: { kind: "box" },
  };
}

// ---------------------------------------------------------------------------
// 3. Bent tube tail past a column. Original, synthetic dimensions in metres.
//    A rigid tube with one bend is clamped in a head that swings about a
//    vertical pivot. Only the swept tube and one building column are modelled:
//    no forming, springback, tooling force or any other obstacle.
//
//    EDITABLE INPUT: COLUMN_NORTH_M (the column's northing).
//    Expected transition: at 1.5 the 0–90° swing is Blocked mid-sweep while
//    both stops are Clear; move the column to 2.3 and the same swing is Clear.
//    At 2.3, lengthening the tail (tailLegM) from 1.0 to 2.6 flips it back to
//    Blocked. A 1.8 m tail also touches, but away from the tail midpoint; the
//    donor search leaves that Not proven (verified 0–32.87°), never Clear.
// ---------------------------------------------------------------------------
export const COLUMN_NORTH_M = 1.5;
export const TUBE = {
  odM: 0.0508,            // 2 in OD tube, modelled as capsules of radius od/2
  clampLegM: 1.5,         // straight leg along the clamp direction (+x of the head)
  tailLegM: 1.0,          // leg after the bend
  bendDeg: 60,            // fixed bend angle, turning toward +y of the head
  pivot: [0, 0, 1.0] as Triple,  // vertical pivot (R, axis 2) at 1.0 m above floor
  swingDeg: [0, 90] as const,    // the head's swing
} as const;
export const COLUMN = {
  eastM: 1.0, halfM: [0.15, 0.15] as const,  // 300 × 300 mm column
  heightM: 3.0,                               // floor to 3.0 m
} as const;

export interface TubeOptions {
  columnNorthM?: number; tailLegM?: number; range?: readonly [number, number];
}
export function bentTube(options: TubeOptions = {}): GraphRequest {
  const { columnNorthM = COLUMN_NORTH_M, tailLegM = TUBE.tailLegM, range = TUBE.swingDeg } = options;
  const radius = TUBE.odM / 2;
  return {
    graph: {
      drivers: [{ id: "Swing", range: [range[0], range[1]] }],
      joints: [
        // Frame 0: the bend head, swinging about world vertical at the pivot.
        { id: "Bend head", parent: -1, kind: "R", axis: 2, at: TUBE.pivot, q: [direct(1)] },
        // Frame 1: a constant rotation at the end of the clamp leg. An R joint
        // with a numeric q is a fixed child frame turned by the bend angle.
        { id: "Bend", parent: 0, kind: "R", axis: 2, at: [TUBE.clampLegM, 0, 0], q: [TUBE.bendDeg] },
      ],
      seed: [], constraints: [], rows: [],
      bodies: [
        { id: "Clamp leg", frame: 0, shape: { kind: "capsule", a: [0, 0, 0], b: [TUBE.clampLegM, 0, 0], radius } },
        { id: "Tail leg", frame: 1, shape: { kind: "capsule", a: [0, 0, 0], b: [tailLegM, 0, 0], radius } },
        { id: "Column", frame: -1, shape: { kind: "box",
          center: [COLUMN.eastM, columnNorthM, COLUMN.heightM / 2],
          half: [COLUMN.halfM[0], COLUMN.halfM[1], COLUMN.heightM / 2] } },
      ],
      // Tube first: a contact point is reported in the tube leg's own frame.
      // The two legs meet at the bend, so they are deliberately not paired.
      pairs: [[0, 2], [1, 2]], excludeAdjacent: false,
      maxDepth: 11, maxLeaves: 2048,
    },
    motion: { kind: "box" },
  };
}
