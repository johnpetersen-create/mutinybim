// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { sealVehicleSteer, solveVehicleSteer, type VehicleSteerWitness } from "../src/geometry/steering/vehicle-steer";
import type { VehicleSteerInput } from "../src/geometry/steering/vehicle-steer-types";
import { readVehicleSteerWitness, type VehicleSteerWitnessError } from "../src/geometry/steering/vehicle-steer-witness";

const straight = {
  kind: "differential", body: [-2, 2, -1, 1], wheelRadius: 10, track: 50,
  start: { x: 0, y: 0, yaw: 0 }, obstacles: [], maxTurningDiameter: 500,
  program: [{ duration: 1, left: 10, right: 10 }],
} as const satisfies VehicleSteerInput;
const strip = { id: "strip", rect: [49.5, 50.5, -10, 10] } as const;
const spin = { ...straight, maxTurningDiameter: 3, program: [{ duration: 1, left: -1, right: 1 }] } as const satisfies VehicleSteerInput;
const crab = {
  kind: "all-wheel", start: { x: 0, y: 0, yaw: 0 }, obstacles: [], maxTurningDiameter: 500,
  body: [-2, 2, -1, 1], frontAxle: 24, rearAxle: 18, halfTrack: 8, steerLimit: 1,
  program: [{ duration: 1, mode: "crab", speed: 20, front: 0.4, rear: 0.4 }],
} as const satisfies VehicleSteerInput;
const pivot = {
  kind: "articulated", start: { x: 0, y: 0, yaw: 0 }, obstacles: [], maxTurningDiameter: 500,
  frontBody: [0, 20, -8, 8], rearBody: [-15, 0, -8, 8], frontAxle: 20, rearAxle: 15, hingeLimit: 0.8,
  program: [{ duration: 1, speed: 25, hinge: 0.4 }],
} as const satisfies VehicleSteerInput;

// Seal forged declarations with the real serializer as an independent structural
// attack on the reader, not a mere corruption caught by the stored hash.
function reseal(w: VehicleSteerWitness) {
  const { digest: _d, storedDigest: _stored, travelDigest: _t, obstacleDigest: _o, ...raw } = w;
  return sealVehicleSteer(raw);
}
function invalid(w: VehicleSteerWitness, reason: VehicleSteerWitnessError) {
  expect(readVehicleSteerWitness(reseal(w))).toMatchObject({ accepted: false, reason });
}

test("independently proves continuous clearance, strict interior contact and the nonzero footprint of a pure spin", () => {
  const a = solveVehicleSteer(straight);
  expect(readVehicleSteerWitness(a, straight)).toMatchObject({ accepted: true, verdict: "Clear", clearRange: [0, 1] });
  const scene = { ...straight, obstacles: [strip] };
  const b = solveVehicleSteer(scene);
  expect(b.obstacles.contact).toMatchObject({ segment: 0, at: 0.5, body: "chassis", obstacle: "strip" });
  expect(readVehicleSteerWitness(b, scene)).toMatchObject({ accepted: true, verdict: "Blocked" });
  expect(b.obstacles.clearRange?.[1]).toBeGreaterThan(0);
  expect(b.obstacles.clearRange?.[1]).toBeLessThan(0.5);
  const c = solveVehicleSteer(spin);
  expect(c.travel.turning.value![0]).toBeGreaterThan(4);
  expect(readVehicleSteerWitness(c, spin)).toMatchObject({ accepted: true, turning: "short" });
});

test("refuses a re-sealed full-cell proof when only the start and end fit around a thin strip", () => {
  const w = solveVehicleSteer(straight);
  invalid({ ...w, obstacles: { ...w.obstacles, items: [strip] } }, "cell");
});

test("refuses re-sealed gaps, duplicate intervals, false prefixes and declared ranges", () => {
  const w = solveVehicleSteer(straight), c = w.obstacles.cells[0]!;
  invalid({ ...w, obstacles: { ...w.obstacles, cells: [{ ...c, from: 0.1 }] } }, "cell");
  invalid({ ...w, obstacles: { ...w.obstacles, cells: [c, c] } }, "cell");
  invalid({ ...w, obstacles: { ...w.obstacles, cells: [{ ...c, segment: 1 }] } }, "cell");
  invalid({ ...w, obstacles: { ...w.obstacles, cells: [{ ...c, to: 1.1 }] } }, "cell");
  invalid({ ...w, obstacles: { ...w.obstacles, clearRange: [0, 0.99] } }, "prefix");
  invalid({ ...w, travel: { ...w.travel, verifiedRange: [0, 2] } }, "travel");
  invalid({ ...w, travel: { ...w.travel, requestedRange: [0, 2] } }, "travel");
});

test("refuses re-sealed non-contact, wrong objects, and contact before the proved clear prefix", () => {
  const w = solveVehicleSteer({ ...straight, obstacles: [strip] }), h = w.obstacles.contact!;
  invalid({ ...w, obstacles: { ...w.obstacles, contact: { ...h, at: 0.95 } } }, "contact");
  invalid({ ...w, obstacles: { ...w.obstacles, contact: { ...h, body: "bogus" } } }, "contact");
  invalid({ ...w, obstacles: { ...w.obstacles, contact: { ...h, obstacle: "bogus" } } }, "contact");
  invalid({ ...w, obstacles: { ...w.obstacles, contact: { ...h, at: 0 } } }, "contact");
  invalid({ ...w, obstacles: { ...w.obstacles, verdict: "Clear" } }, "verdict");
});

test("rejects forged turning and steering magnitudes, and articulated offtracking", () => {
  const s = solveVehicleSteer(spin);
  invalid({ ...s, travel: { ...s.travel, turning: { ...s.travel.turning, status: "met", value: [0, 0] } } }, "turning");
  const a = solveVehicleSteer(crab), row = a.travel.gates[0]!;
  expect(row.gate).toMatchObject({ kind: "steering", status: "met" });
  if (row.gate.status === "not proven") throw new Error("Expected a proved steering gate");
  invalid({ ...a, travel: { ...a.travel, gates: [{ ...row, gate: { ...row.gate, value: [0, 0] } }] } }, "gate");
  invalid({ ...a, travel: { ...a.travel, gates: [{ ...row, gate: { ...row.gate, component: "rear-left" } }] } }, "gate");
  const p = solveVehicleSteer(pivot);
  expect(readVehicleSteerWitness(p)).toMatchObject({ accepted: true });
  invalid({ ...p, travel: { ...p.travel, offtrack: [[0, 0]] } }, "offtrack");
});

test("separately checks the question seal, proof seal, and receiving scene", () => {
  const w = solveVehicleSteer(straight);
  expect(readVehicleSteerWitness({ ...w, obstacles: { ...w.obstacles, cells: [] } })).toMatchObject({ accepted: false, reason: "digest" });
  expect(readVehicleSteerWitness(w, { ...straight, obstacles: [strip] })).toMatchObject({ accepted: false, reason: "stale" });
  expect(readVehicleSteerWitness({ ...w, kind: "lift" })).toMatchObject({ accepted: false, reason: "schema" });
});
