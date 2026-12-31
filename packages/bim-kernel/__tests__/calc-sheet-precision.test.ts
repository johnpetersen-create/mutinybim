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
  expect(text.split("\n")).toContain("Result: Total = 123.458");
});

it("keeps full intermediate values on request without changing older sheets", () => {
  const sheet: CalcSheetSpec = {
    ...spec,
    steps: [
      { key: "third", label: "Third", unit: "1", formula: "1 / 3", maximumFractionDigits: 2 },
      { key: "total", label: "Total", unit: "1", formula: "{third} * 3" },
    ],
  };
  const legacy = evaluate(sheet);
  if ("refused" in legacy) throw new Error(legacy.refused);
  expect(legacy.values.total).toBe(0.999999999999);
  const full = { ...sheet, retainStepPrecision: true };
  const ev = evaluate(full);
  if ("refused" in ev) throw new Error(ev.refused);
  expect(ev.values.third).toBe(1 / 3);
  expect(ev.values.total).toBe(1);
  expect(renderCalcSheet(full, ev).text).toContain("Third | 0.33 |");
});

it("uses the step's precision on its row and its result without changing the evaluation", () => {
  const sheet = { ...spec, steps: spec.steps.map((step) => ({ ...step, maximumFractionDigits: 6 })) };
  const ev = evaluate(sheet);
  if ("refused" in ev) throw new Error(ev.refused);
  const original = evaluate(spec);
  if ("refused" in original) throw new Error(original.refused);
  expect(ev.values.total).toBe(original.values.total);
  expect(ev.values.total).toBe(123.458312457);
  const lines = renderCalcSheet(sheet, ev).text.split("\n");
  expect(lines).toContain("Total | 123.458312 |  | rate * amount");
  expect(lines).toContain("Result: Total = 123.458312");
});

it.each([-1, 1.5, 21, NaN])("refuses invalid step precision %s before formatting", (maximumFractionDigits) => {
  const steps = spec.steps.map((step) => ({ ...step, maximumFractionDigits }));
  expect(evaluate({ ...spec, steps })).toMatchObject({ refused: expect.stringContaining("maximumFractionDigits") });
});

it.each([-1, 1.5, 21, NaN])("refuses invalid input precision %s before formatting", (maximumFractionDigits) => {
  const inputs = spec.inputs.map((i) => ({ ...i, maximumFractionDigits }));
  expect(evaluate({ ...spec, inputs })).toMatchObject({ refused: expect.stringContaining("maximumFractionDigits") });
});
