/**
 * @jest-environment node
 *
 * Verifies that:
 * 1. `sliceModel` automatically hydrates sheet review markups (`drawing_item` with
 *    `shape === "markup"`) whenever a sheet is included in
 *    the slice (via `reads.kinds: ["sheet"]` or `reads.ids: [sheetId]`), while leaving
 *    non-markup drawing items out.
 * 2. `markups.list` and `markups.sheetsWithMarkups` throw `ScriptReadError` with clear
 *    guidance on a partial slice that omitted the required sheets rather
 *    than silently returning `[]`.
 */
import {
  DEFAULT_SETTINGS,
  SHEET_MARKUPS_FEATURE,
  commandSchema,
  evaluateSchedule,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type ScheduleDefinition,
} from "@permitzip/bim-kernel";
import { createHeavyModel } from "@permitzip/bim-pack-mechanical/seed";
import { ScriptReadError, defineScript, documents, markups, runScript, sliceModel } from "../src/index";

const FEATURES = [SHEET_MARKUPS_FEATURE] as const;

function runCmd(model: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () => executeCommand(model, cmd));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
  return r.model;
}

function makeModelWithSheetMarkups(): ModelState {
  let m: ModelState = {
    modelId: "markup-slice-test",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  m = runCmd(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = runCmd(m, {
    type: "create_view",
    viewId: "view-e203",
    name: "Level 1 Lighting RCP",
    viewType: "ceiling_plan",
    props: { level: "Level 1", scale: 48 },
  });
  m = runCmd(m, { type: "create_sheet", sheetId: "sheet-e203", number: "E-203", name: "LIGHTING RCP" });
  m = runCmd(m, {
    type: "place_viewport",
    viewportId: "vp-e203",
    sheetId: "sheet-e203",
    viewId: "view-e203",
    center: { x: 300, y: 250 },
  });
  m = runCmd(m, {
    type: "add_sheet_markup",
    itemId: "mk-open-1",
    sheetId: "sheet-e203",
    points: [
      { x: 280, y: 230 },
      { x: 320, y: 270 },
    ],
    markup: { tool: "marker", color: "#dc2626", widthMm: 2.4, status: "open", note: "Align troffers with ceiling grid" },
  });
  m = runCmd(m, {
    type: "add_drawing_item",
    itemId: "note-1",
    ownerId: "sheet-e203",
    shape: "text",
    points: [{ x: 40, y: 40 }],
    text: "GENERAL NOTE",
  });
  return m;
}

describe("script slice markup hydration and partial-slice guards", () => {
  const review = async (model: ModelState, { all = false, includeItems = true, sheet = "E-203" } = {}) => {
    const reads = all ? { all: true } : { kinds: ["sheet", "viewport", "view", ...(includeItems ? ["drawing_item"] : [])] };
    const script = defineScript({
      kind: "layout", reads, parameters: {},
      run(ctx) {
        ctx.report("sheets", markups.sheetsWithMarkups(ctx));
        ctx.report("items", markups.list(ctx, sheet));
      },
    });
    return (await runScript(script, { slice: sliceModel(model, reads, [], FEATURES), values: {}, scriptHash: "plan-centre" })).report;
  };

  it("keeps a note at the last row of M-601 when the terminal schedule cannot be measured", async () => {
    let m = createHeavyModel({ units: 1, segmentsPerTrunk: 5 });
    const schedule: ScheduleDefinition = { category: "air_terminal", columns: [{ field: "mark" }, { field: "type" }, { field: "cfm" }] };
    expect(evaluateSchedule(m, schedule).rows).toHaveLength(10);
    m = runCmd(m, { type: "create_sheet", sheetId: "s1", number: "M-601", name: "Schedules" });
    m = runCmd(m, { type: "create_view", viewId: "sch", name: "Air device schedule", viewType: "schedule", props: { schedule } });
    m = runCmd(m, { type: "place_viewport", viewportId: "vp", sheetId: "s1", viewId: "sch", center: { x: 200, y: 150 } });
    const vp = m.elements.vp;
    if (vp?.kind !== "viewport") throw new Error("Missing schedule viewport");
    const y = vp.center.y + vp.size.y / 2 - 2;
    const note = "Check the last terminal.";
    m = runCmd(m, { type: "add_sheet_markup", itemId: "last", sheetId: "s1",
      points: [{ x: 198, y }, { x: 202, y }], markup: { tool: "marker", color: "#dc2626", status: "open", widthMm: 1.6, note } });
    const hit = { viewportId: "vp", scale: 1 };
    expect(await review(m, { sheet: "M-601", all: true })).toMatchObject([
      { label: "sheets", value: [{ viewports: [hit] }] },
      { label: "items", value: [{ note, viewports: [hit] }] },
    ]);
    expect(await review(m, { sheet: "M-601" })).toMatchObject([
      { label: "Markup viewport coverage", value: expect.stringContaining("all: true") },
      { label: "sheets", value: [{ openCount: 1, viewports: [] }] },
      { label: "items", value: [{ note, viewports: [] }] },
    ]);
  });

  it.each(["section", "detail"] as const)("withholds a fitted %s without its source data and keeps the fixed plan", async (viewType) => {
    let m = makeModelWithSheetMarkups();
    m = runCmd(m, { type: "create_level", levelId: "high", name: "Roof", elevationMm: 32000 });
    const section = { start: { x: 0, y: 0 }, end: { x: 10000, y: 0 }, direction: 1, depthMm: 3000 } as const;
    m = runCmd(m, { type: "create_view", viewId: "other", name: "Fitted view", viewType,
      props: viewType === "section" ? { scale: 48, level: "Level 1", section } : { scale: 48 } });
    if (viewType === "detail") {
      m = runCmd(m, { type: "add_drawing_item", itemId: "offset", ownerId: "other", shape: "line",
        points: [{ x: 20000, y: 10000 }, { x: 30000, y: 10000 }] });
    }
    m = runCmd(m, { type: "place_viewport", viewportId: "vp-other", sheetId: "sheet-e203", viewId: "other", center: { x: 300, y: 250 } });
    m = runCmd(m, { type: "set_view_crop", viewId: "other", cropView: false, keepViewportCenter: true });
    const plan = { viewportId: "vp-e203" };
    const fitted = { viewportId: "vp-other" };
    const partial = [
      { label: "Markup viewport coverage", value: expect.stringContaining("all: true") },
      { label: "sheets", value: [{ viewports: [plan] }] },
      { label: "items", value: [{ viewports: [plan] }] },
    ];
    expect(await review(m, { includeItems: false })).toMatchObject(partial);
    const full = await review(m, { all: true });
    expect(full).toMatchObject([
      { label: "sheets", value: [{ viewports: [plan, fitted] }] },
      { label: "items", value: [{ viewports: [plan, fitted] }] },
    ]);
    if (viewType === "detail") expect(await review(m)).toEqual(full);
    else expect(await review(m)).toMatchObject(partial);
  });

  it("keeps the review note without guessing an uncropped plan's centre from a partial read", async () => {
    const grid = commandSchema.parse({
      type: "create_element", elementId: "grid-a", kind: "grid", levelId: "lvl-1", label: "A",
      placement: { kind: "line", start: { x: 30000, y: 6000 }, end: { x: 34000, y: 6000 } },
    });
    const fixed = makeModelWithSheetMarkups();
    const added = withUpgradePolicy(() => true, () => executeCommand(fixed, grid));
    if (!added.ok) throw new Error(added.error.message);
    const fitted = runCmd(added.model, { type: "set_view_crop", viewId: "view-e203", cropView: false, keepViewportCenter: true });
    expect(await review(fitted)).toMatchObject([
      { label: "Markup viewport coverage", value: expect.stringContaining("all: true") },
      { label: "sheets", value: [{ openCount: 1, viewports: [] }] },
      { label: "items", value: [{ note: "Align troffers with ceiling grid", viewports: [] }] },
    ]);
    // The stroke starts 20 paper mm left and above the grid midpoint at 1:48.
    const hit = { viewportId: "vp-e203" };
    expect(await review(fitted, { all: true })).toMatchObject([
      { label: "sheets", value: [{ viewports: [hit] }] },
      { label: "items", value: [{ viewports: [{ ...hit, modelPointsFt: [{ xFt: 101.84, yFt: 22.83 }, { xFt: 108.14, yFt: 16.54 }] }] }] },
    ]);
    expect(await review(fixed)).toMatchObject([
      { label: "sheets", value: [{ viewports: [hit] }] },
      { label: "items", value: [{ viewports: [hit] }] },
    ]);
  });

  it("hydrates sheet markups when reads.kinds includes only 'sheet' without pulling undeclared views/viewports", async () => {
    const model = makeModelWithSheetMarkups();
    const slice = sliceModel(model, { kinds: ["sheet"] }, [], FEATURES);

    expect(slice.elements["sheet-e203"]).toBeDefined();
    expect(slice.elements["mk-open-1"]).toBeDefined();
    // Undeclared views, viewports, and non-markup drawing items stay excluded.
    expect(slice.elements["vp-e203"]).toBeUndefined();
    expect(slice.elements["view-e203"]).toBeUndefined();
    expect(slice.elements["note-1"]).toBeUndefined();

    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        const sheets = markups.sheetsWithMarkups(ctx);
        const items = markups.list(ctx, "E-203");
        ctx.report("sheets", sheets);
        ctx.report("items", items);
      },
    });
    const output = await runScript(script, { slice, values: {}, scriptHash: "hydrate-sheet-only" });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;

    const sheets = output.report?.find((r) => r.label === "sheets")?.value as Array<{ number: string; openCount: number }>;
    const items = output.report?.find((r) => r.label === "items")?.value as Array<{ id: string; note?: string; viewports: Array<{ viewId: string }> }>;
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.number).toBe("E-203");
    expect(sheets[0]?.openCount).toBe(1);
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe("mk-open-1");
    expect(items[0]?.note).toBe("Align troffers with ceiling grid");
  });

  it.each(["sheet-e203", "E-203", "lighting rcp"])("reads markups by %s on a sheet included by ID", async (ref) => {
    const model = makeModelWithSheetMarkups();
    const slice = sliceModel(model, { ids: ["sheet-e203"] }, [], FEATURES);
    expect(slice.elements["mk-open-1"]).toBeDefined();

    const script = defineScript({
      kind: "layout",
      reads: { ids: ["sheet-e203"] },
      parameters: {},
      run(ctx) {
        ctx.report("items", markups.list(ctx, ref));
      },
    });
    const output = await runScript(script, { slice, values: {}, scriptHash: "hydrate-sheet-id" });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;
    const items = output.report?.find((r) => r.label === "items")?.value as Array<{ id: string }>;
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe("mk-open-1");
  });

  it.each([{ levels: true }, { kinds: ["drawing_item"] }])("refuses incomplete sheet reads %j even when the markup is present", async (reads) => {
    const model = makeModelWithSheetMarkups();
    const partialSlice = sliceModel(model, reads, [], FEATURES);
    expect(partialSlice.complete).toBeUndefined();

    const listMarked = defineScript({
      kind: "layout",
      reads,
      parameters: {},
      run(ctx) {
        ctx.report("sheets", markups.sheetsWithMarkups(ctx));
      },
    });
    await expect(
      runScript(listMarked, { slice: partialSlice, values: {}, scriptHash: "partial-sheets" }),
    ).rejects.toThrow(ScriptReadError);
    await expect(
      runScript(listMarked, { slice: partialSlice, values: {}, scriptHash: "partial-sheets-msg" }),
    ).rejects.toThrow(/Add "sheet" to reads\.kinds/);

    const listOne = defineScript({
      kind: "layout",
      reads,
      parameters: {},
      run(ctx) {
        ctx.report("items", markups.list(ctx, "E-203"));
      },
    });
    await expect(
      runScript(listOne, { slice: partialSlice, values: {}, scriptHash: "partial-list" }),
    ).rejects.toThrow(ScriptReadError);
    await expect(
      runScript(listOne, { slice: partialSlice, values: {}, scriptHash: "partial-list-msg" }),
    ).rejects.toThrow(/Add "sheet" to reads\.kinds/);
  });
});

