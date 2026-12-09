/**
 * @jest-environment node
 *
 * `rectangleAxis` reads a footprint as a rectangle only when all four
 * corners are square and opposite sides are the same length, so the answer
 * is the same whichever corner the file's outline starts at, and in either
 * direction round. A tapered footprint is no rectangle from any corner.
 *
 * Fails on the old code: only the first corner was tested, so a footprint
 * tapering from 200 to 300 mm read as a rectangle 300 thick from one corner,
 * 200 thick from another and no rectangle from the rest.
 */
import { rectangleAxis, type Vec2 } from "../src";

/** The outline started at each of its corners, both ways round. */
function everyStart(outline: readonly Vec2[]): Vec2[][] {
  const out: Vec2[][] = [];
  for (const way of [outline, [...outline].reverse()]) for (let i = 0; i < way.length; i++) out.push([...way.slice(i), ...way.slice(0, i)]);
  return out;
}

/** A centre line as an unordered pair of ends with the thickness, rounded, so a reversed reading compares equal. */
function reading(outline: readonly Vec2[]) {
  const axis = rectangleAxis(outline);
  if (!axis) return null;
  const r = (p: Vec2) => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`;
  return { ends: [r(axis.start), r(axis.end)].sort(), thickness: Math.round(axis.thickness * 10) / 10 };
}

describe("rectangleAxis tests the whole outline", () => {
  it("a rectangle gives the same centre line and thickness from all four starting corners, both ways round", () => {
    const turned = (deg: number): Vec2[] => {
      const a = (deg * Math.PI) / 180;
      return [{ x: 0, y: -100 }, { x: 6000, y: -100 }, { x: 6000, y: 100 }, { x: 0, y: 100 }].map((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) }));
    };
    for (const outline of [turned(0), turned(30), turned(90)]) {
      const readings = everyStart(outline).map(reading);
      expect(readings.every((x) => x !== null)).toBe(true);
      expect(new Set(readings.map((x) => JSON.stringify(x))).size).toBe(1);
      expect(readings[0]?.thickness).toBe(200);
    }
  });

  it.each([
    ["one face sloping, 200 to 300 thick", [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 300 }, { x: 0, y: 200 }]],
    ["both faces sloping, 200 to 300 thick", [{ x: 0, y: -100 }, { x: 6000, y: -150 }, { x: 6000, y: 150 }, { x: 0, y: 100 }]],
    ["200 to 250 thick", [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 250 }, { x: 0, y: 200 }]],
    ["200 to 201 thick", [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 201 }, { x: 0, y: 200 }]],
    ["one end cut at 45 degrees", [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 5800, y: 200 }, { x: 0, y: 200 }]],
  ])("a tapered or cut footprint (%s) is no rectangle from any corner", (_name, outline) => {
    for (const start of everyStart(outline)) expect(rectangleAxis(start)).toBeNull();
  });

  it("opposite sides within 0.5 mm of each other still read as a rectangle (float noise in a file's outline)", () => {
    const outline = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 200.3 }, { x: 0, y: 200 }];
    for (const start of everyStart(outline)) expect(rectangleAxis(start)?.thickness).toBeCloseTo(200.15, 0);
  });
});
