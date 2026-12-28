// SPDX-License-Identifier: Apache-2.0
import type { I } from "../src/geometry/steering/interval";
import { deriveMobile } from "../src/geometry/steering/steer-mobile";
import type { DifferentialInput, MecanumInput, SteerRect } from "../src/geometry/steering/vehicle-steer-types";

const body: SteerRect = [-300, 300, -220, 220];
const base = { start: { x: 0, y: 0, yaw: 0 }, obstacles: [], body, maxTurningDiameter: 1200, wheelRadius: 100 } as const;
const differential: DifferentialInput = {
  ...base, kind: "differential", track: 500,
  program: [{ duration: 1.5, left: 2, right: 4 }, { duration: 2, left: -3, right: 3 }, { duration: 1, left: -2, right: -2 }],
};
const mecanum: MecanumInput = {
  ...base, kind: "mecanum", halfLength: 250, halfWidth: 150, wheelLimit: [10, 11, 10, 10],
  program: [{ duration: 1, wheels: [-2, 2, 2, -2] }],
};

function encloses(actual: I | null | undefined, expected: number): void {
  expect(actual).toBeDefined();
  expect(actual).not.toBeNull();
  expect(actual![0]).toBeLessThanOrEqual(expected);
  expect(actual![1]).toBeGreaterThanOrEqual(expected);
  expect(actual![1] - actual![0]).toBeLessThan(1e-9 * Math.max(1, Math.abs(expected)));
}

describe("Mobile vehicle ideal rolling kinematics", () => {
  it("encloses forward, pivot and reverse differential twists and reports only reference diameters", () => {
    const result = deriveMobile(differential);
    expect(result.stop).toBeNull();
    expect(result.gates).toEqual([]);
    const [forward, pivot, reverse] = result.twists;
    expect(forward?.duration).toBe(1.5);
    expect(forward?.bodies).toEqual([{ id: "chassis", rect: body, yaw: [0, 0] }]);
    encloses(forward?.vx, 300);
    expect(forward?.vy).toEqual([0, 0]);
    encloses(forward?.w, 0.4);
    encloses(result.diameter[0], 1500);
    expect(pivot?.vx).toEqual([0, 0]);
    encloses(pivot?.w, 1.2);
    expect(result.diameter[1]).toEqual([0, 0]);
    encloses(reverse?.vx, -200);
    expect(reverse?.w).toEqual([0, 0]);
    expect(result.diameter[2]).toBeNull();
  });

  it("strafe left uses the declared X rollers, and a pure spin has zero reference diameter", () => {
    const result = deriveMobile({ ...mecanum, program: [...mecanum.program, { duration: 2, wheels: [-2, 2, -2, 2] }] });
    expect(result.stop).toBeNull();
    const [strafe, spin] = result.twists;
    expect(strafe?.vx).toEqual([0, 0]);
    encloses(strafe?.vy, 200);
    expect(strafe?.w).toEqual([0, 0]);
    expect(result.diameter[0]).toBeNull();
    expect(spin?.vx).toEqual([0, 0]);
    expect(spin?.vy).toEqual([0, 0]);
    encloses(spin?.w, 0.5);
    expect(result.diameter[1]).toEqual([0, 0]);
  });

  it("forward wheel program and inverse body command enclose the same 600/200/0.5 twist", () => {
    const result = deriveMobile({ ...mecanum, program: [
      { duration: 1, wheels: [2, 10, 6, 6] },
      { duration: 1, command: { vx: 600, vy: 200, w: 0.5 } },
    ] });
    expect(result.stop).toBeNull();
    for (const twist of result.twists) {
      encloses(twist.vx, 600);
      encloses(twist.vy, 200);
      encloses(twist.w, 0.5);
    }
    for (const d of result.diameter) encloses(d, 4 * Math.hypot(600, 200));
    for (const { gate } of result.gates) expect(gate.status).toBe("met");
    const inverse = result.gates.filter(({ segment }) => segment === 1).map(({ gate }) => gate);
    [2, 10, 6, 6].forEach((n, i) => {
      const gate = inverse[i];
      encloses(gate?.status === "met" ? gate.value : null, n);
    });
  });

  it("finds the one saturated wheel even though the body velocities look modest; preserves the prior twist", () => {
    const result = deriveMobile({ ...mecanum, wheelLimit: [11, 9, 11, 11], program: [
      ...mecanum.program, { duration: 1, command: { vx: -600, vy: -200, w: -0.5 } },
    ] });
    expect(result.stop).toBe("wheel-saturation");
    expect(result.twists).toHaveLength(1);
    expect(result.gates.filter(({ gate }) => gate.status === "short")).toEqual([
      { segment: 1, gate: expect.objectContaining({ component: "fr", limit: 9 }) },
    ]);
    const saturated = deriveMobile({ ...mecanum, wheelLimit: [10, 9, 10, 10],
      program: [{ duration: 1, wheels: [2, 10, 6, 6] }] });
    expect(saturated).toMatchObject({ stop: "wheel-saturation", twists: [] });
  });

  it("uses an exact written wheel boundary, but refuses an inverse interval straddling the limit", () => {
    const wheelLimit = [2, 10, 6, 6] as const;
    const direct = deriveMobile({ ...mecanum, wheelLimit, program: [{ duration: 1, wheels: [2, 10, 6, 6] }] });
    expect(direct.stop).toBeNull();
    const computed = deriveMobile({ ...mecanum, wheelLimit, program: [{ duration: 1, command: { vx: 600, vy: 200, w: 0.5 } }] });
    expect(computed).toMatchObject({ stop: "kinematics-unresolved", twists: [] });
    expect(computed.gates.some(({ gate }) => gate.status === "not proven")).toBe(true);
  });

  it("rejects a four-wheel inconsistency hidden by rounding both pair sums to the same double", () => {
    const n = 2 ** 53;
    expect(n + 1).toBe(n + 0);
    const result = deriveMobile({ ...mecanum, wheelLimit: [n, n, n, n], program: [{ duration: 1, wheels: [n, 1, n, 0] }] });
    expect(result).toMatchObject({ stop: "incompatible-wheels", twists: [] });
  });

  it("fails closed on missing rates, both program forms, invalid geometry and non-finite durations", () => {
    const malformed = [
      { ...mecanum, program: [] },
      { ...mecanum, halfLength: 0 },
      { ...mecanum, body: [0, 0, 0, 1] },
      { ...mecanum, wheelLimit: [0, 0, 0] },
      { ...mecanum, program: [{ duration: 1, wheels: [1, 1, 1] }] },
      { ...mecanum, program: [{ duration: 1, wheels: [0, 0, 0, 0], command: { vx: 0, vy: 0, w: 0 } }] },
      { ...mecanum, program: [{ duration: 1, command: { vx: 0, vy: Infinity, w: 0 } }] },
      { ...differential, track: 0 },
      { ...differential, program: [{ duration: Infinity, left: 1, right: 1 }] },
    ] as unknown as Array<DifferentialInput | MecanumInput>;
    for (const input of malformed) expect(deriveMobile(input)).toMatchObject({ stop: "invalid-input", twists: [] });
  });
});
