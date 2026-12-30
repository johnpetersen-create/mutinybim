// SPDX-License-Identifier: Apache-2.0
import { rankSupplyLayouts, type RankSupplyLayoutsSpec } from "../src/airflow/supply-layouts";
const option = (id: string, speedMps: number, operativeC: number): RankSupplyLayoutsSpec["layouts"][number] => ({
  id, blockers: [], diffusers: [{ id: "s", xyzMm: [0,100,2600] }], observations: { p: { runId: id, speedMps, operativeC } },
});
const data: RankSupplyLayoutsSpec = {
  maxSpeedMps: 0.2, toleranceK: 2, probes: [{ id: "p", caseId: "summer", targetC: 22 }],
  layouts: [option("a",0.19,22), option("b",0.1,23), option("jet",0.21,22), { ...option("gap",0,22), observations: {} }],
};
it("minimizes worst normalized discomfort and retains failed layouts", () => {
  const r = rankSupplyLayouts(data);
  expect(r.proposal).toBe("b");
  expect(r.ranked[0]?.worst).toBe(0.5);
  expect(r.excluded).toHaveLength(2);
  expect(rankSupplyLayouts({ ...data, maxSpeedMps: 0.05 }).proposal).toBeNull();
  expect(() => rankSupplyLayouts({ ...data, toleranceK: 0 })).toThrow();
});

it("rejects a sparse probe list with a study input diagnosis", () => {
  const probes = new Array<RankSupplyLayoutsSpec["probes"][number]>(1);
  expect(() => rankSupplyLayouts({ ...data, probes })).toThrow(/seat-case probes/);
});

it("scores an exact decimal tolerance at one and excludes excess", () => {
  const layouts = [option("edge", 0.1, 22.1), option("hot", 0.1, 22.10001), option("unknown", NaN, 22)];
  const r = rankSupplyLayouts({ ...data, layouts, toleranceK: 0.1 });
  expect(r.proposal).toBe("edge");
  expect(r.ranked[0]?.squared).toBeCloseTo(1.25, 12);
  expect(r.excluded.map(s => s.id)).toEqual(["hot","unknown"]);
});

it("retains the same source run across seats in each case", () => {
  const probes = [...data.probes, { id: "q", caseId: "summer", targetC: 22 }];
  const first = option("A", 0.1, 22);
  const observations = { ...first.observations, q: { runId: "B", speedMps: 0.1, operativeC: 22 } };
  const r = rankSupplyLayouts({ ...data, probes, layouts: [{ ...first, observations }] });
  expect(r.proposal).toBeNull();
  expect(r.excluded[0]?.reasons).toContain("Mixed runs for summer");
});
