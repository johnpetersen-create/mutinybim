/**
 * @jest-environment node
 */
import { DEFAULT_SETTINGS, SHEET_MARKUPS_FEATURE, buildSheetSceneFor, documentIndex, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { MAX_SCRIPT_RENDERS, checkScriptSource, defineScript, markups, runScript, searchReference, sliceModel } from "../src/index";

const FEATURES = [SHEET_MARKUPS_FEATURE] as const;

function runCmd(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(model, cmd));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
  return r.model;
}

function makeModel(): ModelState {
  let m: ModelState = { modelId: "script-markups-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = runCmd(m, { type: "create_view", viewId: "view-mech", name: "Level 1 Mechanical", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m = runCmd(m, { type: "create_sheet", sheetId: "sheet-m101", number: "M-101", name: "MECHANICAL PLAN" });
  m = runCmd(m, { type: "place_viewport", viewportId: "vp-mech", sheetId: "sheet-m101", viewId: "view-mech", center: { x: 300, y: 250 } });
  m = runCmd(m, {
    type: "add_sheet_markup",
    itemId: "mk-1",
    sheetId: "sheet-m101",
    points: [{ x: 280, y: 230 }, { x: 320, y: 270 }],
    markup: { tool: "marker", color: "#dc2626", widthMm: 2.4, status: "open", note: "Shift branch duct" },
  });
  return m;
}

describe("bim-script markups kit & ctx.render", () => {
  it.each([{ statuses: ["open"] }, { stats: "open" }, { status: "" }, { status: false }, { status: null }, ["open"]])(
    "refuses a malformed clear filter %j before staging a sheet-wide deletion",
    async (options) => {
      const script = defineScript({
        kind: "layout", reads: { all: true }, parameters: {},
        run(ctx) {
          // The runner can receive unchecked options from a script.
          // @ts-expect-error Deliberately exercise malformed inputs.
          markups.clear(ctx, "M-101", options);
        },
      });
      await expect(runScript(script, { slice: sliceModel(makeModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "invalid" }))
        .rejects.toThrow(/markups\.clear/);
    },
  );

  it.each([
    ["Set", new Set(["resolved"])],
    ["inherited key", Object.create({ statuses: ["open"] }) as unknown],
    ["undefined status", { status: undefined }],
    ["undefined unsupported option", { statuses: undefined }],
  ] as const)(
    "refuses a filter with %s before staging a sheet-wide deletion", async (_description, danger) => {
      const script = defineScript({
        kind: "layout", reads: { all: true }, parameters: {},
        run(ctx) {
          markups.clear(ctx, "M-101", danger as { status?: "resolved" });
        },
      });
      await expect(runScript(script, { slice: sliceModel(makeModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "bad-options" }))
        .rejects.toThrow(/markups\.clear/);
    },
  );

  it("leaves both marks intact after malformed kit filters and hidden raw filters", async () => {
    const model = runCmd(makeModel(), { type: "add_sheet_markup", itemId: "done", sheetId: "sheet-m101",
      points: [{ x: 40, y: 30 }], markup: { status: "resolved" } });
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const map = new Map([["status", "resolved"]]);
        for (const filter of [map, Object.assign(new Map(map), { status: "resolved" })]) {
          try {
            markups.clear(ctx, "M-101", filter as { status?: "resolved" });
          } catch (error) {
            ctx.report("refusal", String(error));
          }
        }
        const clear = { type: "clear_sheet_markups", sheetId: "sheet-m101" } as const;
        try {
          ctx.edit(Object.defineProperty(clear, "status", { value: "resolved" }));
        } catch (error) {
          ctx.report("refusal", String(error));
        }
        ctx.report("remaining", markups.list(ctx, "M-101").map(m => [m.id, m.status]));
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "caught" });
    expect(output).toMatchObject({ steps: 0, report: [
      { value: expect.stringMatching(/markups\.clear.*plain/) },
      { value: expect.stringMatching(/markups\.clear.*plain/) },
      { value: expect.stringMatching(/clear_sheet_markups.*valid edit/) },
      { value: expect.arrayContaining([["mk-1", "open"], ["done", "resolved"]]) },
    ] });
  });

  it("keeps a valid clear filter scoped and still allows an explicit sheet-wide clear", async () => {
    const model = runCmd(makeModel(), { type: "add_sheet_markup", itemId: "done", sheetId: "sheet-m101",
      points: [{ x: 40, y: 30 }], markup: { status: "resolved" } });
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        markups.clear(ctx, "M-101", { status: "resolved" });
        ctx.report("left", markups.list(ctx, "M-101").map(m => m.id));
        markups.clear(ctx, "M-101");
        ctx.report("empty", markups.list(ctx, "M-101").length);
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "valid" });
    expect(output).toMatchObject({ steps: 2, report: [{ value: ["mk-1"] }, { value: 0 }] });
  });

  it.each(["resolved", "all"] as const)("prints and frames resolved notes when rendering %s markups", async (status) => {
    const model = runCmd(makeModel(), { type: "update_sheet_markup", itemId: "mk-1", status: "resolved" });
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        markups.renderAllMarkedSheets(ctx, { status, padMm: 5 });
        markups.renderSheet(ctx, "M-101", { focusStatus: status, padMm: 5 });
        markups.renderSheet(ctx, "M-101", { focusStatus: status, includeResolvedMarkups: false, padMm: 5 });
        markups.renderSheet(ctx, "M-101");
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "resolved-review" });
    if (output.kind !== "edits") throw new Error("Expected rendered sheets");
    const renders = output.renders ?? [];
    expect(renders).toHaveLength(5);
    const printed = renders.map(({ includeMarkups, includeResolvedMarkups }) =>
      buildSheetSceneFor(model, "sheet-m101", { projectName: "Test", includeMarkups, includeResolvedMarkups })
        .primitives.some(p => p.kind === "stroke" && p.markupLabel?.markupIds?.includes("mk-1")),
    );
    expect(printed).toEqual([true, true, true, false, false]);
    expect(renders[0]?.regionMm).toBeUndefined();
    expect(renders[1]?.regionMm).toEqual(renders[2]?.regionMm);
    expect(renders[1]?.regionMm?.max.x).toBeGreaterThan(renders[3]!.regionMm!.max.x);
  });

  it("keeps a near miss on the sheet without assigning it to a plan in either review read", async () => {
    let model = runCmd(makeModel(), { type: "update_sheet_markup", itemId: "mk-1", status: "resolved" });
    model = runCmd(model, { type: "set_view_crop", viewId: "view-mech", keepViewportCenter: true,
      crop: { min: { x: 0, y: 0 }, max: { x: 4800, y: 4800 } } });
    model = runCmd(model, { type: "add_sheet_markup", itemId: "near", sheetId: "sheet-m101",
      points: [{ x: 220, y: 210 }, { x: 260, y: 170 }] });
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        ctx.report("sheets", markups.sheetsWithMarkups(ctx));
        ctx.report("items", markups.list(ctx, "M-101", { status: "open" }));
        ctx.report("control", markups.list(ctx, "M-101", { status: "resolved" }));
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "near" });
    if (output.kind !== "edits") throw new Error("Expected review reads");
    expect(output.report).toMatchObject([
      { label: "sheets", value: [{ markupIds: ["near"], viewports: [] }] },
      { label: "items", value: [{ id: "near", viewports: [] }] },
      { label: "control", value: [{ id: "mk-1", viewports: [{ viewportId: "vp-mech" }] }] },
    ]);
  });

  it("lists marked sheets, reads markups, and queues renders in a read-only script", async () => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const sheets = markups.sheetsWithMarkups(ctx);
        const items = markups.list(ctx, "M-101");
        markups.renderSheet(ctx, "M-101", { focusStatus: "open", monochromeSheet: true });
        ctx.report("sheets", sheets);
        ctx.report("items", items);
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "test-1" });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;
    expect(output.steps).toBe(0);
    expect(output.renders).toHaveLength(1);
    expect(output.renders![0]!.kind).toBe("sheet");
    expect(output.renders![0]!.targetId).toBe("sheet-m101");
    expect(output.renders![0]!.monochromeSheet).toBe(true);
    expect(output.renders![0]!.regionMm).toBeDefined();
    // 320 mm ink edge plus 45 mm crop padding alone misses the label width.
    expect(output.renders![0]!.regionMm?.max.x).toBeGreaterThan(390);
    const sheetsReport = output.report?.find((r) => r.label === "sheets");
    const sheets = sheetsReport?.value as Array<{ number: string; openCount: number }>;
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.number).toBe("M-101");
    expect(sheets[0]!.openCount).toBe(1);
  });

  it("reads ordered paper points on request, including off-plan ink, without changing default reports", async () => {
    const points = Array.from({ length: 500 }, (_, i) => ({ x: 50 - i * 0.01, y: 20 }));
    const model = runCmd(makeModel(), { type: "add_sheet_markup", itemId: "long", sheetId: "sheet-m101",
      points, markup: { status: "resolved" } });
    const script = defineScript({
      kind: "layout", reads: { kinds: ["sheet", "drawing_item"] }, parameters: {},
      run(ctx) {
        const [summary] = markups.list(ctx, "M-101", { status: "resolved" });
        const marks = markups.list(ctx, "M-101", { status: "resolved", includePaperPoints: true });
        const ink = marks[0]?.paperPointsMm;
        ctx.report("default", summary);
        ctx.report("ink", [marks.length, ink?.length, ink?.[0], ink?.[212], ink?.[499]]);
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "ink" });
    if (output.kind !== "edits") throw new Error("Expected review reads");
    expect(output.steps).toBe(0);
    expect(output.report?.[0]?.value).toMatchObject({ id: "long", pointCount: 500, viewports: [] });
    expect(output.report?.[0]?.value).not.toHaveProperty("paperPointsMm");
    expect(output.report?.[1]?.value).toEqual([1, 500, { x: 50, y: 20 }, { x: 47.88, y: 20 }, { x: 45.01, y: 20 }]);
  });

  it("frames a later note edit in queued close-ups without changing explicit or full-sheet renders", async () => {
    const model = makeModel();
    const manual = { min: { x: 270, y: 225 }, max: { x: 340, y: 275 } };
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const ids = ["mk-1"];
        markups.renderSheet(ctx, "M-101", { focusMarkupIds: ids, padMm: 5, label: "  Early  " });
        markups.renderAllMarkedSheets(ctx, { mode: "crop", padMm: 5 });
        markups.renderSheet(ctx, "M-101", { focusStatus: "open", regionMm: manual });
        markups.renderSheet(ctx, "M-101");
        markups.renderSheet(ctx, "M-101", { focusMarkupIds: ids, regionIn: { min: { x: 1, y: 2 }, max: { x: 3, y: 4 } } });
        ids.length = 0;
        markups.setNote(ctx, ["mk-1"], "Recheck every diffuser clearance before approving this ceiling layout. Coordinate the supply branches with the new lighting supports.");
        markups.renderSheet(ctx, "M-101", { focusStatus: "open", padMm: 5 });
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "recrop" });
    if (output.kind !== "edits") throw new Error("Expected an edit");
    const [early, all, explicit, full, inches, late] = output.renders ?? [];
    expect(late?.regionMm?.max.x).toBeGreaterThan(420);
    expect(early?.regionMm).toEqual(late?.regionMm);
    expect(all?.regionMm).toEqual(late?.regionMm);
    expect(early?.label).toBe("Early");
    expect(explicit?.regionMm).toEqual(manual);
    expect(full?.regionMm).toBeUndefined();
    expect(inches?.regionMm).toEqual({ min: { x: 25.4, y: 50.8 }, max: { x: 76.2, y: 101.6 } });
  });

  it("keeps a close-up bounded to its original area when the selected stroke disappears", async () => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        markups.renderSheet(ctx, "M-101", { focusStatus: "open" });
        markups.clear(ctx, "M-101");
        markups.add(ctx, "M-101", { points: [{ x: 10, y: 10 }, { x: 15, y: 10 }] });
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "cleared" });
    if (output.kind !== "edits") throw new Error("Expected an edit");
    expect(output.renders?.[0]?.regionMm?.min.x).toBeGreaterThan(200);
  });

  it("can add, yellow-line (markAddressed), and clear markups through kernel commands", async () => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.label("Mark up and yellow-line M-101");
        markups.markAddressed(ctx, ["mk-1"], { note: "Moved branch duct 18 inches north" });
        const added = markups.add(ctx, "M-101", {
          points: [{ x: 100, y: 100 }, { x: 160, y: 130 }],
          color: "#9333ea",
          tool: "marker",
          note: "Verify diffuser CFM",
        });
        ctx.report("added", added);
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "test-2" });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;
    expect(output.batches).toHaveLength(1);
    const applied = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(model, output.batches[0]!));
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const list = documentIndex(applied.model).markupsBySheet.get("sheet-m101") ?? [];
    expect(list).toHaveLength(2);
    expect(list.find((i) => i.id === "mk-1")?.markup?.status).toBe("addressed");
    expect(list.find((i) => i.id === "mk-1")?.markup?.addressedNote).toBe("Moved branch duct 18 inches north");
  });

  it("saves the documented highlightColor and gives addressedColor precedence", async () => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const pin = markups.comment(ctx, "M-101", { at: { x: 120, y: 120 }, text: "Check clearance" });
        markups.markAddressed(ctx, ["mk-1", pin], { note: "Checked", highlightColor: "#ffeb3b" });
        markups.markAddressed(ctx, pin, { highlightColor: "#ffeb3b", addressedColor: "#ffe066" });
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "backcheck-color" });
    if (output.kind !== "edits") throw new Error("Expected markup edits");
    const applied = runCmd(model, output.batches[0]!);
    const items = documentIndex(applied).markupsBySheet.get("sheet-m101") ?? [];
    expect(items.find(i => i.id === "mk-1")?.markup).toMatchObject({
      status: "addressed", note: "Shift branch duct", addressedNote: "Checked", addressedColor: "#ffeb3b",
    });
    expect(items.find(i => i.markup?.markupKind === "comment")?.markup?.addressedColor).toBe("#ffe066");
  });

  it("writes and removes a markup note with markups.setNote, and finds it by search", async () => {
    let model = makeModel();
    // A second stroke of the same hand-drawn mark, drawn with no words.
    model = runCmd(model, { type: "add_sheet_markup", itemId: "mk-bare", sheetId: "sheet-m101", points: [{ x: 320, y: 230 }, { x: 280, y: 270 }] });
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.label("Put words on the bare stroke");
        const bare = markups.list(ctx, "M-101").filter((m) => !m.note).map((m) => m.id);
        ctx.report("bare", bare);
        markups.setNote(ctx, bare, "  Shift branch duct  ");
        expect(() => markups.setNote(ctx, bare, "   ")).toThrow(/needs some words/);
        expect(() => markups.setNote(ctx, bare, "x".repeat(501))).toThrow(/up to 500 characters/);
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "test-note" });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;
    expect(output.report?.find((r) => r.label === "bare")?.value).toEqual(["mk-bare"]);
    const applied = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(model, output.batches[0]!));
    if (!applied.ok) throw new Error(applied.error.message);
    const items = documentIndex(applied.model).markupsBySheet.get("sheet-m101") ?? [];
    expect(items.map((i) => i.markup?.note)).toEqual(["Shift branch duct", "Shift branch duct"]);
    // Both strokes now share the note, so the check set prints it once, on the first stroke.
    const scene = buildSheetSceneFor(applied.model, "sheet-m101", { projectName: "Test", includeMarkups: true });
    const labels = scene.primitives.flatMap((p) => (p.kind === "stroke" && p.markupLabel ? [p.markupLabel] : []));
    expect(labels.map((l) => [l.lines.join(" "), l.markupIds])).toEqual([["Shift branch duct", ["mk-1", "mk-bare"]]]);

    const cleared = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(applied.model, { type: "update_sheet_markup", itemId: "mk-bare", note: null }));
    if (!cleared.ok) throw new Error(cleared.error.message);
    expect(documentIndex(cleared.model).markupsBySheet.get("sheet-m101")!.find((i) => i.id === "mk-bare")?.markup?.note).toBeUndefined();

    for (const query of ["markup note", "print note beside markup", "check set markup words"]) {
      expect(searchReference(query).slice(0, 3).map((hit) => hit.name)).toContain("markups.setNote");
    }
  });

  it("fits marked sheets into the slots left by earlier renders and still lists every sheet", async () => {
    let model = makeModel();
    for (const number of ["A-101", "P-101"]) {
      model = runCmd(model, { type: "create_sheet", sheetId: number, number, name: "PLAN" });
      model = runCmd(model, { type: "add_sheet_markup", itemId: `mark-${number}`, sheetId: number, points: [{ x: 120, y: 100 }] });
    }
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.render({ kind: "view", targetId: "view-mech", label: "Original plan" });
        // Five slots cannot fit three pairs. First give each sheet a full image.
        const first = markups.renderAllMarkedSheets(ctx);
        expect(first.queuedRenders.map(r => r.targetId)).toEqual(first.sheets.map(s => s.sheetId));
        expect(first.queuedRenders).toHaveLength(3);
        const crop = markups.renderAllMarkedSheets(ctx, { mode: "crop", maxImages: 1 });
        expect(crop.queuedRenders).toHaveLength(1);
        const last = markups.renderAllMarkedSheets(ctx, { mode: "full" });
        expect(last.queuedRenders).toHaveLength(1);
        const exhausted = markups.renderAllMarkedSheets(ctx);
        expect(exhausted.queuedRenders).toHaveLength(0);
        expect(exhausted.sheets).toEqual(first.sheets);
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "remaining-renders" });
    if (output.kind !== "edits") throw new Error("Expected a render preview");
    expect(output.renders?.[0]?.label).toBe("Original plan");
    expect(output.renders?.map(r => !!r.regionMm)).toEqual([false, false, false, false, true, false]);
  });

  it("caps render requests per script run at MAX_SCRIPT_RENDERS", async () => {
    const model = makeModel();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        for (let i = 0; i < 8; i++) {
          markups.renderSheet(ctx, "M-101", { label: `Render ${i}` });
        }
      },
    });
    await expect(
      runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "test-3" }),
    ).rejects.toThrow(/at most 6/i);
    expect(MAX_SCRIPT_RENDERS).toBe(6);
  });

  it("passes script source check and is discoverable via bim_script_reference", () => {
    const source = `
import { defineScript, markups } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "viewport", "view", "drawing_item"] },
  parameters: {},
  run(ctx) {
    const list = markups.sheetsWithMarkups(ctx);
    markups.renderAllMarkedSheets(ctx, { monochromeSheet: true });
    ctx.report("sheets", list);
  },
});
`;
    const checked = checkScriptSource(source);
    expect(checked).toEqual([]);
    const hits = searchReference("redline");
    expect(hits.some((e) => e.name.startsWith("markups."))).toBe(true);
  });
});

