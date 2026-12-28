/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * The convex cells clash measures hold exactly the engine's solid: nothing of
 * the part is left out (that would hide a clash) and nothing is added (that
 * would invent one).
 */
import type { SolidEngine, SolidProgram, SolidStep, TriangleMesh, Vec3Tuple } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { exampleFloorDrain, exampleFoldingLeaves, exampleRooftopUnit, partClashCells, type ConvexCell } from "../src";
import { convexCells, MAX_CELLS } from "../src/part-model/convex-cells";

let engine: SolidEngine;
beforeAll(async () => { engine = await nodeManifoldEngine(); });

const up = { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] } as const;
const side = { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 0, 1], normal: [0, -1, 0] } as const;
type Loop = [number, number][];
const rect = (x0: number, y0: number, x1: number, y1: number): Loop => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const round = (cx: number, cy: number, r: number, n = 48): Loop => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
const program = (...steps: [SolidStep["operation"], SolidStep["op"]][]): SolidProgram => ({ circularSegments: 48, steps: steps.map(([operation, op], i) => ({ id: `s${i}`, operation, op })) });

function volume(mesh: TriangleMesh): number {
  let sum = 0;
  const p = (i: number): Vec3Tuple => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [p(mesh.indices[t]!), p(mesh.indices[t + 1]!), p(mesh.indices[t + 2]!)];
    sum += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return sum;
}

/** A cell as a solid the engine can add and take away, its faces turned outward. */
function cellOp({ points, faces }: ConvexCell): SolidStep["op"] {
  const middle = [0, 1, 2].map((k) => points.reduce((sum, p) => sum + p[k]!, 0) / points.length);
  const indices: number[] = [];
  for (const face of faces) {
    const n = [0, 0, 0];
    const [o, ...rest] = face.map((i) => points[i]!);
    for (let i = 0; i + 1 < rest.length; i++) {
      const [u, v] = [rest[i]!, rest[i + 1]!].map((p) => [0, 1, 2].map((k) => p[k]! - o![k]!));
      [0, 1, 2].forEach((k) => { n[k]! += u![(k + 1) % 3]! * v![(k + 2) % 3]! - u![(k + 2) % 3]! * v![(k + 1) % 3]!; });
    }
    const outward = [0, 1, 2].reduce((sum, k) => sum + n[k]! * (o![k]! - middle[k]!), 0) > 0;
    for (let i = 1; i + 1 < face.length; i++) indices.push(face[0]!, ...(outward ? [face[i]!, face[i + 1]!] : [face[i + 1]!, face[i]!]));
  }
  return { kind: "mesh", positions: Float32Array.from(points.flat()), indices: Uint32Array.from(indices) };
}

function expectSameSolid(solid: SolidProgram, cells: readonly ConvexCell[]): void {
  const real = volume(engine.evaluate(solid));
  const covered = volume(engine.evaluate({ circularSegments: 48, steps: cells.map((cell, i) => ({ id: `c${i}`, operation: "join", op: cellOp(cell) })) }));
  const missed = volume(engine.evaluate({ circularSegments: 48, steps: [...solid.steps, ...cells.map((cell, i) => ({ id: `c${i}`, operation: "cut" as const, op: cellOp(cell) }))] }));
  expect(real).toBeGreaterThan(0);
  expect(Math.abs(missed) / real).toBeLessThan(1e-5);
  expect(Math.abs(covered - real) / real).toBeLessThan(1e-5);
}

const slab: SolidStep["op"] = { kind: "loft", sections: [0, 6000].map((y) => ({ frame: { ...side, origin: [0, y, 0] }, loop: rect(-900, y / 12, 900, y / 12 + 50) })) };

it.each<[string, SolidProgram]>([
  ["a sloped panel with a round hole and a notch at its edge", program(["join", slab], ["cut", { kind: "extrude", frame: up, loops: [round(200, 1500, 100)], start: -10, end: 1000 }], ["cut", { kind: "extrude", frame: up, loops: [rect(800, 3000, 1000, 3500)], start: -10, end: 1000 }])],
  ["holes that overlap", program(["join", { kind: "extrude", frame: up, loops: [rect(0, 0, 1000, 1000)], start: 0, end: 20 }], ["cut", { kind: "extrude", frame: up, loops: [round(400, 500, 200)], start: -1, end: 21 }], ["cut", { kind: "extrude", frame: up, loops: [round(600, 500, 200)], start: -1, end: 21 }])],
  ["an L outline with a hole drawn in it", program(["join", { kind: "extrude", frame: side, loops: [[[0, 0], [600, 0], [600, 150], [150, 150], [150, 600], [0, 600]], round(75, 300, 40)], start: 0, end: 2000 }])],
  ["material added back after a cut", program(["join", { kind: "extrude", frame: up, loops: [rect(0, 0, 500, 500)], start: 0, end: 100 }], ["cut", { kind: "extrude", frame: up, loops: [rect(100, 100, 400, 400)], start: -1, end: 101 }], ["join", { kind: "extrude", frame: up, loops: [round(250, 250, 50)], start: 0, end: 300 }])],
  ["a cut with an island left in it", program(["join", { kind: "extrude", frame: up, loops: [rect(0, 0, 500, 500)], start: 0, end: 100 }], ["cut", { kind: "extrude", frame: up, loops: [round(250, 250, 200), round(250, 250, 100)], start: 50, end: 101 }])],
  ["a quarter bend", program(["join", { kind: "revolve", frame: up, loops: [round(400, 0, 100)], axisPoint: [0, 0], axisDirection: [0, 1], startDeg: 0, endDeg: 90 }])],
  ["a turned body that touches its axis", program(["join", { kind: "revolve", frame: up, loops: [[[0, 0], [200, 0], [100, 300], [0, 300]]], axisPoint: [0, 0], axisDirection: [0, 1], startDeg: 0, endDeg: 360 }])],
])("covers %s and nothing else", (_, solid) => {
  const blocks = convexCells([{ program: solid }]);
  expect(blocks).not.toBeNull();
  expectSameSolid(solid, blocks!.flatMap((b) => b.cells));
});

