// SPDX-License-Identifier: Apache-2.0
import { thermal, type RankThermostatsSpec } from "../src";

const valid: RankThermostatsSpec = {
  maxBiasK: 1, cases: [{ id: "r", runId: "run", occupiedC: 22, weight: 1 }],
  sites: [{ id: "Z", xyzMm: [0,0,1], blockers: [], readingsC: { r: 22 } }],
};

it("refuses a typo-only rankThermostats spec by naming the unknown option", () => {
  const typo = { maxBaisK: 1 } as unknown as RankThermostatsSpec;
  expect(() => thermal.rankThermostats(typo)).toThrow(/maxBaisK.*maxBiasK/);
});

it("checks nested rankThermostats options in a variable", () => {
  const cases = valid.cases.map(row => ({ ...row, wieght: 1 }));
  expect(() => thermal.rankThermostats({ ...valid, cases })).toThrow(/wieght.*weight/);
});

it("excludes rankThermostats with missing coordinates", () => {
  const xyzMm = new Array<number>(3) as [number,number,number];
  const sites = valid.sites.map(row => ({ ...row, xyzMm }));
  expect(thermal.rankThermostats({ ...valid, sites }).proposedSite).toBeNull();
});

it("uses deterministic code unit order for rankThermostats ties", () => {
  const sites = valid.sites.flatMap(row => [{ ...row, id: "a" }, row]);
  expect(thermal.rankThermostats({ ...valid, sites }).proposedSite).toEqual("Z");
});
