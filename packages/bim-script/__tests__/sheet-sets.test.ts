/**
 * @jest-environment node
 *
 * BIMScript native sheet sets (#4237): synthetic reproduction, kit helpers
 * (`documents.sheetSet`, `documents.updateSheetSet`, `documents.sheetSets`,
 * `documents.deleteSheetSet`), `sliceModel` auto-hydration, and queuing
 * combined PDF export from a saved sheet set (`scope: { sheetSet }`).
 */
import {
  DEFAULT_SETTINGS,
  DOCUMENTS_SHEET_SETS_FEATURE,
  SHEET_MARKUPS_FEATURE,
  asRevision,
  commandSchema,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { checkScriptOutput, defineScript, documents, runScript, sliceModel, type ScriptDefinition } from "../src";
import sheetSetsExample from "../examples/sheet-sets";

const FEATURES = [DOCUMENTS_SHEET_SETS_FEATURE];
const HASH = `sha256:${"4".repeat(64)}`;

function emptyModel(): ModelState {
  return {
    modelId: "script-sheet-sets",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function applySteps(model: ModelState, commands: readonly Command[]): ModelState {
  let current = model;
  for (const raw of commands) {
    const cmd = commandSchema.parse(raw);
    const res = withUpgradePolicy((f) => FEATURES.includes(f), () => executeCommand(current, cmd));
    if (!res.ok) throw new Error(`Failed ${cmd.type}: ${res.error.message}`);
    current = { ...res.model, revision: asRevision(Number(current.revision) + 1) };
  }
  return current;
}

async function run(script: ScriptDefinition, model: ModelState, features: readonly string[] = FEATURES) {
  return runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], features),
    values: {},
    scriptHash: HASH,
  });
}

