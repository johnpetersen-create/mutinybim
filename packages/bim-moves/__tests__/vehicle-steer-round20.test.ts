// SPDX-License-Identifier: Apache-2.0
import { deriveVehicleSteer, sealVehicleSteer, solveVehicleSteer, type VehicleSteerWitness } from "../src/geometry/steering/vehicle-steer";
import { readVehicleSteerWitness } from "../src/geometry/steering/vehicle-steer-witness";
import type { DifferentialInput, MecanumInput, RoadCrabInput, RoadHingeInput, SteerRect } from "../src/geometry/steering/vehicle-steer-types";

const start = { x: 0, y: 0, yaw: 0 };
const body: SteerRect = [-400, 400, -100, 100];
const base = { start, body, obstacles: [], maxTurningDiameter: 12000 };
const allWheel: RoadCrabInput = {
  ...base, kind: "all-wheel", frontAxle: 700, rearAxle: 700, halfTrack: 350, steerLimit: 0.65,
  program: [{ duration: 2, mode: "crab", speed: 750, front: 0.25, rear: 0.25 },
    { duration: 1, mode: "all-wheel", speed: 500, front: 0.25, rear: -0.25 }],
};
const loader: RoadHingeInput = {
  ...base, kind: "articulated", frontBody: [0, 850, -300, 300], rearBody: [-1200, 0, -300, 300],
  frontAxle: 700, rearAxle: 1100, hingeLimit: 0.6,
  program: [{ duration: 3, speed: 700, hinge: -0.45 }],
};
const spin: DifferentialInput = {
  ...base, kind: "differential", wheelRadius: 300, track: 600, maxTurningDiameter: 900,
  program: [{ duration: Math.PI / 2, left: -1, right: 1 }],
};
const mecanum: MecanumInput = {
  ...base, kind: "mecanum", halfLength: 300, halfWidth: 180, wheelRadius: 100, wheelLimit: [12, 12, 12, 12],
  program: [{ duration: 1, wheels: [-5, 5, 5, -5] }, { duration: 1, command: { vx: 100, vy: 100, w: 0.5 } }],
};
const midPost = { id: "diagonal-post", rect: [245, 255, 245, 255] } as const;
const spinHit = { ...spin, obstacles: [midPost] };
const spinClear = { ...spin, obstacles: [{ id: "remote-post", rect: [900, 950, 900, 950] } as const] };
const assertRead = (v: VehicleSteerWitness) => expect(readVehicleSteerWitness(JSON.parse(JSON.stringify(v)))).toEqual(expect.objectContaining({ accepted: true }));

describe("round 20 shared vehicle proof", () => {
  test.each([allWheel, loader, spinClear, mecanum])("$kind closes a clear declared motion with a checked turning requirement", input => {
    const w = solveVehicleSteer(input);
    expect(w.obstacles.verdict).toBe("Clear");
    expect(w.travel.turning.status).toBe("met");
    expect(w.obstacles.clearRange).toEqual(w.travel.requestedRange);
    assertRead(w);
  });
  test("a stopped reference point still sweeps the footprint diagonal", () => {
    const v = solveVehicleSteer(spinClear).travel.turning;
    const expected = 2 * Math.hypot(400, 100);
    expect(v.value?.[0]).toBeLessThanOrEqual(expected);
    expect(v.value?.[1]).toBeGreaterThanOrEqual(expected);
    const tooTight = solveVehicleSteer({ ...spinClear, maxTurningDiameter: 750 });
    expect(tooTight.travel.turning.status).toBe("short");
    expect(tooTight.obstacles.verdict).toBe("Clear");
    assertRead(tooTight);
  });
  test("clear parked ends do not hide a middle-of-spin corner impact", () => {
    for (const yaw of [0, Math.PI / 2]) {
      const parked = { ...spinHit, start: { ...start, yaw }, program: [{ duration: 1, left: 0, right: 0 }] };
      expect(solveVehicleSteer(parked).obstacles.verdict).toBe("Clear");
    }
    const w = solveVehicleSteer(spinHit);
    expect(w.obstacles.verdict).toBe("Blocked");
    expect(w.obstacles.contact?.obstacle).toBe("diagonal-post");
    expect(w.obstacles.contact?.at).toBeGreaterThan(0);
    expect(w.obstacles.contact?.at).toBeLessThan(Math.PI / 2);
    assertRead(w);
  });
  test("unsupported hinge slew preserves only the checked prefix", () => {
    const w = solveVehicleSteer({ ...loader, program: [...loader.program, { duration: 1, speed: 700, hinge: -0.3 }] });
    expect(w.travel.verifiedRange).toEqual([0, 3]);
    expect(w.obstacles.clearRange).toEqual([0, 3]);
    expect(w.travel.turning.value).toBeNull();
    expect(w.obstacles.verdict).toBe("Not proven");
    expect(w.travel.stop).toBe("hinge-transition");
    assertRead(w);
  });
  test("Mecanum saturation identifies a wheel without claiming any physical sweep", () => {
    const w = solveVehicleSteer({ ...mecanum, program: [{ duration: 1, command: { vx: 0, vy: 1400, w: 0 } }] });
    expect(w.travel.gates).toEqual(expect.arrayContaining([expect.objectContaining({
      gate: expect.objectContaining({ kind: "wheels", status: "short" }),
    })]));
    expect(w.travel.stop).toBe("wheel-saturation");
    expect(w.obstacles.verdict).toBe("Not proven");
    expect(w.obstacles.clearRange).toBeNull();
    assertRead(w);
  });
  test("the reader checks declared motion and not just bytes", () => {
    const w = solveVehicleSteer(spinHit);
    const tampered = sealVehicleSteer({ schema: w.schema, kind: w.kind, assumes: w.assumes, arithmetic: w.arithmetic,
      travel: w.travel, obstacles: { ...w.obstacles, contact: { ...w.obstacles.contact!, at: 0 } } });
    expect(tampered.digest).toBe(w.digest);
    expect(tampered.storedDigest).not.toBe(w.storedDigest);
    expect(readVehicleSteerWitness(tampered).accepted).toBe(false);
  });
  test("an unbounded authored obstacle record cannot yield a clear answer", () => {
    const w = solveVehicleSteer({ ...spin, obstacles: [{ id: "bad", rect: [105, 104, 0, 1] }] });
    expect(w.obstacles.verdict).toBe("Not proven");
    expect(w.obstacles.clearRange).toBeNull();
    expect(w.travel.stop).toBe("invalid-input");
  });
  test("crab speed is the longitudinal component; the yaw remains exactly zero", () => {
    const d = deriveVehicleSteer(allWheel);
    expect(d.twists[0]?.w).toEqual([0, 0]);
    const vy = 750 * Math.tan(0.25);
    expect(d.twists[0]?.vy[0]).toBeLessThanOrEqual(vy);
    expect(d.twists[0]?.vy[1]).toBeGreaterThanOrEqual(vy);
  });
});

