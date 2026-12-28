// SPDX-License-Identifier: Apache-2.0
import { FaceIndex, planeOf, splitHidden, type Face, type ProjPoint } from "../src";

/** Reads every face for every edge: slow, and the answer the index must give. */
class EveryFace extends FaceIndex {
  private readonly all: Face[] = [];
  override add(face: Face): void { this.all.push(face); }
  override along(_a: unknown, _b: unknown, _behind: number, visit: (f: Face) => boolean, ignore?: (f: Face) => boolean): void {
    for (const f of this.all) if (!ignore?.(f) && visit(f)) return;
  }
}

function face(owner: string, poly: ProjPoint[]): Face {
  const us = poly.map((q) => q.u);
  const vs = poly.map((q) => q.v);
  const plane = planeOf(poly);
  if (!plane) throw new Error("The outline has no plane");
  return { owner, piece: 0, poly, ...plane, minU: Math.min(...us), maxU: Math.max(...us), minV: Math.min(...vs), maxV: Math.max(...vs), light: 1 };
}

const board = (owner: string, u: number, v: number, near: number, tilt = 0): Face =>
  face(owner, [{ u, v, near }, { u: u + 100, v, near: near + tilt }, { u: u + 100, v: v + 40, near: near + tilt }, { u, v: v + 40, near }]);

describe("faces stacked one behind another, as a row of like trusses seen from its end", () => {
  it("reads one face of a stack for an edge behind them all", () => {
    const index = new FaceIndex();
    for (let i = 0; i < 500; i++) index.add(board(`t${i}`, 0, 0, i * 600));
    let read = 0;
    index.along({ u: 50, v: -20 }, { u: 50, v: 60 }, -1000, () => { read++; return false; });
    expect(read).toBe(1);
  });

  it("keeps repeated registrations of one face without linking the face to itself", () => {
    const index = new FaceIndex();
    const repeated = board("same", 0, 0, 100);
    index.add(repeated);
    index.add(repeated);
    const owners: string[] = [];
    const box = { minU: 10, minV: 10, maxU: 20, maxV: 20 };
    index.over(box, -Infinity, (f) => { owners.push(f.owner); return owners.length > 2; });
    expect(owners).toEqual(["same", "same"]);
    index.add(board("near", 0, 0, 200));
    const rebuilt: string[] = [];
    index.over(box, -Infinity, (f) => { rebuilt.push(f.owner); return rebuilt.length > 3; });
    expect(rebuilt).toEqual(["near", "same", "same"]);
  });

  it("still finds every face of a stack that lies over a box", () => {
    const index = new FaceIndex();
    for (let i = 0; i < 50; i++) index.add(board(`t${i}`, 0, 0, i * 600));
    const found = new Set<string>();
    index.over({ minU: 10, minV: 10, maxU: 20, maxV: 20 }, -Infinity, (f) => { found.add(f.owner); return false; });
    expect(found.size).toBe(50);
  });

  it("hides the same stretches as reading every face, whatever the order, tilt or face left out", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const index = new FaceIndex();
    const every = new EveryFace();
    for (let i = 0; i < 300; i++) {
      // Few places and depths, so stacks form, tie, and cross where tilts differ.
      const f = board(`t${i}`, next(4) * 60, next(3) * 30, next(20) * 50, (next(3) - 1) * 120);
      index.add(f);
      every.add(f);
    }
    let hidden = 0;
    for (let i = 0; i < 2000; i++) {
      const a = { u: next(300) - 10, v: next(120) - 10, near: next(1000) };
      const b = { u: next(300) - 10, v: next(120) - 10, near: next(1000) };
      const own = next(4);
      const ignore = (f: Face) => Number(f.owner.slice(1)) % 4 === own;
      const got = splitHidden(a, b, index, undefined, ignore);
      const want = splitHidden(a, b, every, undefined, ignore);
      for (const side of ["visible", "hidden"] as const) {
        expect(got[side]).toHaveLength(want[side].length);
        got[side].forEach((s, k) => s.forEach((q, end) => {
          expect(q.u).toBeCloseTo(want[side][k]![end]!.u, 6);
          expect(q.v).toBeCloseTo(want[side][k]![end]!.v, 6);
        }));
      }
      hidden += got.hidden.length;
    }
    expect(hidden).toBeGreaterThan(500);
  });
});

describe("hidden lines through repeated sloping screens", () => {
  const at = (u: number): ProjPoint => ({ u, v: 20, near: 0 });

  it("stops once two touching faces cover the line in either order", () => {
    const left = board("left", 0, 0, 80, 35);
    const right = board("right", 100, 0, 100, -25);
    for (const pair of [[left, right], [right, left]]) {
      const index = new EveryFace();
      for (const f of pair) index.add(f);
      for (let i = 0; i < 70; i++) index.add(board("behind", i, 0, 20));
      let visited = 0;
      const split = splitHidden(at(10), at(190), index, undefined, () => { visited++; return false; });
      expect(split).toEqual({ visible: [], hidden: [[at(10), at(190)]] });
      expect(visited).toBe(2);
    }
  });

  it("keeps a real gap between the faces even when it is narrower than the inset", () => {
    const index = new FaceIndex();
    index.add(board("right", 100.25, 0, 100, -25));
    index.add(board("left", 0, 0, 80, 35));
    const split = splitHidden(at(10), at(190), index, undefined, undefined, 0.1);
    expect(split.visible).toHaveLength(1);
    expect(split.visible[0]?.[0].u).toBeCloseTo(99.5, 9);
    expect(split.visible[0]?.[1].u).toBeCloseTo(100.75, 9);
  });

  it("measures the sides of a projected face once across many edges", () => {
    const index = new FaceIndex();
    index.add(board("panel", 0, 0, 100, 35));
    const lengths = jest.spyOn(Math, "hypot");
    let sides: number;
    try {
      for (let i = 1; i <= 70; i++) splitHidden(at(-i), at(120 + i), index);
      sides = lengths.mock.calls.filter(([du, dv]) => Math.abs(du ?? 0) === 100 && dv === 0).length;
    } finally {
      lengths.mockRestore();
    }
    expect(sides).toBe(2);
  });
});
