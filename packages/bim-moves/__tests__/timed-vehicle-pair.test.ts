/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { qty, type InUnit } from "@permitzip/bim-units";
import { checkTimedVehiclePair, type TimedVehicle, type TimedVehicleLeg } from "../src";

const mm = (n: number) => n as InUnit<"mm">;
const secs = (n: number) => n as InUnit<"s">;
const deg = (n: number) => n as InUnit<"deg">;
const straight = (length: number, speed = 1): TimedVehicleLeg =>
  ({ kind: "straight", lengthMm: mm(length), speed: qty("velocity", speed, "m/s") });
const wait = (duration: number): TimedVehicleLeg => ({ kind: "wait", durationS: secs(duration) });
const span = (lo: number, hi: number) => [mm(lo), mm(hi)] as const;
const box = (id: string) => ({ id, x: span(-1000, 1000), y: span(-500, 500), z: span(0, 1000) });
const drive = (id: string, x: number, y: number, heading = 0, start = 0, legs: TimedVehicleLeg[] = [straight(10000)]): TimedVehicle => ({
  id, pieces: [box(id)], start: { x: mm(x), y: mm(y), headingDeg: deg(heading) }, startS: secs(start), legs,
});
const parked = (a: TimedVehicle): TimedVehicle => ({ ...a, legs: [] });
const ab = (a: TimedVehicle, b: TimedVehicle) => [checkTimedVehiclePair(a, b), checkTimedVehiclePair(b, a)];

function blocked(a: TimedVehicle, b: TimedVehicle, at: number, pa = a.id, pb = b.id) {
  for (const [i, result] of ab(a, b).entries()) {
    expect(result).toMatchObject({ state: "blocked", a: i ? pb : pa, b: i ? pa : pb, gapMm: 0 });
    if (result.state !== "blocked") continue;
    const [lo, hi] = result.bracketS;
    expect(lo).toBeLessThanOrEqual(at);
    expect(hi).toBeGreaterThanOrEqual(at);
    expect(hi - lo).toBeLessThanOrEqual(0.001);
  }
}

function clear(a: TimedVehicle, b: TimedVehicle, gap: number, from: number, until = from, pa = a.id, pb = b.id) {
  for (const [i, result] of ab(a, b).entries()) {
    expect(result).toMatchObject({ state: "clear", a: i ? pb : pa, b: i ? pa : pb });
    if (result.state !== "clear") continue;
    expect(result.gapMm).toBeLessThanOrEqual(gap);
    expect(result.gapMm).toBeGreaterThan(gap - 1e-6);
    expect(result.whenS).toBeGreaterThanOrEqual(from - 1e-9);
    expect(result.whenS).toBeLessThanOrEqual(until + 1e-9);
  }
}

