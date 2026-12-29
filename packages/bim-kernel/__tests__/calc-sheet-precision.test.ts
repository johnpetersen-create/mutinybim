/** @jest-environment node */
import { evaluateCalcSheet, renderCalcSheet, type CalcSheetSpec } from "../src/calc-sheets";

const spec: CalcSheetSpec = {
  template: "test.product", title: "Product",
  inputs: [
    { key: "rate", label: "Rate", unit: "1", bind: { from: "typed", value: 0.0123456789 }, maximumFractionDigits: 6 },
    { key: "amount", label: "Amount", unit: "1", bind: { from: "typed", value: 10000.1234 } },
  ],
  steps: [{ key: "total", label: "Total", unit: "1", formula: "{rate} * {amount}" }],
  checks: [], citations: [], lookups: [],
  result: { key: "total", label: "Total" },
};
const evaluate = (sheet: CalcSheetSpec) => evaluateCalcSheet({ elements: {} }, sheet, { tables: { table: () => null }, limits: {} });

it("prints the requested input precision without rounding operands or changing other rows", () => {
  const ev = evaluate(spec);
  if ("refused" in ev) throw new Error(ev.refused);
  expect(ev.values.rate).toBe(0.0123456789);
  expect(ev.values.total).toBeCloseTo(0.0123456789 * 10000.1234, 8);
  const { text } = renderCalcSheet(spec, ev);
  expect(text).toContain("Rate | 0.012346 |");
  expect(text).toContain("Amount | 10,000.123 |");
  expect(text).toContain("Total | 123.458 |");
});

it.each([-1, 1.5, 21, NaN])("refuses invalid input precision %s before formatting", (maximumFractionDigits) => {
  const inputs = spec.inputs.map((i) => ({ ...i, maximumFractionDigits }));
  expect(evaluate({ ...spec, inputs })).toMatchObject({ refused: expect.stringContaining("maximumFractionDigits") });
});
