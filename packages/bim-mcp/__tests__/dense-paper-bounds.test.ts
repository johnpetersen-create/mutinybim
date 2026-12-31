// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { unionBoxes } from "../src/render/scene-image";

it("encloses every mark in a dense drawing without a function argument per mark", () => {
  const mark = { min: { x: 3, y: 5 }, max: { x: 6, y: 11 } };
  const boxes = Array.from({ length: 160_000 }, () => mark);
  boxes[0] = { min: { x: -13, y: 8 }, max: { x: 2, y: 23 } };
  boxes[boxes.length - 1] = { min: { x: 14, y: -7 }, max: { x: 17, y: 9 } };
  expect(unionBoxes(boxes)).toEqual({ min: { x: -13, y: -7 }, max: { x: 17, y: 23 } });
});

it("returns no bounds for an empty selection and never expands a caller's rectangle in place", () => {
  const first = { min: { x: 1, y: 2 }, max: { x: 3, y: 4 } };
  const second = { min: { x: 0, y: 1 }, max: { x: 5, y: 6 } };
  expect(unionBoxes([])).toBeNull();
  expect(unionBoxes([first, second])).toEqual(second);
  expect(first).toEqual({ min: { x: 1, y: 2 }, max: { x: 3, y: 4 } });
});
