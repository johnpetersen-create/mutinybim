// SPDX-License-Identifier: Apache-2.0
import { motorHeatBalance, type MotorHeatBalanceSpec } from "../src/gains/motor-heat-balance";

const point: MotorHeatBalanceSpec = {
  equipmentId: "P-1", source: "test bench", interval: "peak", shaftW: 10000, efficiency: 0.9,
  casingTo: "plant", shaftTo: "water", roomId: "plant",
};

it("charges only casing losses to the room when shaft work leaves with the water", () => {
  const r = motorHeatBalance(point);
  expect(r.electricalW).toBeCloseTo(11111.111, 3);
  expect(r.roomGainW).toBeCloseTo(1111.111, 3);
  expect(r.destinations.reduce((sum, row) => sum + row.watts, 0)).toBeCloseTo(r.electricalW);
  expect(motorHeatBalance({ ...point, roomId: "other" }).roomGainW).toBe(0);
  expect(motorHeatBalance({ ...point, casingTo: "duct", shaftTo: "plant" }).roomGainW).toBe(10000);
});

it("counts a common destination once", () => {
  const r = motorHeatBalance({ ...point, shaftTo: "plant" });
  expect(r.destinations).toEqual([{ id: "plant", watts: r.electricalW }]);
  expect(r.roomGainW).toBe(r.electricalW);
});

it("rejects ambiguous boundaries and invalid or unrepresentable operating points", () => {
  for (const change of [{ efficiency: 90 }, { efficiency: 0 }, { shaftW: 0 }, { shaftW: NaN },
    { efficiency: Number.MIN_VALUE }, { shaftTo: " plant" }, { casingTo: "" }, { source: "" }]) {
    expect(() => motorHeatBalance({ ...point, ...change })).toThrow();
  }
});
