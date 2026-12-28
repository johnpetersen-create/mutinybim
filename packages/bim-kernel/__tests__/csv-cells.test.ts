// SPDX-License-Identifier: Apache-2.0
import { csvCells, csvLine, csvList, csvListItems, csvPlain } from "../src/csv-cells";

it("guards formula prefixes even after whitespace and retains literal apostrophes", () => {
  const values = ["\t=1", "\n+1", "  -1", "@A", "'=1", "''=1", "Nominal 2\""];
  for (const quoteAll of [true, false]) {
    const parsed = csvCells(csvLine(values, { quoteAll }));
    if (!Array.isArray(parsed)) throw new Error(parsed.why);
    const first = parsed[0]!;
    expect(first.slice(0, 6).every((cell) => cell.startsWith("'"))).toBe(true);
    expect(first.map(csvPlain)).toEqual(values.map((v) => v.trim()));
  }
});

it("preserves embedded commas, doubled quotes and line breaks in quoted cells", () => {
  expect(csvCells('\uFEFFmodel,notes\r\nA,"Rated 2"" wide,\r\nuse indoors"\r\n')).toEqual([["model", "notes"], ["A", 'Rated 2" wide,\nuse indoors']]);
  expect(csvCells('model,notes\nA,"open')).toEqual({ row: 2, why: "opens a quote that is never closed" });
});

it("refuses text after a closing quote, and never joins it to the cell", () => {
  const why = "has text after a closing quote";
  for (const cell of ['"640"0', '"640" 0', '"640""', '"6"40"', '"640" "0"']) {
    const read = csvCells(`model,lb\nA,${cell},x\n`);
    expect(Array.isArray(read) ? read : read.row).toBe(2);
  }
  expect(csvCells('model,lb\nA,"640"0')).toEqual({ row: 2, why });
  // The row is where the quoted cell starts, as for a quote left open.
  expect(csvCells('a\nb,"two\nlines"x')).toEqual({ row: 2, why });
  expect(csvCells('A,"640",b\nB, "640" ,b\nC,"6""40"\nD,""')).toEqual([["A", "640", "b"], ["B", "640", "b"], ["C", '6"40'], ["D", ""]]);
});

it("keeps embedded separators and literal list prefixes without changing ordinary lists", () => {
  expect(csvList(["dry", "interior"])).toBe("dry; interior");
  for (const list of [["dry; interior"], ["dry", "interior"], ["json-list:", "a;b"], ["json-list:[]"]]) {
    expect(csvListItems(csvList(list)!)).toEqual(list);
  }
  expect(csvListItems("json-list:[1]")).toBeNull();
  expect(csvListItems("json-list:[")).toBeNull();
});
