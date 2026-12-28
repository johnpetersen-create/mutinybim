/** @jest-environment node */
import { parts } from "../src/kit-parts";

const origin = { x: 0, y: 0, z: 0 };

describe("parts.pieceAlong section validation", () => {
  it("keeps the 64-corner section limit separate from the number of solids in a part", () => {
    const corners = (n: number) => Array.from({ length: n }, (_, i): [number, number] =>
      [100 * Math.cos(2 * Math.PI * i / n), 100 * Math.sin(2 * Math.PI * i / n)]);
    const end = { x: 800, y: 0, z: 600 };
    expect(parts.pieceAlong(origin, end, corners(64))).toMatchObject({ profile: { length: 64 } });
    expect(() => parts.pieceAlong(origin, end, corners(65))).toThrow(/3 to 64 corners/);
  });

  it("rejects a push that rounds to zero length but keeps a 0.001 mm push", () => {
    const section: [number, number][] = [[0, 0], [2, 0], [0, 2]];
    for (const end of [{ x: 0, y: 0, z: 0.0004 }, { x: 0.0003, y: 0, z: 0.0002 }]) {
      expect(() => parts.pieceAlong(origin, end, section)).toThrow(/pieceAlong:.*positive length/);
    }
    expect(parts.pieceAlong(origin, { x: 0, y: 0, z: 0.001 }, section)).toMatchObject({ height: 0.001 });
  });

  for (const end of [{ x: 800, y: 0, z: 600 }, { x: 0, y: 0, z: 1000 }]) {
    const direction = end.x ? "sloped" : "upright";
    it(`refuses crossed ${direction} outlines even when the signed area is nonzero`, () => {
      for (const width of [40, 20]) {
        expect(() => parts.pieceAlong(origin, end, [[0, 0], [40, 40], [0, 40], [width, 0]])).toThrow(/pieceAlong:.*cross/);
      }
    });

    it(`refuses a ${direction} section that collapses on rounding`, () => {
      expect(() => parts.pieceAlong(origin, end, [[0, 0], [40, 0], [20, 0.0004]])).toThrow(/pieceAlong:.*area/);
    });

    it(`keeps a ${direction} L section in either winding`, () => {
      const outline: [number, number][] = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]];
      for (const profile of [outline, [...outline].reverse()]) {
        expect(parts.pieceAlong(origin, end, profile)).toMatchObject({
          kind: end.x ? "oriented_extrusion" : "extrusion", profile, height: 1000,
        });
      }
    });
  }
});