type Json = Record<string, unknown>;
type Change = readonly [path: string, value: unknown];
const genericTamper: readonly Change[] = [
  ["schema", "mutiny.spatial/1"], ["kind", "lift"], ["arithmetic", "native-trig"],
  ["assumes.0", "unknown solids are ignored"], ["travel.input.start.x", 73],
  ["travel.input.body.1", 399], ["travel.input.track", 601],
  ["travel.input.wheelRadius", 299], ["travel.input.program.0.right", 0.98],
  ["travel.input.program.0.duration", 1.49], ["travel.requestedRange.1", 0],
  ["travel.verifiedRange.1", 0], ["travel.turning.limit", 45],
  ["travel.turning.value.1", 90], ["obstacles.items.0.rect.0", 901],
  ["obstacles.clearRange.1", 99], ["obstacles.cells.0.from", 0.01],
  ["obstacles.cells.0.to", 0.03], ["obstacles.stop", "contact"],
  ["obstacles.verdict", "Blocked"], ["travelDigest", "sha256:00"],
  ["obstacleDigest", "sha256:00"], ["digest", "sha256:00"], ["storedDigest", "sha256:00"],
];
test.each(genericTamper)("reader refuses alteration of %s", (path, value) => {
  const w = JSON.parse(JSON.stringify(solveVehicleSteer(spinClear))) as Json;
  expect(readVehicleSteerWitness(w).accepted).toBe(true);
  const keys = path.split(".");
  const field = keys.pop()!;
  const parent = keys.reduce<Json>((node, key) => node[key] as Json, w);
  parent[field] = value;
  expect(readVehicleSteerWitness(w).accepted).toBe(false);
});

const reSeal = (w: VehicleSteerWitness): VehicleSteerWitness => sealVehicleSteer({
  schema: w.schema, kind: w.kind, assumes: w.assumes, arithmetic: w.arithmetic, travel: w.travel, obstacles: w.obstacles,
});
test("a forged full clear cannot be re-sealed over a physically obstructed interval", () => {
  const w = solveVehicleSteer(spinClear);
  const fail = reSeal({ ...w, obstacles: { ...w.obstacles, items: [midPost] } });
  expect(readVehicleSteerWitness(fail).accepted).toBe(false);
});
test("a forged smaller turning circle stays false even after both seals are regenerated", () => {
  const w = solveVehicleSteer(spinClear);
  const fail = reSeal({ ...w, travel: { ...w.travel, turning: { status: "met", limit: 900, value: [0, 750] } } });
  expect(readVehicleSteerWitness(fail).accepted).toBe(false);
});
