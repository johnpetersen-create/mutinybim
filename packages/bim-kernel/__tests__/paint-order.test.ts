/**
 * @jest-environment node
 *
 * The order a shaded drawing fills its faces in: the nearest surface ends up
 * on top at every point, whatever the sizes of the faces and however they
 * pass through each other. Judged by eye of a point: the last outline painted
 * there against the nearest face there, worked out one face at a time.
 */
import { facesInSight, paintOrder, type PaintedFace, type PaintOrder } from "../src/drawing/paint-order";
import { planeOf, type Face } from "../src/drawing/projection";

type Pt3 = readonly [u: number, v: number, near: number];

let nextPiece = 0;
/** A convex face, counter-clockwise. */
function face(owner: string, corners: readonly Pt3[], over: Partial<Face> = {}): Face {
  const poly = corners.map(([u, v, near]) => ({ u, v, near }));
  const plane = planeOf(poly);
  if (!plane) throw new Error("no plane");
  const us = poly.map((q) => q.u);
  const vs = poly.map((q) => q.v);
  return { owner, piece: nextPiece++, poly, ...plane, minU: Math.min(...us), minV: Math.min(...vs), maxU: Math.max(...us), maxV: Math.max(...vs), light: 1, ...over };
}
/** A rectangle whose depth runs evenly from `left` to `right`. */
const slope = (owner: string, u0: number, v0: number, u1: number, v1: number, left: number, right = left) => face(owner, [[u0, v0, left], [u1, v0, right], [u1, v1, right], [u0, v1, left]]);

const inside = (outline: readonly { x: number; y: number }[], u: number, v: number) => {
  let winding = 0;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    if (a.y <= v !== b.y <= v && u < a.x + ((v - a.y) / (b.y - a.y)) * (b.x - a.x)) winding += b.y > a.y ? 1 : -1;
  });
  return winding !== 0;
};
const topAt = (order: PaintOrder, u: number, v: number): PaintedFace | undefined => [...order.painted].reverse().find((x) => inside(x.outline, u, v));
const ownerAt = (order: PaintOrder, u: number, v: number) => topAt(order, u, v)?.face.owner;
const nearAt = (f: Face, u: number, v: number) => f.a * u + f.b * v + f.c;

/** Every order of the list, for a few faces. */
const orders = <T,>(list: readonly T[]): T[][] => (list.length < 2 ? [[...list]] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));

/** The same numbers every run. */
function random(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32;
}

