// SPDX-License-Identifier: Apache-2.0
import { lengthText } from "@permitzip/bim-kernel";
import { roofShapeZones, type RoofShape } from "../src/roof-shapes";

const outline = [{ x: 0, y: 0 }, { x: 3048, y: 0 }, { x: 3048, y: 6000 }, { x: 0, y: 6000 }];
const invalid: RoofShape[] = [
  { form: "gambrel", directionDeg: 0, lowerRise: 2, upperRise: 0.5, breakMm: 1524 },
  { form: "arched", directionDeg: 0, riseMm: 1525, segments: 5 },
  { form: "dutch_hip", directionDeg: 0, rise: 0.5, gabletMm: 1524 },
];
it.each(invalid)("shows the $form span limit in the selected units without rounding the decision", (shape) => {
  for (const units of ["imperial", "metric"] as const) {
    expect(roofShapeZones(outline, shape, units)).toEqual({ refused: expect.stringContaining(lengthText(1524, units)) });
  }
});
