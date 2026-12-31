// SPDX-License-Identifier: Apache-2.0
import { thermal, type OptimizePlacementSpec } from "../src";

const sample = (id: string, offset: number, speedMps: number) => ({
  supplyIds: [id], runId: id + "-hot", caseId: "hot",
  seats: [{ id: "chair", airC: 21, operativeC: 23, speedMps }],
  sensors: [{ id: "sensor", airC: 21 + offset }],
});
const a = sample("a", 0.9, 0.05), b = sample("b", 0.25, 0.15);
const spec = {
  maxBiasK: 1, maxSpeedMps: 0.25, toleranceK: 1, minSpacingMm: 900, minSensorDistanceMm: 500, diffuserCount: 1,
  supplies: [{ id: "b", xyzMm: [1000,0,2700], blockers: [] }, { id: "a", xyzMm: [0,0,2700], blockers: [] }],
  thermostats: [{ id: "sensor", xyzMm: [0,0,1200], blockers: [] }],
  seatIds: ["chair"], cases: [{ id: "hot", targetC: 23, weight: 1 }], runs: [b, a],
} as const satisfies OptimizePlacementSpec;

it("generates missing studies and never promotes a partial optimum", () => {
  expect(thermal.optimizePlacement({ ...spec, runs: [a] })).toMatchObject({
    status: "needs-runs", proposal: null, missing: [{ supplyIds: ["b"], caseIds: ["hot"] }],
  });
  const combined = { ...spec, diffuserCount: 2, runs: [{ ...a, supplyIds: ["b","a"] }] };
  expect(thermal.optimizePlacement(combined).feasiblePairs).toBe(1);
  expect(thermal.optimizePlacement({ ...combined, minSpacingMm: 1001 }).status).toBe("infeasible");
});

it("the lowest draft alone loses on bias, using matched air and operative readings", () => {
  expect(thermal.optimizePlacement(spec)).toMatchObject({
    status: "review", feasiblePairs: 2,
    proposal: { supplies: [{ id: "b" }], thermostat: { id: "sensor" }, worstFraction: 0.6,
      biases: [{ caseId: "hot", runId: "b-hot", biasK: 0.25 }] },
  });
  expect(thermal.optimizePlacement({ ...spec, minSensorDistanceMm: 1850 }).status).toBe("infeasible");
  expect(thermal.optimizePlacement({ ...spec, maxBiasK: 0 }).proposal).toBeNull();
  expect(thermal.optimizePlacement({ ...spec, maxSpeedMps: 0.06 }).proposal?.supplies[0]?.id).toBe("a");
  const ties = [sample("b",0,0),sample("a",0,0)];
  expect(thermal.optimizePlacement({ ...spec, maxBiasK: 0, runs: ties }).proposal?.supplies[0]?.id).toBe("a");
});

it("excludes blocked sites and enforces all seasons and seats", () => {
  const other = { ...b, caseId: "cold", runId: "b-cold", seats: [{ id: "chair", airC: 21, speedMps: 0.15, operativeC: 25 }] };
  const result = thermal.optimizePlacement({ ...spec,
    supplies: [spec.supplies[0], { ...spec.supplies[1], blockers: ["beam"] }],
    cases: [...spec.cases, { id: "cold", targetC: 23, weight: 1 }], runs: [b,other],
  });
  expect(result.status).toBe("infeasible");
  expect(result.excluded).toHaveLength(2);
  expect(result.missing).toEqual([]);
  expect(() => thermal.optimizePlacement({ ...spec, seatIds: ["chair","desk"] })).toThrow(/reading/);
});

it("rejects duplicate runs, bad units, typos and missing evidence", () => {
  for (const run of [{ ...a, runId: b.runId }, { ...a, supplyIds: ["x"] }, { ...a, sensors: [] },
    { ...a, sensors: [{ id: "sensor", airC: NaN }] }, { ...a, approve: true }]) {
    expect(() => thermal.optimizePlacement({ ...spec, runs: [run,b] })).toThrow();
  }
  expect(() => thermal.optimizePlacement({ ...spec, runs: [a, { ...a,runId:"other" }] })).toThrow(/one run/);
  expect(() => thermal.optimizePlacement({ ...spec, supplies: Array(9).fill(spec.supplies[0]) })).toThrow();
  const typo = { ...spec, maxBasK: 1 };
  expect(() => thermal.optimizePlacement(typo)).toThrow(/maxBasK/);
});

it("keeps identical decimal readings at zero bias without relaxing the limit", () => {
  for (const count of [6, 64]) {
    const seatIds = Array.from({ length: count }, (_, i) => "seat-" + i);
    const seats = seatIds.map(id => ({ id, airC: 20.1, operativeC: 23, speedMps: 0.1 }));
    const study = (airC: number) => thermal.optimizePlacement({
      ...spec, maxBiasK: 0, seatIds, supplies: [spec.supplies[1]],
      runs: [{ ...a, seats, sensors: [{ id: "sensor", airC }] }],
    });
    expect(study(20.1).proposal?.worstBiasK).toBe(0);
    expect(study(20.100000000000005).status).toBe("infeasible");
  }
});
