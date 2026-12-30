// SPDX-License-Identifier: Apache-2.0
import { thermal, type RankReturnSitesSpec } from "../src";

const valid: RankReturnSitesSpec = {
  minimumEffectiveness: 1, maxImbalanceFraction: 0.1, caseIds: ["r"],
  sites: [{ id: "Z", xyzMm: [0,0,1], blockers: [], cases: {
    r: { runId: "peak", supplyM3s: 1, supplyPpm: 400, occupiedPpm: 800, outlets: [{ flowM3s: 1, ppm: 900 }] },
  } }],
};

it("refuses a typo-only rankReturnSites spec by naming the unknown option", () => {
  const typo = { minimumEffectivenes: 1 } as unknown as RankReturnSitesSpec;
  expect(() => thermal.rankReturnSites(typo)).toThrow(/minimumEffectivenes.*minimumEffectiveness/);
});

it("checks nested rankReturnSites options in a variable", () => {
  const sites = valid.sites.map(row => ({ ...row, blokcers: 1 }));
  expect(() => thermal.rankReturnSites({ ...valid, sites })).toThrow(/blokcers.*blockers/);
});

it("excludes rankReturnSites with missing coordinates", () => {
  const xyzMm = new Array<number>(3) as [number,number,number];
  const sites = valid.sites.map(row => ({ ...row, xyzMm }));
  expect(thermal.rankReturnSites({ ...valid, sites }).proposal).toBeNull();
});

it("uses deterministic code unit order for rankReturnSites ties", () => {
  const sites = valid.sites.flatMap(row => [{ ...row, id: "a" }, row]);
  expect(thermal.rankReturnSites({ ...valid, sites }).proposal).toEqual("Z");
});
