// SPDX-License-Identifier: Apache-2.0
import { lateralReviewSignatures, type LateralSegment } from "../src/lateral/lateral-from-model";

function read({ x = 2000, reversed = false, typeId = "A", edition = "2022", sourceReference = "Project record" } = {}) {
  const segment: LateralSegment = {
    id: "s", wallId: "w", lineId: "l", typeId, a: { x: reversed ? 3000 : 0, y: 0 }, b: { x: reversed ? 0 : 3000, y: 0 },
    t0: 0, t1: 3000, lengthMm: 3000, effectiveMm: 3000, heightMm: 3000, baseZ: 0, topZ: 3000, aspect: 1, counted: true, share: 1, why: null, dead: { force: 0, moment: 0 }, base: [],
  };
  const outline = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }];
  const holes = [[{ x, y: 1000 }, { x: x + 1000, y: 1000 }, { x: x + 1000, y: 2000 }, { x, y: 2000 }]];
  const wallTypes = { A: { holdDown: { lb: 1000, source: "fixture" } }, B: { holdDown: { lb: 2000, source: "fixture" } } };
  return lateralReviewSignatures({
    settings: { wallTypes, options: {}, basis: null, review: null, verified: [], lines: [], diaphragms: [] },
    diaphragms: [{ id: "d", kind: "roof", levelId: null, distribution: "rigid", z: 3000, areaMm2: 35e6, shape: { outline, holes } }],
    segments: [segment], lines: [], chords: [],
  }, { status: "recorded", edition, sourceReference, adoptedAs: null });
}

test("moving a diaphragm opening preserves the hole count but changes the reviewed geometry", () => {
  expect(read()).toEqual(read());
  expect(read({ x: 3000 }).geometry).not.toBe(read().geometry);
});

test("a different type with the same dead load changes the reviewed capacities", () => {
  expect(read({ typeId: "B" }).capacities).not.toBe(read().capacities);
});

test("the reviewed force basis follows the recorded edition and its source", () => {
  expect(read({ edition: "2016" }).forces).not.toBe(read().forces);
  expect(read({ sourceReference: "County adoption" }).forces).not.toBe(read().forces);
});

test("reversing a wall swaps the physical connections even when its sorted extents match", () => {
  expect(read({ reversed: true }).geometry).not.toBe(read().geometry);
});
