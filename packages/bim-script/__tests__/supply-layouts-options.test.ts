// SPDX-License-Identifier: Apache-2.0
import { thermal, type RankSupplyLayoutsSpec } from "../src";

const valid: RankSupplyLayoutsSpec = {
  toleranceK: 1, maxSpeedMps: 0.2, probes: [{ id: "desk", caseId: "peak", targetC: 22 }],
  layouts: [{ id: "Z", blockers: [], diffusers: [{ id: "s", xyzMm: [0,0,1] }],
    observations: { desk: { runId: "peak", speedMps: 0.1, operativeC: 22 } } }],
};

it("refuses a typo-only rankSupplyLayouts spec by naming the unknown option", () => {
  const typo = { tolerancK: 1 } as unknown as RankSupplyLayoutsSpec;
  expect(() => thermal.rankSupplyLayouts(typo)).toThrow(/tolerancK.*toleranceK/);
});

it("checks nested rankSupplyLayouts options in a variable", () => {
  const layouts = valid.layouts.map(row => ({ ...row, blokcers: 1 }));
  expect(() => thermal.rankSupplyLayouts({ ...valid, layouts })).toThrow(/blokcers.*blockers/);
});

it("excludes rankSupplyLayouts with missing coordinates", () => {
  const xyzMm = new Array<number>(3) as [number,number,number];
  const layouts = valid.layouts.map(row => ({ ...row, diffusers: row.diffusers.map(d => ({ ...d, xyzMm })) }));
  expect(thermal.rankSupplyLayouts({ ...valid, layouts }).proposal).toBeNull();
});

it("uses deterministic code unit order for rankSupplyLayouts ties", () => {
  const layouts = valid.layouts.flatMap(row => [{ ...row, id: "a" }, row]);
  expect(thermal.rankSupplyLayouts({ ...valid, layouts }).proposal).toEqual("Z");
});
