/**
 * @jest-environment node
 *
 * A closed mesh can still run through itself. `meshCrossesItself` finds that, and leaves alone a solid whose faces only
 * share corners and edges, however thin the triangles its faces are cut into.
 */
import { checkMesh, type MeshFileMesh } from "../src";
import { meshCrossesItself } from "../src/part-model/mesh-crossing";
import { SLAB_NO_TIME_LEFT, slabMeshProblem } from "../src/import/slab-shape";
import type { ImportProduct } from "../src/import/types";

type V = readonly [number, number, number];

function mesh(corners: readonly V[], faces: readonly (readonly number[])[]): MeshFileMesh {
  const indices = faces.flatMap((f) => f.slice(1, -1).flatMap((b, i) => [f[0]!, b, f[i + 2]!]));
  const checked = checkMesh(corners.flat(), indices);
  if (typeof checked === "string") throw new Error(checked);
  return checked;
}
/** A solid between a bottom and a top outline, corner for corner. */
const between = (bottom: readonly V[], top: readonly V[]) => {
  const n = bottom.length;
  return mesh([...bottom, ...top], [
    bottom.map((_, i) => n - 1 - i), top.map((_, i) => n + i), ...bottom.map((_, i) => [i, (i + 1) % n, n + ((i + 1) % n), n + i]),
  ]);
};
const square = (z: number, half = 500): V[] => [[-half, -half, z], [half, -half, z], [half, half, z], [-half, half, z]];

describe("meshCrossesItself", () => {
  it("leaves a box, a tapered block and a block turned out of level alone", () => {
    expect(meshCrossesItself(between(square(0), square(300)))).toBe(false);
    expect(meshCrossesItself(between(square(0), square(300, 200)))).toBe(false);
    const turn = ([x, y, z]: V): V => [x, y * Math.cos(0.7) - z * Math.sin(0.7), y * Math.sin(0.7) + z * Math.cos(0.7)];
    expect(meshCrossesItself(between(square(0).map(turn), square(300).map(turn)))).toBe(false);
  });

  it("leaves faces cut into slivers alone: corners a hair off one line have no direction of their own", () => {
    const row = (z: number): V[] => [[0, 0, z], [1000, 0.0004, z], [2000, -0.0003, z], [3000, 0.0002, z], [4000, 0, z], [4000, 800, z], [0, 800, z]];
    expect(meshCrossesItself(between(row(0), row(200)))).toBe(false);
  });

  it("finds sides that pass through each other", () => {
    // The top is turned half way round over the bottom: every side leans across the middle.
    expect(meshCrossesItself(between(square(0), [square(300)[2]!, square(300)[3]!, square(300)[0]!, square(300)[1]!]))).toBe(true);
    // One top corner pushed down through the bottom.
    expect(meshCrossesItself(between(square(0), [square(300)[0]!, square(300)[1]!, [200, 200, -400], square(300)[3]!]))).toBe(true);
  });

  it("finds a face lying on another: a flap folded back on itself", () => {
    const bottom: V[] = [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [400, 1000, 0], [400, 600, 0], [600, 600, 0], [600, 1400, 0], [0, 1400, 0]];
    expect(meshCrossesItself(between(bottom, bottom.map(([x, y]): V => [x, y, 200])))).toBe(true);
  });

  it("says when a mesh is too fine to look through, instead of passing it", () => {
    // A long thin tube of 4,000 sides: every pair of its long sides overlaps along it.
    const ring = (z: number): V[] => Array.from({ length: 4000 }, (_, i): V => [1000 * Math.cos((i * Math.PI) / 2000), 1000 * Math.sin((i * Math.PI) / 2000), z]);
    expect(meshCrossesItself(between(ring(0), ring(90_000)))).toBe("unchecked");
  });

  /** A round plate of `sides` sides on a slope, 200 thick: each flat face cut into a fan of long thin triangles from one corner. */
  const roundPlate = (sides: number) => {
    const ring = (lift: number): V[] => Array.from({ length: sides }, (_, i): V => {
      const [x, y] = [3000 * Math.cos((2 * Math.PI * i) / sides), 3000 * Math.sin((2 * Math.PI * i) / sides)];
      return [x, y, y / 2 + lift];
    });
    return between(ring(0), ring(200));
  };

  it("looks only at faces near each other: a 900-sided round plate takes a few steps a face, not one for every pair", () => {
    const budget = { left: 50_000_000 };
    expect(meshCrossesItself(roundPlate(900), budget)).toBe(false);
    const steps = 50_000_000 - budget.left;
    expect(steps).toBeGreaterThan(0);
    // 3,596 faces: every pair would be 6.5 million.
    expect(steps).toBeLessThan(2_000_000);
  });

  it("stops when the steps it shares with other meshes run out, and says so", () => {
    const budget = { left: 1000 };
    expect(meshCrossesItself(roundPlate(300), budget)).toBe("no budget");
    expect(budget.left).toBeLessThan(0);
  });

  it("checks a slab's shape once however many products place it, and checks again when an import's time ran out", () => {
    const plate = roundPlate(300);
    const triangles = Array.from(plate.indices, (v) => [plate.positions[v * 3]!, plate.positions[v * 3 + 1]!, plate.positions[v * 3 + 2]!]).flat();
    const slab = { geometry: { mesh: { triangles } } } as unknown as ImportProduct;
    expect(slabMeshProblem(slab, true, { left: 10 })).toBe(SLAB_NO_TIME_LEFT);
    const budget = { left: 50_000_000 };
    expect(slabMeshProblem(slab, true, budget)).toBeNull();
    const once = budget.left;
    expect(once).toBeLessThan(50_000_000);
    // A second product placing the same shape (the same triangles from the reader) takes no more.
    expect(slabMeshProblem(slab, true, budget)).toBeNull();
    expect(budget.left).toBe(once);
    // Another import has its own time: what an earlier one found is no reason to skip counting it.
    expect(slabMeshProblem(slab, true, { left: 10 })).toBe(SLAB_NO_TIME_LEFT);
    const next = { left: 50_000_000 };
    expect(slabMeshProblem(slab, true, next)).toBeNull();
    expect(next.left).toBe(once);
    // And the first import's repeats stay free.
    expect(slabMeshProblem(slab, true, budget)).toBeNull();
    expect(budget.left).toBe(once);
  });

  it("with no budget to count, checks the shape each time", () => {
    const plate = roundPlate(300);
    const triangles = Array.from(plate.indices, (v) => [plate.positions[v * 3]!, plate.positions[v * 3 + 1]!, plate.positions[v * 3 + 2]!]).flat();
    const slab = { geometry: { mesh: { triangles } } } as unknown as ImportProduct;
    expect(slabMeshProblem(slab, true)).toBeNull();
    expect(slabMeshProblem(slab, true, { left: 10 })).toBe(SLAB_NO_TIME_LEFT);
  });
});
