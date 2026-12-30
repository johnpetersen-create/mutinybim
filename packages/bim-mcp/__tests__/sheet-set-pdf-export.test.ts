/**
 * @jest-environment node
 *
 * End-to-end ordered multi-sheet PDF export from a saved native `sheet_set`
 * element via `documents.exportModel(ctx, { format: "pdf", scope: { sheetSet } })`
 * and `exportScriptRequests`.
 */
import {
  DEFAULT_SETTINGS,
  DOCUMENTS_SHEET_SETS_FEATURE,
  asRevision,
  commandSchema,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { PDFDocument } from "pdf-lib";
import { exportScriptRequests } from "../src/scripts/export-files";

const FEATURES = [DOCUMENTS_SHEET_SETS_FEATURE];

function applyAll(model: ModelState, commands: readonly Command[]): ModelState {
  let current = model;
  for (const raw of commands) {
    const res = withUpgradePolicy((f) => FEATURES.includes(f), () => executeCommand(current, commandSchema.parse(raw)));
    if (!res.ok) throw new Error(`Failed ${raw.type}: ${res.error.message}`);
    current = { ...res.model, revision: asRevision(Number(current.revision) + 1) };
  }
  return current;
}

describe("saved sheet set PDF export", () => {
  it("exports a combined vector PDF with pages in the saved sheet set's authored order", async () => {
    const base: ModelState = {
      modelId: "sheet-set-pdf-test",
      revision: asRevision(0),
      elements: {},
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    const model = applyAll(base, [
      { type: "create_sheet", sheetId: "sh-a101", number: "A-101", name: "Architectural Plan" },
      { type: "create_sheet", sheetId: "sh-m201", number: "M-201", name: "Roof Mechanical Plan" },
      { type: "create_sheet", sheetId: "sh-e101", number: "E-101", name: "Electrical Plan" },
      {
        type: "create_sheet_set",
        setId: "set-review",
        name: "Ordered Review Set",
        sheetIds: ["sh-m201", "sh-e101", "sh-a101"],
        purpose: "Review",
      },
    ]);

    const printScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, {
          format: "pdf",
          scope: { sheetSet: "Ordered Review Set" },
          fileName: "Ordered-Review-Set.pdf",
        });
      },
    });

    const out = await runScript(printScript, {
      slice: sliceModel(model, printScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: `sha256:${"5".repeat(64)}`,
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.steps).toBe(0);
    const exportReqs = out.exports ?? [];
    expect(exportReqs).toHaveLength(1);
    expect(exportReqs[0]?.scope).toEqual({ kind: "sheets", sheetIds: ["sh-m201", "sh-e101", "sh-a101"] });

    let writtenBytes: Uint8Array | undefined;
    const files = await exportScriptRequests(model, exportReqs, {
      project: { id: "sheet-set-pdf-test", name: "Sheet Set PDF Test" },
      persist: async (artifact) => {
        writtenBytes = artifact.bytes;
        return { filePath: "/tmp/Ordered-Review-Set.pdf" };
      },
    });
    expect(files).toHaveLength(1);
    expect(files[0]?.fileName).toBe("Ordered-Review-Set.pdf");
    expect(files[0]?.mime).toBe("application/pdf");
    expect(writtenBytes).toBeDefined();
    if (!writtenBytes) return;
    const pdf = await PDFDocument.load(writtenBytes);
    expect(pdf.getPageCount()).toBe(3);
  });
});
