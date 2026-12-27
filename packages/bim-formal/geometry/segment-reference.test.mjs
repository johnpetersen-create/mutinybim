import assert from "node:assert/strict";
import { test } from "node:test";
import { orientation, segmentIntersection } from "./segment-reference.mjs";

const disjoint = { kind: "disjoint" };
const touch = (x, y) => ({ kind: "touch", at: [x, y] });
const cross = (x, y) => ({ kind: "cross", at: [x, y] });
const overlap = (x0, y0, x1, y1) => ({ kind: "overlap", from: [x0, y0], to: [x1, y1] });

test("orientation is exact at collinearity and changes sign under reversal", () => {
  assert.equal(orientation([0, 0], [1, 1], ["1/2", "1/2"]), 0);
  assert.equal(orientation([0, 0], [1, 1], ["1/2", "0.50000000000000000000000000000001"]), 1);
  assert.equal(orientation([1, 1], [0, 0], ["1/2", "0.50000000000000000000000000000001"]), -1);
  assert.equal(orientation([0, 0], [1_000_000_000, 999_999_999], [999_999_999, 999_999_998]), -1);
  assert.equal(orientation([2, 1], [2, 1], [3, 5]), 0);
});

const cases = [
  ["X crossing at a fractional coordinate", [[0, 0], [3, 3], [0, 3], [3, 0]], cross("3/2", "3/2")],
  ["fractional endpoints", [["1/3", 0], ["1/3", 2], [0, "0.75"], [1, "0.75"]], cross("1/3", "3/4")],
  ["crossing of the infinite lines lies outside the segment", [[0, 0], [2, 0], [3, -1], [3, 1]], disjoint],
  ["parallel and separate", [[0, 0], [2, 0], [0, 1], [2, 1]], disjoint],
  ["common endpoint on different lines", [[0, 0], [2, 0], [2, 0], [3, 1]], touch("2", "0")],
  ["endpoint in the other segment", [[0, 0], [2, 0], [1, 0], [1, 2]], touch("1", "0")],
  ["collinear endpoint contact", [[0, 0], [2, 2], [2, 2], [4, 4]], touch("2", "2")],
  ["collinear overlap", [[0, 0], [3, 3], [1, 1], [4, 4]], overlap("1", "1", "3", "3")],
  ["vertical containment", [[1, 5], [1, -3], [1, 0], [1, 2]], overlap("1", "0", "1", "2")],
  ["identical segments", [[-1, 4], [3, 1], [3, 1], [-1, 4]], overlap("-1", "4", "3", "1")],
  ["collinear but disjoint", [[0, 0], [3, 3], [4, 4], [5, 5]], disjoint],
  ["point on a segment", [[1, 1], [1, 1], [0, 0], [4, 4]], touch("1", "1")],
  ["point outside a collinear segment", [[5, 5], [5, 5], [0, 0], [4, 4]], disjoint],
  ["coincident points", [[1, 3], [1, 3], [1, 3], [1, 3]], touch("1", "3")],
  ["distinct points", [[1, 3], [1, 3], [1, 4], [1, 4]], disjoint],
  ["nearly parallel but crossing", [[0, 0], [1, 1], [0, "0.00000000000000001"], [1, "0.99999999999999999"]], cross("1/2", "1/2")],
];

for (const [label, [a, b, c, d], expected] of cases) {
  test(label, () => {
    for (const [p, q] of [[a, b], [b, a]]) {
      for (const [r, s] of [[c, d], [d, c]]) {
        assert.deepEqual(segmentIntersection(p, q, r, s), expected);
        assert.deepEqual(segmentIntersection(r, s, p, q), expected);
      }
    }
  });
}

test("rejects approximate or malformed input instead of declaring disjoint", () => {
  assert.throws(() => orientation([0.1, 0], [1, 1], [1, 0]), TypeError);
  assert.throws(() => segmentIntersection([0, 0], [Number.POSITIVE_INFINITY, 1], [1, 0], [0, 1]), TypeError);
  assert.throws(() => segmentIntersection([0, 0], ["1/0", 1], [1, 0], [0, 1]), RangeError);
  assert.throws(() => orientation([0, 0], [1, 1, 1], [1, 0]), TypeError);
});

test("exhaustive small integer grid agrees with an independent side-and-box contact oracle", () => {
  const grid = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [x, y]));
  const turn = (p, q, r) => Math.sign(p[0] * (q[1] - r[1]) + q[0] * (r[1] - p[1]) + r[0] * (p[1] - q[1]));
  const spans = (a, b, c, d) => Math.max(Math.min(a, b), Math.min(c, d)) <= Math.min(Math.max(a, b), Math.max(c, d));
  for (const a of grid) for (const b of grid) for (const c of grid) for (const d of grid) {
    const hit = spans(a[0], b[0], c[0], d[0]) && spans(a[1], b[1], c[1], d[1])
      && turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
    assert.equal(segmentIntersection(a, b, c, d).kind !== "disjoint", hit, JSON.stringify([a, b, c, d]));
  }
});