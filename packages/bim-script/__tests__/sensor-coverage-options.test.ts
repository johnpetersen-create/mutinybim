// SPDX-License-Identifier: Apache-2.0
import { thermal, type PlanSensorCoverageSpec } from "../src";

const valid: PlanSensorCoverageSpec = {
  maxPpmError: 10, maxRhPointError: 1, runIds: ["r"], targets: [{ id: "desk", samples: [[700,50]] }],
  sites: [{ id: "Z", xyzMm: [0,0,1], blockers: [], samples: [[700,50]] }],
};

it("refuses a typo-only planSensorCoverage spec by naming the unknown option", () => {
  const typo = { maxPpmEror: 1 } as unknown as PlanSensorCoverageSpec;
  expect(() => thermal.planSensorCoverage(typo)).toThrow(/maxPpmEror.*maxPpmError/);
});

it("checks nested planSensorCoverage options in a variable", () => {
  const targets = valid.targets.map(row => ({ ...row, sampels: 1 }));
  expect(() => thermal.planSensorCoverage({ ...valid, targets })).toThrow(/sampels.*samples/);
});

it("excludes planSensorCoverage with missing coordinates", () => {
  const xyzMm = new Array<number>(3) as [number,number,number];
  const sites = valid.sites.map(row => ({ ...row, xyzMm }));
  expect(thermal.planSensorCoverage({ ...valid, sites }).proposal).toBeNull();
});

it("uses deterministic code unit order for planSensorCoverage ties", () => {
  const sites = valid.sites.flatMap(row => [{ ...row, id: "a" }, row]);
  expect(thermal.planSensorCoverage({ ...valid, sites }).proposal).toEqual(["Z"]);
});
