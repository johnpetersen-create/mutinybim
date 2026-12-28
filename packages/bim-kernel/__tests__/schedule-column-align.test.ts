/**
 * @jest-environment node
 *
 * A live schedule's column can put its text left or right in its cells, as a
 * typed-in table's could. Every live list printed centered, so the titles in
 * a long drawing index were hard to read down.
 */
import {
  buildSheetSceneFor,
  commandSchema,
  DEFAULT_SETTINGS,
  executeCommand,
  SCHEDULES_COLUMN_ALIGN_FEATURE,
  withUpgradePolicy,
  type ModelState,
  type Primitive,
  type ScheduleColumnDef,
  type ScheduleDefinitionV2,
} from "../src";
import { scheduleStepsBetween } from "../src/schedules/engine";
import { twoLevels } from "./a13a-fixtures";

type Text = Extract<Primitive, { kind: "text" }>;
const older = (feature: string) => feature !== SCHEDULES_COLUMN_ALIGN_FEATURE;

function run(model: ModelState, command: unknown, reads: (feature: string) => boolean = () => true): ModelState | string {
  const parsed = commandSchema.safeParse(command);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "unparsed";
  const r = withUpgradePolicy(reads, () => executeCommand(model, parsed.data));
  return r.ok ? { ...r.model, revision: (model.revision + 1) as ModelState["revision"] } : r.error.message;
}

function must(m: ModelState | string): ModelState {
  if (typeof m === "string") throw new Error(m);
  return m;
}

