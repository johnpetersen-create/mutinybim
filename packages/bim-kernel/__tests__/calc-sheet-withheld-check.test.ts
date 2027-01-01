/** @jest-environment node */
import { evaluateCalcSheet, renderCalcSheet, type CalcSheetSpec } from "../src/calc-sheets";

/** A limit check a template can't stand behind keeps its failure and gives no pass. */

const WHY = "A load is missing. Add it";
function sheet(value: number, withheld: string | undefined, step: string | undefined = undefined) {
  const spec: CalcSheetSpec = {
    template: "test.withheld", title: "Withheld",
    inputs: [{ key: "speed", label: "Speed", unit: "ft/s", bind: { from: "typed", value } }],
    lookups: [],
    steps: [{ key: "twice", label: "Twice", unit: "ft/s", formula: "{speed} * 2", ...(step ? { withheld: step } : {}) }],
    checks: [{ key: "limit", label: "Speed limit", value: "speed", limit: { quantity: "velocity" }, maxOverride: { value: 8, unit: "ft/s" }, ...(withheld ? { withheld } : {}) }],
    citations: [], result: { key: "speed", label: "Speed" },
  };
  const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
  if ("refused" in ev) throw new Error(ev.refused);
  return { check: ev.checks[0], missing: ev.missing, text: renderCalcSheet(spec, ev).text };
}

it("gives no pass, and lists the reason with what the sheet needs", () => {
  const s = sheet(6, WHY);
  expect(s.check?.pass).toBeNull();
  expect(s.text).toContain("CAN'T CHECK: Speed limit: can't pass until the sheet has what it needs");
  expect(s.text).toContain(`Needs: Speed limit: ${WHY}`);
  expect(s.text).not.toMatch(/PASS:/);
});

it("keeps a failure and its words", () => {
  const s = sheet(9, WHY);
  expect(s.check).toEqual(sheet(9, undefined).check);
  expect(s.check?.pass).toBe(false);
  expect(s.missing).toEqual([]);
});

it("lists a reason a step already gave once", () => {
  expect(sheet(6, WHY, `First reason. ${WHY}`).missing).toEqual([`Twice: First reason. ${WHY}`]);
});

it("control: a check with nothing withheld passes as before", () => {
  expect(sheet(6, undefined).text).toContain("PASS: Speed 6 ft/s within configured limit 8 ft/s");
});