describe("two vehicles on one clock", () => {
  const a = drive("A", -5000, 0);
  const crossing = (d: number, delay = 0) => drive("B", 0, -d, 90, delay);

  it("measures the diagonal gap, then catches a 10 ms collision missed by both parked controls", () => {
    clear(a, crossing(8010), Math.sqrt(50), 6.505);
    const b = crossing(7990);
    blocked(a, b, 6.49);
    clear(a, parked(b), 6490, 3.5, 6.5);
    clear(parked(a), b, 3500, 6.49, 9.49);
  });

  it("counts a single instant of touch and refuses to pick a time inside a start window", () => {
    blocked(a, crossing(8010, -0.020), 6.49);
    blocked(a, crossing(8010, -0.010), 6.5);
    for (const result of ab(a, { ...crossing(8010), startS: [secs(-0.020), secs(0)] }))
      expect(result).toMatchObject({ state: "not-proven", reason: expect.stringMatching(/start/i) });
  });

  it("keeps the parked vehicle at either end of its schedule", () => {
    clear(a, crossing(8010, 5), 3500, 11.51, 14.51);
    blocked(a, drive("B", 0, 0, 90, 20), 3.5);
    blocked(parked(a), parked(drive("B", -3000, 0)), 0);
  });

  it("finds first contact at a reversal, in a wait, and with both vehicles reversing", () => {
    const fixed = parked(drive("B", 0, 0));
    blocked({ ...a, legs: [straight(3000), straight(-3000)] }, fixed, 3);
    blocked({ ...a, legs: [straight(0), wait(0), wait(10)] }, drive("B", 5000, 0, 180), 8);
    blocked(drive("A", 5000, 0, 0, 0, [straight(-10000)]), drive("B", -5000, 0, 180, 0, [straight(-10000)]), 4);
  });

  it("handles matching velocities, a faster leader, and a head-on meeting", () => {
    clear(a, drive("B", -5000, 1100), 100, 0, 10);
    blocked(a, drive("B", -5000, 1000), 0);
    clear(a, drive("B", -2000, 0, 0, 0, [straight(20000, 2)]), 1000, 0);
    blocked(a, drive("B", 5000, 0, 180), 4);
  });

  it("finds the closest corner on a moving path at a noncardinal heading", () => {
    // Relative velocity (-500, 500√3) is perpendicular to n = (√3/2, 1/2).
    // At 3.25 s, A's (+1000,+500) corner is 25 mm along n from B's (-1000,+500) corner.
    const h = Math.sqrt(3) / 2;
    const x = 1000 + 500 + 500 * h + 25 * h + 500 * 3.25;
    const y = 500 + 1000 * h - 250 + 25 / 2 - 1000 * h * 3.25;
    clear(drive("A", 0, 0), drive("B", x, y, 60), 25, 3.25);
  });

  it("combines height and plan distance and selects the correct pieces", () => {
    const b = { ...crossing(8010), pieces: [{ ...box("high"), z: span(1200, 1300) }, { ...box("low"), z: span(1005, 1100) }] };
    clear(a, b, Math.sqrt(75), 6.505, 6.505, "A", "low");
    clear(a, { ...b, start: crossing(7990).start }, 5, 6.49, 6.5, "A", "low");
    const nose = { ...box("nose"), x: span(1000, 2000), z: span(1000, 1500) };
    blocked({ ...a, pieces: [box("A"), nose] }, parked(drive("B", 0, 0)), 2, "nose");
  });

  it("subtracts a common world origin before projecting", () => {
    const site = 800_000_000;
    clear(drive("A", site - 5000, site), drive("B", site, site - 8010, 90), Math.sqrt(50), 6.505);
  });

  it("preserves gaps and contact times in a rotated axle frame, including equivalent headings", () => {
    const angle = 37 * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    const left = drive("A", -5000 * c, -5000 * s, 37 + 360 * 400000);
    const right = (d: number) => drive("B", d * s, -d * c, 127 - 360 * 400000);
    clear(left, right(8010), Math.sqrt(50), 6.505);
    blocked(left, right(7990), 6.49);
    blocked(left, right(8000), 6.5);
  });

  it("keeps a large clock origin out of the relative travel and includes waits", () => {
    const epoch = 900_000_000, legs = [wait(2.5), straight(10000, 2)];
    const left = drive("A", -5000, 0, 0, epoch, legs);
    const right = (d: number) => drive("B", 0, -d, 90, epoch, legs);
    clear(left, right(8010), Math.sqrt(50), epoch + 2.5 + 6.505 / 2);
    blocked(left, right(7990), epoch + 2.5 + 6.49 / 2);
  });

  it("distinguishes a 0.01 mm margin from exact grazing contact", () => {
    clear(a, drive("B", -5000, 1000.0101), 0.0101, 0, 10);
    blocked(a, drive("B", -5000, 1000), 0);
    clear(a, crossing(8000.02), Math.SQRT2 * 0.01, 6.50001);
    blocked(a, crossing(7999.98), 6.49998);
  });

  it("preserves the first translated piece for a clear tie but still picks a closer piece", () => {
    const upper = (id: string, ahead = 0) => ({ ...box(id), x: span(ahead, 2000 + ahead), z: span(2000, 3000) });
    const left = (ahead: number) => ({ ...parked(drive("A", 0, 0)), pieces: [box("a0"), upper("a1", ahead)] });
    const right = { ...parked(drive("B", 2001, 0)), pieces: [box("b0"), upper("b1")] };
    clear(left(0), right, 1, 0, 0, "a0", "b0");
    clear(left(0.001), right, 0.999, 0, 0, "a1", "b1");
  });

  it("breaks ties by piece order when translated copies have different rounding bounds", () => {
    // Both pairs close the same 3 m gap. Moving the upper piece 0.01 mm
    // forward instead makes it arrive 10 microseconds earlier, no longer a tie.
    const upper = (id: string, ahead = 0) => ({ ...box(id), x: span(ahead, 2000 + ahead), z: span(2000, 3000) });
    const left = (ahead: number) => ({ ...a, pieces: [box("a0"), upper("a1", ahead)] });
    const right = { ...parked(drive("B", 0, 0)), pieces: [box("b0"), upper("b1")] };
    blocked(left(0), right, 3, "a0", "b0");
    blocked(left(0.01), right, 2.99999, "a1", "b1");
  });

  it("keeps the same witness when simultaneous pairs tie in opposite piece orders", () => {
    const high = (id: string) => ({ ...box(id), z: span(2000, 3000) });
    const left = { ...parked(a), pieces: [box("a0"), high("a1")] };
    const right = (x: number) => ({ ...parked(drive("B", x, 0)), pieces: [high("b0"), box("b1")] });
    blocked(left, right(-5000), 0, "a0", "b1");
    clear(left, right(0), 3000, 0, 0, "a0", "b1");
  });

  it("keeps the same tied pair when both vehicles have the same ID", () => {
    const high = (id: string) => ({ ...box(id), z: span(2000, 3000) });
    const left = { ...a, pieces: [box("a1"), high("a2")] };
    const right = (y: number) => ({ ...parked(drive("A", 0, y)), pieces: [high("b1"), box("b2")] });
    blocked(left, right(0), 3, "a1", "b2");
    clear(left, right(2000), 1000, 3, 7, "a1", "b2");
    // Even comparing the piece names alone cannot distinguish these placements.
    const copy = { ...right(0), pieces: [high("a1"), box("a2")] };
    blocked(left, copy, 3, "a1", "a2");
  });

  it("refuses unsupported arcs, bad speeds, missing boxes and malformed spans even after a known straight", () => {
    const missing = straight(100);
    Reflect.deleteProperty(missing, "speed");
    const arc: TimedVehicleLeg = { kind: "arc", radiusMm: mm(2000), deg: deg(45), side: "left", speed: qty("velocity", 1, "m/s") };
    for (const leg of [arc, missing, straight(1, 0), straight(0, -1), wait(-1)])
      for (const result of ab(a, { ...crossing(7990), legs: [straight(10000), leg] }))
        expect(result).toMatchObject({ state: "not-proven", reason: expect.stringMatching(leg === arc ? /arc/i : /speed|wait/i) });
    for (const pieces of [[], [box("a"), box("a")], [{ ...box("bad"), x: span(0, 0) }]])
      expect(checkTimedVehiclePair(a, { ...crossing(8010), pieces }).state).toBe("not-proven");
  });
});

describe("clock input boundary", () => {
  const a = drive("a", 0, 0);
  const b = drive("b", 0, 3000);
  test("even a singleton start range is not an authored timestamp", () => {
    expect(checkTimedVehiclePair(a, { ...b, startS: [secs(0), secs(0)] }).state).toBe("not-proven");
  });
  test("don't run accessors or accept hidden declarations", () => {
    let reads = 0;
    const getter = { ...a, get start() { reads++; return a.start; } };
    expect(checkTimedVehiclePair(getter, b).state).toBe("not-proven");
    expect(reads).toBe(0);
    const hidden = { ...a, legs: a.legs.map(leg => ({ ...leg })) };
    Object.defineProperty(hidden.legs[0]!, "clockOverride", { value: 3 });
    expect(checkTimedVehiclePair(hidden, b).state).toBe("not-proven");
  });
  test("missing vehicle identity and unknown trajectory fields refuse", () => {
    expect(checkTimedVehiclePair({ ...a, id: "" }, b).state).toBe("not-proven");
    const extra = { ...a, start: { ...a.start, rotationRate: 1 } };
    expect(checkTimedVehiclePair(extra, b).state).toBe("not-proven");
  });
});
