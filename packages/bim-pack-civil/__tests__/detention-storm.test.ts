/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { PackSet, runPackCalc } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "../src";
import { runDesignStorm } from "../src/design-storm";
import { DETENTION_ROUTING_EXAMPLE, detentionRoutingInput, runDetentionRouting, tr55RunoffDepthIn, tr55StormHydrograph } from "../src/detention";

const { rainfall_in: _burst, ...pond } = DETENTION_ROUTING_EXAMPLE;
const run = (raw: Record<string, unknown>) => runDetentionRouting(detentionRoutingInput.parse(raw));
const blocksOf = (stepMin: number, depths: readonly number[]) => depths.map((depth_in, i) => ({ start_min: i * stepMin, end_min: (i + 1) * stepMin, depth_in }));
const stormOf = (stepMin: number, depths: readonly number[]) => blocksOf(stepMin, depths).map((b) => ({ startMin: b.start_min, endMin: b.end_min, depthIn: b.depth_in }));
const set = PackSet.create([CIVIL_PACK]);
const refusal = (raw: Record<string, unknown>): string => {
  const r = runPackCalc(set, { calc: "civil.detention_routing", inputs: raw });
  return r.ok ? "RAN" : r.reason;
};

/** Rain over the 1.5 acre sample site, 10-year, 24-hour. */
const site = {
  area_acres: 1.5,
  curve_number: 83,
  tc_min: 10,
  basin: { kind: "pond", stages: [{ stage_ft: 94, area_ft2: 2800 }, { stage_ft: 96.5, area_ft2: 5600 }, { stage_ft: 98.5, area_ft2: 7800 }] },
  outlets: [{ kind: "orifice_circular", invert_ft: 94, diameter_ft: 0.67 }, { kind: "weir_rectangular", crest_ft: 97.2, length_ft: 4 }],
};
const day = { duration_min: 1440, return_period_yr: 10 };

describe("a storm that falls over time", () => {
  it("matches the flood hydrograph published in NEH 630 Chapter 16, Example 16-1", () => {
    // Table 16-3, accumulated rainfall every 0.3 h, and Table 16-4(d), flow every 0.3 h.
    const accumulated = [0, 0.37, 0.87, 1.4, 1.89, 2.24, 2.48, 2.63, 2.7, 2.7, 2.7, 2.71, 2.77, 2.91, 3.2, 3.62, 4.08, 4.43, 4.7, 4.9, 5];
    const published = [0, 0, 17, 90, 275, 590, 978, 1334, 1566, 1629, 1528, 1310, 1056, 842, 730, 769, 989, 1358, 1783, 2142, 2346, 2356, 2179, 1863, 1494, 1144, 845, 611, 441, 320, 232, 168, 122, 89, 65, 47, 34, 25, 17, 11, 7, 4, 2, 1];
    const flood = tr55StormHydrograph(4.6 * 640, 85, 2.3 * 60, stormOf(18, accumulated.slice(1).map((p, i) => p - accumulated[i]!)));
    expect(flood.dtMin).toBe(18);
    expect(flood.timeToPeakMin / 60).toBeCloseTo(6.3, 9);
    expect(Math.abs(flood.peakCfs / 2356 - 1)).toBeLessThan(0.01);
    // The handbook rounds each runoff step to 0.01 in and reads its unit hydrograph off a plot, so a few cfs apart is expected.
    published.forEach((cfs, i) => expect(Math.abs((flood.points[i]?.flowCfs ?? 0) - cfs)).toBeLessThan(12));
  });

  it("splits the same rain into a lower peak, with the same runoff volume", () => {
    const together = run({ ...pond, storm: { blocks: blocksOf(5, [2]) } });
    const apart = run({ ...pond, storm: { blocks: blocksOf(5, [1, ...Array<number>(11).fill(0), 1]) } });
    expect(apart.detail.routing.peakInflowCfs).toBeLessThan(together.detail.routing.peakInflowCfs);
    expect(apart.detail.routing.inflowVolumeFt3).toBeCloseTo(together.detail.routing.inflowVolumeFt3, 6);
    expect(apart.detail.routing.volumeBalanceResidualFt3).toBeCloseTo(0, 6);
  });

  it("takes runoff from the rain so far, so an early block can all soak in and a later one of the same depth run off", () => {
    // CN 83: S = 2.0482 in and Ia = 0.4096 in. 0.4 in runs off nothing. 0.8 in runs off (0.3904^2) / (0.3904 + 2.0482) = 0.06249 in.
    const flood = tr55StormHydrograph(1, 83, 30, stormOf(3, [0.4, 0.4]), 3);
    expect(flood.points[1]?.flowCfs).toBe(0);
    expect(flood.points[2]?.flowCfs).toBeGreaterThan(0);
    expect((flood.volumeFt3 * 12) / 43560).toBeCloseTo(0.06249, 4);
  });

  it("gives the single burst's own answer for one block as long as the routing step", () => {
    const burst = run({ ...pond, rainfall_in: 4.5, dt_min: 3 }).detail.routing;
    const block = run({ ...pond, storm: { blocks: blocksOf(3, [4.5]) }, dt_min: 3 }).detail.routing;
    for (const key of ["peakInflowCfs", "peakOutflowCfs", "peakStageFt", "maxStorageFt3", "inflowVolumeFt3"] as const) expect(block[key]).toBeCloseTo(burst[key], 8);
  });

  it("keeps the sample site's runoff volume and stays under the rain falling on it", () => {
    const timed = run({ ...site, storm: day });
    const burst = run({ ...site, rainfall_in: runDesignStorm({ duration_min: 1440, return_period_yr: 10 }).detail.totalDepthIn });
    expect(timed.detail.routing.inflowVolumeFt3).toBeCloseTo(burst.detail.routing.inflowVolumeFt3, 5);
    // The wettest 5 minutes are 6.10 in/h. All of it running off 1.5 acres at once is 6.10 x 1.5 x 1.00833 = 9.23 cfs.
    expect(timed.detail.routing.peakInflowCfs).toBeLessThan(9.23);
    expect(burst.detail.routing.peakInflowCfs).toBeGreaterThan(9.23);
    expect(timed.detail.routing.maxStorageFt3).toBeLessThan(burst.detail.routing.maxStorageFt3);
  });

  it("takes the storm's own inputs or its blocks alike", () => {
    const blocks = runDesignStorm({ duration_min: 120, return_period_yr: 10 }).detail.blocks.map((b) => ({ start_min: b.startMin, end_min: b.endMin, depth_in: b.depthIn }));
    const own = run({ ...pond, storm: { duration_min: 120, return_period_yr: 10 } });
    expect(run({ ...pond, storm: { blocks } }).detail.routing).toEqual(own.detail.routing);
    expect(own.issues).toEqual([expect.objectContaining({ severity: "info", message: expect.stringContaining("synthetic table") })]);
  });
});

