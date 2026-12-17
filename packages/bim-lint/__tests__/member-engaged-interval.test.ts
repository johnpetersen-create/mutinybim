/**
 * @jest-environment node
 *
 * #1226: the trade-neutral measure under the structural member checks. A
 * member's oriented box and the stations along it where another solid
 * engages it, to a tenth of a millimetre, for a level, a sloped and a plumb
 * member.
 */
import { boxConvex, engagedInterval, frameBox, memberFrame, prismConvex, type Convex } from "../src";

const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Convex => boxConvex({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });

describe("memberFrame / engagedInterval", () => {
  // A 6 m beam along +x, 300 wide, 600 deep, top at 3000.
  const beam = [box(0, -150, 2400, 6000, 150, 3000)];
  const frame = memberFrame(beam, { x: 1, y: 0, z: 0 })!;

  it("fits the member's box: along, across, up", () => {
    expect(frame.axes[2].z).toBe(1);
    expect(frame.ranges[0][1] - frame.ranges[0][0]).toBeCloseTo(6000);
    expect(frame.ranges[1][1] - frame.ranges[1][0]).toBeCloseTo(300);
    expect(frame.ranges[2][1] - frame.ranges[2][0]).toBeCloseTo(600);
  });

  it("finds where a column engages the beam: at its end (a seat) or in the middle (a crossing)", () => {
    const [lo] = frame.ranges[0];
    const atEnd = engagedInterval(frame, 0, [box(5800, -200, 0, 6200, 200, 3000)])!;
    expect(atEnd[0] - lo).toBeCloseTo(5800, 0);
    expect(atEnd[1] - lo).toBeCloseTo(6000, 0);
    const middle = engagedInterval(frame, 0, [box(2800, -200, 0, 3200, 200, 4000)])!;
    expect([middle[0] - lo, middle[1] - lo].map((v) => Math.round(v))).toEqual([2800, 3200]);
    expect(engagedInterval(frame, 0, [box(7000, -200, 0, 7400, 200, 3000)])).toBeNull();
  });

  it("a thin probe under the bottom face reads only what is under it: a ledge, not a face beside the end", () => {
    const [[lo0, hi0], across, [lo2]] = frame.ranges;
    const probe = [[lo0 + 1, hi0 - 1], across, [lo2 - 25, lo2 + 1]] as const;
    // A ledge 100 deep under the last 100 mm.
    const ledge = engagedInterval(frame, 0, [box(5900, -400, 2300, 6300, 400, 2400)], probe)!;
    expect(Math.round(ledge[1] - ledge[0])).toBe(99);
    // A wall face the end butts against.
    expect(engagedInterval(frame, 0, [box(6000, -400, 0, 6300, 400, 4000)], probe)).toBeNull();
    // The probe as a solid sits under the beam.
    expect(Math.max(...frameBox(frame, probe).points.map((p) => p.z))).toBeCloseTo(2401);
  });

  it("works along a sloped member and up a plumb one", () => {
    const ramp = [prismConvex([{ x: 0, y: -150 }, { x: 6000, y: -150 }, { x: 6000, y: 150 }, { x: 0, y: 150 }], 0, 600)];
    expect(memberFrame(ramp, { x: 6000, y: 0, z: 300 })!.axes[0].z).toBeGreaterThan(0);
    const column = [box(-200, -200, 0, 200, 200, 3600)];
    const plumb = memberFrame(column, { x: 0, y: 0, z: 1 })!;
    const top = engagedInterval(plumb, 0, beam.map((b) => b))!;
    expect(Math.round(top[1] - top[0])).toBe(600);
    expect(Math.round(top[1] - plumb.ranges[0][0])).toBe(3000);
  });
});
