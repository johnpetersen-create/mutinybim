/**
 * @jest-environment node
 *
 * G-063 on the Showcase: a live list of the G-0 sheets whose titles line up
 * on the left, beside a sheet number column that prints centered, and the
 * set's plans in the order they print, under discipline headings.
 */
import { buildSheetSceneFor, commandSchema, documentIndex, executeCommand, setOrder, sheetDependsOn, sheetProof, type ModelState, type Primitive } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { SHOWCASE_DRAWING_INDEX_SHEET_ID } from "../src/seed/showcase-drawing-index";

describe("Showcase G-063: live drawing index", () => {
  const model = createShowcaseDemoModel("showcase-drawing-index");
  const text = buildSheetSceneFor(model, SHOWCASE_DRAWING_INDEX_SHEET_ID, { projectName: "Showcase" }).primitives.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
  const cell = (words: string) => text.find((p) => p.text === words && p.size === 2.5);

  it("lists sheets by their titles, on the left, and its own row", () => {
    expect(cell("G-063")?.anchor).toBe("middle");
    // The sheet-layout-edits example creates G-062 on the Showcase.
    expect(cell("G-062")).toBeUndefined();
    const titles = ["COVER AND DRAWING INDEX", "LIVE CHARTS", "LIVE DRAWING INDEX"].map(cell);
    expect(titles.map((t) => t?.anchor)).toEqual(["start", "start", "start"]);
    expect(new Set(titles.map((t) => t?.at.x)).size).toBe(1);
    expect(cell("G-025")?.anchor).toBe("middle");
  });

  it("follows the other sheets after it was drawn", () => {
    const drawn = (m: ModelState) => buildSheetSceneFor(m, SHOWCASE_DRAWING_INDEX_SHEET_ID, { projectName: "Showcase" }).primitives;
    const lists = (m: ModelState, words: string) => drawn(m).some((p) => p.kind === "text" && p.text === words);
    const charts = Object.values(model.elements).find((e) => e.kind === "sheet" && e.title === "LIVE CHARTS");
    expect(charts && lists(model, "LIVE CHARTS")).toBe(true);
    const r = executeCommand(model, commandSchema.parse({ type: "set_sheet_properties", sheetId: charts?.id, name: "CHARTS, RENAMED" }));
    if (!r.ok) throw new Error(r.error.message);
    expect(lists(r.model, "CHARTS, RENAMED")).toBe(true);
    expect(drawn(r.model)).toEqual(drawn({ ...r.model, elements: { ...r.model.elements } }));
    expect(sheetDependsOn(r.model, SHOWCASE_DRAWING_INDEX_SHEET_ID)(String(charts?.id), r.model.elements[String(charts?.id)])).toBe(true);
  });

  it("lists the plans in set order, headed by discipline", () => {
    // Top to bottom, the headings and sheet numbers right of the first list.
    const column = text.filter((p) => p.size === 2.5 && p.at.x > 180 && /^([A-Z]+-10\d|GENERAL|CIVIL|STRUCTURAL|ARCHITECTURAL|MECHANICAL|ELECTRICAL|PLUMBING|OTHER)$/.test(p.text)).sort((a, b) => a.at.y - b.at.y).map((p) => p.text);
    const headings = column.filter((t) => !t.includes("-"));
    expect(headings).toEqual(["CIVIL", "STRUCTURAL", "ARCHITECTURAL", "PLUMBING", "MECHANICAL", "ELECTRICAL"]);
    const numbers = column.filter((t) => t.includes("-"));
    expect(numbers.length).toBeGreaterThan(15);
    const printed = setOrder(documentIndex(model).sheets).map((sh) => sh.number);
    expect(numbers).toEqual(printed.filter((n) => numbers.includes(n)));
  });

  it("Print Proof finds nothing to fix", () => {
    expect(sheetProof(model, SHOWCASE_DRAWING_INDEX_SHEET_ID, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
  });
});
