/**
 * @jest-environment node
 *
 * Issue #4238: Script kit support for independent sheet numbering scopes.
 */
import {
  DEFAULT_SETTINGS,
  DOCUMENTS_SHEET_NUMBERING_SCOPE_FEATURE,
  SHEET_MARKUPS_FEATURE,
  calloutHead,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type Sheet,
} from "@permitzip/bim-kernel";
import { defineScript, documents, kitExample, markups, runScript, sliceModel, units } from "../src/index";

const FEATURES = [DOCUMENTS_SHEET_NUMBERING_SCOPE_FEATURE, SHEET_MARKUPS_FEATURE] as const;

function emptyModel(): ModelState {
  return {
    modelId: "script-sheet-scopes",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function applyBatches(model: ModelState, batches: readonly Command[]): ModelState {
  let cur = model;
  for (const batch of batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(cur, batch));
    if (!r.ok) throw new Error(`${batch.type}: ${r.error.message}`);
    cur = r.model;
  }
  return cur;
}

describe("script kit sheet numbering scopes (#4238)", () => {
  it("keeps a reused sheet ID distinct from a reused printed number", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        documents.sheet(ctx, { id: "same-id", number: "X1", name: "First" });
        documents.sheet(ctx, { id: "same-id", number: "X1", name: "Second" });
      },
    });
    await expect(runScript(script, {
      slice: sliceModel(emptyModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "duplicate-sheet-id",
    })).rejects.toThrow(/same-id is already used by another element\.?$/);
  });

  it("explains independent numbering only when supported and accepts distinct scopes", async () => {
    const base = emptyModel();

    // Without numberingScope: exact issue reproduction refuses step 2.
    const unscopedScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        for (const group of ["Sample East", "Sample West"]) {
          documents.sheet(ctx, { number: "X1", name: group, group, discipline: "general" });
        }
      },
    });
    const preview = (features: readonly string[]) => runScript(unscopedScript, {
      slice: { ...sliceModel(base, unscopedScript.manifest.reads, [], features), addOns: [] }, values: {}, scriptHash: "repro-unscoped",
    });
    await expect(preview(FEATURES)).rejects.toThrow(/Sheet X1 already exists.*numberingScope.*group.*sheet sets do not change numbering\.$/i);
    // Older servers only support the original remedy.
    await expect(preview([])).rejects.toThrow(/Sheet X1 already exists\. Pick another number\.$/);

    // With explicit numberingScope: both packages create X1 and X2 with unique IDs and independent display groups.
    const scopedScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const ids: Record<string, string> = {};
        for (const pkg of ["Sample East", "Sample West"]) {
          ids[`${pkg}:X1`] = documents.sheet(ctx, { number: "X1", name: `${pkg} Overview`, group: "Combined Folder", numberingScope: pkg, discipline: "general" });
          ids[`${pkg}:X2`] = documents.sheet(ctx, { number: "X2", name: `${pkg} Details`, group: "Combined Folder", numberingScope: pkg, discipline: "general" });
        }
        const eastOnly = documents.sheets(ctx, { order: "number", numberingScope: "Sample East" });
        const allByNum = documents.sheets(ctx, { order: "number" });
        ctx.report("result", {
          ids,
          eastOnly: eastOnly.map((s) => `${s.numberingScope}:${s.number}`),
          allOrder: allByNum.map((s) => `${s.numberingScope}:${s.number}`),
        });
      },
    });
    const out = await runScript(scopedScript, { slice: sliceModel(base, scopedScript.manifest.reads, [], FEATURES), values: {}, scriptHash: "repro-scoped" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const report = out.report?.[0]?.value as { ids: Record<string, string>; eastOnly: string[]; allOrder: string[] };
    expect(new Set(Object.values(report.ids)).size).toBe(4);
    expect(report.eastOnly).toEqual(["Sample East:X1", "Sample East:X2"]);
    expect(report.allOrder).toEqual(["Sample East:X1", "Sample West:X1", "Sample East:X2", "Sample West:X2"]);
  });

  it("rejects ambiguous bare references with an actionable error and resolves explicit sheet IDs across render, export, callouts, and schedules", async () => {
    const setupScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const eastX1 = documents.sheet(ctx, { id: "sheet-east-x1", number: "X1", name: "Sample East Plan", group: "Sample East", numberingScope: "Sample East", discipline: "general" });
        const westX1 = documents.sheet(ctx, { id: "sheet-west-x1", number: "X1", name: "Sample West Plan", group: "Sample West", numberingScope: "Sample West", discipline: "general" });
        const eastX2 = documents.sheet(ctx, { id: "sheet-east-x2", number: "X2", name: "Sample East Detail", group: "Sample East", numberingScope: "Sample East", discipline: "general" });
        const vEast = documents.detailView(ctx, { id: "view-east", name: "East Detail", scale: 12 });
        const vWest = documents.detailView(ctx, { id: "view-west", name: "West Detail", scale: 12 });
        documents.place(ctx, eastX1, vEast, { x: units.in(12), y: units.in(12) });
        documents.place(ctx, westX1, vWest, { x: units.in(12), y: units.in(12) });
        documents.renderSheet(ctx, eastX1);
        documents.renderSheet(ctx, westX1);
        documents.exportModel(ctx, { format: "pdf", scope: { sheet: eastX1 } });
        documents.exportModel(ctx, { format: "pdf", scope: { sheet: westX1 } });
        documents.exportModel(ctx, { format: "pdf", scope: { sheets: [eastX1, eastX2] } });
      },
    });
    const out = await runScript(setupScript, { slice: sliceModel(emptyModel(), setupScript.manifest.reads, [], FEATURES), values: {}, scriptHash: "scoped-setup" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.renders?.map((r) => [r.targetId, r.label])).toEqual([
      ["sheet-east-x1", "Sheet X1 [Sample East] (Sample East Plan)"],
      ["sheet-west-x1", "Sheet X1 [Sample West] (Sample West Plan)"],
    ]);
    expect(out.exports?.map((e) => e.label)).toEqual([
      "Sheet X1 [Sample East] (PDF)",
      "Sheet X1 [Sample West] (PDF)",
      "2 sheets (PDF)",
    ]);

    const saved = applyBatches(emptyModel(), out.batches);
    expect(calloutHead(saved, { viewId: "view-east" })).toMatchObject({ sheetId: "sheet-east-x1", bottom: "X1" });
    expect(calloutHead(saved, { viewId: "view-west" })).toMatchObject({ sheetId: "sheet-west-x1", bottom: "X1" });

    // Ambiguous bare "X1" rejected across inspectSheet, renderSheet, exportModel, markups.
    for (const check of [
      (ctx: Parameters<typeof documents.inspectSheet>[0]) => { documents.inspectSheet(ctx, "X1"); },
      (ctx: Parameters<typeof documents.renderSheet>[0]) => { documents.renderSheet(ctx, "X1"); },
      (ctx: Parameters<typeof documents.exportModel>[0]) => { documents.exportModel(ctx, { format: "pdf", scope: { sheet: "X1" } }); },
      (ctx: Parameters<typeof documents.exportModel>[0]) => { documents.exportModel(ctx, { format: "pdf", scope: { sheets: ["X1"] } }); },
      (ctx: Parameters<typeof markups.list>[0]) => { markups.list(ctx, "X1"); },
    ]) {
      const s = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: check });
      await expect(
        runScript(s, { slice: sliceModel(saved, s.manifest.reads, [], FEATURES), values: {}, scriptHash: "ambig-check" }),
      ).rejects.toThrow(/ambiguous across numbering scopes.*Sample East.*sheet-east-x1.*Sample West.*sheet-west-x1/);
    }

    // PDF sheet set with two members sharing printed number "X1" is refused!
    const dupSetScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, { format: "pdf", scope: { sheets: ["sheet-east-x1", "sheet-west-x1"] } });
      },
    });
    await expect(
      runScript(dupSetScript, { slice: sliceModel(saved, dupSetScript.manifest.reads, [], FEATURES), values: {}, scriptHash: "dup-pdf-set" }),
    ).rejects.toThrow(/same printed number "X1"/);

    // Explicit sheet ID succeeds for inspectSheet and setSheet (including clearing numberingScope).
    const editScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const info = documents.inspectSheet(ctx, "sheet-east-x1");
        expect(info.numberingScope).toBe("Sample East");
        documents.setSheet(ctx, "sheet-east-x2", { numberingScope: null });
      },
    });
    const edited = await runScript(editScript, { slice: sliceModel(saved, editScript.manifest.reads, [], FEATURES), values: {}, scriptHash: "edit-scope" });
    expect(edited.kind).toBe("edits");
    if (edited.kind !== "edits") return;
    const afterClear = applyBatches(saved, edited.batches);
    expect((afterClear.elements["sheet-east-x2"] as Sheet).props?.numberingScope).toBeUndefined();
  });

  it("registers the scoped-sheet-packages example in the kit catalogue", () => {
    const ex = kitExample("scoped-sheet-packages");
    expect(ex).toBeDefined();
    expect(ex?.source).toContain("numberingScope");
  });
});
