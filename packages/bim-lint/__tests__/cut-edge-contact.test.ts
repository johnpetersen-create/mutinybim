/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** How deep something goes into the edge of a cut, against the exact shortest move that puts it back in the hole. */
import { convexCells, type ConvexCell } from "../../bim-kernel/src/part-model/convex-cells";
import { hullConvex, measurePair, p3, prismConvex, type Convex, type P3 } from "../src/geometry/convex";

type Ring = readonly (readonly [number, number])[];
const circleRing = (radius: number, sides: number, turn = 0, x = 0, y = 0): Ring =>
  Array.from({ length: sides }, (_, i) => [x + radius * Math.cos(turn + (2 * Math.PI * i) / sides), y + radius * Math.sin(turn + (2 * Math.PI * i) / sides)] as const);

const solid = ({ points, faces }: ConvexCell): Convex =>
  hullConvex(points.map(([x, y, z]) => p3(x, y, z)), faces.flatMap(([first = 0, ...rest]) => rest.slice(1).flatMap((id, i) => [first, rest[i] ?? first, id])));
const SIDE: Ring = [[-1000, -1000], [1000, -1000], [1000, 1000], [-1000, 1000]];

/** A 2000 x 2000 x 50 mm plate with one hole in the middle, in the cells a part is measured by. */
function plateWith(hole: Ring): Convex[] {
  const extrude = (ring: Ring, start: number, end: number) => ({
    kind: "extrude" as const, frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] } as const, loops: [ring], start, end,
  });
  const blocks = convexCells([{ program: { circularSegments: 48, steps: [{ id: "plate", operation: "join", op: extrude(SIDE, 0, 50) }, { id: "hole", operation: "cut", op: extrude(hole, -10, 60) }] } }]);
  if (!blocks) throw new Error("the plate didn't split");
  return blocks.flatMap(({ whole, cells }) => {
    const uncut = solid(whole);
    return cells.map((cell) => ({ ...solid(cell), uncut }));
  });
}
const pipeOf = (ring: Ring): Convex => prismConvex(ring.map(([x, y]) => ({ x, y })), -500, 500);

/** The shortest move that puts convex `ring` inside convex `hole`: least distance to where half planes meet. */
function shortestMove(ring: Ring, hole: Ring): number {
  const sides = hole.map(([ax, ay], i) => {
    const [bx, by] = hole[(i + 1) % hole.length] ?? [ax, ay];
    const size = Math.hypot(by - ay, bx - ax);
    const x = (by - ay) / size, y = (ax - bx) / size;
    return { x, y, room: x * ax + y * ay - Math.max(...ring.map(([u, v]) => x * u + y * v)) };
  });
  const moves = [{ x: 0, y: 0 }, ...sides.map(({ x, y, room }) => ({ x: x * room, y: y * room }))];
  sides.forEach((p, i) => sides.slice(i + 1).forEach((q) => {
    const det = p.x * q.y - p.y * q.x;
    if (Math.abs(det) > 1e-9) moves.push({ x: (p.room * q.y - q.room * p.y) / det, y: (p.x * q.room - q.x * p.room) / det });
  }));
  return Math.min(...moves.filter((m) => sides.every(({ x, y, room }) => x * m.x + y * m.y <= room + 1e-7)).map((m) => Math.hypot(m.x, m.y)));
}

/** Every way round to ask: both argument orders, both depth modes. */
function depths(plate: readonly Convex[], other: Convex): number[] {
  return (["intersection", "separation"] as const).flatMap((mode) => [measurePair(plate, [other], Infinity, mode), measurePair([other], plate, Infinity, mode)])
    .map((m) => (m.kind === "overlap" ? m.depthMm : -m.gapMm));
}

const HOLES: readonly (readonly [string, Ring, number])[] = [
  ["round, 24 sides", circleRing(100, 24), 100],
  ["round, 48 sides", circleRing(100, 48), 100],
  ["square turned 20 degrees", circleRing(100, 4, 0.35), 100 * Math.SQRT1_2],
];

describe.each(HOLES)("a pipe at the edge of a hole: %s", (_, hole, reach) => {
  const plate = plateWith(hole);
  it.each([2, 5, 10, 20, 40, 60])("%d mm into the edge reads as the move that clears it, in every direction", (bite) => {
    let measured = 0;
    for (const radius of [25, 50]) for (let k = 0; k < 24; k++) {
      const turn = ((k * 15 + 1.3) * Math.PI) / 180, off = reach - radius + bite;
      const ring = circleRing(radius, 24, 0.07, off * Math.cos(turn), off * Math.sin(turn));
      const exact = shortestMove(ring, hole);
      if (!(exact > 0.01)) continue;
      measured++;
      for (const depth of depths(plate, pipeOf(ring))) expect(Math.abs(depth - exact)).toBeLessThan(bite > 20 ? 0.5 : 0.1);
    }
    expect(measured).toBeGreaterThanOrEqual(20);
  });
});

