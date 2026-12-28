/**
 * @jest-environment node
 *
 * One straight pipe or duct of a linked file fitted to its own corners: its axis and outside size, whichever way it is
 * turned. Anything that isn't one plain prism stays a box.
 */
import { linkedBodyBounds } from "@permitzip/bim-kernel";
import { fitStraightBody } from "../src/linked-ifc/straight-body";

type V = [number, number, number];
const unit = (a: V): V => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** A section swept from `from` along `to - from`, its width along `side`. */
function sweep(from: V, to: V, side: V, ring: readonly (readonly [number, number])[]): number[] {
  const d = unit([to[0] - from[0], to[1] - from[1], to[2] - from[2]]), s = unit(side), n = cross(d, s);
  return [from, to].flatMap((p) => ring.flatMap(([a, b]) => [0, 1, 2].map((k) => p[k]! + s[k]! * a + n[k]! * b)));
}
const circle = (r: number, n = 24) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as const);
const rect = (w: number, h: number) => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]] as const;
const twice = (v: number[]) => [...v, ...v];

it("reads a round pipe at any angle, with its bore, by its outside", () => {
  for (const to of [[3000, 0, 0], [0, 0, 2500], [1200, 900, 300], [1234.5, -777, 40]] as V[]) {
    const from: V = [5000, 6000, 2700], end: V = [from[0] + to[0], from[1] + to[1], from[2] + to[2]];
    const side: V = Math.abs(to[2]) > 2000 ? [1, 0, 0] : [0, 0, 1];
    const flat = cross(unit(to), side);
    const got = fitStraightBody(twice([...sweep(from, end, flat, circle(57.15)), ...sweep(from, end, flat, circle(51))]))!;
    expect(got).toMatchObject({ shape: "round" });
    expect(got.widthMm).toBeCloseTo(114.3, 1);
    const ends = [got.from, got.to].map((p) => p.map((v) => Math.round(v)).join());
    expect(ends.sort()).toEqual([from, end].map((p) => p.map((v) => Math.round(v)).join()).sort());
  }
});

it("reads a rectangular duct with which side is its width", () => {
  const got = fitStraightBody(twice(sweep([0, 0, 3000], [4000, 3000, 3000], [-3, 4, 0], rect(600, 250))))!;
  expect(got.shape).toBe("rect");
  const sizes = Math.abs(got.side![2]) < 0.01 ? [got.widthMm, got.heightMm] : [got.heightMm, got.widthMm];
  expect(sizes[0]).toBeCloseTo(600, 1);
  expect(sizes[1]).toBeCloseTo(250, 1);
});

it("keeps bounds for reducers in both directions even with equal vertex counts", () => {
  for (const [small, large] of [[circle(50), circle(100)], [rect(150, 100), rect(200, 100)]] as const) {
    const end = (x: number, ring: readonly (readonly [number, number])[]) => ring.flatMap(([y, z]) => [x, y, z]);
    expect(fitStraightBody([...end(0, small), ...end(2000, large)])).toBeNull();
    expect(fitStraightBody([...end(0, large), ...end(2000, small)])).toBeNull();
    expect(fitStraightBody([...end(0, small), ...end(2000, [...small].reverse())])).not.toBeNull();
  }
});

it("gives nothing for what isn't one plain length", () => {
  const pipe = sweep([0, 0, 0], [2000, 0, 0], [0, 1, 0], circle(50));
  // An elbow's two legs, a flange at one end, a cut end, an L-shaped section, and too little to tell.
  expect(fitStraightBody([...pipe, ...sweep([2000, 0, 0], [2000, 900, 0], [1, 0, 0], circle(50))])).toBeNull();
  expect(fitStraightBody([...pipe, ...sweep([1950, 0, 0], [2000, 0, 0], [0, 1, 0], circle(110))])).toBeNull();
  expect(fitStraightBody(pipe.map((v, i) => (i >= pipe.length / 2 && i % 3 === 0 ? v + pipe[i + 1]! : v)))).toBeNull();
  expect(fitStraightBody(sweep([0, 0, 0], [3000, 0, 0], [0, 1, 0], [[0, 0], [400, 0], [400, 100], [100, 100], [100, 300], [0, 300]]))).toBeNull();
  expect(fitStraightBody([0, 0, 0, 1, 1, 1])).toBeNull();
  expect(fitStraightBody([...pipe, NaN, 0, 0])).toBeNull();
});

it("a stub shorter than it is wide reads along its longest side: the same solid, since nothing tells the two apart", () => {
  expect(fitStraightBody(sweep([0, 0, 0], [100, 0, 0], [0, 1, 0], rect(600, 250)))).toMatchObject({ from: [50, -300, 0], to: [50, 300, 0], shape: "rect" });
});

it("keeps the entire fitted pipe in the search even when no vertex reaches its widest point", () => {
  const vertices = sweep([500, 885, 2000], [3500, 885, 2000], [0, Math.cos(Math.PI / 8), Math.sin(Math.PI / 8)], circle(600, 8));
  const straight = fitStraightBody(vertices);
  expect(straight?.shape).toBe("round");
  const coord = (axis: number) => vertices.filter((_, i) => i % 3 === axis);
  const box = [Math.min(...coord(0)), Math.min(...coord(1)), Math.min(...coord(2)),
    Math.max(...coord(0)), Math.max(...coord(1)), Math.max(...coord(2))] as const;
  expect(box[1]).toBeCloseTo(330.67, 2);
  const result = linkedBodyBounds({ box, straight: straight! });
  [500, 285, 1400, 3500, 1485, 2600].forEach((expected, i) => expect(result[i]).toBeCloseTo(expected, 6));
});
