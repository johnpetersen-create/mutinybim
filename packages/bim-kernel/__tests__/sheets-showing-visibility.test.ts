import { shownOnSheets } from "../src/drawing/sheets-showing";
/**
 * @jest-environment node
 *
 * The sheets an element is on are the sheets whose views would draw it. A plan
 * that hides the element's group, hides the element, or crops it out does not
 * show it; a section shows what its cut reaches; a detail that links the
 * element shows it whatever it draws. `sheetsShowingElements` (and with it
 * `documents.sheetsForElements`, `coordinationTrace` and `decisionReach`) and
 * `coordinationRecordsForSheet` read the same test.
 */
import { builtinRegistryBuilder, buildViewScene, commandSchema, coordinationRecordsForSheet, planCommit, sheetsShowingElements, withBaseFields, withUpgradePolicy, type ModelState, type ScheduleDefinitionV2 } from "../src";
import { applyRowPatch, buildRowSet, openSchedule, scheduleChangeFromChangeset, type RowSet } from "../src/schedules/engine";
import { twoLevels, type Log } from "./a13a-fixtures";

const column = (elementId: string, x: number, y: number, levelId = "L1") => ({
  type: "create_element", elementId, levelId, kind: "column", classId: "struct.column_steel", material: "steel",
  placement: { kind: "point", position: { x, y } }, size: { widthMm: 200, depthMm: 200, heightMm: 3000 },
});
const crop = { min: { x: -3000, y: -3000 }, max: { x: 3000, y: 3000 } };

