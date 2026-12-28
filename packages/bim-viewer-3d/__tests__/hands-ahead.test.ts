/**
 * @jest-environment jsdom
 *
 * The shape of a walker's hands takes half a second to work out on a slow
 * computer. It is made a little in each frame while a 3D view stands open.
 */
jest.mock("three", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => (jest.requireActual("./headless-viewer") as typeof import("./headless-viewer")).headlessFragments());

import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import type * as Shapes from "../src/walk-hand-shape";
import type * as Viewers from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

/** A page of its own: the shape is made once for each. */
function page<T>(use: (shapes: typeof Shapes, viewers: () => typeof Viewers) => T): T {
  let out!: T;
  jest.isolateModules(() => {
    out = use(jest.requireActual<typeof Shapes>("../src/walk-hand-shape"), () => jest.requireActual<typeof Viewers>("../src/viewer"));
  });
  return out;
}

test("made a little at a time, the shape is the very same as made at once", () => {
  const once = page(({ handShapeWithin }) => handShapeWithin(() => true));
  const { shape, turns } = page(({ handShapeWithin }) => {
    let turns = 0;
    for (;;) {
      let left = 1;
      const shape = handShapeWithin(() => left-- > 0);
      if (shape) return { shape, turns };
      turns++;
    }
  });
  expect(turns).toBeGreaterThan(200);
  expect(once?.parts.hand.length).toBeGreaterThan(10_000);
  expect(shape).toEqual(once);
});

test("a view makes it once the building is on screen, before anyone walks", () => {
  page(({ handShapeWithin }, viewers) => {
    const { viewer, pass, dispose } = headlessViewer(viewers().ModelViewer3D);
    const made = () => handShapeWithin(() => false) !== null;
    try {
      pass(5);
      expect(made()).toBe(false);
      viewer.setAuthored(twoLevels("hands").head);
      expect(made()).toBe(false);
      for (let i = 0; i < 400 && !made(); i++) pass(1);
      expect(made()).toBe(true);
    } finally {
      dispose();
    }
  });
});
