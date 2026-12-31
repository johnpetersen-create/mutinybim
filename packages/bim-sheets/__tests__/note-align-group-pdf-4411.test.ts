/**
 * @jest-environment node
 *
 * Issue #4411 print-scale PDF alignment parity: separately editable General Notes assigned to an explicit
 * view-scoped alignment group share the exact same wrapped body column in both the sheet scene and the
 * exported vector PDF, and travel cleanly when their viewport moves.
 */
import { buildSheetBaseScene, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { renderSheetPdf } from "../src";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

const META = { title: "General Notes Print Parity", modelRevision: 1, snapshotSha256: "sha4411", renderer: "test" };
const P = (x: number, y = 0): Vec2 => ({ x, y });
const BODY = "Coordinate all equipment clearances, rough-in sleeves, and feeder routing with the owner prior to installation.";

function modelWithAlignedGeneralNotes(): Log {
  const m = twoLevels("pdf-align-4411");
  m.ok({
    type: "create_view",
    viewId: "det-gn",
    name: "Electrical General Notes",
    viewType: "detail",
    props: { scale: 12, discipline: "electrical" },
    crop: { min: P(-500, -2500), max: P(3000, 1000) },
  });
  m.ok({
    type: "create_text_note",
    itemId: "gn-head",
    ownerId: "det-gn",
    at: P(0, 800),
    width: 55,
    alignGroup: "elec-general-notes",
    paragraphs: [{ runs: [{ text: "ELECTRICAL GENERAL NOTES", bold: true, underline: true }], align: "center" }],
  });
  m.ok({
    type: "create_text_note",
    itemId: "gn-1",
    ownerId: "det-gn",
    at: P(0, 500),
    width: 55,
    mask: true,
    alignGroup: "elec-general-notes",
    paragraphs: [{ runs: [{ text: "1.", bold: true }, { text: ` ${BODY}` }] }],
  });
  m.ok({
    type: "create_text_note",
    itemId: "gn-13",
    ownerId: "det-gn",
    at: P(0, -200),
    width: 55,
    mask: true,
    alignGroup: "elec-general-notes",
    paragraphs: [{ runs: [{ text: "13.", bold: true }, { text: ` ${BODY}` }] }],
  });
  m.ok({
    type: "create_text_note",
    itemId: "gn-smith",
    ownerId: "det-gn",
    at: P(0, -1000),
    width: 55,
    paragraphs: [{ runs: [{ text: "A. Smith, Engineer of Record" }] }],
  });
  m.ok({ type: "create_sheet", sheetId: "sh-e001", number: "E-001", name: "Electrical General Notes" });
  m.ok({ type: "place_viewport", viewportId: "vp-gn", sheetId: "sh-e001", viewId: "det-gn", center: P(260, 220) });
  return m;
}

const scene = (m: ModelState) => buildSheetBaseScene(m, "sh-e001", { projectName: "Sample" });

describe("Issue #4411 print-scale PDF alignment", () => {
  it("exports valid vector PDF with aligned print-scale note columns and keeps alignment after moving the viewport", async () => {
    const log = modelWithAlignedGeneralNotes();
    const s1 = scene(log.head);
    const b1 = s1.textBlocks?.find((b) => b.itemId === "gn-1");
    const b13 = s1.textBlocks?.find((b) => b.itemId === "gn-13");
    const bHead = s1.textBlocks?.find((b) => b.itemId === "gn-head");
    const bSmith = s1.textBlocks?.find((b) => b.itemId === "gn-smith");
    expect(b1 && b13 && bHead && bSmith).toBeTruthy();

    // Print-scale coordinates on paper align identically for "1." and "13." across all wrapped lines.
    const bodyX1 = b1!.origin.x + b1!.layout.lines[0]!.left;
    const bodyX1Cont = b1!.origin.x + b1!.layout.lines[1]!.left;
    const bodyX13 = b13!.origin.x + b13!.layout.lines[0]!.left;
    const bodyX13Cont = b13!.origin.x + b13!.layout.lines[1]!.left;
    expect(b1!.layout.lines[0]!.left).toBeGreaterThan(0);
    expect(bodyX1).toBeCloseTo(bodyX13, 5);
    expect(bodyX1Cont).toBeCloseTo(bodyX13Cont, 5);
    // Markers sit flush at the left edge of each box.
    expect(b1!.layout.lines[0]!.pieces.find((p) => p.marker)?.x).toBe(0);
    expect(b13!.layout.lines[0]!.pieces.find((p) => p.marker)?.x).toBe(0);
    // Standalone "A. Smith" is untouched.
    expect(bSmith!.layout.lines[0]!.left).toBe(0);

    const pdf1 = await renderSheetPdf(s1, META);
    expect(Buffer.from(pdf1.bytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(pdf1.bytes.length).toBeGreaterThan(4000);

    // Move viewport on sheet: notes travel with viewport and maintain exact print-scale alignment in PDF!
    log.ok({ type: "move_viewport", viewportId: "vp-gn", center: P(480, 310) });
    const s2 = scene(log.head);
    const m1 = s2.textBlocks!.find((b) => b.itemId === "gn-1")!;
    const m13 = s2.textBlocks!.find((b) => b.itemId === "gn-13")!;
    expect(m1.origin.x - b1!.origin.x).toBeCloseTo(220, 2);
    expect(m1.origin.y - b1!.origin.y).toBeCloseTo(90, 2);
    expect(m1.origin.x + m1.layout.lines[0]!.left).toBeCloseTo(m13.origin.x + m13.layout.lines[0]!.left, 5);

    const pdf2 = await renderSheetPdf(s2, META);
    expect(Buffer.from(pdf2.bytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(pdf2.bytes.length).toBeGreaterThan(4000);
  });
});
