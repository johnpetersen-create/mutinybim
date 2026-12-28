import assert from "node:assert/strict";
import { test } from "node:test";
import { cross, sub } from "../../../packages/bim-kernel/src/geometry.ts";
import { intersect } from "../../../packages/bim-kernel/src/annotation/detail-curves.ts";
import { parseRat } from "./rational.mjs";
import { orientation, segmentIntersection } from "./segment-reference.mjs";

const number = (coordinate) => {
  const { n, d } = parseRat(coordinate);
  return Number(n) / Number(d);
};
const point = ([x, y]) => ({ x: number(x), y: number(y) });
const line = (a, b) => ({ k: "line", a: point(a), b: point(b) });
const signFromKernel = (a, b, c) => Math.sign(cross(sub(point(b), point(a)), sub(point(c), point(a))));

test("kernel cross agrees with exact orientation on ordinary handedness and collinearity controls", () => {
  for (const args of [[[0, 0], [2, 0], [1, 1]], [[2, 0], [0, 0], [1, 1]], [[0, 0], [2, 2], [1, 1]]]) {
    assert.equal(signFromKernel(...args), orientation(...args));
  }
});

test("the reference retains a determinant that binary arithmetic can lose even on representable integers", (t) => {
  const args = [[0, 0], [1_000_000_000, 999_999_999], [999_999_999, 999_999_998]];
  const exact = orientation(...args);
  assert.equal(exact, -1);
  const observed = signFromKernel(...args);
  if (observed === 0) t.diagnostic("The floating-point cross product rounded a determinant of -1 mm² to zero.");
  else assert.equal(observed, exact);
});

test("kernel drafting-line hits agree on normal intersections, endpoint hits, and non-intersections", () => {
  const cases = [
    [[0, 0], [6, 6], [0, 6], [6, 0]],
    [[0, 0], [3, 0], [3, 0], [4, 5]],
    [[0, 0], [3, 0], [4, -1], [4, 1]],
    [[0, 0], [3, 0], [0, 1], [3, 1]],
  ];

  for (const [a, b, c, d] of cases) {
    const expected = segmentIntersection(a, b, c, d);
    const hits = intersect(line(a, b), line(c, d));
    if (expected.kind === "disjoint") {
      assert.equal(hits.length, 0, JSON.stringify([a, b, c, d]));
    } else {
      assert(expected.kind === "touch" || expected.kind === "cross");
      assert.equal(hits.length, 1);
      const p = point(expected.at);
      assert(Math.abs(hits[0].at.x - p.x) <= 1e-12 && Math.abs(hits[0].at.y - p.y) <= 1e-12);
    }
  }
});

test("the closed-segment oracle distinguishes overlap and a shallow hit from the drafting tolerance policy", (t) => {
  const overlap = [[0, 0], [6, 0], [1, 0], [4, 0]];
  assert.equal(segmentIntersection(...overlap).kind, "overlap");
  assert.equal(intersect(line(...overlap.slice(0, 2)), line(...overlap.slice(2))).length, 0);
  const [a, b, c, d] = [[0, 0], [1e9, 0], [0, "-1/8"], [1e9, "1/8"]];
  assert.equal(segmentIntersection(a, b, c, d).kind, "cross");
  const hits = intersect(line(a, b), line(c, d));
  if (hits.length === 0) t.diagnostic("The drafting tolerance suppressed an exact interior crossing.");
  else {
    assert.equal(hits.length, 1);
    assert.deepEqual(hits[0].at, { x: 500_000_000, y: 0 });
  }
});