function build(): Log {
  const m = twoLevels("sheets-showing");
  m.ok(column("col-a", 0, 0));
  m.ok(column("col-near", 3500, 0)); // 300 mm past the crop: the crop leaves it out
  m.ok(column("col-far", 0, 50_000));
  m.ok(column("col-up", 0, 0, "L2"));
  m.ok(column("col-g", 0, 1000));
  m.ok({ type: "create_group", groupId: "study", name: "Study", defaultVisibility: "hide" });
  m.ok({ type: "assign_elements_to_group", groupId: "study", ids: ["col-g"] });
  const plan = (viewId: string, props: Record<string, unknown> = {}) => ({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", crop, props: { level: "Level 1", scale: 96, ...props } });
  m.ok(plan("plan"));
  m.ok(plan("plan-hiding", { hiddenElementIds: ["col-a"] }));
  m.ok(plan("plan-study", { groupDisplay: { study: "show" } }));
  m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", props: { scale: 48, section: { start: { x: -5000, y: 0 }, end: { x: 5000, y: 0 }, direction: 1, depthMm: 600 } } });
  m.ok({ type: "create_view", viewId: "detail", name: "Detail", viewType: "detail", props: { scale: 12, linkedElementIds: ["col-far"] } });
  const sheets: ReadonlyArray<readonly [string, string, string]> = [
    ["A-101", "sh-plan", "plan"], ["A-102", "sh-hiding", "plan-hiding"], ["A-103", "sh-study", "plan-study"], ["A-301", "sh-sec", "sec"], ["A-501", "sh-detail", "detail"],
  ];
  for (const [number, sheetId, viewId] of sheets) {
    m.ok({ type: "create_sheet", sheetId, number, name: number });
    m.ok({ type: "place_viewport", viewportId: `vp-${sheetId}`, sheetId, viewId, center: { x: 200, y: 140 } });
  }
  return m;
}

const numbers = (model: ModelState, ids: readonly string[]) => sheetsShowingElements(model, ids).map((s) => s.sheetNumber);

describe("sheets that show an element", () => {
  const model = build().head;

  it("uses the printed crop for the sheet lookup shared by checklists and fields", () => {
    const on = (id: string) => {
      const element = model.elements[id];
      if (!element) throw new Error(id);
      return shownOnSheets(model.elements, element).map((sheet) => sheet.number);
    };
    expect(on("col-a")).toContain("A-101");
    expect(on("col-near")).toEqual([]);
  });

  it.each([
    ["hide", "show", "A-103", "A-101"],
    ["show", "hide", "A-101", "A-103"],
  ] as const)("refreshes the sheet column when group visibility changes from %s to %s", (before, after, from, to) => {
    const m = build();
    if (before === "show") m.ok({ type: "update_group", groupId: "study", defaultVisibility: before });
    const registry = withBaseFields(builtinRegistryBuilder().build());
    // Keep sheet as the only field. A group column would independently trigger a refresh.
    const def: ScheduleDefinitionV2 = {
      name: "Column locations",
      source: { kind: "classes", classes: ["struct.column_steel"], includeSubclasses: true },
      columns: [{ id: "sheet", kind: "field", path: "sheet" }],
      filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
      presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" },
    };
    const context = () => ({ registry, viewId: "column-locations", revision: m.head.revision });
    const sheet = (rows: RowSet, id: string) => rows.values.get("sheet")?.values[rows.rowKeys.indexOf(id)];
    const session = openSchedule(m.head, def, context());
    const initial = session.rows();
    expect(sheet(initial, "col-g")).toBe(from);
    expect(sheet(initial, "col-a")).toBe("A-101");

    const edit = m.ok({ type: "update_group", groupId: "study", defaultVisibility: after });
    const updated = applyRowPatch(initial, session.apply(scheduleChangeFromChangeset(edit, m.head)));
    const rebuilt = buildRowSet(m.head, def, context());
    expect(sheet(rebuilt, "col-g")).toBe(to);
    expect(sheet(updated, "col-g")).toBe(to);
    expect(sheet(updated, "col-a")).toBe("A-101");
    expect(updated.rowKeys).toEqual(rebuilt.rowKeys);
    expect(updated.values.get("sheet")).toEqual(rebuilt.values.get("sheet"));
  });

  it("links only the column and question inside a saved camera's height range", () => {
    const m = build();
    // Both columns share a plan footprint. The upper column starts at 4000 mm.
    const cropBox = { center: { x: 0, y: 0, z: 1500 }, halfSize: { x: 500, y: 500, z: 1600 }, rotationDeg: 30 };
    m.ok({ type: "create_3d_view", viewId: "camera", name: "Lower column", cropBox, lookFrom: "south_east", projection: "orthographic" });
    m.ok({ type: "set_view_properties", viewId: "camera", props: { locked: true } });
    m.ok({ type: "create_sheet", sheetId: "sh-camera", number: "A-401", name: "Lower column" });
    m.ok({ type: "place_viewport", viewportId: "vp-camera", sheetId: "sh-camera", viewId: "camera", center: { x: 200, y: 140 }, scale: 48 });
    const command = commandSchema.parse({ type: "add_question", questions: [
      { questionId: "q-lower", number: "RFI-1", askOf: "Structural", text: "Lower column?", anchor: { elementIds: ["col-a"] } },
      { questionId: "q-upper", number: "RFI-2", askOf: "Structural", text: "Upper column?", anchor: { elementIds: ["col-up"] } },
    ] });
    const asked = withUpgradePolicy(() => true, () => planCommit(m.head, [], {
      idempotencyKey: "q-camera", baseRevision: m.head.revision, actor: { id: "qa", name: "Tester", kind: "human" }, command,
    }, () => "2026-12-27T00:00:00.000Z"));
    if (!asked.ok) throw new Error(asked.error.message);
    expect(buildViewScene(asked.model, "camera").scene.primitives.length).toBeGreaterThan(0);
    expect(numbers(asked.model, ["col-a"])).toContain("A-401");
    expect(numbers(asked.model, ["col-up"])).not.toContain("A-401");
    expect(coordinationRecordsForSheet(asked.model, "sh-camera")?.questions.map(q => q.id)).toEqual(["q-lower"]);
  });

  it("links only grids actually crossing the printed section, including their pinned questions", () => {
    const m = build();
    for (const [id, x, label] of [["g-cut", 0, "G1"], ["g-far", 15000, "G2"]] as const) {
      m.ok({ type: "create_element", kind: "grid", elementId: id, label, levelId: "L1", placement: { kind: "line", start: { x, y: -2000 }, end: { x, y: 2000 } } });
    }
    const command = commandSchema.parse({ type: "add_question", questions: [{ questionId: "q-grid", number: "RFI-9", askOf: "Structural", text: "Grid location?", anchor: { elementIds: ["g-cut"] } }] });
    const asked = withUpgradePolicy(() => true, () => planCommit(m.head, [], {
      idempotencyKey: "q-grid", baseRevision: m.head.revision, actor: { id: "qa", name: "Tester", kind: "human" }, command,
    }, () => "2026-12-27T00:00:00.000Z"));
    if (!asked.ok) throw new Error(asked.error.message);
    const labels = buildViewScene(m.head, "sec").scene.primitives.flatMap(p => p.kind === "text" ? [p.text] : []);
    expect(labels).toContain("G1");
    expect(labels).not.toContain("G2");
    expect(numbers(m.head, ["g-cut"])).toContain("A-301");
    expect(numbers(m.head, ["g-far"])).not.toContain("A-301");
    expect(coordinationRecordsForSheet(asked.model, "sh-sec")?.questions.map(q => q.id)).toContain("q-grid");
  });

  it("lists a plan only where the plan draws the element, and a section where its cut reaches it", () => {
    expect(numbers(model, ["col-a"])).toEqual(["A-101", "A-103", "A-301"]);
    const plan = sheetsShowingElements(model, ["col-a"])[0];
    expect(plan).toMatchObject({ sheetId: "sh-plan", viewIds: ["plan"], matchedElementIds: ["col-a"], reasons: ["viewport_plan"] });
  });

  it("leaves out views whose group display hides the element (the section too), and lists the plan that shows the group", () => {
    expect(numbers(model, ["col-g"])).toEqual(["A-103"]);
  });

  it("leaves out a plan whose crop cuts the element off, even just past its edge; the section along it still shows it", () => {
    expect(numbers(model, ["col-near"])).toEqual(["A-301"]);
  });

  it("leaves another level's element off the plans, and one past the section's depth off the section, but keeps a detail that links it", () => {
    expect(numbers(model, ["col-up"])).toEqual(["A-301"]);
    expect(sheetsShowingElements(model, ["col-far"])).toEqual([expect.objectContaining({ sheetNumber: "A-501", reasons: ["linked_detail"] })]);
  });

  it("names each sheet once for several elements, and nothing for missing or deleted ids", () => {
    expect(numbers(model, ["col-a", "col-g", "col-far"])).toEqual(["A-501", "A-101", "A-103", "A-301"]);
    expect(sheetsShowingElements(model, ["col-a", "col-a"]).map((s) => s.matchedElementIds)).toEqual([["col-a"], ["col-a"], ["col-a"]]);
    expect(sheetsShowingElements(model, ["col-a", "col-g"]).find((s) => s.sheetNumber === "A-103")?.matchedElementIds).toEqual(["col-a", "col-g"]);
    expect(sheetsShowingElements(model, [])).toEqual([]);
    expect(sheetsShowingElements(model, ["no-such-element"])).toEqual([]);
    const col = model.elements["col-a"];
    if (!col) throw new Error("no col-a");
    expect(numbers({ ...model, elements: { ...model.elements, "col-a": Object.assign({}, col, { deleted: true }) } }, ["col-a"])).toEqual([]);
  });

  it("follows the view: showing the group on the plan adds its sheet", () => {
    const m = build();
    m.ok({ type: "set_view_properties", viewId: "plan", props: { groupDisplay: { study: "show" } } });
    expect(numbers(m.head, ["col-g"])).toEqual(["A-101", "A-103"]);
  });

  it("puts a question on the sheets whose views draw what it is pinned to, and on no other", () => {
    const command = commandSchema.parse({ type: "add_question", questions: [{ questionId: "q-g", number: "RFI-1", askOf: "Structural", text: "Is this column needed?", anchor: { elementIds: ["col-g"] } }] });
    const asked = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: "q-g", baseRevision: model.revision, actor: { id: "pe", name: "Engineer", kind: "human" }, command }, () => "2026-12-27T00:00:00.000Z"));
    if (!asked.ok) throw new Error(asked.error.message);
    const listed = (sheetId: string) => coordinationRecordsForSheet(asked.model, sheetId)?.questions.map((q) => q.id);
    expect(listed("sh-plan")).toEqual([]);
    expect(listed("sh-hiding")).toEqual([]);
    expect(listed("sh-study")).toEqual(["q-g"]);
    expect(listed("sh-sec")).toEqual([]);
  });
});