describe("the time step", () => {
  it("is the longest that divides a block evenly and is no longer than 0.133 Tc", () => {
    const step = (tcMin: number, blockMin: number) => tr55StormHydrograph(1, 80, tcMin, stormOf(blockMin, [1, 1])).dtMin;
    expect(step(10, 5)).toBe(1.25); // 1.33 min at most, so 5 / 4
    expect(step(60, 5)).toBe(5); // 7.98 min at most, so the whole block
    expect(step(60, 15)).toBe(7.5);
  });

  it.each([0.7, 1, 4, 7])("keeps all the rain when a %s-minute step doesn't divide a 5-minute block", (dt) => {
    const depths = [0.3, 1.1, 0.2, 0.9];
    const flood = tr55StormHydrograph(2, 90, 45, stormOf(5, depths), dt);
    const area = flood.points.slice(1).reduce((v, p, i) => v + ((p.flowCfs + flood.points[i]!.flowCfs) / 2) * dt * 60, 0);
    expect(area).toBeCloseTo((2 * 43560 * tr55RunoffDepthIn(2.5, 90).runoffDepthIn) / 12, 6);
  });

  it("warns when the given step is too long for the unit hydrograph's shape", () => {
    // 0.25 Tp, with Tp = 1.5 + 0.6 x 15 = 10.5 min for a 3-minute step and 9.5 min for a 1-minute one.
    const issues = (dt_min: number) => run({ ...pond, storm: { blocks: blocksOf(5, [1, 1]) }, dt_min }).issues;
    expect(issues(1)).toEqual([]);
    expect(issues(3)).toEqual([expect.objectContaining({ severity: "warning", message: expect.stringContaining("0.25") })]);
  });

  it("checks the response duration even when the rain fits in one step", () => {
    const tiny = { ...pond, tc_min: 120, dt_min: 0.01 };
    expect(refusal({ ...tiny, storm: { blocks: blocksOf(0.01, [1]) } })).toMatch(/unit hydrograph.*longer dt_min/);
    expect(refusal({ ...tiny, rainfall_in: 1 })).toMatch(/unit hydrograph.*longer dt_min/);
  });

  it("refuses a storm cut into more steps than it can route", () => {
    expect(refusal({ ...pond, storm: day, dt_min: 0.01 })).toMatch(/144000 steps.*longer dt_min/);
  });
});

/** What rainfall_in gave for the calc's example before a storm could be timed. */
const BURST = { peakIn: 31.25408349930836, peakOut: 3.8080944755752393, stage: 93.47897356902303, storage: 21750.49925767162 };