describe("BIMScript native sheet sets", () => {
  it("runs the #4237 synthetic reproduction cleanly on an empty model", async () => {
    const repro = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_sheet_set", setId: "synthetic-01", name: "Sample permit set", sheetIds: [] });
      },
    });
    const out = await run(repro, emptyModel());
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const check = checkScriptOutput(emptyModel(), JSON.parse(JSON.stringify(out)), { features: FEATURES });
    expect(check.kind === "edits" && check.ok).toBe(true);
    const saved = applySteps(emptyModel(), out.batches.flatMap((b) => b.commands));
    expect(saved.elements["synthetic-01"]).toMatchObject({
      kind: "sheet_set",
      name: "Sample permit set",
      sheetIds: [],
    });
  });

  it("creates, lists, renames, reorders, exports to PDF, and deletes sheet sets while preserving source sheets", async () => {
    const setup = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        const s1 = documents.sheet(ctx, { id: "sh-a101", number: "A-101", name: "Floor Plan" });
        const s2 = documents.sheet(ctx, { id: "sh-m101", number: "M-101", name: "HVAC Plan" });
        const s3 = documents.sheet(ctx, { id: "sh-e101", number: "E-101", name: "Power Plan" });
        const setId = documents.sheetSet(ctx, {
          id: "set-permit",
          name: "Permit Set",
          sheets: ["E-101", s1, "M-101"],
          purpose: "Permit",
        });
        expect(setId).toBe("set-permit");
        expect(documents.sheetSets(ctx)).toEqual([
          {
            id: "set-permit",
            name: "Permit Set",
            purpose: "Permit",
            sheetIds: [s3, s1, s2],
            sheets: [
              { id: s3, number: "E-101", title: "Power Plan" },
              { id: s1, number: "A-101", title: "Floor Plan" },
              { id: s2, number: "M-101", title: "HVAC Plan" },
            ],
          },
        ]);
      },
    });
    const out1 = await run(setup, emptyModel());
    expect(out1.kind).toBe("edits");
    if (out1.kind !== "edits") return;
    let model = applySteps(emptyModel(), out1.batches.flatMap((b) => b.commands));

    // Read & export using ONLY reads: { kinds: ["sheet_set"] } (member sheets auto-hydrated in slice!)
    const readAndExport = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet_set"] },
      parameters: {},
      run(ctx) {
        const sets = documents.sheetSets(ctx);
        expect(sets).toHaveLength(1);
        expect(sets[0]?.sheets.map((m) => m.number)).toEqual(["E-101", "A-101", "M-101"]);
        const req = documents.exportModel(ctx, { format: "pdf", scope: { sheetSet: "Permit Set" }, fileName: "Permit.pdf" });
        expect(req.scope).toEqual({ kind: "sheets", sheetIds: ["sh-e101", "sh-a101", "sh-m101"] });
      },
    });
    const outExport = await run(readAndExport, model);
    expect(outExport.kind).toBe("edits");
    if (outExport.kind !== "edits") return;
    expect(outExport.steps).toBe(0);
    const exportsList = outExport.exports ?? [];
    expect(exportsList).toHaveLength(1);
    expect(exportsList[0]?.scope).toEqual({ kind: "sheets", sheetIds: ["sh-e101", "sh-a101", "sh-m101"] });

    // Rename, reorder, clear purpose, then delete set while keeping source sheets intact
    const editAndDelete = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.updateSheetSet(ctx, "Permit Set", {
          name: "Bid Set",
          sheets: ["A-101", "E-101"],
          purpose: null,
        });
        expect(documents.sheetSets(ctx)[0]).toMatchObject({
          id: "set-permit",
          name: "Bid Set",
          purpose: null,
          sheetIds: ["sh-a101", "sh-e101"],
        });
        documents.deleteSheetSet(ctx, "Bid Set");
        expect(documents.sheetSets(ctx)).toEqual([]);
        expect(ctx.model.ofKind("sheet").map((s) => s.id).sort()).toEqual(["sh-a101", "sh-e101", "sh-m101"]);
      },
    });
    const outEdit = await run(editAndDelete, model);
    expect(outEdit.kind).toBe("edits");
    if (outEdit.kind !== "edits") return;
    model = applySteps(model, outEdit.batches.flatMap((b) => b.commands));
    expect(model.elements["sh-a101"]?.kind === "sheet" && !model.elements["sh-a101"].deleted).toBe(true);
    expect(model.elements["sh-e101"]?.kind === "sheet" && !model.elements["sh-e101"].deleted).toBe(true);
    expect(model.elements["sh-m101"]?.kind === "sheet" && !model.elements["sh-m101"].deleted).toBe(true);
  });

  it("validates a sheet read by ID against live siblings without following overlapping sets", async () => {
    const model = applySteps(emptyModel(), [
      { type: "create_sheet", sheetId: "plan", name: "Plan", number: "X1" },
      { type: "create_sheet", sheetId: "detail", name: "Details", number: "X2" },
      // An omitted ID shadows the included sibling’s number.
      { type: "create_sheet", sheetId: "X2", name: "Other", number: "X3" },
      { type: "create_sheet_set", setId: "pair", name: "Pair", sheetIds: ["plan", "detail"] },
      { type: "create_sheet_set", setId: "more", name: "More", sheetIds: ["detail", "X2"] },
    ]);
    const edit = defineScript({
      kind: "layout", reads: { ids: ["plan"] }, parameters: {},
      run(ctx) {
        documents.setSheet(ctx, "plan", { name: "Revised plan" });
        expect(documents.sheetSets(ctx)).toMatchObject([
          { id: "pair", sheets: [{ number: "X1", title: "Revised plan" }, { number: "X2", title: "Details" }] },
        ]);
      },
    });
    const output = await run(edit, model);
    expect(output).toMatchObject({ kind: "edits", steps: 1 });
    const slice = sliceModel(model, { ids: "selection" }, ["plan"], FEATURES);
    expect(Object.keys(slice.elements).sort()).toEqual(["detail", "pair", "plan"]);
    expect(slice.sheetReads).toEqual(expect.arrayContaining(["x1", "detail"]));
    expect(slice.sheetReads).not.toContain("x2");

    const marked = withUpgradePolicy((feature) => feature === SHEET_MARKUPS_FEATURE, () =>
      executeCommand(model, {
        type: "add_sheet_markup", sheetId: "detail", itemId: "review",
        points: [{ x: 280, y: 230 }, { x: 320, y: 270 }],
        markup: { tool: "marker", color: "#dc2626", widthMm: 2.4, status: "open", note: "Coordinate detail" },
      }));
    if (!marked.ok) throw new Error(marked.error.message);
    const reads = { ids: ["plan"] };
    const live = [...FEATURES, SHEET_MARKUPS_FEATURE];
    expect(sliceModel(marked.model, reads, [], live).elements.review?.kind).toBe("drawing_item");
    expect(sliceModel(marked.model, { ids: ["X2"] }, [], live).elements.plan).toBeUndefined();

    const allSets = sliceModel(model, { kinds: ["sheet_set"] }, [], FEATURES);
    expect(allSets.sheetReads).toBe("all");
    expect(Object.keys(allSets.elements).sort()).toEqual(["X2", "detail", "more", "pair", "plan"]);
    const withoutPair = applySteps(model, [{ type: "delete_sheet_set", setId: "pair" }]);
    const single = sliceModel(withoutPair, { ids: ["plan"] }, [], FEATURES);
    expect(Object.keys(single.elements)).toEqual(["plan"]);

    const missing = { ...model.elements };
    delete missing.detail;
    await expect(run(edit, { ...model, elements: missing })).rejects.toThrow(/lists sheet detail, which no longer exists/);
  });

  it("only matches a sheet set by name when no ID was supplied", async () => {
    const model = applySteps(emptyModel(), [
      { type: "create_sheet", sheetId: "plan", number: "A-101", name: "Floor plan" },
      { type: "create_sheet", sheetId: "power", number: "E-101", name: "Power plan" },
      { type: "create_sheet_set", setId: "original", name: "Permit", sheetIds: ["plan"] },
    ]);
    const save = (id?: string, name = "PERMIT") => run(defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.sheetSet(ctx, { ...(id === undefined ? {} : { id }), name, sheets: ["power"] });
      },
    }), model);

    for (const id of [["original"], null, 1, " "]) {
      await expect(save(id as unknown as string)).rejects.toThrow(/sheet set reference must be a non-empty string/);
    }
    await expect(run(defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.deleteSheetSet(ctx, ["original"] as unknown as string);
      },
    }), model)).rejects.toThrow(/sheet set reference must be a non-empty string/);
    await expect(save("different")).rejects.toThrow(/already exists/);
    await expect(save("plan")).rejects.toThrow(/already used/);
    for (const out of [await save(), await save("original", "Bid")]) {
      expect(out.kind).toBe("edits");
      if (out.kind !== "edits") return;
      expect(out.batches.flatMap(b => b.commands)).toEqual([
        expect.objectContaining({ type: "update_sheet_set", setId: "original", sheetIds: ["power"] }),
      ]);
    }
  });

  it("refuses duplicates, missing sheets, empty set PDF export, and non-PDF sheetSet export", async () => {
    const model = applySteps(emptyModel(), [
      { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "Plan" },
      { type: "create_sheet_set", setId: "set-empty", name: "Empty Set", sheetIds: [] },
    ]);

    const dup = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.sheetSet(ctx, { name: "Dup", sheets: ["A-101", "sh-1"] });
      },
    });
    await expect(run(dup, model)).rejects.toThrow(/more than once/);

    const missing = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.sheetSet(ctx, { name: "Missing", sheets: ["NO-SUCH"] });
      },
    });
    await expect(run(missing, model)).rejects.toThrow(/Sheet "NO-SUCH" was not found/);

    const emptyPdf = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, { format: "pdf", scope: { sheetSet: "Empty Set" } });
      },
    });
    await expect(run(emptyPdf, model)).rejects.toThrow(/has no sheets to export/);

    const wrongFmt = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "sheet_set"] },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, { format: "dwg", scope: { sheetSet: "Empty Set" } });
      },
    });
    await expect(run(wrongFmt, model)).rejects.toThrow(/requires PDF format/);
  });

  it("runs the worked sheet-sets example cleanly", async () => {
    const out = await run(sheetSetsExample, emptyModel());
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const check = checkScriptOutput(emptyModel(), JSON.parse(JSON.stringify(out)), { features: FEATURES });
    expect(check.kind === "edits" && check.ok).toBe(true);
    const exampleExports = out.exports ?? [];
    expect(exampleExports).toHaveLength(1);
    expect(exampleExports[0]?.scope.kind).toBe("sheets");
  });
});
