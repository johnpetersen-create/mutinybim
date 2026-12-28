import { bindWalkGame, hearingAt, walkGameSchema, type WalkGame } from "../src";
import { earsOf, GAME_SOUND_RANGE, heardFrom, hearingRange, TALKING_RANGE, type HearingRange } from "../src/walk/hearing";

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

test("the ear on their side hears it at its volume, and in the middle both do", () => {
  expect(earsOf({ volume: 0.6, balance: 0 })).toEqual({ left: expect.closeTo(0.6), right: 0.6 });
  expect(earsOf({ volume: 0.6, balance: 0.8 })).toEqual({ left: expect.closeTo(0.095), right: 0.6 });
  expect(earsOf({ volume: 0.6, balance: -0.8 })).toEqual({ left: 0.6, right: expect.closeTo(0.095) });
});

const hall: WalkGame = {
  version: 1, title: "Haunted hall", hearing: { faintFromMm: 60_000 },
  bindings: { places: {
    start: { x: 0, y: 0 },
    hall: { x: 10_000, y: 0, sizeMm: { x: 8000, y: 6000 }, hearing: { fullWithinMm: 1000, faintFromMm: 6000 } },
    booth: { x: 11_000, y: 0, radiusMm: 1000, hearing: { fullWithinMm: 500, faintFromMm: 2000 } },
  } },
  roles: [{ id: "me", name: "Me", start: "start" }],
};

test("a place says how far sound carries to whoever stands in it, and the game says it everywhere else", () => {
  const bound = bindWalkGame(hall, {});
  const at = (x: number, y = 0, z = 0) => hearingAt(hall, bound, { x, y, z });
  expect(at(0)).toEqual({ faintFromMm: 60_000 });
  expect(at(7000)?.faintFromMm).toBe(6000);
  // The smaller of two, whichever is listed first.
  expect(at(11_000)?.faintFromMm).toBe(2000);
  // Jumping is still being in the room. The storey above isn't.
  expect(at(7000, 0, 1200)?.faintFromMm).toBe(6000);
  expect(at(7000, 0, 3000)?.faintFromMm).toBe(60_000);
  const { hearing: _none, ...plain } = hall;
  expect(hearingAt(plain, bindWalkGame({ ...plain, bindings: { places: { start: { x: 0, y: 0 } } } }, {}), { x: 0, y: 0, z: 0 })).toBeUndefined();
});

test("a setting changes only the distances: voices are never quieter than for people talking, and sounds still end", () => {
  expect(hearingRange(undefined)).toBe(TALKING_RANGE);
  expect(hearingRange(undefined, GAME_SOUND_RANGE)).toBe(GAME_SOUND_RANGE);
  expect(hearingRange({ faintFromMm: 6000 })).toEqual({ fullWithinMm: 3000, faintFromMm: 6000, faintest: 0.2 });
  expect(hearingRange({ faintFromMm: 6000 }, GAME_SOUND_RANGE)).toEqual({ fullWithinMm: 3000, faintFromMm: 6000, faintest: 0 });
});

test("a saved game keeps its setting, reads as before without one, and is refused in words when the distances can't be", () => {
  expect(walkGameSchema.parse(hall)).toEqual(hall);
  const refused = (hearing: object) => walkGameSchema.safeParse({ ...hall, hearing }).error?.issues.map((issue) => issue.message).join(" ") ?? "";
  expect(refused({ fullWithinMm: 5000, faintFromMm: 5000 })).toMatch(/faintFromMm must be greater than fullWithinMm: raise faintFromMm/);
  // Against what is used for the one left out.
  expect(refused({ fullWithinMm: 30_000 })).toMatch(/30000 when left out/);
  expect(refused({ faintFromMm: 2000 })).toMatch(/3000 when left out/);
  for (const hearing of [{ fullWithinMm: 100 }, { faintFromMm: 1e9 }, { fullWithinMm: "near" }]) expect(refused(hearing)).not.toBe("");
  expect(walkGameSchema.safeParse({ ...hall, bindings: { places: { start: { x: 0, y: 0, hearing: { faintFromMm: 1000 } } } } }).success).toBe(false);
});
