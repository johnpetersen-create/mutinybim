import { distanceToOutline, fillPoints, pointInOutline, type FillPoint, type FillPointsSpec, type Vec2 } from "../src";

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const base: FillPointsSpec = { outline: rect(0, 0, 4000, 3000), spacingMm: 1000, setbackMm: 500, pattern: "square", maxPoints: 500 };

function points(over: Partial<FillPointsSpec> = {}): readonly FillPoint[] {
  const r = fillPoints({ ...base, ...over });
  if (!r.ok) throw new Error(r.problem);
  return r.points;
}
const closest = (ps: readonly FillPoint[]): number =>
  Math.min(...ps.flatMap((p, i) => ps.slice(i + 1).map((q) => Math.hypot(p.at.x - q.at.x, p.at.y - q.at.y))));

describe("fillPoints", () => {
  it("starts on the setback line and steps by the spacing: 4 x 3 in a 4000 x 3000 bed", () => {
    const ps = points();
    expect(ps).toHaveLength(12);
    expect(ps[0]).toEqual({ row: 0, column: 0, at: { x: 500, y: 500 } });
    expect(ps.at(-1)).toEqual({ row: 2, column: 3, at: { x: 3500, y: 2500 } });
    expect(closest(ps)).toBeCloseTo(1000, 3);
  });

  it("staggers a triangular pattern so every neighbour is one spacing away", () => {
    const ps = points({ pattern: "triangular" });
    // Rows 866.025 apart: y = 500, 1366, 2232. The middle row is half a spacing over, and so one plant shorter.
    expect(ps.map((p) => p.row)).toEqual([0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2]);
    expect(ps[4]?.at).toEqual({ x: 1000, y: 1366.025 });
    expect(closest(ps)).toBeCloseTo(1000, 2);
  });

  it("keeps out of a concave bed's notch by the setback", () => {
    const outline: Vec2[] = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 2000, y: 4000 }, { x: 2000, y: 2000 }, { x: 0, y: 2000 }];
    const ps = points({ outline });
    expect(ps).toHaveLength(12);
    for (const p of ps) {
      expect(pointInOutline(p.at, outline)).toBe(true);
      expect(distanceToOutline(p.at, outline)).toBeGreaterThanOrEqual(500 - 0.01);
    }
  });

  it("keeps the setback from a hole, and from an exclusion that reaches past the edge", () => {
    expect(points({ exclusions: [rect(1400, 1400, 1600, 1600)] })).toHaveLength(11);
    // The strip runs from x = 1900 to 2100. The columns at 1500 and 2500 are 400 away, inside the setback.
    expect(points({ exclusions: [rect(1900, -500, 2100, 3500)] }).map((p) => p.at.x)).toEqual([500, 3500, 500, 3500, 500, 3500]);
  });

  it("turns the rows without closing the spacing or crossing the setback", () => {
    const ps = points({ outline: rect(0, 0, 9000, 7000), angleDeg: 30 });
    expect(ps.length).toBeGreaterThan(30);
    expect(closest(ps)).toBeCloseTo(1000, 2);
    for (const p of ps) expect(distanceToOutline(p.at, rect(0, 0, 9000, 7000))).toBeGreaterThanOrEqual(500 - 0.01);
  });

  it("plants on the edge itself when the setback is zero, and on an exclusion's edge but not in it", () => {
    expect(points({ setbackMm: 0 })).toHaveLength(20);
    expect(points({ setbackMm: 0, exclusions: [rect(1000, 1000, 2000, 2000)] })).toHaveLength(20);
    expect(points({ setbackMm: 0, exclusions: [rect(900, 900, 2100, 2100)] })).toHaveLength(16);
  });

  it("names what already stands closer than one spacing, and leaves a neighbour exactly one spacing away free", () => {
    const ps = points({ standing: [{ id: "far", at: { x: 900, y: 500 } }, { id: "near", at: { x: 600, y: 500 } }] });
    // (1500, 500) is 600 from "far"; (500, 500) is nearest "near".
    expect(ps.filter((p) => p.takenBy).map((p) => [p.at.x, p.at.y, p.takenBy])).toEqual([[500, 500, "near"], [1500, 500, "far"]]);
    expect(points({ standing: [{ id: "one", at: { x: -500, y: 500 } }] }).some((p) => p.takenBy)).toBe(false);
  });

  it("gives none where the setback leaves no room", () => {
    expect(points({ outline: rect(0, 0, 900, 3000) })).toEqual([]);
  });

  it("refuses more than the limit instead of cutting the fill short", () => {
    expect(points({ maxPoints: 12 })).toHaveLength(12);
    expect(fillPoints({ ...base, maxPoints: 11 })).toMatchObject({ ok: false, reason: "too_many" });
    expect(fillPoints({ ...base, spacingMm: 0.5 })).toMatchObject({ ok: false, reason: "too_many" });
  });

  it("refuses an outline, exclusion or size it can't use", () => {
    const bowtie = [{ x: 0, y: 0 }, { x: 1000, y: 1000 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }];
    for (const over of [{ outline: bowtie }, { outline: [] }, { exclusions: [bowtie] }, { spacingMm: 0 }, { spacingMm: Number.NaN }, { setbackMm: -1 }, { angleDeg: Infinity }, { maxPoints: 1.5 }]) {
      expect(fillPoints({ ...base, ...over })).toMatchObject({ ok: false, reason: "bad_input" });
    }
  });
});
