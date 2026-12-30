// SPDX-License-Identifier: Apache-2.0
import { rankThermostats, type RankThermostatsSpec } from "../src/airflow/thermostat-sites";
const data: RankThermostatsSpec = {
  maxBiasK: 1, cases: [{ id: "a", occupiedC: 22, weight: 3, runId: "hot" }, { id: "b", occupiedC: 22, weight: 1, runId: "cold" }],
  sites: [
    { id: "bad", xyzMm: [1,0,0], blockers: [], readingsC: { a: 22 } },
    { id: "sun", xyzMm: [2,0,0], blockers: ["sun"], readingsC: { a: 22, b: 22 } },
    { id: "west", xyzMm: [3,0,0], blockers: [], readingsC: { a: 21, b: 23 } },
    { id: "east", xyzMm: [4,0,0], blockers: [], readingsC: { a: 22, b: 21 } },
  ],
};
it("does not cancel opposing biases or silently drop missing measurements", () => {
  const result = rankThermostats(data);
  expect(result.proposedSite).toBe("east");
  expect(result.excluded).toHaveLength(2);
  expect(result.ranked[0]?.rmsK).toBe(0.5);
  expect(rankThermostats({ ...data, maxBiasK: 0.4 }).proposedSite).toBeNull();
});

it("rejects a sparse case list before computing zero total weight", () => {
  const cases = new Array<RankThermostatsSpec["cases"][number]>(1);
  expect(() => rankThermostats({ ...data, cases })).toThrow(/distinct cases/);
});

it("keeps tiny positive weights in the RMS tie break", () => {
  const cases = data.cases.map(c => ({ ...c, weight: Number.MIN_VALUE }));
  const mount = (id: string, b: number) => ({ id, xyzMm: [0,0,1] as const, blockers: [], readingsC: { a: 22.5, b } });
  const result = rankThermostats({ ...data, cases, sites: [mount("A",22.5), mount("B",22)] });
  expect(result.proposedSite).toBe("B");
  expect(result.ranked[0]?.rmsK).toBeCloseTo(0.5 / Math.sqrt(2), 12);
  expect(result.ranked[1]?.rmsK).toBeCloseTo(0.5, 12);
});

it("keeps an inclusive decimal temperature limit without admitting a larger deviation", () => {
  const mount = (id: string, a: number) => ({ id, xyzMm: [0,0,1] as const, blockers: [], readingsC: { a, b: 21.9 } });
  const result = rankThermostats({ ...data, maxBiasK: 0.1, sites: [mount("A",22.1), mount("B",22.10001)] });
  expect(result.proposedSite).toBe("A");
  expect(result.excluded.map(s => s.id)).toEqual(["B"]);
});
