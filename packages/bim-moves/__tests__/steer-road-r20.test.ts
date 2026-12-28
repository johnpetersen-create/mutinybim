// SPDX-License-Identifier: Apache-2.0
import { deriveRoad } from "../src/geometry/steering/steer-road";
import type { I } from "../src/geometry/steering/interval";
import type { RoadCrabInput, RoadHingeInput } from "../src/geometry/steering/vehicle-steer-types";

const base = { start: { x: 0, y: 0, yaw: 0 }, obstacles: [], maxTurningDiameter: 12000 };
const road = (program: RoadCrabInput["program"], steerLimit = 0.8): RoadCrabInput => ({
  ...base, kind: "all-wheel", body: [-1300, 1400, -650, 650], frontAxle: 1000, rearAxle: 1000, halfTrack: 500, steerLimit, program,
});
const hinge = (program: RoadHingeInput["program"]): RoadHingeInput => ({
  ...base, kind: "articulated", frontBody: [0, 1500, -650, 650], rearBody: [-2300, 0, -650, 650],
  frontAxle: 1000, rearAxle: 1800, hingeLimit: 0.6, program,
});
const contain = (i: I | null | undefined, value: number): void => {
  expect(i).not.toBeNull();
  expect(i![0]).toBeLessThanOrEqual(value);
  expect(i![1]).toBeGreaterThanOrEqual(value);
};
// Independent scalar checks from the planar twist's rigid-body exponential and rolling
// constraints. See Lynch & Park, Modern Robotics §§3.3.3, 13.1:
// https://modernrobotics.northwestern.edu/nu-gm-book-resource/3-3-3-exponential-coordinates-of-rigid-body-motion/
// The closed forms below use geometric ICR/radius, not the production interval algebra.
describe("road steering: authored constant twists", () => {
  test("equal-angle crab translates laterally, holds yaw and accepts its exact inclusive steering stop", () => {
    const result = deriveRoad(road([
      { mode: "crab", front: 0.3, rear: 0.3, speed: 1000, duration: 4 },
      { mode: "all-wheel", front: 0.3, rear: 0.3, speed: -1000, duration: 4 },
    ], 0.3));
    expect(result.stop).toBeNull();
    expect(result.diameter).toEqual([null, null]);
    expect(result.twists.map((t) => t.w)).toEqual([[0, 0], [0, 0]]);
    contain(result.twists[0]!.vy, 1000 * Math.tan(0.3));
    contain(result.twists[1]!.vy, -1000 * Math.tan(0.3));
    expect(result.gates[0]!.gate).toMatchObject({ status: "met", value: [0.3, 0.3] });
  });

  test("opposite axle steering halves the front-only wheelbase/angle circle for a symmetric body reference", () => {
    const result = deriveRoad(road([{ mode: "all-wheel", front: 0.4, rear: -0.4, speed: 800, duration: 3 }]));
    expect(result.stop).toBeNull();
    const t = result.twists[0]!;
    contain(t.w, 800 * Math.tan(0.4) / 1000);
    contain(t.vy, 0);
    contain(result.diameter[0], 2000 / Math.tan(0.4));
    expect(result.diameter[0]![1] - result.diameter[0]![0]).toBeLessThan(1e-6);
  });

  test("unequal same-sign steering puts the ICR ahead/behind the centerline normal and drives both axle angles", () => {
    const result = deriveRoad(road([{ mode: "all-wheel", front: 0.3, rear: 0.12, speed: 800, duration: 3 }]));
    expect(result.stop).toBeNull();
    const t = result.twists[0]!;
    const w = 800 * (Math.tan(0.3) - Math.tan(0.12)) / 2000;
    const y = (Math.tan(0.3) + Math.tan(0.12)) * 400;
    contain(t.w, w);
    contain(t.vy, y);
    contain(result.diameter[0], 2 * Math.hypot(800, y) / w);
    const gate = result.gates[0]!.gate;
    expect(gate).toMatchObject({ kind: "steering", status: "met", component: "front-left" });
    if (!("value" in gate)) throw new Error("missing physical steering angle");
    contain(gate.value, Math.atan2(y + 1000 * w, 800 - 500 * w));
  });

  test("the inside wheel can exceed the lock even if both virtual axle commands pass, forward, reverse or parked", () => {
    for (const speed of [1000, -1000, 0]) {
      const result = deriveRoad(road([{ mode: "all-wheel", front: 0.5, rear: -0.5, speed, duration: 2 }], 0.55));
      expect(result.stop).toBe("steer-stop");
      expect(result.twists).toEqual([]);
      expect(result.gates[0]!.gate).toMatchObject({ kind: "steering", status: "short", component: "front-left" });
    }
  });

  test("crab mismatch, invalid duration/geometry, and indistinguishable yaw cannot certify a segment", () => {
    expect(deriveRoad(road([{ mode: "crab", front: 0.4, rear: 0.399, speed: 500, duration: 2 }])).stop).toBe("incompatible-wheels");
    expect(deriveRoad(road([{ mode: "crab", front: 0, rear: 0, speed: 500, duration: 0 }])).stop).toBe("invalid-input");
    const inMotion = road([{ mode: "all-wheel", front: 0.4, rear: 0.4000000000000001, speed: 500, duration: 2 }]);
    expect(deriveRoad(inMotion)).toMatchObject({ stop: "kinematics-unresolved", twists: [] });
    expect(deriveRoad({ ...inMotion, halfTrack: 0 }).stop).toBe("invalid-input");
  });

  test.each([-0.4, 0.4])("fixed hinge %f: no lateral axle slip and geometric rear offtracking", (alpha) => {
    const speed = 900;
    const result = deriveRoad(hinge([{ hinge: alpha, speed, duration: 4 }, { hinge: alpha, speed: -speed, duration: 4 }]));
    expect(result.stop).toBeNull();
    const w = -speed * Math.sin(alpha) / (1800 + 1000 * Math.cos(alpha));
    const vy = -1000 * w;
    contain(result.twists[0]!.w, w);
    contain(result.twists[0]!.vy, vy);
    contain(result.twists[1]!.w, -w);
    expect(result.twists[0]!.bodies).toMatchObject([{ id: "front", yaw: [0, 0] }, { id: "rear", yaw: [alpha, alpha] }]);
    contain(result.diameter[0], 2 * Math.hypot(speed, vy) / Math.abs(w));
    // The ICR is on both axle lines: front=(a,0), rear=(-b*cos(alpha),-b*sin(alpha)).
    const radiusF = Math.abs(speed / w);
    const radiusR = Math.hypot(-1800 * Math.cos(alpha) - 1000, -1800 * Math.sin(alpha) - speed / w);
    const stableDifference = 800 * Math.abs(Math.tan(alpha / 2));
    expect(Math.abs(radiusF - radiusR)).toBeCloseTo(stableDifference, 9);
    contain(result.offtrack?.[0], stableDifference);
    expect(result.offtrack![0]![1] - result.offtrack![0]![0]).toBeLessThan(1e-6);
  });

  test("symmetric hinge has zero offtracking; zero hinge and parked stiff hinge have no finite turning circle", () => {
    const ring = deriveRoad({ ...hinge([{ hinge: 0.4, speed: 400, duration: 3 }]), rearAxle: 1000 });
    expect(ring.offtrack).toEqual([[0, 0]]);
    const straight = deriveRoad(hinge([{ hinge: 0, speed: 400, duration: 3 }]));
    expect(straight.twists[0]).toMatchObject({ w: [0, 0], vy: [0, 0] });
    expect(straight.diameter).toEqual([null]);
    expect(straight.offtrack).toEqual([null]);
    expect(deriveRoad(hinge([{ hinge: 0.6, speed: 0, duration: 3 }])).diameter).toEqual([null]);
  });

  test("a hinge transition retains only the first segment, even when the next step is parked", () => {
    const result = deriveRoad(hinge([{ hinge: 0.2, speed: 400, duration: 3 }, { hinge: 0.3, speed: 0, duration: 1 }]));
    expect(result.stop).toBe("hinge-transition");
    expect(result.twists).toHaveLength(1);
    expect(result.gates[1]).toEqual({ segment: 1, gate: { kind: "hinge", status: "not proven" } });
  });

  test("a hinge violation is known short, not a fictitious collision or a moving prefix", () => {
    const result = deriveRoad(hinge([{ hinge: -0.7, speed: 0, duration: 2 }]));
    expect(result.stop).toBe("hinge-stop");
    expect(result.twists).toEqual([]);
    expect(result.gates[0]!.gate).toMatchObject({ kind: "hinge", status: "short", value: [0.7, 0.7], limit: 0.6 });
  });
});
