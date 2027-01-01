/**
 * @jest-environment node
 *
 * One element in full ink on a discipline plan (`ViewProps.fullInkElementIds`, #420): the printed sheet's SVG and PDF
 * stroke it as they stroke the plan's own work, and go back when the view lets it go.
 */
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { DEFAULT_SETTINGS, asRevision, buildSheetSceneFor, commandSchema, exampleRooftopUnit, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState, type SheetScene } from "@permitzip/bim-kernel";
import { renderSheetPdf } from "../src/pdf";

function run(m: ModelState, raw: Record<string, unknown>): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(raw)));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}
/** A plan of one element of another trade, so every grey stroke in it is that element's. */
function sheet(discipline: string | null, fullInkElementIds: string[] = []): SheetScene {
  let m: ModelState = { modelId: "m", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "place_part", partId: "co", typeId: "t", partType: exampleRooftopUnit(), levelId: "L1", discipline: "electrical", position: { x: 0, y: 0 }, mark: "CO-1" });
  m = run(m, { type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan", crop: { min: { x: -4000, y: -4000 }, max: { x: 4000, y: 4000 } }, props: { level: "L1", ...(discipline ? { discipline } : {}) } });
  if (fullInkElementIds.length > 0) m = run(m, { type: "set_view_properties", viewId: "v", props: { fullInkElementIds } });
  m = run(m, { type: "create_sheet", sheetId: "s", number: "M-101", name: "Plan" });
  m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 250 } });
  return buildSheetSceneFor(m, "s", { projectName: "P" });
}
async function pdfPage(scene: SheetScene): Promise<string> {
  const doc = await PDFDocument.load((await renderSheetPdf(scene, { title: "M-101", modelRevision: 1, snapshotSha256: "t", renderer: "test" })).bytes);
  const contents = doc.getPage(0).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  return streams.flatMap((s) => (s instanceof PDFRawStream ? [new TextDecoder().decode(decodePDFRawStream(s).decode())] : [])).join("\n");
}

it("prints the named element exactly as a plan that greys nothing, in SVG and in PDF", async () => {
  const [plain, greyed, inked] = [sheet(null), sheet("mechanical"), sheet("mechanical", ["co"])];
  expect(sceneToSvg(greyed)).not.toBe(sceneToSvg(plain));
  expect(sceneToSvg(inked)).toBe(sceneToSvg(plain));
  const [a, b, c] = [await pdfPage(plain), await pdfPage(greyed), await pdfPage(inked)];
  expect(b).not.toBe(a);
  expect(c).toBe(a);
});
