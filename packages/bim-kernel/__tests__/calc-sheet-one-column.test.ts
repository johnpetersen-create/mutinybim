/** @jest-environment node */
import { evaluateCalcSheet, renderCalcSheet, type CalcSheetSpec } from "../src/calc-sheets";
import { blockTextTable } from "../src/blocks";
import { parseStructuredBlockTable, renderStructuredTablePrimitives } from "../src/drawing/table-blocks";

const sheet = (sections: CalcSheetSpec["sections"]): CalcSheetSpec => ({
  template: "test.notes", title: "Notes",
  inputs: [{ key: "load", label: "Load", unit: "1", bind: { from: "typed", value: 2 } }],
  steps: [], checks: [], citations: [{ section: "Synthetic" }], lookups: [],
  ...(sections ? { sections } : {}), result: { key: "load", label: "Load" },
} as CalcSheetSpec);
const print = (sections: CalcSheetSpec["sections"]): string => {
  const spec = sheet(sections);
  const ev = evaluateCalcSheet({ elements: {} }, spec, { tables: { table: () => null }, limits: {} });
  if ("refused" in ev) throw new Error(ev.refused);
  return renderCalcSheet(spec, ev).text;
};
const NOTES = { title: "Notes", headers: ["Note"], rows: [["The flange is not braced"], ["Section: 4.2 | verify connection"], ["A | B"], ["Result: this is a note, not the answer"], [""]] };
const SIZES = { title: "Sizes", headers: ["Size", "Weight"], rows: [["A", "2 lb"]] };

it("keeps a section of one column, and what follows it, in the table it prints", () => {
  const table = parseStructuredBlockTable(print([NOTES, SIZES]));
  expect(table?.sections).toEqual([NOTES, SIZES]);
  expect(table?.rows).toHaveLength(1);
  expect(table?.summaryLines).toEqual(["Result: Load = 2"]);
  expect(table?.footnotes).toEqual(["Reference: Synthetic"]);
});

it("reads as plain lines beside the calculation, with no separator left over", () => {
  expect(blockTextTable(print([NOTES])).notes.slice(0, 3)).toEqual(["Section: Notes", "Note", "The flange is not braced"]);
});

it("draws one column across the whole table and makes the block taller for it", () => {
  const draw = (sections: CalcSheetSpec["sections"]) => {
    const table = parseStructuredBlockTable(print(sections));
    if (!table) throw new Error("no table");
    return renderStructuredTablePrimitives(table, { x: 0, y: 0 }, { widthMm: 150, textSizeMm: 1.9, maxRightXMm: 400, itemId: "calc" });
  };
  const [plain, noted] = [draw([SIZES]), draw([NOTES, SIZES])];
  expect(JSON.stringify(noted.primitives)).toContain("The flange is not braced");
  expect(noted.heightMm).toBeGreaterThan(plain.heightMm);
  expect(noted.widthMm).toBe(plain.widthMm);
});

it("leaves out a section that has no rows or no columns", () => {
  expect(print([{ title: "Notes", headers: ["Note"], rows: [] }, { title: "Bare", headers: [], rows: [[]] }])).toBe(print(undefined));
});
