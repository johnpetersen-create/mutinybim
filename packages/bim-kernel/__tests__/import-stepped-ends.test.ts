/**
 * @jest-environment node
 *
 * A wall's footprint read as one straight piece of one thickness whose ends aren't each one straight cut: Revit
 * writes a wall whose join cut back half of its end as a step (the Clinic sample's furring walls: 54 thick, half the
 * end running 70 mm further). The two long sides are each one straight edge, parallel, with every corner between
 * them; each end goes steadily across and reaches along no further than a 30-degree cut would. The line ends where a
 * square end leaves the footprint's area as it is: half way along a step. The same from every starting corner.
 *
 * Fails on the old code: a footprint of more than four corners was never one straight piece.
 */
import { outlineArea, steppedEndsAxis, straightPieceAxis, type Vec2 } from "../src";

const P = (x: number, y: number): Vec2 => ({ x, y });

function everyStart(outline: readonly Vec2[]): Vec2[][] {
  const out: Vec2[][] = [];
  for (const way of [outline, [...outline].reverse()]) for (let i = 0; i < way.length; i++) out.push([...way.slice(i), ...way.slice(0, i)]);
  return out;
}

const r1 = (n: number) => Math.round(n * 10) / 10 + 0;
const line = (a: { start: Vec2; end: Vec2 }) => [`${r1(a.start.x)},${r1(a.start.y)}`, `${r1(a.end.x)},${r1(a.end.y)}`].sort();

/** Turned `deg` about the origin. */
const turn = (pts: readonly Vec2[], deg: number): Vec2[] => {
  const a = (deg * Math.PI) / 180;
  return pts.map((p) => P(p.x * Math.cos(a) - p.y * Math.sin(a), p.x * Math.sin(a) + p.y * Math.cos(a)));
};

/** 54 thick along +x (faces y = -27 and 27), 6000 long; at x = 6000 its upper half runs on 70 mm, with a point on the lower face. */
const furring = [P(0, -27), P(3000, -27), P(6000, -27), P(6000, 0), P(6070, 0), P(6070, 27), P(0, 27)];

describe("a footprint with a stepped end", () => {
  it("reads the line to half way along the step, 54 thick, from every starting corner", () => {
    for (const o of everyStart(furring)) {
      const piece = straightPieceAxis(o);
      expect(piece).toMatchObject({ angled: true, stepped: true });
      expect(piece && { line: line(piece.axis), thickness: r1(piece.axis.thickness) }).toEqual({ line: ["0,0", "6035,0"], thickness: 54 });
    }
  });

  it("keeps the footprint's area: length times thickness", () => {
    const a = steppedEndsAxis(straightPieceAxis(furring)?.outline ?? [])!;
    expect(Math.hypot(a.end.x - a.start.x, a.end.y - a.start.y) * a.thickness).toBeCloseTo(outlineArea(furring), 6);
  });

  it("keeps the 125 mm limit inclusive after rotation and translation", () => {
    for (const off of [124.999, 125, 125.001]) {
      const outline = [P(0, -120), P(6000, -120), P(6000, 0), P(6000 + 2 * off, 0), P(6000 + 2 * off, 120), P(0, 120)];
      for (const angle of [0, 1, 31, 91, 127]) {
        const turned = turn(outline, angle).map((p) => P(p.x + 50000, p.y - 60000));
        for (const start of everyStart(turned)) expect(steppedEndsAxis(start) !== null).toBe(off <= 125);
      }
    }
  });

  it("reads both ends stepped, and a wall turned off the axes whose other end is cut north-south", () => {
    // The lower half of the start runs 70 mm back too: from x = -70 on the lower face, the step at x = 0.
    const twoSteps = [P(-70, -27), P(6000, -27), P(6000, 0), P(6070, 0), P(6070, 27), P(0, 27), P(0, 0), P(-70, 0)];
    for (const o of everyStart(twoSteps)) expect(line(steppedEndsAxis(o)!)).toEqual(["-35,0", "6035,0"]);
    // As the Clinic's partition 157155 has it: 124 thick, 1.74 degrees off east-west, its start cut north-south.
    const tan = Math.tan((1.74 * Math.PI) / 180);
    const skew = turn([P(-62 * tan, -62), P(7000, -62), P(7000, 0), P(7070, 0), P(7070, 62), P(62 * tan, 62)], 1.74);
    expect(r1(skew[0]!.x)).toBe(0);
    expect(r1(skew[5]!.x)).toBe(0);
    for (const o of everyStart(skew)) {
      const piece = straightPieceAxis(o);
      expect(piece?.stepped).toBe(true);
      expect(r1(piece!.axis.thickness)).toBe(124);
      expect(Math.hypot(piece!.axis.end.x - piece!.axis.start.x, piece!.axis.end.y - piece!.axis.start.y)).toBeCloseTo(7035, 0);
    }
  });
});

describe("not one straight piece", () => {
  it.each([
    ["a step longer than a 30-degree cut would reach", [P(0, -27), P(6000, -27), P(6000, 0), P(6100, 0), P(6100, 27), P(0, 27)]],
    ["a thick wall's step that a square end would miss by 150 mm", [P(0, -300), P(6000, -300), P(6000, 0), P(6300, 0), P(6300, 300), P(0, 300)]],
    ["a step in the middle of a face", [P(0, 0), P(6000, 0), P(6000, 200), P(3000, 200), P(3000, 250), P(0, 250)]],
    ["an L", [P(0, 0), P(3000, 0), P(3000, 200), P(200, 200), P(200, 3000), P(0, 3000)]],
    ["a stepped end on a taper", [P(0, -27), P(6000, -27), P(6000, 0), P(6070, 0), P(6070, 40), P(0, 27)]],
    ["a bump past a face at the end", [P(0, -27), P(6000, -27), P(6000, 60), P(5950, 60), P(5950, 27), P(0, 27)]],
  ])("%s, from any corner", (_name, outline) => {
    for (const start of everyStart(outline)) expect(straightPieceAxis(start)).toBeNull();
  });
});
