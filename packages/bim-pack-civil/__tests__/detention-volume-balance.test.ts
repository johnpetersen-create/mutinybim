/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { PackSet, runPackCalc } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "../src";
import { DETENTION_ROUTING_EXAMPLE, DetentionRoutingUnsupportedError, routeDetentionBasin, type DetentionRoutingInput } from "../src/detention";

const basin = { kind: "pond", method: "average_end_area", stages: [{ stageFt: 0, areaFt2: 10 }, { stageFt: 2, areaFt2: 10 }], subdivisions: 32 } as const;
const route = (seconds: number, initialStageFt: number, flowCfs: number, crestFt: number, steps = 1): DetentionRoutingInput => ({
  basin, initialStageFt, draindownSteps: 0,
  outlets: [{ kind: "weir_rectangular", lengthFt: 2, cw: 3, crestFt }],
  inflow: Array.from({ length: steps + 1 }, (_, i) => ({ timeMin: i * seconds / 60, flowCfs })),
});

test.each([5, 10, 30, 60])("refuses under-resolved %s second drain instead of releasing more than 20 ft³", seconds => {
  expect(() => routeDetentionBasin(route(seconds, 2, 0, 0))).toThrow(/below.*storage.indication|under.resolved/i);
});

test("zero modeled storage cannot discharge through an outlet below the table floor", () => {
  try {
    routeDetentionBasin(route(60, 0, 0, -0.5));
    throw new Error("Expected refusal");
  } catch (error) {
    expect(error).toBeInstanceOf(DetentionRoutingUnsupportedError);
    expect(error).toMatchObject({ code: "below-storage-table", timeMin: 0 });
  }
});

test("above-table storage refuses rather than inventing overflow or a hidden continuation state", () => {
  try {
    routeDetentionBasin(route(60, 0, 1, 2));
    throw new Error("Expected refusal");
  } catch (error) {
    expect(error).toBeInstanceOf(DetentionRoutingUnsupportedError);
    expect(error).toMatchObject({ code: "above-storage-table", timeMin: 1 });
    expect((error as Error).message).toMatch(/storage capacity/i);
  }
  const scenario: DetentionRoutingInput = {
    basin: { kind: "custom_table", table: [{ stageFt: 0, storageFt3: 0 }, { stageFt: 1, storageFt3: 20 }] },
    outlets: [{ kind: "weir_rectangular", lengthFt: 0.1, cw: 1, crestFt: 0 }],
    inflow: [{ timeMin: 0, flowCfs: 1 }, { timeMin: 1, flowCfs: 0 }, { timeMin: 2, flowCfs: 0 }],
    draindownSteps: 0,
  };
  expect(() => routeDetentionBasin(scenario)).toThrow(/above.*storage.indication|storage capacity/i);
  const resumed = routeDetentionBasin({ ...scenario, initialStageFt: 1, inflow: [{ timeMin: 1, flowCfs: 0 }, { timeMin: 2, flowCfs: 0 }] });
  expect(resumed.endingStorageFt3).toBeCloseTo(14.782608695652174);
});

test.each([0.1, 0.5, 1, 2])("in-domain %s second step conserves initial inventory and reports signed closure", seconds => {
  const r = routeDetentionBasin(route(seconds, 2, 0, 0));
  expect(r.initialStorageFt3).toBe(20);
  expect(r.volumeBalanceResidualFt3).toBeCloseTo(0, 10);
  expect(r.volumeBalanceErrorPct).toBeCloseTo(0, 10);
  expect(r.outflowVolumeFt3 + r.endingStorageFt3).toBeCloseTo(20, 10);
  expect(r.overflowWarning).toBe(false);
});

test("fine drain, genuinely empty and stored static controls preserve closure", () => {
  for (const input of [route(0.1, 2, 0, 0, 600), route(60, 0, 0, 0), route(60, 2, 0, 2), route(60, 0, 1 / 3, 2)]) {
    const result = routeDetentionBasin(input);
    const aggregateFromSeries = result.series.slice(1).reduce((v, p, i) => v + (p.outflowCfs + result.series[i]!.outflowCfs) / 2 * (p.timeMin - result.series[i]!.timeMin) * 60, 0);
    expect(result.outflowVolumeFt3).toBeCloseTo(aggregateFromSeries, 8);
    expect(result.initialStorageFt3 + result.inflowVolumeFt3 - result.outflowVolumeFt3 - result.endingStorageFt3).toBeCloseTo(0, 8);
    expect(result.volumeBalanceResidualFt3).toBeCloseTo(0, 8);
  }
});