const LIST: ScheduleDefinitionV2 = {
  name: "Drawing index",
  source: { kind: "classes", classes: ["doc.sheet"], includeSubclasses: true },
  columns: [{ id: "number", kind: "field", path: "number" }, { id: "name", kind: "field", path: "name" }],
  filters: [],
  sort: [{ path: "number", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
};

function index(def: ScheduleDefinitionV2 = LIST): ModelState {
  let m: ModelState = { modelId: "align", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = must(run(m, { type: "create_sheet", sheetId: "s1", number: "G-001", name: "Cover" }));
  m = must(run(m, { type: "create_sheet", sheetId: "s2", number: "A-101", name: "A plan with a longer title" }));
  m = must(run(m, { type: "create_view", viewId: "list", name: "Index", viewType: "schedule", props: { scheduleV2: def } }));
  return must(run(m, { type: "place_viewport", viewportId: "vp", sheetId: "s1", viewId: "list", center: { x: 200, y: 150 } }));
}

const align = (columnId: string, to: string | null) => ({ type: "edit_schedule", viewId: "list", steps: [{ op: "align_column", columnId, align: to }] });
const printed = (m: ModelState) => buildSheetSceneFor(m, "s1", { projectName: "T" }).primitives;
const text = (m: ModelState, words: string): Text => {
  const found = printed(m).filter((p): p is Text => p.kind === "text" && p.text === words && p.size === 2.5);
  if (!found[0]) throw new Error(`${words} isn't printed`);
  return found[0];
};
const columnsOf = (m: ModelState) => {
  const v = m.elements.list;
  return v?.kind === "view" ? v.props?.scheduleV2?.columns : undefined;
};

describe("a live schedule column's alignment on paper", () => {
  it("lines a column's text up on the left or right of its cells, and leaves its heading and the other columns alone", () => {
    const before = index();
    const left = must(run(before, align("name", "left")));
    const [cover, plan] = [text(left, "Cover"), text(left, "A plan with a longer title")];
    expect([cover.anchor, plan.anchor]).toEqual(["start", "start"]);
    expect(cover.at.x).toBe(plan.at.x);
    expect(text(left, "SHEET NAME")).toEqual(text(before, "SHEET NAME"));
    expect(text(left, "A-101")).toEqual(text(before, "A-101"));

    const right = must(run(before, align("name", "right")));
    expect(text(right, "Cover").anchor).toBe("end");
    expect(text(right, "Cover").at.x).toBe(text(right, "A plan with a longer title").at.x);
  });

  it("prints exactly as before with no alignment, centered, or or set back", () => {
    const before = index();
    const left = must(run(before, align("name", "left")));
    expect(printed(left)).not.toEqual(printed(before));
    expect(printed(must(run(before, align("name", "center"))))).toEqual(printed(before));
    const back = must(run(left, align("name", null)));
    expect(printed(back)).toEqual(printed(before));
    expect(columnsOf(back)).toEqual(LIST.columns);
  });

  it("covers a sub-list's columns and total rows, and a typed-in table keeps its own", () => {
    const totals: ScheduleDefinitionV2 = { ...LIST, groups: [{ path: "number", header: false, footer: true, totals: false }], columns: LIST.columns.map((c) => ({ ...c, align: "right" as const })) };
    expect(text(index(totals), "1 ITEM").anchor).toBe("end");
    const table: ScheduleDefinitionV2 = {
      ...LIST,
      source: { kind: "static", columns: [{ key: "item", label: "Item", align: "left" }, { key: "value", label: "Value", align: "left" }], rows: [{ item: "Snow", value: "20 psf" }] },
      columns: [{ id: "item", kind: "field", path: "item" }, { id: "value", kind: "field", path: "value", align: "right" }],
      sort: [],
    };
    expect([text(index(table), "Snow").anchor, text(index(table), "20 psf").anchor]).toEqual(["start", "end"]);
  });

  it("the builder's Save sends an alignment change as one step", () => {
    const [number, name] = LIST.columns as [ScheduleColumnDef, ScheduleColumnDef];
    const after = { ...LIST, columns: [number, { ...name, align: "left" as const }] };
    expect(scheduleStepsBetween(LIST, after)).toEqual([{ op: "align_column", columnId: "name", align: "left" }]);
    expect(scheduleStepsBetween(after, LIST)).toEqual([{ op: "align_column", columnId: "name", align: null }]);
  });

  it("refuses an unknown column or word", () => {
    expect(run(index(), align("nope", "left"))).toMatch(/no column "nope"/);
    expect(typeof run(index(), align("name", "justify"))).toBe("string");
  });

  it("isn't written while an older server or page is connected, which can still edit around it", () => {
    const before = index();
    const words = /alignment can't be saved yet/;
    const left = { ...LIST, columns: LIST.columns.map((c) => ({ ...c, align: "left" as const })) };
    expect(run(before, align("name", "left"), older)).toMatch(words);
    expect(run(before, { type: "set_view_properties", viewId: "list", props: { scheduleV2: left } }, older)).toMatch(words);
    expect(run(before, { type: "create_view", viewId: "l2", name: "Other", viewType: "schedule", props: { scheduleV2: left } }, older)).toMatch(words);
    const aligned = must(run(before, align("name", "left")));
    expect(columnsOf(must(run(aligned, { type: "edit_schedule", viewId: "list", steps: [{ op: "sort", sort: [] }] }, older)))).toEqual(columnsOf(aligned));
    expect(columnsOf(must(run(aligned, align("name", null), older)))).toEqual(LIST.columns);
  });

  it("undoes in one step, and an older page doesn't stop an undo that brings an alignment back", () => {
    const m = twoLevels("align-undo");
    m.ok({ type: "create_view", viewId: "list", name: "Index", viewType: "schedule", props: { scheduleV2: LIST } });
    const set = m.ok(align("name", "left"));
    m.ok({ type: "undo", revision: set.revision });
    expect(columnsOf(m.head)).toEqual(LIST.columns);
    m.ok(align("name", "left"));
    const aligned = columnsOf(m.head);
    const removed = m.ok({ type: "edit_schedule", viewId: "list", steps: [{ op: "remove_column", columnId: "name" }] }, older);
    m.ok({ type: "undo", revision: removed.revision }, older);
    expect(columnsOf(m.head)).toEqual(aligned);
  });
});