it("splits a folded sheet with a notch, and one that tapers", () => {
  // A ribbed panel in 2.5 mm sheet, rising 1 in 12.
  const top: Loop = [[0, 75], [0, 0], [200, 0], [220, 40], [260, 40], [280, 0], [600, 0], [600, 75]];
  const sheet = (y: number, grow = 1): Loop => [...top, ...[...top].reverse().map(([x, z]): [number, number] => [x === 0 ? 2.5 : x === 600 ? 597.5 : x, z === 75 ? 75 : z + 2.5])].map(([x, z]) => [x * grow, z * grow + y / 12]);
  const loft = (grow: number): SolidStep["op"] => ({ kind: "loft", sections: [0, 3000, 6000].map((y) => ({ frame: { ...side, origin: [0, y, 0] }, loop: sheet(y, y === 6000 ? grow : 1) })) });
  const notch: SolidStep["op"] = { kind: "extrude", frame: up, loops: [rect(250, 2500, 700, 3500)], start: -100, end: 900 };
  for (const grow of [1, 0.8]) {
    const solid = program(["join", loft(grow)], ["cut", notch]);
    const blocks = convexCells([{ program: solid }]);
    expect(blocks).not.toBeNull();
    expectSameSolid(solid, blocks!.flatMap((b) => b.cells));
  }
  // One rib taller at the far end: the pieces of one outline don't fill the other.
  const uneven: SolidStep["op"] = { kind: "loft", sections: [0, 6000].map((y) => ({ frame: { ...side, origin: [0, y, 0] }, loop: sheet(y).map(([x, z]): [number, number] => [x, y > 0 && x > 215 && x < 265 ? z + 30 : z]) })) };
  expect(convexCells([{ program: program(["join", uneven]) }])).toBeNull();
});

it("splits the example parts the kernel ships, moving ones in their place", () => {
  for (const def of [exampleRooftopUnit(), exampleFloorDrain(), exampleFoldingLeaves()]) expect(partClashCells(def)?.length).toBeGreaterThan(0);
  const at = (fold_q: number) => partClashCells(exampleFoldingLeaves(), { fold_q })!.flatMap((b) => b.cells.flatMap((c) => c.points));
  expect(at(1)).not.toEqual(at(0));
});

it("refuses rather than leave a feature out", () => {
  const plate: SolidStep["op"] = { kind: "extrude", frame: up, loops: [rect(0, 0, 100, 100)], start: 0, end: 10 };
  expect(convexCells([{ program: program(["join", plate], ["intersect", plate]) }])).toBeNull();
  // A loft whose far end is turned has twisted sides.
  const turned = { kind: "loft" as const, sections: [{ frame: up, loop: rect(-100, -100, 100, 100) }, { frame: { ...up, origin: [0, 0, 500] as const }, loop: rect(-100, -100, 100, 100).map(([x, y]): [number, number] => [x * 0.9 - y * 0.4, x * 0.4 + y * 0.9]) }] };
  expect(convexCells([{ program: program(["join", turned]) }])).toBeNull();
  const sieve = (holes: number) => convexCells([{ program: program(["join", { kind: "extrude", frame: up, loops: [rect(0, 0, 1600, 1000)], start: 0, end: 10 }],
    ...Array.from({ length: holes }, (_, i): [SolidStep["operation"], SolidStep["op"]] => ["cut", { kind: "extrude", frame: up, loops: [round(100 + 150 * (i % 10), 100 + 150 * Math.floor(i / 10), 50)], start: -1, end: 11 }])) }]);
  expect(sieve(8)!.flatMap((b) => b.cells).length).toBeLessThanOrEqual(MAX_CELLS);
  expect(sieve(30)).toBeNull();
});
