/** @jest-environment node */
import { segmentWithinOutline, segmentWithinOutlines } from "../src/geometry";

describe.each([0, 17, 45, 133.7])("whole segment coverage at %d degrees", (degrees) => {
  const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
  const point = (x: number, y: number) => ({ x: 700000 + x * c - y * s, y: 4200000 + x * s + y * c });
  const notch = [point(-6000, -1000), point(6000, -1000), point(6000, 500), point(5000, 500), point(0, 0), point(0, 500), point(-6000, 500)];

  it("finds the uncovered span even when the midpoint of the gap is within tolerance", () => {
    // At y=2 the gap is 20 mm. Its middle is within 1 mm of the diagonal.
    // At x=1.8, neither the vertical nor diagonal side lies within 1 mm.
    expect(segmentWithinOutline(notch, point(-5000, 2), point(5000, 2), 1)).toBe(false);
    expect(segmentWithinOutline(notch.slice().reverse(), point(5000, 1), point(-5000, 1), 1)).toBe(true);
    expect(segmentWithinOutline(notch, point(-5000, 1), point(5000, 1))).toBe(false);
  });

  it("covers a segment across overlapping rooms without bridging a gap beyond the allowance", () => {
    const box = (x: number) => [point(x, 0), point(x + 1000, 0), point(x + 1000, 1000), point(x, 1000)];
    const spans = (x: number) => segmentWithinOutlines([box(x), box(0)], point(500, 500), point(1500, 500), 1);
    expect(spans(900)).toBe(true);
    expect(spans(1002)).toBe(true);
    expect(spans(1003)).toBe(false);
  });

  it("keeps shared sides, rounded corners and point segments", () => {
    const box = [point(0, 0), point(1000, 0), point(1000, 1000), point(0, 1000)];
    expect(segmentWithinOutline(box, point(0, 1000), point(0, 0))).toBe(true);
    expect(segmentWithinOutline(box, point(1001, 0), point(1001, 1000), 1)).toBe(true);
    expect(segmentWithinOutline(box, point(-0.6, -0.8), point(50, 50), 1)).toBe(true);
    expect(segmentWithinOutline(box, point(-0.8, -0.8), point(50, 50), 1)).toBe(false);
    expect(segmentWithinOutline(box, point(-1, 0), point(-1, 0), 1)).toBe(true);
    expect(segmentWithinOutline(box, point(-1.1, 0), point(-1.1, 0), 1)).toBe(false);
  });
});
