// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The flat pattern DXF writer, read back with the CAD reader a linked drawing
 * goes through: true size in either unit, one layer for each job, and the mark.
 */
import { flatPatternAreaMm2, flatPatternDxf, flatPatternGeometryKey, type FlatPattern } from "@permitzip/bim-kernel/formats";
import { parseCadFile } from "../src";

const IN = 25.4;
/** A 10 x 6 in. L with a slit and a bend, off the origin. */
const pattern: FlatPattern = {
  mark: "A1-S1",
  outline: [[-1, 2], [9, 2], [9, 5], [4, 5], [4, 8], [-1, 8]].map(([x = 0, y = 0]) => ({ x: x * IN, y: y * IN })),
  slits: [[{ x: 2 * IN, y: 2 * IN }, { x: 2 * IN, y: 3 * IN }]],
  bends: [[{ x: -1 * IN, y: 5 * IN }, { x: 4 * IN, y: 5 * IN }]],
  notes: ["24 ga ±"],
  markAt: { x: 1 * IN, y: 6 * IN },
  markRoom: { width: 4 * IN, height: 2 * IN },
};

function read(unit: "in" | "mm") {
  const { vectors, cadUnit, warnings } = parseCadFile(new TextEncoder().encode(flatPatternDxf(pattern, unit)), { format: "dxf" });
  const on = (layer: string) => vectors.segments.filter((s) => vectors.layers[s[4]]?.name === layer).map(([x1, y1, x2, y2]) => [x1, y1, x2, y2].map((n) => Math.round(n * 1000) / 1000));
  return { vectors, cadUnit, warnings, on };
}

describe("flat pattern DXF", () => {
  it.each([["in", 1], ["mm", 25.4]] as const)("reads back at true size in %s", (unit, k) => {
    const { vectors, cadUnit, warnings, on } = read(unit);
    const scaled = (...n: number[]) => n.map((v) => Math.round(v * k * 1000) / 1000);
    expect({ cadUnit, warnings }).toEqual({ cadUnit: unit, warnings: [] });
    // The outline closes on its first corner, and the slit is cut too.
    expect(on("CUT")).toEqual([
      scaled(0, 0, 10, 0), scaled(10, 0, 10, 3), scaled(10, 3, 5, 3), scaled(5, 3, 5, 6), scaled(5, 6, 0, 6), scaled(0, 6, 0, 0),
      scaled(3, 0, 3, 1),
    ]);
    expect(on("BEND")).toEqual([scaled(0, 3, 5, 3)]);
    expect(on("MARK")).toEqual([]);
    expect(vectors.texts?.map((t) => [t.text, vectors.layers[t.layerIndex]?.name])).toEqual([["A1-S1", "MARK"], ["24 ga ?", "MARK"]]);
    expect(vectors.layers.map((l) => l.name)).toEqual(expect.arrayContaining(["CUT", "BEND", "MARK"]));
  });

  it("distinguishes a slit, bend and plain sheet with the same outer edge", () => {
    const sheet = { ...pattern, slits: [], bends: [] };
    const keys = [sheet, { ...sheet, slits: pattern.slits }, { ...sheet, bends: pattern.slits }].map(flatPatternGeometryKey);
    expect(new Set(keys).size).toBe(3);
  });

  it("gives the area inside the cut line, and the same bytes each time", () => {
    expect(flatPatternAreaMm2(pattern) / IN ** 2).toBeCloseTo(45, 9);
    expect(flatPatternDxf(pattern, "in")).toBe(flatPatternDxf(pattern, "in"));
  });
});
