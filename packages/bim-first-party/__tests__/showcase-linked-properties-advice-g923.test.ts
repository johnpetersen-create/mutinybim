/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-923: a linked element with no properties. The panel's advice names the program the file says wrote it,
 * keeps Revit's wording for Revit's files, and is neutral when the file doesn't say.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { LINKED_ADVICE_SHOWCASE_SHEET, LINKED_ADVICE_SHOWCASE_TABLE, showcaseLinkedAdviceRows } from "../src/seed/showcase-linked-properties-advice";

const model: ModelState = createShowcaseDemoModel("showcase-g923");
const rows = Reflect.get(Reflect.get(Reflect.get(Reflect.get(model.elements[LINKED_ADVICE_SHOWCASE_TABLE] ?? {}, "props") ?? {}, "scheduleV2") ?? {}, "source") ?? {}, "rows") as Record<string, string>[];

it("puts G-923 in the sheet list once, with its table on it", () => {
  expect(model.elements[LINKED_ADVICE_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-923", title: "LINKED PROPERTIES ADVICE" });
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-923")).toHaveLength(1);
  const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === LINKED_ADVICE_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
  expect(placed).toEqual([LINKED_ADVICE_SHOWCASE_TABLE]);
});

it("names the program each file states, and Revit only for Revit's files", () => {
  expect(rows).toEqual(showcaseLinkedAdviceRows());
  expect(rows.map((r) => r.program)).toEqual(["Revit", "Revit", "Not stated", "Archicad", "Tekla Structures", "Synthetic", "Not stated", "Not stated", "Not stated"]);
  // A file named for Revit but written by another program never gets Revit's wording.
  expect(rows.find((r) => r.file?.startsWith("revit-coordination"))?.advice).toContain("from the program that made it,");
  // A program the list doesn't know is quoted as the file's own name, outside the instruction.
  expect(rows.find((r) => r.program === "Synthetic")?.advice).toContain("(the file names it “Synthetic”)");
  for (const row of rows) {
    if (row.program === "Revit") expect(row.advice).toContain("Export it again from Revit");
    else expect(`${row.title} ${row.advice}`).not.toMatch(/revit/i);
  }
  expect(rows.find((r) => r.program === "Archicad")?.advice).toContain("Export it again from Archicad");
  expect(rows.filter((r) => r.program === "Not stated").every((r) => r.advice?.includes("from the program that made it"))).toBe(true);
});
