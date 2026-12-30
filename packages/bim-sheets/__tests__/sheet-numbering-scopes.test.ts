/**
 * @jest-environment node
 *
 * Issue #4238: Drawing sets reject ambiguous bare references and duplicate
 * printed sheet numbers, while single-scope sets print with scoped titles and
 * collision-free per-sheet issued filenames.
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { issuedSheetFiles, nodeNoteFonts, renderDrawingSet, resolveSetSheetsChecked } from "../src";

function apply(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
  return res.model;
}

function twoScopeModel(): ModelState {
  let m: ModelState = { modelId: "scoped-sets", revision: 0 as Revision, settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  m = apply(m, { type: "create_sheet", sheetId: "east-x1", number: "X1", name: "Sample East Plan", numberingScope: "Sample East", discipline: "general" });
  m = apply(m, { type: "create_sheet", sheetId: "east-x2", number: "X2", name: "Sample East Details", numberingScope: "Sample East", discipline: "general" });
  m = apply(m, { type: "create_sheet", sheetId: "west-x1", number: "X1", name: "Sample West Plan", numberingScope: "Sample West", discipline: "general" });
  return m;
}

describe("drawing sets with independent sheet numbering scopes (#4238)", () => {
  it("reports ambiguous bare references and duplicate printed numbers distinctly", () => {
    const m = twoScopeModel();

    const ambig = resolveSetSheetsChecked(m, ["X1"]);
    expect(ambig.ambiguous).toHaveLength(1);
    expect(ambig.ambiguous[0]).toMatch(/ambiguous across numbering scopes.*Sample East.*east-x1.*Sample West.*west-x1/);

    const dup = resolveSetSheetsChecked(m, ["east-x1", "west-x1"]);
    expect(dup.duplicateNumber).toMatch(/same printed number "X1"/);

    const all = resolveSetSheetsChecked(m, undefined);
    expect(all.duplicateNumber).toMatch(/same printed number "X1"/);

    const eastOnly = resolveSetSheetsChecked(m, ["east-x1", "east-x2"]);
    expect(eastOnly.ambiguous).toEqual([]);
    expect(eastOnly.missing).toEqual([]);
    expect(eastOnly.duplicateNumber).toBeNull();
    expect(eastOnly.sheets.map((s) => s.id)).toEqual(["east-x1", "east-x2"]);
  });

  it("refuses renderDrawingSet on ambiguous or duplicate-number sets and renders each scope with distinct per-sheet filenames", async () => {
    const m = twoScopeModel();
    const baseOpts = { projectName: "Scoped Demo", title: "Demo Set", renderer: "test", snapshotSha256: "0".repeat(64), noteFonts: nodeNoteFonts() };

    await expect(renderDrawingSet(m, { ...baseOpts, sheets: ["X1"] })).rejects.toThrow(/ambiguous across numbering scopes/);
    await expect(renderDrawingSet(m, { ...baseOpts, sheets: ["east-x1", "west-x1"] })).rejects.toThrow(/same printed number "X1"/);
    await expect(renderDrawingSet(m, { ...baseOpts })).rejects.toThrow(/same printed number "X1"/);

    const eastSet = await renderDrawingSet(m, { ...baseOpts, sheets: ["east-x1", "east-x2"] });
    const westSet = await renderDrawingSet(m, { ...baseOpts, sheets: ["west-x1"] });
    expect(eastSet.sheets.map((s) => [s.number, s.title, s.page])).toEqual([
      ["X1", "Sample East Plan", 1],
      ["X2", "Sample East Details", 2],
    ]);
    expect(westSet.sheets.map((s) => [s.number, s.title, s.page])).toEqual([
      ["X1", "Sample West Plan", 1],
    ]);

    const eastFiles = issuedSheetFiles(eastSet.sheetPdfs, "11111111-1111-4111-8111-111111111111");
    const westFiles = issuedSheetFiles(westSet.sheetPdfs, "11111111-1111-4111-8111-111111111111");
    expect(eastFiles[0]?.name).toContain("Sample_East-X1");
    expect(westFiles[0]?.name).toContain("Sample_West-X1");
    expect(eastFiles[0]?.name).not.toBe(westFiles[0]?.name);
  });
});