describe("paint order", () => {
  test("a small face just over a big sloping one goes on top, at either end of it", () => {
    // The floor's middle is nearer than the far mat and farther than the near one.
    const floor = slope("floor", 0, 0, 40_000, 30_000, 0, 20_000);
    const far = slope("far", 1000, 1000, 5000, 5000, 550, 2550);
    const near = slope("near", 34_000, 1000, 38_000, 5000, 17_050, 19_050);
    for (const list of orders([floor, far, near])) {
      const order = paintOrder(list, 48);
      expect(order.painted).toHaveLength(3);
      expect([ownerAt(order, 3000, 3000), ownerAt(order, 36_000, 3000), ownerAt(order, 20_000, 20_000)]).toEqual(["far", "near", "floor"]);
    }
  });

  test("subdividing two planes into narrow triangles preserves visible overlap and counts against the work limit", () => {
    const strips = (owner: string, start: number, depth: (u: number) => number) => {
      const triangles: Face[] = [];
      for (let u = start; u < 44; u += 4) {
        const pt = (x: number, v: number): Pt3 => [x, v, depth(x)];
        const a = pt(u, 0), b = pt(u + 4, 0), c = pt(u + 4, 50), d = pt(u, 50);
        triangles.push(face(owner, [a, b, c], { piece: -1 }), face(owner, [a, c, d], { piece: -1 }));
      }
      return triangles;
    };
    const coarse = [slope("A", 0, 0, 44, 50, 0), slope("B", -20, 0, 44, 50, -10, 54)];
    const fine = [...strips("A", 0, () => 0), ...strips("B", -20, (u) => u + 10)];
    for (const faces of [coarse, fine, fine.slice().reverse()]) {
      const order = paintOrder(faces, 100);
      expect(order.limited).toBe(false);
      expect(order.painted.map(({ face }) => face.owner)).toEqual(["A", "B"]);
      for (let u = 2; u < 44; u += 4) expect(ownerAt(order, u, 21)).toBe("B");
    }
    // Each narrow triangle is compared with the two in its own column: 44 pairs, against one for the coarse planes.
    const budget = { comparisons: [30, 0], cuts: [10, 0] } as const;
    expect(paintOrder(coarse, 100, budget).limited).toBe(false);
    expect(paintOrder(fine, 100, budget).limited).toBe(true);
  });

  test("two faces of thousands of triangles compare only those near one another, and stay in order", () => {
    // 5,000 triangles each: every one against every other would be 25 million.
    const mesh = (owner: string, depth: (u: number) => number) => Array.from({ length: 50 * 50 }, (_, i) => {
      const [u, v] = [80 * (i % 50), 80 * Math.floor(i / 50)];
      const pt = (x: number, y: number): Pt3 => [x, y, depth(x)];
      const [a, b, c, d] = [pt(u, v), pt(u + 80, v), pt(u + 80, v + 80), pt(u, v + 80)];
      return [face(owner, [a, b, c], { piece: -1 }), face(owner, [a, c, d], { piece: -1 })];
    }).flat();
    const order = paintOrder([...mesh("level", () => 1000), ...mesh("sloping", (u) => u / 2)], 48);
    expect(order.limited).toBe(false);
    expect([ownerAt(order, 1010, 2010), ownerAt(order, 3010, 2010)]).toEqual(["level", "sloping"]);
  });

  test("a face with a doubled corner still covers what is behind it", () => {
    const roof = face("roof", [[0, 0, 0], [1000, 0, 2000], [1000, 1000, 2000], [1000, 1000, 2000], [0, 1000, 0]]);
    // Behind the roof where they overlap, though the roof's far end is farther: going by far ends, the tray would be painted last.
    const tray = slope("tray", 800, 400, 900, 600, 1000);
    for (const list of [[roof, tray], [tray, roof]]) expect(ownerAt(paintOrder(list, 1), 850, 500)).toBe("roof");
  });

  test("two faces that pass through each other are cut there, and each shows on its own side", () => {
    const a = slope("a", 0, 0, 1000, 1000, 0, 1000);
    const b = slope("b", 0, 0, 1000, 1000, 1000, 0);
    for (const list of [[a, b], [b, a]]) {
      const order = paintOrder(list, 1);
      expect([ownerAt(order, 250, 500), ownerAt(order, 750, 500)]).toEqual(["b", "a"]);
      expect([ownerAt(order, 495, 500), ownerAt(order, 505, 500)]).toEqual(["b", "a"]);
      expect(order.painted.length).toBeLessThanOrEqual(4);
    }
  });

  test("three strips that each cover the next are cut so all three show as they lie", () => {
    // Each strip runs from under the one before it to over the one after.
    const strip = (owner: string, turn: number) => {
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const at = (x: number, y: number, near: number): Pt3 => [x * c - y * s, x * s + y * c, near];
      return face(owner, [at(-1000, -400, 0), at(1000, -400, 400), at(1000, -200, 400), at(-1000, -200, 0)]);
    };
    const strips = ["a", "b", "c"].map((o, i) => strip(o, (i * 2 * Math.PI) / 3));
    for (const list of orders(strips)) {
      const order = paintOrder(list, 1);
      expect(order.limited).toBe(false);
      let crossings = 0;
      for (let u = -1000; u <= 1000; u += 37) {
        for (let v = -1000; v <= 1000; v += 41) {
          const here = strips.filter((f) => inside(f.poly.map((q) => ({ x: q.u, y: q.v })), u, v)).sort((x, y) => nearAt(y, u, v) - nearAt(x, u, v));
          if (here.length < 2) continue;
          crossings++;
          expect(ownerAt(order, u, v)).toBe(here[0]!.owner);
        }
      }
      expect(crossings).toBeGreaterThan(20);
    }
  });

  test("faces in one plane have one steady answer: the smaller on top, then by id", () => {
    // A mat's underside on the floor, and two panels that lap by 200 mm.
    const floor = slope("floor", 0, 0, 5000, 5000, 100);
    const mat = slope("mat", 1000, 1000, 2000, 2000, 100.4);
    const left = slope("panel-a", 3000, 0, 4000, 1000, 200);
    const right = slope("panel-b", 3800, 0, 4800, 1000, 200);
    const seen = new Set<string>();
    for (const list of orders([floor, mat, left, right])) {
      const order = paintOrder(list, 48);
      expect([ownerAt(order, 1500, 1500), ownerAt(order, 3900, 500), ownerAt(order, 3400, 500), ownerAt(order, 4600, 500)]).toEqual(["mat", "panel-b", "panel-a", "panel-b"]);
      seen.add(JSON.stringify(order.painted.map((x) => [x.face.owner, x.outline])));
    }
    expect(seen.size).toBe(1);
  });

  test("a ring closed only by faces in one plane is not cut", () => {
    // m and n share a plane; n stands on x, which stands on m.
    const m = slope("m", 0, 0, 3000, 3000, 0);
    const n = slope("n", 500, 500, 1500, 1500, 0.9);
    const x = slope("x", 1400, 1400, 2500, 2500, 1.95);
    for (const list of orders([m, n, x])) {
      const order = paintOrder(list, 1);
      expect(order.painted).toHaveLength(3);
      expect(ownerAt(order, 2000, 2000)).toBe("x");
    }
  });

  test("a flat face made of many triangles prints as one outline, round its hole", () => {
    // A square ring of eight triangles, as a slab with a stair hole is stored.
    const o = [[0, 0], [3000, 0], [3000, 3000], [0, 3000]] as const;
    const h = [[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]] as const;
    const at = ([u, v]: readonly [number, number]): Pt3 => [u, v, u / 10];
    const triangles = [0, 1, 2, 3].flatMap((i) => {
      const j = (i + 1) % 4;
      return [[at(o[i]!), at(o[j]!), at(h[j]!)], [at(o[i]!), at(h[j]!), at(h[i]!)]];
    });
    const slab = triangles.map((t) => face("slab", t, { piece: -2 }));
    const behind = slope("behind", 1200, 1200, 1800, 1800, -500);
    const order = paintOrder([...slab, behind], 48);
    expect(order.painted.map((x) => x.face.owner).sort()).toEqual(["behind", "slab"]);
    expect([ownerAt(order, 1500, 1500), ownerAt(order, 500, 500), ownerAt(order, 2500, 1500)]).toEqual(["behind", "slab", "slab"]);
    // Triangles that meet at an angle stay apart: they take the light differently.
    const roof = [face("roof", [[0, 0, 0], [1000, 0, 0], [1000, 1000, 500]], { piece: -2 }), face("roof", [[0, 0, 0], [1000, 1000, 500], [0, 1000, 0]], { piece: -2 })];
    expect(paintOrder(roof, 48).painted).toHaveLength(2);
  });

  test("the cut through a flat face leaves no gap between its two pieces", () => {
    const wall = slope("wall", 0, 0, 1000, 1000, 0, 1000);
    const blade = slope("blade", 0, 400, 1000, 600, 500);
    const { painted } = paintOrder([wall, blade], 1);
    const pieces = painted.filter((x) => x.face.owner === "wall").map((x) => x.outline.map((q) => q.x));
    expect(pieces).toHaveLength(2);
    // The piece behind runs under the one in front.
    expect(Math.max(...pieces[0]!)).toBeGreaterThan(Math.min(...pieces[1]!));
  });

  test("only a face wholly behind another is out of sight", () => {
    const wall = slope("wall", 0, 0, 10_000, 10_000, 5000);
    const behind = Array.from({ length: 100 }, (_, i) => slope(`b${i}`, 1000 + 50 * i, 1000, 1040 + 50 * i, 2000, i));
    expect(facesInSight([...behind, wall]).map((f) => f.owner)).toEqual(["wall"]);
    // One that reaches past the wall, one that leans out in front of it, and one through a gap between two walls all stay.
    const past = slope("past", 9000, 1000, 10_500, 2000, 0);
    const leaning = slope("leaning", 1000, 5000, 9000, 6000, 0, 6000);
    expect(facesInSight([...behind, past, leaning, wall]).map((f) => f.owner)).toEqual(["past", "leaning", "wall"]);
    const halves = [slope("left", 0, 0, 4000, 10_000, 5000), slope("right", 4100, 0, 10_000, 10_000, 5000)];
    expect(facesInSight([...behind, slope("gap", 3000, 3000, 5000, 4000, 0), ...halves]).map((f) => f.owner)).toContain("gap");
  });

  test("two hundred faces of mixed sizes that cross at random show the nearest everywhere", () => {
    const rnd = random(20);
    const faces = Array.from({ length: 200 }, (_, i) => {
      const size = 10 ** (1.5 + 2.2 * rnd());
      const [u, v, turn, near] = [rnd() * 8000, rnd() * 8000, rnd() * 7, rnd() * 3000];
      const [a, b] = [rnd() * 3 - 1.5, rnd() * 3 - 1.5];
      const sides = 3 + Math.floor(rnd() * 4);
      return face(`f${i}`, Array.from({ length: sides }, (_, k): Pt3 => {
        const t = turn + (2 * Math.PI * k) / sides;
        const [du, dv] = [size * Math.cos(t), size * Math.sin(t)];
        return [u + du, v + dv, near + a * du + b * dv];
      }));
    });
    const order = paintOrder(faces, 1);
    expect(order.limited).toBe(false);
    let [tried, oldWrong] = [0, 0];
    const byMiddle = [...faces].sort((x, y) => x.poly.reduce((s, q) => s + q.near, 0) / x.poly.length - y.poly.reduce((s, q) => s + q.near, 0) / y.poly.length);
    const over = (f: Face, u: number, v: number, by: number) => f.poly.every((p, k) => {
      const q = f.poly[(k + 1) % f.poly.length]!;
      return (q.u - p.u) * (v - p.v) - (q.v - p.v) * (u - p.u) >= by * Math.hypot(q.u - p.u, q.v - p.v);
    });
    for (let i = 0; i < 4000; i++) {
      const [u, v] = [rnd() * 8000, rnd() * 8000];
      // Within a couple of millimetres of an edge, or of two faces crossing, either answer is right.
      if (faces.some((f) => over(f, u, v, -3) && !over(f, u, v, 3))) continue;
      const here = faces.filter((f) => over(f, u, v, 0)).sort((x, y) => nearAt(y, u, v) - nearAt(x, u, v));
      if (here.length < 2 || nearAt(here[0]!, u, v) - nearAt(here[1]!, u, v) < 10) continue;
      tried++;
      expect(ownerAt(order, u, v)).toBe(here[0]!.owner);
      if ([...byMiddle].reverse().find((f) => over(f, u, v, 0)) !== here[0]) oldWrong++;
    }
    expect(tried).toBeGreaterThan(1000);
    // One depth for each face, however it is chosen, gets many of these wrong.
    expect(oldWrong).toBeGreaterThan(100);
  });

  test("past its limit it stops cutting, says so, and paints every face farthest first", () => {
    const rnd = random(3);
    const fan = Array.from({ length: 60 }, (_, i) => {
      const [a, b] = [rnd() * 2 - 1, rnd() * 2 - 1];
      return face(`f${String(i).padStart(2, "0")}`, ([[0, 0], [1000, 0], [1000, 1000], [0, 1000]] as const).map(([u, v]): Pt3 => [u, v, a * (u - 500) + b * (v - 500)]));
    });
    expect(paintOrder(fan, 1).limited).toBe(false);
    const few = { comparisons: [100_000, 0], cuts: [5, 0] } as const;
    const stopped = paintOrder(fan, 1, few);
    expect(stopped.limited).toBe(true);
    expect(new Set(stopped.painted.map((x) => x.face.owner)).size).toBe(60);
    expect(JSON.stringify(paintOrder([...fan].reverse(), 1, few).painted.map((x) => x.outline))).toBe(JSON.stringify(stopped.painted.map((x) => x.outline)));
    expect(paintOrder(fan, 1, { comparisons: [50, 0], cuts: [1000, 0] }).limited).toBe(true);
  });

  test("nothing to paint", () => {
    expect(paintOrder([], 48)).toEqual({ painted: [], limited: false });
  });
});
