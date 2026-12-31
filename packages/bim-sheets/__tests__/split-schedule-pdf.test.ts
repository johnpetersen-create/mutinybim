/**
 * @jest-environment node
 *
 * A split schedule's sections print the same rows, in the same places, in the PDF and the SVG.
 */
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { DEFAULT_SETTINGS, buildSheetSceneFor, commandSchema, exampleFloorDrain, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import "../src";
import { nodeNoteFonts } from "../src/pdf";
import { renderSheetPdfWith } from "../src/pdf-core";

const MARK = /FD-\d{3}/g;

/** Every shown string on the page: the writer shows text as hex or literal strings. */
async function pageText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
  const page = refs.flatMap((s) => (s instanceof PDFRawStream ? [new TextDecoder("latin1").decode(decodePDFRawStream(s).decode())] : [])).join("\n");
  return page.replace(/<([0-9A-Fa-f]+)>\s*Tj/g, (_, hex: string) => `(${Buffer.from(hex, "hex").toString("latin1")}) Tj`);
}

function splitModel(rows: number): ModelState {
  const commands = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...Array.from({ length: rows }, (_, i) => ({ type: "place_part", partId: `d${i}`, typeId: "test.drain", ...(i === 0 ? { partType: exampleFloorDrain() } : {}), levelId: "L1", discipline: "plumbing", position: { x: i * 1000, y: 0 }, mark: `FD-${String(i + 1).padStart(3, "0")}` })),
    { type: "create_view", viewId: "v", name: "Floor drains", viewType: "schedule", props: { schedule: { category: "plumbing_fixture", columns: [{ field: "mark" }] } } },
    { type: "create_sheet", sheetId: "s1", number: "P-601", name: "Schedules" },
    { type: "create_sheet", sheetId: "s2", number: "P-602", name: "Schedules" },
    { type: "add_schedule_section", viewportId: "a", viewId: "v", sheetId: "s1", topLeft: { x: 20, y: 20 }, maxHeightMm: 120 },
    { type: "add_schedule_section", viewportId: "b", viewId: "v", sheetId: "s1", topLeft: { x: 200, y: 20 }, maxHeightMm: 120 },
    { type: "add_schedule_section", viewportId: "c", viewId: "v", sheetId: "s2", topLeft: { x: 20, y: 20 } },
  ];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, raw) => {
    const done = executeCommand(m, commandSchema.parse(raw));
    if (!done.ok) throw new Error(done.error.message);
    return done.model;
  }, { modelId: "split-pdf", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}

it("prints each section's rows and repeated headings in the PDF as in the SVG", async () => {
  const m = splitModel(50);
  const printed: string[] = [];
  for (const [sheetId, titles, headings] of [["s1", ["PLUMBING FIXTURES", "PLUMBING FIXTURES (CONTINUED, 2 OF 3)"], 2], ["s2", ["PLUMBING FIXTURES (CONTINUED, 3 OF 3)"], 1]] as const) {
    const scene = buildSheetSceneFor(m, sheetId, { projectName: "P" });
    const pdf = await renderSheetPdfWith(scene, { title: sheetId, modelRevision: 0, snapshotSha256: "test", renderer: "test" }, null, nodeNoteFonts());
    const text = (await pageText(pdf.bytes)).replace(/\\([()])/g, "$1");
    const marks = text.match(MARK) ?? [];
    expect(marks).toEqual(sceneToSvg(scene).match(MARK));
    for (const title of titles) expect(text).toContain(title);
    expect(text.match(/\(MARK\) Tj/g)).toHaveLength(headings);
    printed.push(...marks);
  }
  expect(printed).toEqual(Array.from({ length: 50 }, (_, i) => `FD-${String(i + 1).padStart(3, "0")}`));
});
