// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { clipPolygonToConvex, polygonBounds, uncoveredRoofSpans } from "../src";

const start = { x: 0, y: 0 }, end = { x: 1000, y: 0 };
const rectangle = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];

describe("authored roof footprint coverage", () => {
  it("returns the portions before and after the wall overlaps the named roof", () => {
    expect(uncoveredRoofSpans(start, end, 100, rectangle(50, -100, 800, 100))).toEqual([
      { startMm: 0, endMm: 50 }, { startMm: 800, endMm: 1000 },
    ]);
    expect(uncoveredRoofSpans(start, end, 100, rectangle(0, 60, 1000, 100))).toEqual([
      { startMm: 0, endMm: 1000 },
    ]);
  });

  it("uses the entire wall strip, including exact contact at its edge", () => {
    expect(uncoveredRoofSpans(start, end, 100, rectangle(0, 40, 1000, 100))).toEqual([]);
    expect(uncoveredRoofSpans(start, end, 100, rectangle(0, 50, 1000, 100))).toEqual([]);
  });

  it("keeps a near-parallel roof edge within its original span when clipping", () => {
    const edge = 50 + 1e-6; // Half the wall width plus the strip's contact tolerance.
    const strip = rectangle(0, -edge, 1000, edge);
    const roof = [
      { x: 300, y: 0 }, { x: 500, y: 0 },
      { x: 500, y: edge + 1.6e-9 }, { x: 300, y: edge + 0.8e-9 },
    ];
    // Both top corners lie outside. Only one is close enough to be retained.
    for (const ring of [roof, [...roof].reverse()]) {
      expect(polygonBounds(clipPolygonToConvex(ring, strip))).toMatchObject({ min: { x: 300 }, max: { x: 500 } });
    }
    expect(uncoveredRoofSpans(start, end, 100, roof)).toEqual([
      { startMm: 0, endMm: 300 }, { startMm: 500, endMm: 1000 },
    ]);
  });

  it("keeps the gap between disjoint components of a concave roof's overlap", () => {
    const footprint = [
      { x: 0, y: -80 }, { x: 200, y: -80 }, { x: 200, y: 100 }, { x: 800, y: 100 },
      { x: 800, y: -80 }, { x: 1000, y: -80 }, { x: 1000, y: 200 }, { x: 0, y: 200 },
    ];
    expect(uncoveredRoofSpans(start, end, 100, footprint)).toEqual([{ startMm: 200, endMm: 800 }]);
    expect(uncoveredRoofSpans(start, end, 100, [...footprint].reverse())).toEqual([{ startMm: 200, endMm: 800 }]);
  });

  it("measures the angled crossing from the start of a rotated wall", () => {
    const rotate = ({ x, y }: { x: number; y: number }) => ({ x: 1200 + 0.6 * x - 0.8 * y, y: 500 + 0.8 * x + 0.6 * y });
    const angled = [{ x: 0, y: 0 }, { x: 1000, y: 100 }, { x: 1000, y: 150 }, { x: 0, y: 50 }];
    const gaps = uncoveredRoofSpans(rotate(start), rotate(end), 100, angled.map(rotate));

    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.startMm).toBeCloseTo(500, 4);
    expect(gaps[0]?.endMm).toBeCloseTo(1000, 4);
  });
});
