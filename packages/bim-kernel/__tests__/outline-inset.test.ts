// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { insetPlanOutline, lengthText } from "../src";

const outline = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }];

it("insets clockwise or counterclockwise footprints without reversing their winding", () => {
  const points = [{ x: 100, y: 100 }, { x: 3900, y: 100 }, { x: 3900, y: 3900 }, { x: 100, y: 3900 }];
  expect(insetPlanOutline(outline, 100)).toEqual({ ok: true, points });
  expect(insetPlanOutline([...outline].reverse(), 100)).toEqual({ ok: true, points: [...points].reverse() });
  for (const units of ["imperial", "metric"] as const) {
    expect(insetPlanOutline(outline, 2000, units)).toMatchObject({ ok: false, message: expect.stringContaining(lengthText(2000, units)) });
  }
});
