// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { checkVehicleSteerWitness, readVehicleSteerWitness, solveVehicleSteer, type VehicleSteerInput } from "../src";

const vehicle: VehicleSteerInput = {
  kind: "mecanum", body: [-3, 3, -1, 1], wheelRadius: 10, halfLength: 5, halfWidth: 5,
  wheelLimit: [10, 10, 10, 10], start: { x: 0, y: 0, yaw: 0 }, maxTurningDiameter: 20,
  program: [{ duration: 1, wheels: [-5, 5, 5, -5] }], obstacles: [],
};

test("the native package exports declared steering and an independent receiving reader", () => {
  const clean = solveVehicleSteer(vehicle);
  expect(clean.obstacles.verdict).toBe("Clear");
  expect(readVehicleSteerWitness(JSON.parse(JSON.stringify(clean)), vehicle))
    .toMatchObject({ accepted: true, verdict: "Clear", clearRange: [0, 1] });
  const withStrip = { ...vehicle, obstacles: [{ id: "strip", rect: [-10, 10, 24.5, 25.5] as const }] };
  expect(readVehicleSteerWitness(clean, withStrip)).toMatchObject({ accepted: false, reason: "stale" });
  const blocked = solveVehicleSteer(withStrip);
  expect(blocked.obstacles.verdict).toBe("Blocked");
  expect(blocked.obstacles.contact?.obstacle).toBe("strip");
  expect(checkVehicleSteerWitness(JSON.parse(JSON.stringify(blocked)), withStrip))
    .toMatchObject({ ok: true, verdict: "Blocked" });
});

test("the reader refuses malformed boundary receipts instead of upgrading them", () => {
  for (const malformed of [null, [], {}, { travel: NaN }, { obstacles: Array<unknown>(1) }]) {
    expect(checkVehicleSteerWitness(malformed)).toMatchObject({ ok: false });
  }
  const clean = solveVehicleSteer(vehicle);
  const excessive = { ...clean, obstacles: { ...clean.obstacles, cells: Array<unknown>(8193).fill(null) } };
  expect(checkVehicleSteerWitness(excessive)).toMatchObject({ ok: false, reason: "shape" });
});

test("a holes-only program must refuse rather than throw or prove motion", () => {
  // JavaScript can construct a typed sparse array without casts. JSON has no sparse arrays.
  const sparse = Array<(typeof vehicle.program)[number]>(1);
  const withPrefix = [...vehicle.program];
  withPrefix.length = 2;
  for (const program of [sparse, withPrefix]) {
    const w = solveVehicleSteer({ ...vehicle, program });
    expect(w.obstacles.verdict).toBe("Not proven");
    expect(w.travel.stop).toBe("invalid-input");
    expect(w.travel.requestedRange).toBeNull();
    expect(w.travel.verifiedRange).toBeNull();
    // The invalid input has no canonical raw JSON shape. On wire the holes are
    // nulls, and the independent receiving checker still proves no travel.
    expect(readVehicleSteerWitness(JSON.parse(JSON.stringify(w))))
      .toMatchObject({ accepted: true, verdict: "Not proven", verifiedRange: null });
  }
});

test("a missing obstacle or wheel tuple entry cannot become a clear scene", () => {
  const obstacles = Array<(typeof vehicle.obstacles)[number]>(1);
  const sparseWheels = Array<number>(4) as unknown as typeof vehicle.wheelLimit;
  for (const input of [{ ...vehicle, obstacles }, { ...vehicle, wheelLimit: sparseWheels }]) {
    const w = solveVehicleSteer(input);
    expect(w).toMatchObject({ travel: { stop: "invalid-input", verifiedRange: null },
      obstacles: { verdict: "Not proven", clearRange: null } });
    expect(readVehicleSteerWitness(JSON.parse(JSON.stringify(w))))
      .toMatchObject({ accepted: true, verdict: "Not proven" });
  }
});

test.each([[100, 100], [100, -100], [17.4, 17.4]])("a diagonal Mecanum command (%s, %s) replays with two stationary wheels", (vx, vy) => {
  const input: VehicleSteerInput = {
    ...vehicle, wheelRadius: 100, wheelLimit: [12, 12, 12, 12],
    program: [{ duration: 1, command: { vx, vy, w: 0 } }],
  };
  const receipt = solveVehicleSteer(input);
  expect(receipt.obstacles.verdict).toBe("Clear");
  expect(readVehicleSteerWitness(JSON.parse(JSON.stringify(receipt)), input)).toMatchObject({ accepted: true, verdict: "Clear" });
});

test.each([0.8, -0.8])("opposite steering angles replay the tied axle at %s radians", (front) => {
  const input: VehicleSteerInput = {
    kind: "all-wheel", start: vehicle.start, body: [-3, 3, -1, 1], obstacles: [],
    frontAxle: 100, rearAxle: 100, halfTrack: 50, steerLimit: 1.5, maxTurningDiameter: 4000,
    program: [{ duration: 1, mode: "all-wheel", speed: 100, front, rear: -front }],
  };
  const receipt = solveVehicleSteer(input);
  expect(receipt.obstacles.verdict).toBe("Clear");
  expect(readVehicleSteerWitness(JSON.parse(JSON.stringify(receipt)), input)).toMatchObject({ accepted: true, verdict: "Clear" });
});
