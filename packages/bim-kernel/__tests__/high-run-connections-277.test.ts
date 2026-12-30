/**
 * @jest-environment node
 *
 * A pipe that joins a run many floors above its own level (#277). Heights are
 * given above the run's level, and a fixed limit of 30,000 mm on that number
 * refused a tap 33 m up a stack drawn from Level 1. The height is now checked
 * against the building's levels.
 */
import { type Command } from "../src";
import { COPPER, CW, FT, K15Model, PVC, SAN } from "./k15-fixtures";

const STOREY = 3_300;
const HIGH = 33_000;

/** Twelve levels, L1 at 0 to L12 at 36.3 m. */
function tower(): K15Model {
  const m = new K15Model();
  for (let n = 2; n <= 12; n++) m.ok({ type: "create_level", levelId: `lvl-${n}`, name: `Level ${n}`, elevationMm: (n - 1) * STOREY });
  return m;
}
const main = (elevationMm: number, over: Partial<Extract<Command, { type: "route_run" }>> = {}): Extract<Command, { type: "route_run" }> => ({
  type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm, system: CW, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }], ...over,
});
const branch = (elevationMm?: number): Command => ({
  type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: COPPER(1), system: CW, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 10 * FT, y: 0 }, { x: 10 * FT, y: 6 * FT }], ...(elevationMm === undefined ? {} : { elevationMm }),
});

describe("route_run and the old 30,000 mm limit", () => {
  it.each([29_999, 30_000, 30_001, HIGH])("draws a main %i mm above its level and a branch off it, joined", (z) => {
    const m = tower();
    m.ok(main(z));
    m.ok(branch(z));
    expect(m.seg("main-s1").start.z).toBe(z);
    expect(m.segs("br-")[0]?.start.z).toBeCloseTo(z, 3);
    expect(m.takeoffsOn("main-s1")).toHaveLength(1);
  });

  it("takes a height at a point past the limit", () => {
    const m = tower();
    m.ok(main(1_000, { points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: HIGH }, { x: 10 * FT, y: 0, elevationMm: HIGH }] }));
    expect(Math.max(...m.segs("main-").map((s) => (m.head.elements[s.levelId] as { elevationMm: number }).elevationMm + s.end.z))).toBeCloseTo(HIGH, 0);
  });

  it("measures reach from the highest level: 30 m above it is taken, 1 mm more is not, and nothing changes", () => {
    const top = 11 * STOREY + 30_000;
    tower().ok(main(top));
    const m = tower();
    expect(m.refused(main(top + 1))).toMatch(/above Level 12, the highest level\. A run can go up to .* above it/);
    expect(m.segs()).toEqual([]);
    expect(m.refused(main(1_000, { points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0, elevationMm: 304_800 }] }))).toContain("Check the height and its unit");
  });

  it("does the same below the lowest level", () => {
    const m = tower();
    m.ok(main(-11 * STOREY - 30_000, { levelId: "lvl-12" }));
    expect(m.refused(main(-30_001, { idPrefix: "deep" }))).toContain("below Level 1, the lowest level");
  });

  it("keeps a single-level model at 30 m either way", () => {
    const m = new K15Model();
    m.ok(main(30_000));
    m.ok(main(-30_000, { idPrefix: "low" }));
    expect(m.refused(main(HIGH, { idPrefix: "high" }))).toContain("the highest level");
  });
});

describe("connect_into at the old limit", () => {
  const site = (z: number) => {
    const m = tower();
    m.ok(main(z, { size: PVC(4), system: SAN, pumped: true }));
    m.ok({ type: "route_run", idPrefix: "arm", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: z, system: SAN, pumped: true, points: [{ x: 10 * FT, y: 12 * FT }, { x: 10 * FT, y: 8 * FT }] });
    return m;
  };
  const join = (points?: { x: number; y: number; elevationMm?: number }[]): Command => ({
    type: "connect_into", idPrefix: "ci", pumped: true, into: "main-s1", from: [{ elementId: "arm-s1", port: "end" }], ...(points ? { points } : {}),
  });

  it.each([29_000, 30_000, HIGH])("joins a run %i mm up through drawn points", (z) => {
    const m = site(z);
    m.ok(join([{ x: 10 * FT, y: 4 * FT, elevationMm: z }]));
    expect(m.takeoffsOn("main-s1")).toHaveLength(1);
    expect(m.seg("arm-s1").links?.end).toBeDefined();
  });

  it("refuses a drawn height outside the building and leaves the ends open", () => {
    const m = site(HIGH);
    expect(m.refused(join([{ x: 10 * FT, y: 4 * FT, elevationMm: 100_000 }]))).toContain("the highest level");
    expect(m.takeoffsOn("main-s1")).toEqual([]);
  });
});

describe("change_elevation at the old limit", () => {
  it("moves a level run to 33 m, and not to 100 m", () => {
    const m = tower();
    m.ok(main(29_000));
    const to = (elevationMm: number): Command => ({ type: "change_elevation", idPrefix: "up", segmentId: "main-s1", fromMm: 10 * FT, elevationMm, style: "90" });
    expect(m.refused(to(100_000))).toContain("the highest level");
    m.ok(to(HIGH));
    expect(m.segs().some((s) => Math.abs(s.start.z - HIGH) < 1 && Math.abs(s.end.z - HIGH) < 1)).toBe(true);
  });
});
