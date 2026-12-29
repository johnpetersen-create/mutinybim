/** @jest-environment node */
// Taking a convex cut out of a convex piece: exact where one piece is left, and never less than what is there.
import { aabbOfPoints, boxConvex, lessCut, loftConvex, p3, visitClippedEdges, type P3 } from "../src/geometry/convex";
import { convexHull2 } from "../src/shapes";

const box = (min: readonly [number, number, number], max: readonly [number, number, number]) => boxConvex({ min: p3(...min), max: p3(...max) });
const bar = box([0, 0, 0], [10, 10, 100]);
/** A triangle in x and z, pushed along y. */
const wedge = (corners: readonly (readonly [number, number])[], y0 = -1, y1 = 11) => {
  const ring = (y: number): P3[] => corners.map(([x, z]) => p3(x, y, z));
  return loftConvex(ring(y0), ring(y1));
};

it("cuts an end off, square or at 45 degrees", () => {
  const square = lessCut(bar, box([-1, -1, 90], [11, 11, 101]));
  expect(square && aabbOfPoints(square.points)).toEqual({ min: p3(0, 0, 0), max: p3(10, 10, 90) });
  // From z 80 at x 0 up to z 90 at x 10, and everything over it.
  const mitred = lessCut(bar, wedge([[-20, 60], [30, 110], [-20, 110]]));
  const top = (x: number) => Math.max(...(mitred?.points ?? []).filter((p) => Math.abs(p.x - x) < 1e-9).map((p) => p.z));
  expect([top(0), top(10)]).toEqual([expect.closeTo(80, 9), expect.closeTo(90, 9)]);
});

it("keeps only the corners of the new face between successive trims", () => {
  let piece: ReturnType<typeof lessCut> = bar;
  for (let z = 99; z >= 80; z--) {
    if (!piece) throw new Error("lost the bar");
    piece = lessCut(piece, box([-1, -1, z], [11, 11, 101]));
    expect(piece?.points).toHaveLength(8);
    expect(piece && aabbOfPoints(piece.points).max.z).toBeCloseTo(z, 9);
  }
});

it("leaves nothing of a piece the cut swallows", () => {
  expect(lessCut(bar, box([-1, -1, -1], [11, 11, 101]))).toBeNull();
});

it("leaves whole what a cut would split, notch, bore or miss", () => {
  for (const cut of [
    box([-1, -1, 40], [11, 11, 60]), box([5, -1, 90], [11, 11, 101]), box([4, -1, 40], [6, 11, 60]), box([20, 0, 0], [30, 10, 100]),
    // Right over the end in x and z, but only half way through in y.
    wedge([[-20, 60], [30, 110], [-20, 110]], -1, 5),
  ]) expect(lessCut(bar, cut)).toBe(bar);
});

/** Repeatable numbers from 0 to 1. */
const dice = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const to = (step: number) => (n: number) => (step ? Math.round(n / step) * step : n);
/** A slot 20 wide through a level bar, leaning, its corners rounded, so its two long sides are only nearly parallel. */
const slot = (step: number, leanDeg: number, middle: number) => {
  const a = (leanDeg * Math.PI) / 180, round = to(step);
  return ([[-10, -300], [10, -300], [10, 300], [-10, 300]] as const).map(([x, z]) => [round(middle + x * Math.cos(a) - z * Math.sin(a)), round(20 + x * Math.sin(a) + z * Math.cos(a))] as const);
};

it("leaves whole a bar with a leaning slot through it, however the slot's corners are rounded", () => {
  const level = box([0, 0, 0], [1100, 10, 40]);
  const next = dice(7);
  for (const step of [0.1, 0.01, 0.001, 0.0001, 0]) {
    for (let lean = -40; lean <= 40; lean += 0.5) expect({ step, lean, whole: lessCut(level, wedge(slot(step, lean, 400 + 300 * next()))) === level }).toEqual({ step, lean, whole: true });
  }
});

it("never loses a point of what is really there", () => {
  const next = dice(41), between = (a: number, b: number) => a + (b - a) * next();
  let trimmed = 0;
  for (let n = 0; n < 1500; n++) {
    const round = to([0, 0.0001, 0.001, 0.01][n % 4] ?? 0), a = between(0, Math.PI), [w, h] = [between(5, 60), between(20, 300)], [cx, cz] = [between(-20, 30), between(-20, 120)];
    const corners = ([[-w, -h], [w, -h], [w, h], [-w, h]] as const).slice(0, n % 3 ? 4 : 3).map(([x, z]) => [round(cx + x * Math.cos(a) - z * Math.sin(a)), round(cz + x * Math.sin(a) + z * Math.cos(a))] as const);
    const left = lessCut(bar, wedge(corners));
    if (left === bar) continue;
    trimmed++;
    const side = ([x0, z0]: readonly [number, number], [x1, z1]: readonly [number, number], x: number, z: number) => (x1 - x0) * (z - z0) - (z1 - z0) * (x - x0);
    for (let k = 0; k < 40; k++) {
      const [x, z] = [between(0, 10), between(0, 100)];
      if (corners.every((c, i) => side(c, corners[(i + 1) % corners.length] ?? c, x, z) >= -1e-3 * h)) continue;
      // Over the whole depth in y, so what is left is judged in x and z.
      const kept = convexHull2((left?.points ?? []).map((p) => ({ x: p.x, y: p.z })));
      const inside = kept.length > 2 && kept.every((c, i) => { const d = kept[(i + 1) % kept.length] ?? c; return side([c.x, c.y], [d.x, d.y], x, z) >= -1e-6; });
      expect({ n, x, z, inside }).toEqual({ n, x, z, inside: true });
    }
  }
  // It does cut: this isn't passing by leaving everything whole.
  expect(trimmed).toBeGreaterThan(200);
});

it("clips to the inclined face of a wedge and moves the face by the margin along its normal", () => {
  const cut = wedge([[-20, 60], [30, 110], [-20, 110]]);
  for (const margin of [0, 1]) {
    const points: P3[] = [];
    expect(visitClippedEdges(bar, cut, margin, (p) => points.push(p))).toBe(true);
    expect(aabbOfPoints(points).min.z).toBeCloseTo(80 - margin * Math.SQRT2, 8);
    expect(aabbOfPoints(points).max.z).toBe(100);
  }
});
