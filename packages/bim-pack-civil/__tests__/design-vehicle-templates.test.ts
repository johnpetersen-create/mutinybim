/**
 * Design vehicle dimensions checked against published figures: the 2001 Green
 * Book as tabulated in NCHRP Report 505, Tables 19 and 20 (US customary).
 */
import { planOutlineContains, pointSegmentDistanceMm, type Vec2 } from "@permitzip/bim-kernel";
import { DESIGN_VEHICLES, solveVehicleSweptPath, sweptPathPrimitives, type DesignVehicleSpec } from "../src";

const MM_PER_FT = 304.8;

/** Front bumper to rear bumper with the vehicle straight, in feet. */
function overallLengthFt(v: DesignVehicleSpec): number {
  if (!v.trailer) return v.frontOverhangFt + v.wheelbaseFt + v.rearOverhangFt;
  const { kingpinOffsetFt, wheelbaseFt, rearOverhangFt } = v.trailer;
  return v.frontOverhangFt + v.wheelbaseFt - kingpinOffsetFt + wheelbaseFt + rearOverhangFt;
}

/**
 * Drive the front axle around a 180 degree turn, the sweep the published
 * minimum-turn templates use, and return the closest any inner body side comes
 * to the turn centre, in feet.
 */
function insideRadiusFt(vehicle: DesignVehicleSpec, centerlineRadiusFt: number): number {
  const r = centerlineRadiusFt * MM_PER_FT;
  const arc = Array.from({ length: 361 }, (_, i): Vec2 => {
    const a = (Math.PI * i) / 360;
    return { x: r * Math.sin(a), y: r - r * Math.cos(a) };
  });
  // Straight run in, a left turn about (0, r), then a straight run out.
  const route = [{ x: -60 * MM_PER_FT, y: 0 }, ...arc, { x: -100 * MM_PER_FT, y: 2 * r }];
  let closest = Infinity;
  const plan = solveVehicleSweptPath(route, vehicle, { stepMm: 150 });
  for (const pose of plan.poses) {
    for (const corners of [pose.tractorCorners, pose.trailerCorners]) {
      if (!corners) continue;
      const [frontLeft, , , rearLeft] = corners;
      closest = Math.min(closest, pointSegmentDistanceMm({ x: 0, y: r }, rearLeft, frontLeft));
    }
  }
  // The measured full side and the red line on the drawing must agree.
  const line = sweptPathPrimitives(plan)[0];
  if (line?.kind !== "stroke") throw new Error("Missing printed body envelope");
  const ring = line.points;
  const drawn = ring.reduce((min, p, i) => Math.min(min, pointSegmentDistanceMm({ x: 0, y: r }, p, ring[(i + 1) % ring.length]!)), Infinity);
  expect(drawn).toBeCloseTo(closest, 3);
  expect(plan.bodyRingsMm).toHaveLength(1);
  // Check a sample of full vehicle placements, including rear swing and
  // runout, independently of which individual corner is most lateral.
  for (const pose of plan.poses.filter((_, i) => i % 19 === 0)) {
    for (const point of [...pose.tractorCorners, ...(pose.trailerCorners ?? [])]) {
      expect(planOutlineContains(ring, point)).toBe(true);
      expect(planOutlineContains(plan.clearanceEnvelopeMm, point)).toBe(true);
    }
  }
  return closest / MM_PER_FT;
}

test("the WB-50 has its published wheelbase and 55 ft overall length", () => {
  const wb50 = DESIGN_VEHICLES.wb_50;
  expect(wb50).toMatchObject({ widthFt: 8.5, frontOverhangFt: 3, wheelbaseFt: 14.6 });
  expect(wb50.trailer).toMatchObject({ widthFt: 8.5, kingpinOffsetFt: 0, wheelbaseFt: 35.4, rearOverhangFt: 2 });
  expect(overallLengthFt(wb50)).toBeCloseTo(55, 6);
});

test("the WB-50 body cuts inside the published radius during the runout from a 180 degree turn", () => {
  // Table 20 gives 41 ft at the front axle centerline and 17 ft inside.
  // Integrating the two wheelbases independently (#1549) gives 16.229 ft
  // to the body side about 23.44 ft past the end of the arc.
  const inside = insideRadiusFt(DESIGN_VEHICLES.wb_50, 41);
  expect(Math.abs(inside - 16.23)).toBeLessThan(0.05);
  expect(Math.abs(inside - 17.0)).toBeLessThan(1);
});

test("the SU-30, already correct, matches its published 28.3 ft inside radius", () => {
  expect(Math.abs(insideRadiusFt(DESIGN_VEHICLES.su_30, 38) - 28.3)).toBeLessThan(0.2);
});
