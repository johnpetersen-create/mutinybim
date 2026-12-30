// SPDX-License-Identifier: Apache-2.0
import { rankReturnSites, type RankReturnSitesSpec } from "../src/airflow/return-sites";
const site = (id: string, flowM3s: number): RankReturnSitesSpec["sites"][number] => ({
  id, xyzMm: [0,0,2600], blockers: [], cases: { summer: { runId: id, supplyM3s: 1, supplyPpm: 400, occupiedPpm: 800,
    outlets: [{ flowM3s, ppm: 1000 }, { flowM3s: 0.75, ppm: 800 }] } },
});
const data: RankReturnSitesSpec = {
  caseIds: ["summer"], minimumEffectiveness: 1, maxImbalanceFraction: 0.01, sites: [site("a",0.25),site("b",0.5)],
};
it("mixes outlets by flow and rejects imbalance or missing cases", () => {
  const result = rankReturnSites(data);
  expect(result.proposal).toBe("a");
  expect(result.ranked[0]?.worst).toBeCloseTo(1.125);
  expect(result.excluded).toHaveLength(1);
  expect(rankReturnSites({ ...data, caseIds: ["winter"] }).proposal).toBeNull();
});

it("rejects sparse case IDs instead of ranking an empty series at infinity", () => {
  expect(() => rankReturnSites({ ...data, caseIds: new Array<string>(1) })).toThrow(/distinct cases/);
});

it("keeps both flow imbalance boundaries and excludes values outside them", () => {
  const sites = [site("upper", 0.26), site("lower", 0.24), site("high", 0.26001), site("low", 0.23999)];
  const r = rankReturnSites({ ...data, sites });
  expect(r.ranked.map(s => s.id)).toEqual(["upper","lower"]);
  expect(r.ranked[0]?.cases[0]?.returnPpm).toBeCloseTo(860 / 1.01, 10);
  expect(r.excluded.map(s => s.id)).toEqual(["high","low"]);
});

it("excludes a missing outlet without silently mixing only the known flow", () => {
  const outlets = new Array<{ flowM3s: number; ppm: number }>(2);
  outlets[0] = { flowM3s: 1, ppm: 900 };
  const summer = { runId: "x", supplyM3s: 1, supplyPpm: 400, occupiedPpm: 800, outlets };
  const r = rankReturnSites({ ...data, sites: [{ ...site("A", 0.25), cases: { summer } }] });
  expect(r.proposal).toBeNull();
  expect(r.excluded[0]?.reasons).toContain("Check tracer inputs for summer");
});
