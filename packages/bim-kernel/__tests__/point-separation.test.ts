import { hasPointPairAtLeast, vec } from "../src/geometry";

it("needs two entries and includes the exact separation in any order", () => {
  const origin = vec(0, 0);
  expect(hasPointPairAtLeast([], 0)).toBe(false);
  expect(hasPointPairAtLeast([origin], 0)).toBe(false);
  expect(hasPointPairAtLeast([origin, origin], 1)).toBe(false);
  const points = [origin, vec(1.5, 2), vec(-1.5, -2)];
  for (let i = 0; i < points.length; i++) {
    expect(hasPointPairAtLeast(points, 5)).toBe(true);
    expect(hasPointPairAtLeast(points, 5.01)).toBe(false);
    points.push(points.shift()!);
  }
});

it("agrees with all pairs for clustered, repeated and parallel edges", () => {
  for (let n = 2; n <= 40; n++) {
    const points = Array.from({ length: n }, (_, i) => vec((i * i + n) % 11, (i * n) % 7));
    const span = Math.max(...points.flatMap(a => points.map(b => Math.hypot(b.x - a.x, b.y - a.y))));
    expect(hasPointPairAtLeast(points, span)).toBe(true);
    expect(hasPointPairAtLeast(points, span + 0.001)).toBe(false);
  }
});
