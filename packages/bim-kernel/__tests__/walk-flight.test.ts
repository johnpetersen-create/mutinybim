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

it("keeps tangential momentum on a grazing impact, rolls to rest and agrees across display rates", () => {
  const roll = { ...shot, radiusMm: 240, releaseMm: 250, speedMmPerSec: 2000, openingMm: 300, bounce: 0 };
  const launch = () => new WalkFlight(roll, at(30000), at(0), 0, 0);
  const slow = launch(), fast = launch();
  const first = slow.at(0.1);
  expect(first.settled).toBe(false);
  expect(first.center.z).toBe(240);
  expect(first.center.x).toBeGreaterThan(175);
  const mid = slow.at(0.6);
  expect(mid.center.x).toBeGreaterThan(600);
  expect(mid.center.z).toBe(240);
  for (let i = 1; i <= 72; i++) fast.at(i / 120);
  expect(fast.at(0.6)).toEqual(mid);
  const end = slow.at(6);
  expect(end.settled).toBe(true);
  expect(end.center.x).toBeGreaterThan(mid.center.x);
  expect(slow.at(8)).toEqual(end);
});

it("starts with backspin then rolls forward without mutating previous frames", () => {
  const path = new WalkFlight({ ...shot, bounce: 0, speedMmPerSec: 2000 }, at(30000), at(0), 0, 0);
  const early = path.at(0.1);
  expect(early.spin[1]).toBeLessThan(0);
  const before = [...early.spin];
  const a = path.at(0.7).spin, b = path.at(0.8).spin;
  expect(b[1] * a[3] - a[1] * b[3]).toBeGreaterThan(0);
  expect(Math.hypot(...path.at(7).spin)).toBeCloseTo(1, 10);
  expect(early.spin).toEqual(before);
});
