/** @jest-environment node */
import { createHash } from "node:crypto";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { type ViewElement } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, type ScriptExportRequest } from "@permitzip/bim-script";
import { exportScriptRequests, type ExportArtifactToPersist } from "../src/scripts/export-files";

const showcase = withShowcaseFixture();

it("prints a saved Showcase plan through the sheet printer with linked linework, digest and paper size", async () => {
  const model = showcase("sheet-pdf");
  const script = defineScript({
    kind: "layout", reads: { kinds: ["sheet"] }, parameters: {},
    run(ctx) {
      documents.exportModel(ctx, { format: "pdf", scope: { sheet: "M-101" }, fileName: "Room plan" });
    },
  });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sheet-pdf" });
  if (!("exports" in output) || !output.exports?.length) throw new Error("Expected a sheet export");
  const saved: ExportArtifactToPersist[] = [];
  const [file] = await exportScriptRequests(model, output.exports, {
    loadBackgrounds: async (views: readonly ViewElement[]) => {
      const plan = views.find(v => v.viewType === "floor_plan");
      if (!plan) throw new Error("Missing M-101 plan");
      return { [plan.id]: [{
        pen: "heavy", tone: "ink",
        plan: {
          id: "link", source: { file: "fixture.ifc", sha256: "abc" },
          level: { name: "Level 1", elevationMm: 0 }, cutHeightMm: 1200,
          bounds: { min: { x: 0, y: 0 }, max: { x: 20000, y: 15000 } },
          layers: [{ id: "wall", discipline: "architecture", kind: "cut", category: "wall", segments: [0, 7500, 20000, 7500] }],
          labels: [],
        },
      }] };
    },
    persist: async item => { saved.push(item); return { downloadUrl: "https://example.test/files/1" }; },
  });
  const bytes = saved[0]!.bytes;
  expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe("%PDF-");
  expect(file).toMatchObject({ fileName: "Room-plan.pdf", mime: "application/pdf", revision: model.revision,
    sha256: createHash("sha256").update(bytes).digest("hex"), downloadUrl: "https://example.test/files/1",
    metadata: { counts: { sheets: 1, linkedPlans: 1 } } });
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(36 * 72, 1);
  expect(pdf.getPage(0).getHeight()).toBeCloseTo(24 * 72, 1);
}, 120_000);

it("withholds the batch if a linked cut fails or a PDF targets a model", async () => {
  const model = showcase("sheet-pdf-refusal");
  const sheet: ScriptExportRequest = { target: "pdf", scope: { kind: "sheet", sheetId: "sheet-m101" }, label: "review" };
  const persist = jest.fn();
  const loadBackgrounds = async () => { throw new Error("Link replaced"); };
  await expect(exportScriptRequests(model, [sheet], { persist, loadBackgrounds })).rejects.toThrow("Link replaced");
  await expect(exportScriptRequests(model, [{ ...sheet, scope: { kind: "model" } }], { persist })).rejects.toThrow("sheet scope");
  expect(persist).not.toHaveBeenCalled();
}, 120_000);
