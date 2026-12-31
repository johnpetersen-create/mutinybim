/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// Faces that meet on paper touch, whatever unit each was given in.
import { checkTimedVehiclePair, type TimedVehicleDeclaration } from "../src";

/** As a script gives them: through metres. */
const inches = (n: number) => (n * 0.0254) * 1000;
const feet = (n: number) => (n * 0.3048) * 1000;
const machine = (id: string, x: number, headingDeg: number, z: readonly [number, number]): TimedVehicleDeclaration => ({
  id, pieces: [{ id: id + " box", x: [-1000, 1000], y: [-500, 500], z }], start: { x, y: 0, headingDeg }, legs: [{ kind: "straight", lengthMm: 10_000, speed: 1 }],
});
const over = (top: number, underside: number) => checkTimedVehiclePair(machine("low", -5000, 0, [0, top]), machine("high", 5000, 180, [underside, 9e8]));

it.each([3, 6, 7, 12, 96])("a top at %s in touches an underside at the same height in mm", (n) => {
  const mm = Math.round(n * 254) / 10;
  expect(over(mm, mm)).toMatchObject({ state: "blocked" });
  expect(over(inches(n), mm)).toMatchObject({ state: "blocked" });
  expect(over(mm, inches(n))).toMatchObject({ state: "blocked" });
});

it("a real gap of a thousandth of a millimetre above it is still clear", () => {
  expect(over(76.2, 76.201)).toMatchObject({ state: "clear" });
  expect(over(inches(3), 76.201)).toMatchObject({ state: "clear" });
});

it("heights a long way above the datum touch too, where one step between numbers is wider", () => {
  // 851,840 ft and 259,640.832 m are one height. Through metres the two come out a step apart.
  const heights = [feet(851_840), 259_640_832] as const;
  for (const gap of [0, 1e-7, 1e-5]) expect(over(Math.min(...heights), Math.max(...heights) + gap)).toMatchObject({ state: gap > 1e-6 ? "clear" : "blocked" });
});

const lane = (id: string, x: number, y: number, lengthMm: number): TimedVehicleDeclaration => ({
  id, pieces: [{ id: id + " box", x: [-1000, 1000], y: [-500, 500], z: [0, 500] }], start: { x, y, headingDeg: 0 }, legs: lengthMm ? [{ kind: "straight", lengthMm, speed: 1 }] : [],
});

it.each([53, 54.25, 63.25, 2_788_713.75])("lanes that share a side %s ft up touch, one placed in feet and one in mm", (ft) => {
  const edge = Math.round(ft * 3048) / 10;
  for (const side of [1, -1]) {
    const beside = (y: number) => checkTimedVehiclePair(lane("a", 0, side * feet(ft), 9000), lane("b", 0, side * edge + y, 9000));
    expect(beside(1000)).toMatchObject({ state: "blocked" });
    expect(beside(-1000)).toMatchObject({ state: "blocked" });
    expect(beside(1000.001)).toMatchObject({ state: "clear" });
  }
});

it.each([53, 54.25])("a machine that stops %s ft along, nose to tail with a parked one, touches it", (ft) => {
  const nose = Math.round(ft * 3048) / 10;
  const behind = (gap: number) => checkTimedVehiclePair(lane("a", 0, 0, feet(ft)), lane("b", nose + 2000 + gap, 0, 0));
  expect(behind(0)).toMatchObject({ state: "blocked" });
  expect(behind(0.01)).toMatchObject({ state: "clear" });
});
