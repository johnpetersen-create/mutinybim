/**
 * @jest-environment node
 *
 * A vertical line through a closed triangle mesh, read from its triangles: where the solid is, holes and inside corners
 * open, every crossing counted once even where the line meets an edge or a corner exactly.
 */
import { meshLineReader } from "../src/part-model/mesh-line";

type V = readonly [number, number, number];

/** A closed mesh of quads (each two triangles, counter-clockwise from outside): positions and indices. */
function mesh(quads: readonly (readonly V[])[], flip = false): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const q of quads) {
    const base = positions.length / 3;
    for (const v of q) positions.push(...v);
    const tris = q.length === 4 ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 2]];
    for (const t of tris) indices.push(...(flip ? [base + t[0]!, base + t[2]!, base + t[1]!] : t.map((i) => base + i)));
  }
  return { positions, indices };
}

/** A box from (x0, y0, z0) to (x1, y1, z1), as six quads. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): V[][] {
  return [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
    [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
    [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
  ];
}

/** A 3 x 3 m plate, 200 thick, with a 1 m square hole in its middle: eight boxes around the hole, sharing faces. */
function holedPlate(): V[][] {
  const out: V[][] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (i !== 1 || j !== 1) out.push(...box(i * 1000, j * 1000, 0, (i + 1) * 1000, (j + 1) * 1000, 200));
  return out;
}

describe("meshLineReader", () => {
  const { positions, indices } = mesh(box(0, 0, 100, 2000, 1000, 300));
  const read = meshLineReader(positions, indices);

  it("gives the solid's span inside it and nothing outside", () => {
    expect(read(500, 500)).toEqual([{ lo: 100, hi: 300 }]);
    expect(read(-1, 500)).toEqual([]);
    expect(read(2500, 500)).toEqual([]);
  });

  it("counts a line exactly on a triangle's edge, or on a corner where triangles meet, once", () => {
    // The diagonal of the top and bottom quads, where their two triangles meet.
    expect(read(1000, 500)).toEqual([{ lo: 100, hi: 300 }]);
    // On the box's own border and corners: inside on two sides, outside on the others; never one face alone.
    for (const [x, y] of [[0, 0], [2000, 1000], [0, 500], [2000, 500], [1000, 0], [1000, 1000]] as const) {
      const got = read(x, y);
      expect(got === null || got.length === 0 || (got.length === 1 && got[0]!.lo === 100 && got[0]!.hi === 300)).toBe(true);
    }
  });

  it("reads the same whichever way round the triangles are wound (a mirrored file)", () => {
    const flipped = mesh(box(0, 0, 100, 2000, 1000, 300), true);
    const mirrored = meshLineReader(flipped.positions, flipped.indices);
    for (const [x, y] of [[500, 500], [1000, 500], [1999, 1], [-1, 0]] as const) expect(mirrored(x, y)).toEqual(read(x, y));
  });

  it("leaves a hole open, including where pieces meet along shared faces round it", () => {
    const plate = mesh(holedPlate());
    const at = meshLineReader(plate.positions, plate.indices);
    expect(at(1500, 1500)).toEqual([]);
    expect(at(1001, 1500)).toEqual([]);
    expect(at(500, 500)).toEqual([{ lo: 0, hi: 200 }]);
    // On the shared faces between two of the boxes: still one span, not two halves or nothing.
    expect(at(1000, 500)).toEqual([{ lo: 0, hi: 200 }]);
    expect(at(1000, 1000)).toEqual([{ lo: 0, hi: 200 }]);
  });

  it("gives every span of a line through solids one over another", () => {
    const two = mesh([...box(0, 0, 0, 1000, 1000, 200), ...box(0, 0, 3000, 1000, 1000, 3200)]);
    expect(meshLineReader(two.positions, two.indices)(500, 500)).toEqual([{ lo: 0, hi: 200 }, { lo: 3000, hi: 3200 }]);
  });

  it("reads a sloped top at its height there, and never meets a plumb face", () => {
    // A wedge along x: 100 thick at x = 0, 300 at x = 2000. Its sides are plumb.
    const w: V[][] = [
      [[0, 0, 0], [0, 1000, 0], [2000, 1000, 0], [2000, 0, 0]],
      [[0, 0, 100], [2000, 0, 300], [2000, 1000, 300], [0, 1000, 100]],
      [[0, 0, 0], [2000, 0, 0], [2000, 0, 300], [0, 0, 100]],
      [[2000, 0, 0], [2000, 1000, 0], [2000, 1000, 300], [2000, 0, 300]],
      [[2000, 1000, 0], [0, 1000, 0], [0, 1000, 100], [2000, 1000, 300]],
      [[0, 1000, 0], [0, 0, 0], [0, 0, 100], [0, 1000, 100]],
    ];
    const wedge = mesh(w);
    const span = meshLineReader(wedge.positions, wedge.indices)(1000, 500);
    expect(span).toHaveLength(1);
    expect(span![0]!.lo).toBeCloseTo(0, 9);
    expect(span![0]!.hi).toBeCloseTo(200, 9);
  });

  it("gives no answer where the mesh is open, never a guess", () => {
    const open = mesh(box(0, 0, 0, 1000, 1000, 200).slice(1));
    expect(meshLineReader(open.positions, open.indices)(500, 500)).toBeNull();
  });
});
