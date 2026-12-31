/** @jest-environment node */
import {
  constructionAllowances,
  constructionEstimate,
  type BimElement,
  constructionCostSummary,
  constructionTotal,
  type PricedTakeoff,
  type PricedLine,
} from "../src";

const usd = (minor: number) => ({ minor, currency: "USD" });
const line: PricedLine = {
  takeoffKey: "scope",
  system: "firm:csi_2018",
  code: "23 01 00",
  stageId: null,
  typeId: null,
  measure: "qto.count",
  quantity: 1,
  per: "1",
  quantityFrom: { from: "items", elementCount: 1 },
  unitRate: usd(800),
  amount: usd(800),
  provenance: { source: "secret", date: "2026-07-10", ownedBy: { party: "firm" } },
  breakdown: {
    material: usd(500),
    labor: usd(200),
    equipment: usd(100),
    laborHours: 2,
    subcontract: usd(0),
    indirects: usd(0),
    markup: usd(0),
  },
};
test("the discussion groups by division and only projects reconciled amounts", () => {
  const { breakdown, ...other } = line;
  const priced: PricedTakeoff = {
    source: {
      id: "secret",
      party: { kind: "company", id: "firm", label: "secret" },
      basis: "estimate",
      currency: "USD",
      effectiveDate: "2026-07-10",
    },
    lines: [line, { ...other, code: "23 05 00" }, { ...line, code: "22 01 00" }],
    total: usd(2400),
    unpriced: [],
    noRate: [],
    coverage: { pricedCount: 3, unpricedCount: 2, status: "partial" },
    totalProvenance: { ...line.provenance, lines: ["scope"] },
  };
  const stage = (id: string, order: number, start: string) => ({
    id, kind: "construction_stage", stage: { name: id, kind: "milestone", plannedStart: start, order },
  }) as unknown as BimElement;
  const model = { elements: { roof: stage("roof", 2, "2026-08-10"), base: stage("base", 1, "2026-07-14") } };
  const staged = { ...priced, lines: [
    { ...line, stageId: "roof" }, { ...other, stageId: "base" }, line,
  ] };
  const forecast = constructionEstimate(model, staged);
  expect(forecast.summary).toEqual(constructionCostSummary(staged));
  expect(forecast.stages).toMatchObject([
    { stageId: "base", amount: 800, plannedStart: "2026-07-14", plannedFinish: "2026-07-14", laborHours: 0, unsplit: 800 },
    { stageId: "roof", amount: 800, plannedStart: "2026-08-10", laborHours: 2, labor: 200, material: 500 },
    { stageId: null, amount: 800, name: "Unassigned" },
  ]);
  expect(forecast.total).toMatchObject({ amount: 2400, laborHours: 4, equipment: 200, labor: 400, material: 1000, unsplit: 800 });
  expect(JSON.stringify(forecast)).not.toContain("secret");
  const revised = constructionEstimate({ elements: { base: stage("base", 1, "2026-08-29") } }, staged);
  expect(revised.stages[0]?.plannedStart).toBe("2026-08-29");
  expect(revised.stages[1]).toMatchObject({ stageId: "roof", name: "Missing stage", amount: 800 });
  expect(revised.total).toEqual(forecast.total);
  const incomplete = constructionEstimate(model, {
    ...priced, lines: [{ ...line, amount: usd(2400) }],
  });
  expect(incomplete.total).toMatchObject({ amount: 2400, unsplit: 2400, laborHours: 0, labor: 0 });
  const summary = constructionCostSummary(priced);
  expect(summary.missing).toBe(2);
  expect(summary.rows[0]).toEqual({ name: "CSI 23", material: 500, labor: 200, other: 100, unsplit: 800 });
  expect(summary.rows.map(constructionTotal)).toEqual([1600, 800]);
  expect(JSON.stringify(summary)).not.toContain("secret");
  const custom = constructionCostSummary({
    ...priced,
    lines: [{ ...line, system: "internal", code: "secret" }],
    total: usd(800),
  });
  expect(custom.rows[0]?.name).toBe("Other work");
  expect(JSON.stringify(custom)).not.toContain("secret");
  expect(() => constructionCostSummary({ ...priced, total: usd(0) })).toThrow();
  expect(() =>
    constructionCostSummary({ ...priced, lines: [{ ...line, amount: { currency: "CAD", minor: 2400 } }] }),
  ).toThrow();
});
test("trade allowances use minor units and a positive scope", () => {
  const rates = [{ name: "Scope", labor: 25, material: 50, other: 0, unsplit: 0 }];
  expect(constructionAllowances("USD", 2.5, rates).rows[0]).toMatchObject({ labor: 63, material: 125 });
  expect(() => constructionAllowances("USD", 0, rates)).toThrow();
});