it("preflights a loaded orphan before rendering the review set, declining partial inventory (#1180)", async () => {
  const source = makeModelWithSheetMarkups();
  const elements = { ...source.elements };
  delete elements["sheet-e203"];
  const model = { ...source, elements };
  const script = defineScript({
    kind: "layout", parameters: {}, reads: { all: true },
    run(ctx) {
      ctx.report("Owners", markups.orphaned(ctx));
      markups.renderAllMarkedSheets(ctx);
    },
  });
  const run = (all: boolean) => runScript(script, {
    slice: sliceModel(model, all ? { all: true } : { kinds: ["drawing_item"] }, [], FEATURES), values: {}, scriptHash: "owner-test",
  });
  await expect(run(false)).rejects.toThrow(ScriptReadError);
  const result = await run(true);
  expect(result.report).toContainEqual({ label: "Owners", value: [expect.objectContaining({ ownerId: "sheet-e203", markupId: "mk-open-1", status: "open" })] });
  expect(result.report).toContainEqual({ label: "Omitted review markups", value: expect.stringContaining("sheet-e203") });
});

it("edits a keynote list read by ID with its own sheet and no unrelated sheets", async () => {
  const model = runCmd(makeModelWithSheetMarkups(), { type: "create_sheet", sheetId: "other", number: "E-204", name: "Other" });
  const withList = runCmd(model, {
    type: "add_field_block", itemId: "notes", sheetId: "sheet-e203", at: { x: 30, y: 40 },
    block: {
      template: "Plan notes",
      table: {
        kind: "keynotes", sheetId: "sheet-e203",
        table: { id: "qa:keynote_table:plan", revision: 1, name: "Plan notes", keynotes: [{ key: "1", text: "Existing" }] },
      },
    },
  });
  const script = defineScript({
    kind: "layout", reads: { ids: ["notes"] }, parameters: {},
    run(ctx) {
      documents.updateKeynoteList(ctx, "notes", { upsertKeynotes: [{ key: "1", text: "Updated" }] });
    },
  });
  const slice = sliceModel(withList, script.manifest.reads, [], FEATURES);
  expect(slice.elements["sheet-e203"]).toBeDefined();
  expect(slice.elements["mk-open-1"]).toBeDefined();
  expect(slice.elements.other).toBeUndefined();
  expect(slice.elements["vp-e203"]).toBeUndefined();
  expect(slice.elements["note-1"]).toBeUndefined();
  expect(sliceModel(withList, { ids: ["note-1"] }).elements["sheet-e203"]).toBeUndefined();
  const result = await runScript(script, { slice, values: {}, scriptHash: "keynote-by-id" });
  expect(result.kind).toBe("edits");
});
