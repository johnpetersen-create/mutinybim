import { heardFrom, TALKING_RANGE, type HearingRange } from "../src/walk/hearing";

const north = { at: { x: 0, y: 0, z: 1650 }, facing: { x: 0, y: 1 } };
const from = (x: number, y: number, z = 1650, range: HearingRange = TALKING_RANGE) => heardFrom(north, { x, y, z }, range);

test("is full close by, only gets quieter with distance, and never drops below the floor", () => {
  expect(from(0, 0).volume).toBe(1);
  expect(from(0, 3000).volume).toBe(1);
  let last = 1;
  for (let y = 3000; y <= 40_000; y += 50) {
    const { volume } = from(0, y);
    expect(volume).toBeLessThanOrEqual(last);
    // Nothing jumps from one step to the next, at either end of the range or between.
    expect(last - volume).toBeLessThan(0.01);
    last = volume;
  }
  expect(from(0, 9500).volume).toBeCloseTo(0.6, 1);
  expect(last).toBe(TALKING_RANGE.faintest);
  expect(from(0, 1e9).volume).toBe(TALKING_RANGE.faintest);
});

test("counts someone on another storey by the straight line, from the middle", () => {
  expect(from(0, 0, 1650 + 9000)).toEqual({ volume: from(0, 9000).volume, balance: 0 });
  expect(from(0, 0, 1650 - 9000).volume).toBe(from(0, 9000).volume);
});

test("comes from the side they stand on, and goes through the middle in front, behind and up close", () => {
  expect(from(10_000, 0).balance).toBeGreaterThan(0.7);
  expect(from(-10_000, 0).balance).toBeCloseTo(-from(10_000, 0).balance);
  expect(from(0, 10_000).balance).toBeCloseTo(0);
  expect(from(0, -10_000).balance).toBeCloseTo(0);
  // The same person on the other side of a listener who turns round.
  const south = heardFrom({ ...north, facing: { x: 0, y: -5 } }, { x: 10_000, y: 0, z: 1650 }, TALKING_RANGE);
  expect(south.balance).toBeCloseTo(from(-10_000, 0).balance);
  // All the way round, and straight through the listener.
  const steps = [
    ...Array.from({ length: 361 }, (_, deg) => from(5000 * Math.sin(deg * Math.PI / 180), 5000 * Math.cos(deg * Math.PI / 180))),
    ...Array.from({ length: 101 }, (_, i) => from(-5000 + i * 100, 0)),
  ].map(({ balance }) => balance);
  for (const [i, balance] of steps.entries()) {
    expect(Math.abs(balance)).toBeLessThanOrEqual(0.8);
    if (i > 0 && i !== 361) expect(Math.abs(balance - (steps[i - 1] ?? 0))).toBeLessThan(0.03);
  }
});

test("a sound with its own range can fade to nothing, and odd settings still give a number", () => {
  const bell: HearingRange = { fullWithinMm: 0, faintFromMm: 40_000, faintest: 0 };
  expect(from(0, 0, 1650, bell).volume).toBe(1);
  expect(from(0, 10_000, 1650, bell).volume).toBeGreaterThan(0);
  expect(from(0, 40_000, 1650, bell).volume).toBe(0);
  expect(from(0, 5000, 1650, { fullWithinMm: 6000, faintFromMm: 4000, faintest: 0 }).volume).toBe(1);
  expect(heardFrom({ ...north, facing: { x: 0, y: 0 } }, { x: 5000, y: 0, z: 1650 }, bell).balance).toBe(0);
});
