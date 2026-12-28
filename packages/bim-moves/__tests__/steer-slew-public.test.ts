// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { checkSteerSlewWitness, proveSteerSlew, type SteerSlewInput } from "../src";

test("public Moves slew is a receiving-bound proof for stationary equal-span axles", () => {
  const receiving: SteerSlewInput = {
    axleSpanMm: 500, frontBody: [0, 1600, -50, 50], rearBody: [-850, 0, -50, 50],
    hingeLimitRad: 0.61, legs: [{ toRad: 0.5, durationS: 1 }, { toRad: 0, durationS: 1 }], obstacles: [],
  };
  const w = proveSteerSlew(receiving);
  expect(checkSteerSlewWitness(w, { receiving })).toMatchObject({ ok: true, verdict: "clear" });
  expect(checkSteerSlewWitness(w)).toEqual({ ok: false, reason: "receiving" });
  expect(checkSteerSlewWitness(w, { receiving: { ...receiving, axleSpanMm: 600 } })).toEqual({ ok: false, reason: "receiving" });
});
