/**
 * @jest-environment node
 *
 * #2149 slices 2 and 3. Set-mode Print Proof runs the sheet proof over the set and reports each callout whose head
 * prints that its view is on no sheet ("NOT ON A SHEET"), or gone ("VIEW REMOVED"), or, with its label hidden, prints
 * "—" for the sheet. A callout to a placed view, or one in a plan on no sheet, is not reported. The index check reads a
 * drawing index against the sheets and what their title blocks print.
 */
import { buildSheetSceneFor, DEFAULT_SETTINGS, commandSchema, executeCommand, setProof, sheetIndexCheck, sheetProof, withUpgradePolicy, type ModelState, type ScheduleDefinition } from "../src";
import { scheduleV1ToV2 } from "../src/schedules/engine/v1";

const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

function fixture(): ModelState {
  let m: ModelState = { modelId: "set-proof-2149", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const crop = { min: { x: 0, y: 0 }, max: { x: 60 * FT, y: 30 * FT } };
  const plan = (viewId: string, name: string) => run(m, { type: "create_view", viewId, name, viewType: "floor_plan", crop, props: { level: "Level 1", scale: 96 } });
  m = plan("v-plan", "Plan");
  m = plan("v-working", "Working plan");
  m = plan("v-enlarged", "Enlarged toilets");
  m = plan("v-stair", "Stair detail");
  m = plan("v-gone", "Old detail");
  const callout = (itemId: string, ownerId: string, viewId: string, x: number, showLabel = true) =>
    run(m, { type: "add_drawing_item", itemId, ownerId, shape: "callout", points: [{ x: x * FT, y: 5 * FT }, { x: (x + 8) * FT, y: 12 * FT }, { x: x * FT, y: 18 * FT }], callout: { viewId, ...(showLabel ? {} : { showLabel: false }) } });
  m = callout("co-placed", "v-plan", "v-enlarged", 2);
  m = callout("co-unplaced", "v-plan", "v-stair", 16);
  m = callout("co-gone", "v-plan", "v-gone", 30);
  m = callout("co-no-label", "v-plan", "v-stair", 44, false);
  // In a plan on no sheet: it prints nowhere.
  m = callout("co-working", "v-working", "v-stair", 16);
  m = run(m, { type: "delete_view", viewId: "v-gone" });
  m = run(m, { type: "create_sheet", sheetId: "s-plan", number: "A-101", name: "Floor plan", revisions: [{ number: "1", date: "2026-11-01", description: "Permit" }, { number: "2", date: "2026-12-01", description: "Bid" }] });
  m = run(m, { type: "place_viewport", viewportId: "vp-plan", sheetId: "s-plan", viewId: "v-plan", scale: 96, center: { x: 250, y: 200 } });
  m = run(m, { type: "create_sheet", sheetId: "s-enlarged", number: "A-501", name: "Enlarged plans" });
  m = run(m, { type: "place_viewport", viewportId: "vp-enlarged", sheetId: "s-enlarged", viewId: "v-enlarged", scale: 48, center: { x: 250, y: 200 } });
  const list: ScheduleDefinition = { category: "sheet_list", columns: [{ field: "number" }, { field: "name" }, { field: "revision" }], filters: [{ field: "number", op: "not_equals", value: "A-501" }] };
  m = run(m, { type: "create_view", viewId: "v-index", name: "Drawing index", viewType: "schedule", props: { schedule: list } });
  m = run(m, { type: "create_sheet", sheetId: "s-cover", number: "G-001", name: "Cover and drawing index" });
  m = run(m, { type: "place_viewport", viewportId: "vp-index", sheetId: "s-cover", viewId: "v-index", center: { x: 250, y: 200 } });
  return m;
}

describe("set-mode Print Proof (#2149)", () => {
  const m = fixture();
  const r = setProof(m);

  it("proofs every sheet in set order, with totals per sheet and per kind", () => {
    expect(r.sheets.map((s) => s.sheetNumber)).toEqual(["G-001", "A-101", "A-501"]);
    expect(r.counts.callout_unresolved).toBe(3);
    expect(r.sheets.find((s) => s.sheetNumber === "A-101")?.counts.callout_unresolved).toBe(3);
    expect(r.sheets.find((s) => s.sheetNumber === "A-501")?.counts.callout_unresolved).toBe(0);
    for (const s of r.sheets) expect(s.total).toBe(r.findings.filter((f) => f.sheetId === s.sheetId).length);
  });

  it("reports each printed unresolved callout, and not a resolved one or one in a plan on no sheet", () => {
    const callouts = r.findings.filter((f) => f.kind === "callout_unresolved");
    expect(callouts.map((f) => f.ids[0]).sort()).toEqual(["co-gone", "co-no-label", "co-unplaced"]);
    const unplaced = callouts.find((f) => f.ids[0] === "co-unplaced");
    expect(unplaced?.ids).toEqual(["co-unplaced", "v-stair"]);
    expect(unplaced?.message).toContain('prints "STAIR DETAIL (NOT ON A SHEET)"');
    expect(unplaced?.viewId).toBe("v-plan");
    expect(callouts.find((f) => f.ids[0] === "co-gone")?.message).toContain('prints "VIEW REMOVED"');
    expect(callouts.find((f) => f.ids[0] === "co-no-label")?.message).toContain("label is hidden");
  });

  it("does not borrow a nearby dash for a hidden callout", () => {
    const hidden = run(m, { type: "set_view_properties", viewId: "v-plan", props: { hiddenDraftingCategories: ["callouts"] } });
    // At 1:96 the section bubble's centre is 6.35 mm (2 ft in model space) before the cut.
    // Its dash prints exactly where the hidden, unlabelled callout's dash would have been.
    const section = run(hidden, {
      type: "create_view", viewId: "unplaced-cut", viewType: "section", name: "Section through plan",
      props: { scale: 96, section: { start: { x: 46 * FT, y: 18 * FT }, end: { x: 54 * FT, y: 18 * FT }, direction: 1, depthMm: 1000 } },
    });
    const scene = buildSheetSceneFor(section, "s-plan", { projectName: "Proof" });
    expect(scene.primitives.filter((p) => p.kind === "text" && p.text === "—")).toHaveLength(1);
    expect(setProof(section).counts.callout_unresolved).toBe(0);
  });

  it("matches the one-sheet proof for every other kind, and the one-sheet proof alone adds no callout finding", () => {
    const one = sheetProof(m, "s-plan");
    expect(one.callouts).toBeUndefined();
    expect(r.findings.filter((f) => f.sheetId === "s-plan" && f.kind !== "callout_unresolved").map((f) => f.message)).toEqual(one.findings.map((f) => f.message));
  });

  it("stops reporting a callout once its view is placed", () => {
    const placed = run(m, { type: "place_viewport", viewportId: "vp-stair", sheetId: "s-enlarged", viewId: "v-stair", scale: 48, center: { x: 600, y: 200 } });
    const after = setProof(placed, { sheetIds: ["s-plan"] });
    expect(after.sheets.map((s) => s.sheetNumber)).toEqual(["A-101"]);
    expect(after.findings.filter((f) => f.kind === "callout_unresolved").map((f) => f.ids[0])).toEqual(["co-gone"]);
  });

  it("skips callouts when only labels are proofed, and refuses a sheet that does not exist", () => {
    expect(setProof(m, { labelsOnly: true }).counts.callout_unresolved).toBe(0);
    expect(() => setProof(m, { sheetIds: ["s-missing"] })).toThrow("Sheet s-missing does not exist.");
  });
});

describe("drawing index check (#2149)", () => {
  const m = fixture();

  it("reads the placed sheet list by default and finds the sheet its filter leaves out", () => {
    const r = sheetIndexCheck(m);
    expect(r.source).toBe("schedule");
    expect(r.schedules).toEqual([{ scheduleId: "v-index", name: "Drawing index", placedOn: ["G-001"] }]);
    expect(r.entries).toBe(2);
    expect(r.findings.map((f) => [f.kind, f.sheetNumber])).toEqual([["not_in_index", "A-501"]]);
  });

  it("checks the number, title and revision a v2 formula prints", () => {
    const base = scheduleV1ToV2({ category: "sheet_list", columns: [{ field: "number" }, { field: "name" }, { field: "revision" }],
      filters: [{ field: "number", op: "equals", value: "A-101" }] });
    for (const [column, kind] of [["revision", "revision_differs"], ["name", "title_differs"], ["number", "not_in_set"]] as const) {
      const scheduleV2 = { ...base, columns: base.columns.map((c) => c.id === column ? { id: column, kind: "formula", expression: "1" } : c) };
      const state = run(m, { type: "create_view", viewId: "v-calculated", name: "Issued values", viewType: "schedule", props: { scheduleV2 } });
      const r = sheetIndexCheck(state, { sheetIds: ["s-plan"], scheduleIds: ["v-calculated"] });
      expect(r.counts[kind]).toBe(1);
      if (column === "revision") expect(r.findings[0]).toMatchObject({ index: "1", printed: "2" });
    }
  });

  it("compares the printed revision with the project's capitals setting", () => {
    const initial = run(m, { type: "set_sheet_properties", sheetId: "s-plan", revisions: [{ number: "a", date: "2026-12-01", description: "Bid" }] });
    const lower = run(initial, { type: "set_print_capitals", capitals: false });
    const upper = run(lower, { type: "set_print_capitals", capitals: true });
    const check = (state: ModelState, revision: string) =>
      sheetIndexCheck(state, { sheetIds: ["s-plan"], entries: [{ number: "A-101", revision }] }).findings;
    expect(check(initial, "A")).toEqual([]);
    expect(check(lower, "A")[0]).toMatchObject({ kind: "revision_differs", printed: "a" });
    expect(check(upper, "A")).toEqual([]);
    expect(check(upper, "b")[0]).toMatchObject({ kind: "revision_differs", printed: "A" });
    expect(sheetIndexCheck(upper).counts.revision_differs).toBe(0);
  });

  it("reads a supplied index against the title blocks", () => {
    const r = sheetIndexCheck(m, {
      entries: [
        { number: "G-001", title: "Cover and Drawing Index" },
        { number: "A101", title: "Floor plan", revision: "1" },
        { number: "A-901", title: "Details" },
      ],
    });
    expect(r.source).toBe("list");
    expect(r.counts).toEqual({ not_in_set: 1, not_in_index: 1, title_differs: 0, revision_differs: 1, number_format: 1 });
    const kinds = r.findings.map((f) => [f.kind, f.indexNumber, f.sheetNumber]);
    expect(kinds).toEqual([
      ["number_format", "A101", "A-101"],
      ["revision_differs", "A101", "A-101"],
      ["not_in_set", "A-901", null],
      ["not_in_index", null, "A-501"],
    ]);
    expect(r.findings.find((f) => f.kind === "revision_differs")).toMatchObject({ index: "1", printed: "2" });
  });

  it("compares titles without case and limits the set to chosen sheets", () => {
    const r = sheetIndexCheck(m, { entries: [{ number: "A-101", title: "First floor plan" }], sheetIds: ["s-plan"] });
    expect(r.sheets).toBe(1);
    expect(r.findings).toEqual([expect.objectContaining({ kind: "title_differs", index: "First floor plan", printed: "FLOOR PLAN" })]);
  });

  it("says so when there is no index to read", () => {
    const bare = run(m, { type: "remove_viewport", viewportId: "vp-index" });
    expect(() => sheetIndexCheck(bare)).toThrow("No sheet list schedule is placed on a sheet");
  });
});
