import { FramePace } from "../src/frame-pace";
import { WALK_DETAIL, WalkDetail } from "../src/walk-detail";

/** A device whose frames take `cost(step)`, shown no faster than a 60 Hz screen. Returns the step after each second. */
function run(pace: FramePace, seconds: number, cost: (step: number, at: number) => number): number[] {
  const each: number[] = [];
  let at = 0;
  for (let s = 1; s <= seconds; s++) {
    while (at < s * 1000) {
      const ms = Math.max(1000 / 60, cost(pace.step, at));
      pace.frame(ms);
      at += ms;
    }
    each.push(pace.step);
  }
  return each;
}
const changes = (steps: readonly number[]) => steps.filter((step, i) => i > 0 && step !== steps[i - 1]).length;

test("starts with the least, and a device that keeps up has the whole picture in two seconds and keeps it", () => {
  expect(new FramePace(3).step).toBe(3);
  expect(new Set(run(new FramePace(3), 120, () => 9).slice(1))).toEqual(new Set([0]));
});

test("a richer picture waits until what it needs is made, and is asked about on every frame until then", () => {
  const pace = new FramePace(3), asked: number[] = [];
  let made = 3;
  const ready = (step: number) => { asked.push(step); return step >= made; };
  for (let i = 0; i < 200; i++) pace.frame(16, ready);
  expect(pace.step).toBe(3);
  expect(asked.length).toBeGreaterThan(150);
  expect(new Set(asked)).toEqual(new Set([2]));
  made = 2;
  pace.frame(16, ready);
  expect(pace.step).toBe(2);
});

test("a slow device goes up as far as it keeps up, and no further", () => {
  const steps = run(new FramePace(3), 30, (step) => [40, 32, 20, 10][step] ?? 10);
  expect(steps.slice(5)).toEqual(steps.slice(5).fill(2));
  // As far as it goes, when even the least is slow.
  expect(run(new FramePace(3), 30, (step) => [200, 150, 110, 80][step] ?? 80).at(-1)).toBe(3);
});

test("a stalled walk never probes a richer picture, and can still recover", () => {
  const pace = new FramePace(3);
  expect(new Set(run(pace, 60, () => 500))).toEqual(new Set([3]));
  expect(run(pace, 30, () => 12).at(-1)).toBe(0);
});

test("software rendering waits for quick frames before spending more on the picture", () => {
  const pace = new FramePace(3, false);
  expect(new Set(run(pace, 45, () => 36))).toEqual(new Set([3]));
  expect(run(pace, 12, () => 12).at(-1)).toBe(0);
});

test("a screen capped at 30 fps can recover from a stall", () => {
  const pace = new FramePace(3);
  run(pace, 20, () => 500);
  expect(pace.stalled).toBe(true);
  expect(run(pace, 30, () => 1000 / 30).at(-1)).toBe(0);
  expect(pace.stalled).toBe(false);
});

test("a heavy room breaks the full-detail hold after a device was pacing at 30 fps", () => {
  const pace = new FramePace(3);
  expect(run(pace, 30, () => 1000 / 30).at(-1)).toBe(0);
  expect(run(pace, 12, () => 250).at(-1)).toBe(3);
});

test("a very slow device stays at the least, and looks once whether a richer picture is any slower", () => {
  expect(run(new FramePace(3), 24, (step) => [900, 700, 600, 500][step] ?? 500).at(-1)).toBe(3);
  const steps = run(new FramePace(3), 120, (step) => [100, 80, 70, 58][step] ?? 58);
  expect(changes(steps)).toBeLessThanOrEqual(2);
  expect(steps.filter((step) => step === 3).length).toBeGreaterThan(110);
});

test("walking into a heavier room is not taken for a picture that makes no difference", () => {
  const pace = new FramePace(3);
  run(pace, 30, (step) => [200, 150, 110, 80][step] ?? 80);
  const heavier = run(pace, 60, (step) => [400, 300, 220, 160][step] ?? 160);
  expect(heavier).not.toContain(0);
  expect(heavier.at(-1)).toBe(3);
});

test("where the picture isn't what makes frames slow, it comes back whole and stays", () => {
  // A phone saving its battery shows thirty frames a second, whatever is in them.
  const steps = run(new FramePace(3), 240, () => 1000 / 30);
  expect(new Set(steps.slice(15))).toEqual(new Set([0]));
});

test("a hitch, a hidden tab or a first frame changes nothing", () => {
  const steps = run(new FramePace(3), 60, (_step, at) => (at % 1500 < 20 ? 400 : 12));
  expect(new Set(steps.slice(3))).toEqual(new Set([0]));
  const pace = new FramePace(3);
  for (let i = 0; i < 500; i++) pace.frame(i % 2 ? Number.NaN : 60_000);
  expect(pace.step).toBe(3);
});

