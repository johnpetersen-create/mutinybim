/**
 * @jest-environment node
 *
 * Phase 5B-2: a note leader whose target is gone is drawn in the working view where it last pointed, with a mark. The
 * sheet that shows it can't be printed or issued until the leader is repaired, detached on purpose or deleted.
 */
import { AnnotationReferencePrintError, GraphicStylePrintError, buildSheetBaseScene, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { renderSheetPdf } from "../src";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

const META = { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" };
const P = (x: number, y = 0): Vec2 => ({ x, y });

function sheetWithFollowedNote(): Log {
  const m = twoLevels("print-refs");
  m.ok({ type: "create_view", viewId: "det", name: "Detail", viewType: "detail", props: { scale: 8 }, crop: { min: P(-3000, -3000), max: P(6000, 3000) } });
  m.ok({ type: "add_drawing_item", itemId: "A", ownerId: "det", shape: "line", points: [P(0), P(1000)] });
  m.ok({ type: "create_text_note", itemId: "N", ownerId: "det", at: P(2000, 1500), width: 40, paragraphs: [{ runs: [{ text: "SEAL" }] }], leaders: [{ to: P(0), ref: { elementId: "A", anchor: "end" } }] });
  m.ok({ type: "create_sheet", sheetId: "sh", number: "A1", name: "Detail sheet" });
  m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: "det", center: P(300, 250) });
  return m;
}
const scene = (m: ModelState) => buildSheetBaseScene(m, "sh", { projectName: "Sample" });

describe("a sheet with a note leader whose target is gone", () => {
  it("prints while every target is there, and the scene carries no new field", async () => {
    const m = sheetWithFollowedNote().head;
    expect(scene(m).annotationRefProblems).toBeUndefined();
    expect((await renderSheetPdf(scene(m), META)).bytes.length).toBeGreaterThan(1000);
  });

  it("refuses to print once the target is deleted, in words that say how to fix it", async () => {
    const m = sheetWithFollowedNote();
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    expect(scene(m.head).annotationRefProblems?.[0]).toMatch(/note leader that no longer points at anything/);
    const refusal = renderSheetPdf(scene(m.head), META);
    await expect(refusal).rejects.toBeInstanceOf(AnnotationReferencePrintError);
    await expect(refusal).rejects.toThrow(/Repair the reference, detach the leader on purpose, or delete the note/);
  });

  it("keeps both print refusals when lettering is capitalized", async () => {
    const m = sheetWithFollowedNote();
    m.ok({ type: "set_print_capitals", capitals: true });
    const printed = scene(m.head);
    expect(printed.printCapitals).toBe(true);
    const styled = { ...printed, graphicStyleUse: { refs: 1, problems: ["Missing style"], surfaces: [] } };
    await expect(renderSheetPdf(styled, META)).rejects.toBeInstanceOf(GraphicStylePrintError);
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    await expect(renderSheetPdf(scene(m.head), META)).rejects.toBeInstanceOf(AnnotationReferencePrintError);
  });

  it.each([
    ["detached on purpose", (m: Log) => m.ok({ type: "detach_drawing_item_references", itemIds: ["N"] })],
    ["the note deleted", (m: Log) => m.ok({ type: "delete_text_note", itemId: "N" })],
  ])("prints again when it is %s", async (_why, fix) => {
    const m = sheetWithFollowedNote();
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    fix(m);
    expect(scene(m.head).annotationRefProblems).toBeUndefined();
    expect((await renderSheetPdf(scene(m.head), META)).bytes.length).toBeGreaterThan(1000);
  });

  it("prints again when the delete is undone", async () => {
    const m = sheetWithFollowedNote();
    const del = m.ok({ type: "delete_drawing_item", itemId: "A" });
    m.ok({ type: "undo", revision: del.revision });
    expect((await renderSheetPdf(scene(m.head), META)).bytes.length).toBeGreaterThan(1000);
  });

  it("the working view still draws the sheet, with the leader's mark", () => {
    const m = sheetWithFollowedNote();
    m.ok({ type: "delete_drawing_item", itemId: "A" });
    const marked = scene(m.head).primitives.filter((p) => p.kind === "circle" && "color" in p && p.color === "#d32f2f");
    expect(marked.length).toBeGreaterThan(0);
  });
});