describe("saying which rain was used", () => {
  it("labels a single burst, and leaves its numbers alone", () => {
    const burst = run({ ...pond, rainfall_in: 4.5 });
    expect(burst.steps.find((s) => s.label === "SCS inflow hydrograph")?.detail).toMatch(/single burst/i);
    expect(burst.values.find((v) => v.key === "peak_inflow_cfs")).toMatchObject({ label: "Peak inflow, single burst", value: expect.closeTo(BURST.peakIn, 9) });
    expect(burst.detail.routing).toMatchObject({ peakOutflowCfs: expect.closeTo(BURST.peakOut, 9), peakStageFt: expect.closeTo(BURST.stage, 9), maxStorageFt3: expect.closeTo(BURST.storage, 6) });
    expect(burst.detail.rain).toEqual({ pattern: "single_burst" });
  });

  it("labels a timed storm with its blocks and step", () => {
    const timed = run({ ...pond, storm: day });
    expect(timed.steps.find((s) => s.label === "SCS inflow hydrograph")?.detail).toMatch(/timed storm.*288 blocks of 5 min over 1440 min/i);
    expect(timed.values.find((v) => v.key === "peak_inflow_cfs")?.label).toBe("Peak inflow, timed storm");
    expect(timed.values.find((v) => v.key === "peak_outflow_cfs")?.label).toBe("Peak routed outflow, timed storm");
    expect(timed.detail.rain).toEqual({ pattern: "timed_storm", durationMin: 1440, blockMin: 5, blockCount: 288 });
  });
});

describe("refusing a storm by name", () => {
  const blocks = blocksOf(5, [0.2, 0.4, 0.1]);
  const withBlock = (at: number, change: object) => ({ ...pond, storm: { blocks: blocks.map((b, i) => (i === at ? { ...b, ...change } : b)) } });

  it("runs the storm the refusals below are made from", () => expect(refusal({ ...pond, storm: { blocks } })).toBe("RAN"));

  it("takes blocks whose times were rounded, and still refuses a real difference in length", () => {
    // A two-hour storm in thirds of ten minutes, typed to four decimals: lengths of 3.3333 and 3.3334 min.
    const typed = (i: number) => Number(((i * 10) / 3).toFixed(4));
    const rounded = Array.from({ length: 36 }, (_, i) => ({ start_min: typed(i), end_min: typed(i + 1), depth_in: i === 18 ? 0.8 : 0.05 }));
    const exact = rounded.map((b, i) => ({ ...b, start_min: (i * 10) / 3, end_min: ((i + 1) * 10) / 3 }));
    const [a, b] = [rounded, exact].map((given) => run({ ...pond, storm: { blocks: given } }));
    expect(a!.detail.hydrograph.peakCfs).toBeCloseTo(b!.detail.hydrograph.peakCfs, 9);
    expect(a!.steps.find((s) => s.label === "SCS inflow hydrograph")?.detail).toContain("36 blocks of 3.3333 min over 120 min");
    const uneven = rounded.map((block, i) => (i === 35 ? { ...block, end_min: 120.01 } : block));
    expect(refusal({ ...pond, storm: { blocks: uneven } })).toMatch(/block 36 is 3\.3433 min long, but block 1 is 3\.3333 min/);
  });

  it.each([
    ["storm and rainfall_in together", { ...DETENTION_ROUTING_EXAMPLE, storm: { blocks } }, /give either storm or rainfall_in, not both/],
    ["neither", { ...pond }, /give storm or rainfall_in/],
    ["a gap", withBlock(1, { start_min: 6, end_min: 11 }), /block 2 starts at 6 min, but block 1 ends at 5 min/],
    ["an overlap", withBlock(1, { start_min: 4 }), /block 2 starts at 4 min, but block 1 ends at 5 min/],
    ["an uneven block", withBlock(2, { end_min: 20 }), /block 3 is 10 min long, but block 1 is 5 min/],
    ["a late start", { ...pond, storm: { blocks: blocks.slice(1) } }, /block 1 starts at 5 min, not 0/],
    ["a block with no length", withBlock(0, { end_min: 0 }), /block 1 ends at 0 min, which isn't after it starts/],
    ["negative rain", withBlock(1, { depth_in: -0.4 }), /block 2 has a depth of -0.4 in/],
    ["no rain", { ...pond, storm: { blocks: blocksOf(5, [0, 0]) } }, /no rain/],
    ["blocks and storm inputs together", { ...pond, storm: { blocks, duration_min: 15 } }, /storm: give either blocks or duration_min/],
    ["an empty storm", { ...pond, storm: {} }, /storm: give either blocks or duration_min/],
    ["a storm with no rainfall", { ...pond, storm: { duration_min: 60 } }, /storm: give either return_period_yr or depths/],
  ])("refuses %s", (_name, raw, reason) => expect(refusal(raw)).toMatch(reason));
});
