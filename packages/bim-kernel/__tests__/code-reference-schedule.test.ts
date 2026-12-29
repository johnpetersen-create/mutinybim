/**
 * @jest-environment node
 */
import { buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, fieldProviderRegistry, type ModelState, type ScheduleDefinitionV2 } from "../src";
import { evaluateScheduleV2 } from "../src/schedules/paper";
import { scheduleRowsOf } from "../src/schedules/rows";

function run(model: ModelState, command: unknown): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: (model.revision + 1) as ModelState["revision"] };
}

const rules: ScheduleDefinitionV2 = {
  name: "Study references", source: { kind: "classes", classes: ["doc.code_reference"], includeSubclasses: true },
  columns: ["citation", "title", "summary", "verification", "scope"].map((path) => ({ kind: "field", id: path, path })),
  filters: [{ path: "discipline", op: "equals", value: "sample" }],
  sort: [{ path: "section", direction: "asc" }], groups: [], grandTotals: false, itemize: true,
  presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" },
};
const rule = {
  ruleId: "test.clearance", title: "Access", summary: "Keep the path clear.", discipline: "sample",
  citation: { instrument: "Test brief", edition: "2", section: "A.2" },
  applies: {}, reads: [], produces: [], manual: true, verification: { status: "unverified" },
  scope: "coordination_only", privateNote: "Private memo",
  appliesAt: { anchors: [{ kind: "element", id: "sample-1" }, { kind: "model", id: null }], stages: ["sample-stage"] },
};
const empty: ModelState = { modelId: "sample", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const print = (m: ModelState) => buildSheetSceneFor(m, "G-1", { projectName: "Test" }).primitives.flatMap((p) => p.kind === "text" ? [p.text] : []).join(" ");

it("reads the citation from each local rule and refreshes an already placed schedule on edits and deletion", () => {
  let m = run(empty, { type: "add_local_rule", rule });
  m = run(m, { type: "add_local_rule", rule: { ...rule, ruleId: "test.other", discipline: "other", title: "Excluded" } });
  m = run(m, { type: "create_sheet", sheetId: "G-1", number: "G-1", name: "Study" });
  m = run(m, { type: "create_view", viewId: "study", name: "Study schedule", viewType: "schedule", props: { scheduleV2: rules } });
  m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "G-1", viewId: "study", center: { x: 220, y: 150 } });
  const read = (model: ModelState) => evaluateScheduleV2(scheduleRowsOf(model, rules).rows, rules).rows;
  expect(read(m)).toEqual([["Test brief 2 §A.2", "Access", "Keep the path clear.", "unverified", "coordination_only"]]);
  expect(print(m)).toMatch(/Test brief 2 §A.2/i);
  expect(print(m)).not.toMatch(/Private memo/i);
  m = run(m, { type: "edit_local_rule", ruleId: rule.ruleId, rule: { ...rule, citation: { ...rule.citation, section: "B.5" } } });
  expect(print(m)).toMatch(/Test brief 2 §B.5/i);
  expect(print(m)).not.toMatch(/A\.2|Excluded/i);
  m = run(m, { type: "delete_local_rules", ruleIds: [rule.ruleId] });
  expect(print(m)).not.toMatch(/B\.5/i);
  expect(read(m)).toEqual([]);
});

it("exposes public read-only columns and excludes private notes", () => {
  const fields = fieldProviderRegistry().fieldsFor("doc.code_reference");
  expect(fields.map((f) => f.path)).toEqual(expect.arrayContaining(["citation", "section", "summary", "title", "verification", "discipline", "scope", "anchors"]));
  expect(fields.map((f) => f.path).join(" ")).not.toMatch(/private/i);
  expect(fields.filter((f) => ["citation", "verification", "title"].includes(f.path)).every((f) => f.writer?.kind === "none")).toBe(true);
  const model = run(empty, { type: "add_local_rule", rule });
  const location: ScheduleDefinitionV2 = { ...rules, columns: ["anchors", "stages"].map((path) => ({ kind: "field", id: path, path })) };
  expect(evaluateScheduleV2(scheduleRowsOf(model, location).rows, location).rows).toEqual([["element sample-1, model", "sample-stage"]]);
  for (const path of ["rule.privateNotes", "rule.privateNote"]) {
    expect(() => scheduleRowsOf(model, { ...rules, columns: [{ id: "x", path, kind: "field" }] })).toThrow(/field/);
  }
});

it("groups by instrument and edition and sorts section numbers naturally inside each edition", () => {
  let m = empty;
  const records = [
    ["Test code", "2", "A.10"], ["Test code", "1", "A.20"], ["Guide", "1", "A.12"], ["Test code", "2", "A.2"],
  ];
  for (const [index, [instrument, edition, section]] of records.entries()) {
    m = run(m, { type: "add_local_rule", rule: { ...rule, ruleId: `test.item${index}`, citation: { instrument, edition, section } } });
  }
  const grouped: ScheduleDefinitionV2 = {
    ...rules, columns: [{ id: "citation", kind: "field", path: "citation" }],
    groups: ["instrument", "edition"].map((path) => ({ path, header: true, footer: false, totals: false })),
  };
  const table = evaluateScheduleV2(scheduleRowsOf(m, grouped).rows, grouped);
  expect(table.rows.flat().filter((text) => text.includes("§"))).toEqual([
    "Guide 1 §A.12", "Test code 1 §A.20", "Test code 2 §A.2", "Test code 2 §A.10",
  ]);
});