const timeInput: DetentionRoutingInput = {
  basin: { kind: "custom_table", table: [{ stageFt: 0, storageFt3: 0 }, { stageFt: 1, storageFt3: 1000 }] },
  outlets: [{ kind: "weir_rectangular", lengthFt: 2, cw: 3, crestFt: 2 }],
  draindownSteps: 0,
  inflow: [{ timeMin: 0, flowCfs: 1 }, { timeMin: 1, flowCfs: 1 }, { timeMin: 2, flowCfs: 1 }],
};
test.each([[0, 1, 3], [0, 1, 1], [0, 1, 0], [0, 1, NaN]])("invalid fixed-grid timestamps %p refuse", (...times) => {
  expect(() => routeDetentionBasin({ ...timeInput, inflow: times.map(timeMin => ({ timeMin, flowCfs: 1 })) })).toThrow(/time|grid/i);
});

test("explicit step mismatch refuses; regular 0, 1, 2 and floating grid conserve displayed interval", () => {
  expect(() => routeDetentionBasin({ ...timeInput, dtMin: 0.5 })).toThrow(/time|grid/i);
  const regular = routeDetentionBasin(timeInput);
  expect(regular.inflowVolumeFt3).toBe(120);
  const fractional = routeDetentionBasin({ ...timeInput, dtMin: 0.1, inflow: Array.from({ length: 4 }, (_, i) => ({ timeMin: i * 0.1, flowCfs: 1 })) });
  expect(fractional.inflowVolumeFt3).toBeCloseTo(18);
});

test("in-domain restart reconstructs the same state from the published interpolated stage", () => {
  const input = route(0.5, 1.93, 0, 0, 2);
  const uninterrupted = routeDetentionBasin(input);
  const checkpoint = uninterrupted.series[1]!;
  const resumed = routeDetentionBasin({ ...input, initialStageFt: checkpoint.stageFt, inflow: input.inflow.slice(1) });
  expect(resumed.series[0]?.storageFt3).toBeCloseTo(checkpoint.storageFt3, 10);
  expect(resumed.series[0]?.outflowCfs).toBeCloseTo(checkpoint.outflowCfs, 10);
  expect(resumed.endingStorageFt3).toBeCloseTo(uninterrupted.endingStorageFt3, 10);
  expect(resumed.series[1]?.outflowCfs).toBeCloseTo(uninterrupted.series[2]!.outflowCfs, 10);
});

test.each([-1, 2.01, NaN, Infinity])("initial stage %p outside the represented storage refuses", initialStageFt => {
  expect(() => routeDetentionBasin({ ...route(1, 0, 0, 0), initialStageFt })).toThrow(/initial stage/i);
});

test("registered detention calc refuses an above-table route and retains in-domain example", () => {
  const set = PackSet.create([CIVIL_PACK]);
  const good = runPackCalc(set, { calc: "civil.detention_routing", inputs: DETENTION_ROUTING_EXAMPLE });
  expect(good.ok).toBe(true);
  if (good.ok) expect(good.run.values).toEqual(expect.arrayContaining([expect.objectContaining({ key: "volume_balance_residual_ft3", value: expect.closeTo(0, 8) })]));
  const invalid = runPackCalc(set, { calc: "civil.detention_routing", inputs: {
    ...DETENTION_ROUTING_EXAMPLE,
    basin: { kind: "pond", stages: [{ stage_ft: 0, area_ft2: 1 }, { stage_ft: 1, area_ft2: 1 }] },
    outlets: [{ kind: "weir_rectangular", crest_ft: 2, length_ft: 1 }],
  } });
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) expect(invalid.reason).toMatch(/above.*storage.indication|storage capacity/i);
});

test.each([0.5, 0.37])("a chamber with impermeable bedding (%s ft) routes only inside the barrels", stoneDepthBelowFt => {
  const input = {
    basin: { kind: "underground_chambers", count: 8, diameterFt: 4, lengthFt: 200, invertFt: 90,
      stoneVoidRatio: 0, stoneDepthBelowFt },
    outlets: [{ kind: "orifice_circular", diameterFt: 0.25, invertFt: 90 }],
    inflow: [{ timeMin: 0, flowCfs: 0 }, { timeMin: 1, flowCfs: 2 }, { timeMin: 2, flowCfs: 0 }],
    draindownSteps: 0,
  } as const;
  const result = routeDetentionBasin(input);
  expect(result.stageTable[0]).toMatchObject({ stageFt: 90, storageFt3: 0, outflowCfs: 0 });
  expect(result.stageTable.at(-1)?.storageFt3).toBeCloseTo(8 * Math.PI * 4 * 200, 6);
  expect(result.endingStorageFt3 + result.outflowVolumeFt3).toBeCloseTo(120, 8);
  expect(result.peakStageFt).toBeGreaterThan(90);
  expect(result.peakStageFt).toBeLessThan(94);
  expect(() => routeDetentionBasin({ ...input, outlets: [{ ...input.outlets[0], invertFt: 89 }] })).toThrow(/zero modeled storage/);
});
