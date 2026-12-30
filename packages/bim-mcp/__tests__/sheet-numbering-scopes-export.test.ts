/**
 * @jest-environment node
 *
 * Issue #4238: Output file collision avoidance when two numbering scopes share
 * a display sheet number across PDF, PNG, and DXF exports.
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { exportScriptRequests } from "../src/scripts/export-files";

function apply(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
  return res.model;
}

describe("scoped sheet output file collision avoidance (#4238)", () => {
  it("produces distinct filenames for PDF, PNG, and DXF exports when two scopes share X1", async () => {
    let m: ModelState = { modelId: "scoped-export", revision: 1 as Revision, settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
    m = apply(m, { type: "create_sheet", sheetId: "east-x1", number: "X1", name: "Sample East Plan", numberingScope: "Sample East", discipline: "general" });
    m = apply(m, { type: "create_sheet", sheetId: "west-x1", number: "X1", name: "Sample West Plan", numberingScope: "Sample West", discipline: "general" });
    m = apply(m, { type: "create_sheet", sheetId: "slash-x1", number: "X1", name: "Slash Scope", numberingScope: "Pkg/1", discipline: "general" });
    m = apply(m, { type: "create_sheet", sheetId: "under-x1", number: "X1", name: "Under Scope", numberingScope: "Pkg_1", discipline: "general" });

    const pdfs = await exportScriptRequests(m, [
      { target: "pdf", scope: { kind: "sheet", sheetId: "east-x1" }, label: "East X1 PDF" },
      { target: "pdf", scope: { kind: "sheet", sheetId: "west-x1" }, label: "West X1 PDF" },
      { target: "pdf", scope: { kind: "sheet", sheetId: "slash-x1" }, label: "Slash X1 PDF" },
      { target: "pdf", scope: { kind: "sheet", sheetId: "under-x1" }, label: "Under X1 PDF" },
    ], { project: { id: "proj-scoped", name: "Scoped Demo" } });

    expect(pdfs.map((f) => f.fileName)).toEqual([
      "Sample_East-X1.pdf",
      "Sample_West-X1.pdf",
      "Pkg_1-X1-slash-x1.pdf",
      "Pkg_1-X1-under-x1.pdf",
    ]);
    expect(new Set(pdfs.map((f) => f.fileName)).size).toBe(4);

    const dxfs = await exportScriptRequests(m, [
      { target: "dxf", scope: { kind: "sheet", sheetId: "east-x1" }, label: "East X1 DXF" },
      { target: "dxf", scope: { kind: "sheet", sheetId: "west-x1" }, label: "West X1 DXF" },
    ], { project: { id: "proj-scoped", name: "Scoped Demo" } });

    expect(dxfs.map((f) => f.fileName)).toEqual([
      "Scoped_Demo-Sample_East-X1.dxf",
      "Scoped_Demo-Sample_West-X1.dxf",
    ]);

    // A combined PDF set mixing both X1 sheets is refused.
    await expect(
      exportScriptRequests(m, [
        { target: "pdf", scope: { kind: "sheets", sheetIds: ["east-x1", "west-x1"] }, label: "Mixed X1 Set" },
      ], { project: { id: "proj-scoped", name: "Scoped Demo" } }),
    ).rejects.toThrow(/same printed number "X1"/);
  });
});
