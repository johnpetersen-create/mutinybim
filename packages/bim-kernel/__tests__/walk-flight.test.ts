// SPDX-License-Identifier: Apache-2.0
import { WalkFlight, walkThrowSchema } from "../src/walk/flight";

const at = (x: number, y = 0) => ({ x, y, z: 0 });
const shot = walkThrowSchema.parse({ target: "goal", radiusMm: 115, openingMm: 229, heightMm: 2440,
  speedMmPerSec: 7100, releaseMm: 1700, bounce: 0.7, edgeMm: 10 });
const board = { directionDeg: 0, distanceMm: 380, widthMm: 1800, bottomMm: 2290, topMm: 3340 };

it("uses real gravity, keeps the target visible and agrees across frame cadences", () => {
  const one = new WalkFlight({ ...shot, loftDeg: 48 }, at(4000), at(0), 0, 11);
  const many = new WalkFlight(shot, at(4000), at(0), 0, 59);
  expect(one.at(0.5).center.z).toBeCloseTo(1700 + 3550 * Math.sin(59 * Math.PI / 180) - 9810 / 8);
  for (let frame = 1; frame < 90; frame++) many.at(frame / 60);
  expect(one.at(1.5)).toEqual(many.at(1.5));
  expect(one.at(1.6).through).toBe(true);
});

it("rebounds only inside the board and settles above the floor", () => {
  const bank = new WalkFlight({ ...shot, heightMm: 1400, board }, at(4000), at(0), 0, 50);
  const clear = new WalkFlight({ ...shot, heightMm: 1400 }, at(4000), at(0), 0, 50);
  const wide = new WalkFlight({ ...shot, heightMm: 1400, board }, at(4000, 1500), at(0), 0, 50);
  expect(bank.at(1.1).center.x).toBeLessThan(4200);
  expect(wide.at(1.1).center.x).toBeCloseTo(clear.at(1.1).center.x);
  expect(bank.at(8).center.z).toBe(115);
  expect(bank.at(8).settled).toBe(true);
});

it("a passing center cannot score while the sphere clips the edge", () => {
  const off = new WalkFlight(shot, at(4000, 190), at(0), 0, 59);
  expect(off.at(3).through).toBe(false);
});
