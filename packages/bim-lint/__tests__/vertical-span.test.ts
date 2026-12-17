/** verticalSpan (#1227): where a convex piece is solid above one plan point. */
import { boxConvex, loftConvex, prismConvex, verticalSpan } from "../src";

const p = (x: number, y: number, z: number) => ({ x, y, z });

describe("verticalSpan", () => {
  it("reads a box's bottom and top inside its plan, and nothing outside it", () => {
    const box = boxConvex({ min: p(0, 0, 100), max: p(1000, 500, 400) });
    expect(verticalSpan(box, 500, 250)).toEqual({ lo: 100, hi: 400 });
    expect(verticalSpan(box, 1200, 250)).toBeNull();
  });

  it("follows a sloped soffit and a sloped top (a stair flight)", () => {
    // Soffit rises 0 → 1000 over x = 0 → 2000; the top sits 300 above it.
    const flight = loftConvex(
      [p(0, 0, 0), p(2000, 0, 1000), p(2000, 1000, 1000), p(0, 1000, 0)],
      [p(0, 0, 300), p(2000, 0, 1300), p(2000, 1000, 1300), p(0, 1000, 300)],
    );
    const s = verticalSpan(flight, 1000, 500)!;
    expect(s.lo).toBeCloseTo(500, 6);
    expect(s.hi).toBeCloseTo(800, 6);
  });

  it("treats a vertical prism's footprint as its plan", () => {
    const wall = prismConvex([{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 200 }, { x: 0, y: 200 }], 0, 2700);
    expect(verticalSpan(wall, 1500, 100)).toEqual({ lo: 0, hi: 2700 });
    expect(verticalSpan(wall, 1500, 300)).toBeNull();
  });
});
