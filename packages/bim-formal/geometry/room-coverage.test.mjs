import assert from "node:assert/strict";
import { test } from "node:test";
import { point, roomCoverage, signedDoubleArea } from "./room-coverage.mjs";
import { text } from "./rational.mjs";
import { concaveDiagonal, oracleFixtures, totalsOf } from "./fixtures.mjs";

for (const { id, input, expected } of oracleFixtures) {
  test(id, () => {
    const result = roomCoverage(input);
    assert.equal(result.status, "checked");
    assert.deepEqual(totalsOf(result), expected);
  });
}

test("rotation, ring winding, input order and a large origin do not change totals", () => {
  const { input, expected } = concaveDiagonal;
  const remap = (ring) => {
    const shifted = ring.map(([x, y]) => [900000000000 + (3 * x - 4 * y) / 5,
      -900000000000 + (4 * x + 3 * y) / 5]).reverse();
    return [...shifted.slice(1), shifted[0]];
  };
  const transform = (shape) => ({ ...shape, outer: remap(shape.outer), holes: shape.holes?.map(remap) });
  const result = roomCoverage({ unit: "mm", slab: transform(input.slab), rooms: input.rooms.map(transform).reverse() });
  assert.equal(result.status, "checked");
  assert.deepEqual(totalsOf(result), expected);
});

test("shoelace sums use exactly the closed directed edges whose rotation Lean proves", () => {
  const vertices = [[0, 0], ["5/3", "1/2"], ["2/3", "7/4"]].map(point);
  for (let i = 0; i < vertices.length; i++) {
    assert.equal(text(signedDoubleArea([...vertices.slice(i), ...vertices.slice(0, i)])), "31/12");
  }
  assert.equal(text(signedDoubleArea([...vertices].reverse())), "-31/12");
  assert.equal(text(signedDoubleArea([])), "0");
  assert.equal(text(signedDoubleArea(vertices.slice(0, 2))), "0");
});

test("empty, outside and touching room coverage count no positive overlap", () => {
  const slab = { outer: [[0, 0], [2, 0], [2, 2], [0, 2]] };
  for (const rooms of [[], [{ id: "touch", outer: [[2, 0], [3, 0], [3, 2], [2, 2]] }]]) {
    assert.deepEqual(totalsOf(roomCoverage({ unit: "mm", slab, rooms })), ["4", "0", "4", "0"]);
  }
});

const square = { outer: [[0, 0], [8, 0], [8, 8], [0, 8]] };
const unsupported = [
  ["missing unit", { slab: square, rooms: [] }, /unit mm/],
  ["numeric decimal rather than exact text", { slab: { outer: [[0, 0], [2.4, 0], [0, 1]] }, rooms: [] }, /exact decimal/],
  ["bad fraction", { slab: { outer: [[0, 0], ["2/0", 0], [0, 1]] }, rooms: [] }, /denominator/],
  ["self crossing", { slab: { outer: [[0, 0], [8, 8], [8, 0], [0, 8]] }, rooms: [] }, /crosses/],
  ["3D placement metadata", { slab: { ...square, slope: 0.001 }, rooms: [] }, /plan rings only/],
  ["touching hole", { slab: { ...square, holes: [[[0, 1], [1, 1], [1, 2], [0, 2]]] }, rooms: [] }, /touching/],
  ["nested holes", { slab: { ...square, holes: [[[1, 1], [5, 1], [5, 5], [1, 5]], [[2, 2], [3, 2], [3, 3], [2, 3]]] }, rooms: [] }, /nest/],
  ["collinear backtracking", { slab: { outer: [[0, 0], [8, 0], [2, 0], [8, 8], [0, 8]] }, rooms: [] }, /doubles back/],
  ["repeat the closing vertex", { slab: { outer: [...square.outer, square.outer[0]] }, rooms: [] }, /repeats/],
  ["duplicate room ID", { slab: square, rooms: [{ id: "a", ...square }, { id: "a", ...square }] }, /unique/],
  ["too many edges", { slab: { outer: Array.from({ length: 129 }, (_, i) => [i, i * i]) }, rooms: [] }, /128/],
];
for (const [label, raw, expected] of unsupported) {
  test("not checked for " + label, () => {
    const result = roomCoverage({ unit: "mm", ...raw, ...(label === "missing unit" ? { unit: undefined } : {}) });
    assert.equal(result.status, "not_checked");
    assert.match(result.reason, expected);
    assert.equal("floorArea" in result, false);
  });
}

test("independent integral unit-cell counts agree on 30 seeded rectangle layouts", () => {
  let seed = 25;
  const random = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  const rect = (x0, x1, y0, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (let i = 0; i < 30; i++) {
    const rooms = Array.from({ length: 1 + random(5) }, (_, index) => {
      const left = random(13) - 4, bottom = random(13) - 4;
      return { id: "room-" + index, bounds: [left, left + 1 + random(8), bottom, bottom + 1 + random(8)] };
    });
    let covered = 0, overlap = 0;
    for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
      const count = rooms.filter(({ bounds: [l, r, b, t] }) => x >= l && x < r && y >= b && y < t).length;
      if (count) covered++;
      if (count > 1) overlap++;
    }
    const result = roomCoverage({ unit: "mm", slab: square, rooms: rooms.map(({ id, bounds }) => ({ id, outer: rect(...bounds) })) });
    assert.deepEqual(totalsOf(result), [64, covered, 64 - covered, overlap].map(String), "layout " + i);
  }
});