describe("bulk marked sheet PNG opt-in", () => {
  const render = async (save?: boolean) => {
    const script = defineScript({
      kind: "layout", reads: { kinds: ["sheet", "drawing_item"] }, parameters: {},
      run(ctx) {
        markups.renderAllMarkedSheets(ctx, { mode: "both", ...(save === undefined ? {} : { save }) });
      },
    });
    return runScript(script, { slice: sliceModel(makeModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "save-marked" });
  };

  it("refuses a text flag instead of persisting both previews", async () => {
    // An untyped option must never opt a reader into saved files.
    await expect(render("false" as never)).rejects.toThrow("save must be true or false");
  });

  it("keeps both previews transient unless saving is explicit", async () => {
    for (const save of [undefined, false, true]) {
      const output = await render(save);
      if (output.kind !== "edits") throw new Error("Expected rendered sheets");
      expect(output.renders).toHaveLength(2);
      expect(output.exports ?? []).toHaveLength(save ? 2 : 0);
      if (save) {
        expect(output.exports?.[0]).toMatchObject({ target: "png", scope: { kind: "sheet", sheetId: "sheet-m101" } });
        expect(output.exports?.[0]?.image?.regionMm).toBeUndefined();
        expect(output.exports?.[1]?.image?.regionMm).toBeDefined();
        expect(output.exports?.[1]?.image?.regionMm).toEqual(output.renders?.[1]?.regionMm);
      }
    }
  });
});

it("keeps saving rendered files discoverable alongside PDF underlays", () => {
  for (const [query, name] of [
    ["save sheet PNG to Files", "documents.renderSheet"],
    ["save view PNG to Files", "documents.renderView"],
    ["save a plan view PDF to Files", "documents.exportModel"],
  ] as const) {
    expect(searchReference(query, 3).map(hit => hit.name)).toContain(name);
  }
  const files = searchReference("Files page", 8).map(hit => hit.name);
  expect(files).toEqual(expect.arrayContaining(["documents.renderSheet", "documents.renderView", "documents.exportModel"]));
});
