/** @jest-environment node */
import { DwgReader, DxfReader, PdfUnderlay, RasterImage } from "@node-projects/acad-ts";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { PDFDocument } from "pdf-lib";
import { encodePng } from "../src/render/encode";
import { exportScriptRequests, type ExportArtifactToPersist } from "../src/scripts/export-files";
import { ViewRenderers } from "../src/render/views";
import { readZip } from "../testing/render-files";

// Exercise the same process boundary that a hosted export sends each PDF page across.
const renderers = new ViewRenderers();
afterAll(() => renderers.close());

it.each(["dwg", "dxf"])("opens a packaged %s with two placements of one picture and just the selected PDF page", async format => {
  const png = encodePng(Uint8Array.of(255, 0, 0, 0, 255, 0), 2, 1);
  const photo = { kind: "image", image: { name: "../photo.png", mime: "image/png", uri: "data:image/png;base64," + Buffer.from(png).toString("base64") } } as const;
  const src = await PDFDocument.create();
  src.addPage().drawText("Unrelated page");
  src.addPage([200, 100]).drawLine({ start: { x: 20, y: 20 }, end: { x: 100, y: 80 } });
  const detail = { kind: "pdf", pdf: { name: "../detail.pdf", uri: await src.saveAsBase64({ dataUri: true }), page: 2, aspect: 2, crop: { left: 0, top: 0, right: 0.5, bottom: 0 } } } as const;
  const workspace = { kind: "image", image: { name: "external.png", mime: "image/png", fileId: "workspace-only" } } as const;
  let model: ModelState = { modelId: "zip", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_sheet", sheetId: "s", number: "S1", name: "Site" },
    ...[photo, photo, detail, workspace].map((figure, i): Command => ({
      type: "add_drawing_item", itemId: "image" + i, ownerId: "s", shape: "figure",
      points: [{ x: 10 + 60 * i, y: 20 }, { x: 60 + 60 * i, y: 70 }], figure,
    })),
  ];
  for (const command of commands) {
    const done = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!done.ok) throw new Error(done.error.message);
    model = { ...done.model, revision: asRevision(model.revision + 1) };
  }
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      documents.exportModel(ctx, { format, scope: { sheet: "S1" }, zip: true, unit: "mm", fileName: "../Site.zip" });
    },
  });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "cad-zip" });
  if (!("exports" in output) || !output.exports) throw new Error("Expected a CAD export");
  const [request] = output.exports;
  if (!request) throw new Error("Missing ZIP request");
  const saved: ExportArtifactToPersist[] = [];
  const [file] = await exportScriptRequests(model, [...output.exports, { ...request, fileName: "P".repeat(100) + "-S-1.01" }], {
    pdfPrinter: (model, jobs, options) => {
      expect(jobs).toHaveLength(2);
      return renderers.print(model, jobs, options);
    },
    persist: async artifact => { saved.push(artifact); },
  });
  const [site, other] = saved;
  if (!site || !other) throw new Error("Expected both ZIPs to be saved");
  const stem = other.fileName.replace(/\.zip$/, "");
  expect(stem).toMatch(/-S-1\.01$/);
  expect(readZip(other.bytes).has(stem + "-reference-2.pdf")).toBe(true);
  expect(file).toMatchObject({ fileName: "Site.zip", mime: "application/zip", metadata: { counts: { references: 2 }, warnings: [expect.stringContaining("external.png")] } });
  const entries = readZip(site.bytes);
  expect([...entries.keys()]).toEqual(["Site." + format, "Site-reference-1.png", "Site-reference-2.pdf"]);
  const picture = entries.get("Site-reference-1.png");
  const detailPage = entries.get("Site-reference-2.pdf");
  const bytes = entries.get("Site." + format);
  if (!picture || !detailPage || !bytes) throw new Error("Incomplete ZIP");
  expect(Buffer.from(picture)).toEqual(Buffer.from(png));
  const page = await PDFDocument.load(detailPage);
  expect(page.getPageCount()).toBe(1);
  expect(page.getPage(0).getWidth()).toBeCloseTo(50 * 72 / 25.4);
  const drawing = format === "dwg" ? DwgReader.readFromStream(new Uint8Array(bytes).buffer) : DxfReader.readFromStream(bytes);
  const placed = [...(drawing.paperSpace?.entities ?? [])];
  const images = placed.filter(e => e instanceof RasterImage);
  expect(images.map(e => [e.definition?.fileName, e.insertPoint.x, e.uVector.x, e.vVector.y])).toEqual([["Site-reference-1.png", 10, 25, 50], ["Site-reference-1.png", 70, 25, 50]]);
  if (format === "dxf") expect(new TextDecoder().decode(bytes).match(/\nIMAGEDEF_REACTOR\r?\n +5\r?\n/g)).toHaveLength(2);
  const pdf = placed.find(e => e instanceof PdfUnderlay);
  expect(pdf?.xScale).toBeCloseTo(25.4);
  expect(pdf?.yScale).toBeCloseTo(25.4);
  expect([pdf?.definition?.file, pdf?.insertPoint.x]).toEqual(["Site-reference-2.pdf", 130]);
}, 120_000);

it("rejects a string flag before a script can include pictures by mistake", async () => {
  const model: ModelState = { modelId: "flags", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.edit({ type: "create_sheet", sheetId: "s", number: "S1", name: "Site" });
      // @ts-expect-error JavaScript callers can pass a string despite the boolean contract.
      documents.exportModel(ctx, { format: "dwg", scope: { sheet: "S1" }, zip: "false" });
    },
  });
  await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "zip-flag" }))
    .rejects.toThrow("Use true or false for zip.");
});