/** Turned about x, about the middle of the plate. */
const tilt = (c: Convex, degrees: number): Convex => {
  const s = Math.sin((degrees * Math.PI) / 180), k = Math.cos((degrees * Math.PI) / 180);
  const turn = (p: P3): P3 => p3(p.x, k * p.y - s * p.z, s * p.y + k * p.z);
  return { ...c, points: c.points.map(turn), normals: c.normals.map(turn), edges: c.edges.map(turn), ...(c.uncut ? { uncut: tilt(c.uncut, degrees) } : {}) };
};

it("a tilted plate and pipe read the same as level ones", () => {
  const hole = circleRing(100, 48);
  const plate = plateWith(hole).map((cell) => tilt(cell, 35));
  for (let k = 0; k < 12; k++) {
    const turn = ((k * 30 + 1.3) * Math.PI) / 180;
    const ring = circleRing(50, 24, 0.07, 55 * Math.cos(turn), 55 * Math.sin(turn));
    for (const depth of depths(plate, tilt(pipeOf(ring), 35))) expect(depth).toBeCloseTo(shortestMove(ring, hole), 3);
  }
});

it("a tilted pipe that touches the edge of the hole in a level plate is a few millimetres deep", () => {
  // Tilted 20 degrees about x, its section through the plate reaches 50 / cos 20 along y, and it leans tan 20 per mm of height.
  const plate = plateWith(circleRing(100, 48));
  const lean = Math.tan((20 * Math.PI) / 180), half = 50 / Math.cos((20 * Math.PI) / 180);
  for (const bite of [2, 5, 10]) {
    const pipe = tilt(pipeOf(circleRing(50, 48)), 20);
    // Its lowest corner in the plate (z 0) is the furthest toward +y.
    const shift = 100 - half + bite;
    const moved = { ...pipe, points: pipe.points.map((p) => p3(p.x, p.y + shift, p.z)) };
    expect(half + 50 * lean).toBeLessThan(100);
    for (const depth of depths(plate, moved)) {
      expect(depth).toBeGreaterThan(bite * 0.8);
      expect(depth).toBeLessThan(bite + 0.5);
    }
  }
});

it("a pipe as wide as its hole, or a little wider, is as deep as it presses into the edge", () => {
  // There is no way to back it out, but nothing is deeper than this.
  const plate = plateWith(circleRing(100, 48));
  for (const over of [0.5, 3, 20]) for (const depth of depths(plate, pipeOf(circleRing(100 + over, 48, 0.07)))) {
    expect(depth).toBeGreaterThan(over - 0.1);
    expect(depth).toBeLessThan(over + 0.5);
  }
});

it("a thin conduit through solid plate is a clash wherever the plate was split", () => {
  // Half in one cell and half in the next, it is 5 mm into each. It goes right through the plate.
  const plate = plateWith(circleRing(100, 48));
  let onSplit = 0;
  for (const cell of plate) for (const p of cell.points) for (const q of cell.points) {
    const x = (p.x + q.x) / 2, y = (p.y + q.y) / 2;
    if (p.z !== q.z || Math.hypot(p.x - q.x, p.y - q.y) < 40 || Math.hypot(x, y) < 115 || Math.max(Math.abs(x), Math.abs(y)) > 980) continue;
    onSplit++;
    for (const depth of depths(plate, pipeOf(circleRing(5, 24, 0.07, x, y)))) expect(depth).toBeGreaterThan(12.7);
  }
  expect(onSplit).toBeGreaterThan(20);
});

it("stops at a proved bound once the exact depth no longer matters, and never before", () => {
  const plate = plateWith(circleRing(100, 48));
  for (let bite = 5; bite < 400; bite += 15) {
    const pipe = pipeOf(circleRing(50, 24, 0.07, 50 + bite, 0));
    for (const [a, b] of [[plate, [pipe]], [[pipe], plate]] as const) {
      const exact = measurePair(a, b, Infinity), enough = measurePair(a, b, Infinity, "intersection", 50.8);
      if (exact.kind !== "overlap" || enough.kind !== "overlap") throw new Error("they overlap");
      if (enough.atLeast) {
        expect(enough.depthMm).toBeGreaterThan(50.8);
        expect(enough.depthMm).toBeLessThanOrEqual(exact.depthMm + 1e-6);
      } else expect(enough.depthMm).toBeCloseTo(exact.depthMm, 6);
      expect(enough.atLeast ?? false).toBe(exact.depthMm > 50.8);
    }
  }
});

it("a thin rod right through a plate is as deep as the move that clears it, not as thin as the rod", () => {
  const plate = plateWith(circleRing(100, 48)).slice(0, 1).map((cell) => ({ ...cell.uncut ?? cell, uncut: cell.uncut }));
  for (const depth of depths(plate, pipeOf(circleRing(4, 24, 0.07, 300, 0)))) expect(depth).toBeCloseTo(500, 6);
});