test("where one step is quick and the next is slow, it tries ever less often instead of going back and forth", () => {
  // Quick at step 1 and slow at step 0, for ten minutes.
  const steps = run(new FramePace(3), 600, (step) => (step === 0 ? 45 : 8));
  const firstMinute = changes(steps.slice(0, 60)), lastFive = changes(steps.slice(300));
  expect(firstMinute).toBeLessThanOrEqual(8);
  expect(lastFive).toBeLessThanOrEqual(4);
  // Someone who walked out of the slow part gets the whole picture back.
  const pace = new FramePace(3);
  run(pace, 10, (step) => 60 - step * 8);
  expect(pace.step).toBe(3);
  expect(run(pace, 60, () => 8).at(-1)).toBe(0);
});

test("each walk starts with the least, with nothing learned from the last", () => {
  const pace = new FramePace(3);
  run(pace, 10, (step) => (step === 0 ? 45 : 8));
  expect(pace.step).toBe(1);
  pace.reset();
  expect(pace.step).toBe(3);
  expect(run(pace, 2, () => 8).at(-1)).toBe(0);
  // What is shown says so before the first frame, for whoever makes things ready for it.
  const detail = new WalkDetail();
  expect(detail.shown).toEqual(WALK_DETAIL.at(-1));
  expect(detail.frame(false, 1)).toEqual(WALK_DETAIL[0]);
  detail.begin();
  expect(detail.frame(true, 2)).toEqual(WALK_DETAIL.at(-1));
  expect(detail.shown).toEqual(WALK_DETAIL.at(-1));
});

test("every step down leaves out something and adds nothing back", () => {
  expect(WALK_DETAIL[0]).toEqual({ resolution: 1, corners: true, glow: true });
  for (let i = 1; i < WALK_DETAIL.length; i++) {
    const less = WALK_DETAIL[i]!, more = WALK_DETAIL[i - 1]!;
    expect(less).not.toEqual(more);
    expect(less.resolution).toBeLessThanOrEqual(more.resolution);
    expect(Number(less.corners)).toBeLessThanOrEqual(Number(more.corners));
    expect(Number(less.glow)).toBeLessThanOrEqual(Number(more.glow));
  }
});

test("outside a walk, or where someone asked for the best, nothing is left out however slow it is", () => {
  const detail = new WalkDetail();
  let at = 1;
  const slow = (adapts: boolean, frames: number) => { let last = WALK_DETAIL[0]!; for (let i = 0; i < frames; i++) last = detail.frame(adapts, (at += 40 + 80 * last.resolution)); return last; };
  expect(slow(false, 500)).toEqual(WALK_DETAIL[0]);
  expect(slow(true, 500)).toEqual(WALK_DETAIL.at(-1));
  expect(slow(false, 1)).toEqual(WALK_DETAIL[0]);
});

test("a view that rests between drawings is not taken for a slow one", () => {
  const detail = new WalkDetail();
  let at = 1, last = WALK_DETAIL[0]!;
  for (let i = 0; i < 500; i++) {
    last = detail.frame(true, (at += 250));
    detail.rest();
  }
  expect(last).toEqual(WALK_DETAIL.at(-1));
  // And it goes on from there once frames follow each other.
  for (let i = 0; i < 200; i++) last = detail.frame(true, (at += 16));
  expect(last).toEqual(WALK_DETAIL[0]);
});

test("only sustained stalls cut resolution below the starting picture, and fast frames restore detail", () => {
  const detail = new WalkDetail();
  let t = 1;
  const frame = (ms: number) => detail.frame(true, t += ms).resolution;
  for (let i = 0; i < 5; i++) expect(frame(250)).toBe(0.5);
  for (let i = 0; i < 20; i++) frame(250);
  expect(frame(250)).toBeCloseTo(1 / 3);
  for (let i = 0; i < 200; i++) frame(16);
  expect(frame(16)).toBe(1);
  detail.begin();
  expect(frame(16)).toBe(0.5);
});

test("a sustained stall cancels an upgrade that is still waiting for shaders", () => {
  const pace = new FramePace(3);
  const ready = jest.fn(() => false);
  for (let i = 0; i < 30; i++) pace.frame(16, ready);
  expect(ready).toHaveBeenCalledWith(2);
  for (let i = 0; i < 30; i++) pace.frame(250, ready);
  expect(pace.stalled).toBe(true);
  pace.frame(250, () => true);
  expect(pace.step).toBe(3);
  expect(run(pace, 30, () => 16).at(-1)).toBe(0);
});
