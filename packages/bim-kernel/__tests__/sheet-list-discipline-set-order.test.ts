/**
 * @jest-environment node
 *
 * A live sheet list can sort by the sheets' place in the set, and print a
 * heading for each discipline. It could only sort by number (A before C before
 * G) and refused both fields.
 */
import { buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, DISCIPLINE_POINT, disciplineOnDrawings, documentIndex, executeCommand, fieldProviderRegistry, setOrder, type DisciplineDef, type ModelState, type Primitive, type ScheduleDefinitionV2 } from "../src";
import { SHEET_FIELD_PROVIDER } from "../src/fields/providers/sheets";
import { recordPackSetReads } from "../src/packs/set";
import { contribute, PackSet } from "../src/packs";
import { buildRowSet, openSchedule } from "../src/schedules/engine";
import { evaluateScheduleV2 } from "../src/schedules/paper";
import { scheduleRowsOf } from "../src/schedules/rows";

function run(model: ModelState, command: unknown): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

type SheetSpec = readonly [number: string, name: string, more?: { readonly discipline?: string; readonly sortOrder?: number }];
const SET: readonly SheetSpec[] = [
  ["Z-9", "Loose sketch"],
  ["C-101", "Site plan"],
  ["A-201", "Elevations"],
  ["S-101", "Framing plan"],
  ["A-101", "Floor plan"],
  ["G-001", "Cover"],
  ["A-10", "Demolition plan"],
];

function set(sheets: readonly SheetSpec[] = SET): ModelState {
  const empty: ModelState = { modelId: "set", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return sheets.reduce((m, [number, name, more]) => run(m, { type: "create_sheet", sheetId: number, number, name, ...more }), empty);
}

const list = (more: Partial<ScheduleDefinitionV2> = {}): ScheduleDefinitionV2 => ({
  name: "Drawing index",
  source: { kind: "classes", classes: ["doc.sheet"], includeSubclasses: true },
  columns: [{ id: "number", kind: "field", path: "number" }, { id: "name", kind: "field", path: "name" }],
  filters: [],
  sort: [{ path: "set_order", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
  ...more,
});
const HEADINGS = [{ path: "discipline", header: true, footer: false, totals: false }];

const rowsOf = (m: ModelState, def: ScheduleDefinitionV2) => scheduleRowsOf(m, def).rows;
/** Headings and sheet numbers, top to bottom. */
function read(m: ModelState, def: ScheduleDefinitionV2): string[] {
  const rows = rowsOf(m, def);
  return rows.rowKeys.flatMap((key, i) => [...(rows.groups ?? []).filter((g) => g.start === i).map((g) => `# ${g.label}`), key]);
}

describe("a live sheet list by discipline and set order", () => {
  it("reports the discipline dependency even when a previous reader sorted the sheets", () => {
    const { elements } = set();
    const cover = elements["G-001"];
    const readOrder = SHEET_FIELD_PROVIDER.fields?.find((f) => f.path === "set_order")?.read;
    if (!cover || !readOrder) throw new Error("Expected the cover and its set order field");
    for (let attempt = 0; attempt < 2; attempt++) {
      const points = new Set<unknown>();
      const order = recordPackSetReads({ note: (_, point) => void points.add(point) }, () => readOrder(cover, { elements }));
      expect(order).toBe("1");
      expect(points.has(DISCIPLINE_POINT)).toBe(true);
    }
  });

  it("sorts as the set's pages do, not by letter, whatever order the sheets were made or ranked in", () => {
    expect(read(set(), list({ sort: [{ path: "number", direction: "asc" }] }))[0]).toBe("A-10");
    expect(read(set(), list())).toEqual(["G-001", "C-101", "S-101", "A-10", "A-101", "A-201", "Z-9"]);
    // A report ranks sheets by `sortOrder`; the printed set doesn't, so neither does its index.
    const ranked = set([...SET, ["A-001", "Notes", { sortOrder: 1 }]]);
    expect(read(ranked, list())).toEqual(setOrder(documentIndex(ranked).sheets).map((s) => s.number));
    expect(read(run(ranked, { type: "delete_sheet", sheetId: "C-101" }), list())).toEqual(["G-001", "S-101", "A-001", "A-10", "A-101", "A-201", "Z-9"]);
  });

  it("heads each discipline by the name people read, in set order, and keeps a sheet that has none", () => {
    expect(read(set(), list({ groups: HEADINGS }))).toEqual(["# General", "G-001", "# Civil", "C-101", "# Structural", "S-101", "# Architectural", "A-10", "A-101", "A-201", "# Other", "Z-9"]);
  });

  it("prints the headings as rows on the sheet", () => {
    let m = run(set(), { type: "create_view", viewId: "list", name: "Index", viewType: "schedule", props: { scheduleV2: list({ groups: HEADINGS }) } });
    m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "G-001", viewId: "list", center: { x: 200, y: 150 } });
    const words = (model: ModelState) => buildSheetSceneFor(model, "G-001", { projectName: "T" }).primitives.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text").sort((a, b) => a.at.y - b.at.y).map((p) => p.text);
    const headings = (model: ModelState) => words(model).filter((t) => ["GENERAL", "CIVIL", "STRUCTURAL", "ARCHITECTURAL", "OTHER"].includes(t));
    expect(headings(m)).toEqual(["GENERAL", "CIVIL", "STRUCTURAL", "ARCHITECTURAL", "OTHER"]);
    expect(words(m).join(" ")).not.toMatch(/DISCIPLINE:|\(NONE\)/);
  });

  it("keeps the headings in set order when the sheets inside go by title", () => {
    expect(read(set(), list({ groups: HEADINGS, sort: [{ path: "name", direction: "asc" }] }))).toEqual(["# General", "G-001", "# Civil", "C-101", "# Structural", "S-101", "# Architectural", "A-10", "A-201", "A-101", "# Other", "Z-9"]);
  });

  it("goes by the discipline a sheet was given before the one its number suggests, under one heading", () => {
    const m = set([["A-101", "Floor plan"], ["C-101", "Site plan"], ["A-102", "Paving", { discipline: "civil" }], ["X-1", "Odd one", { discipline: "structure" }]]);
    expect(read(m, list({ groups: HEADINGS }))).toEqual(["# Civil", "C-101", "A-102", "# Architectural", "A-101", "# Structural", "X-1"]);
  });

  it("prints both as columns, filters by discipline, and won't total a place in the set", () => {
    const columns: ScheduleDefinitionV2["columns"] = [{ id: "at", kind: "field", path: "set_order" }, { id: "d", kind: "field", path: "discipline" }, { id: "number", kind: "field", path: "number" }];
    const def = list({ columns, filters: [{ path: "discipline", op: "equals", value: "architectural" }] });
    expect(evaluateScheduleV2(rowsOf(set(), def), def).rows).toEqual([["4", "Architectural", "A-10"], ["5", "Architectural", "A-101"], ["6", "Architectural", "A-201"]]);
    expect(() => rowsOf(set(), list({ columns: [{ id: "at", kind: "field", path: "set_order", total: true }] }))).toThrow(/total/i);
    // Places compare as numbers: 9 before 10, and "less than 10" keeps 9.
    const many = set(Array.from({ length: 12 }, (_, i) => [`A-${101 + i}`, "Plan"] as const));
    expect(read(many, list()).slice(8, 11)).toEqual(["A-109", "A-110", "A-111"]);
    expect(read(many, list({ filters: [{ path: "set_order", op: "less_than", value: "10" }] }))).toHaveLength(9);
  });

  it("follows each change to a sheet as a list built from scratch would", () => {
    let m = set();
    const def = list({ groups: HEADINGS });
    const ctx = { viewId: "v", registry: fieldProviderRegistry() };
    const session = openSchedule(m, def, { ...ctx, revision: m.revision });
    const edits = [
      { type: "create_sheet", sheetId: "G-000", number: "G-000", name: "Title sheet" },
      { type: "set_sheet_properties", sheetId: "A-101", number: "C-001" },
      { type: "set_sheet_properties", sheetId: "Z-9", discipline: "mechanical" },
      { type: "delete_sheet", sheetId: "C-101" },
    ];
    for (const edit of edits) {
      const next = run(m, edit);
      session.apply({ model: next, changedIds: [edit.sheetId], revision: next.revision });
      const fresh = buildRowSet(next, def, { ...ctx, revision: next.revision });
      expect([session.rows().rowKeys, session.rows().groups]).toEqual([fresh.rowKeys, fresh.groups]);
      m = next;
    }
    expect(read(m, def)).toEqual(["# General", "G-000", "G-001", "# Civil", "A-101", "# Structural", "S-101", "# Architectural", "A-10", "A-201", "# Mechanical", "Z-9"]);
  });

  it("offers both fields for sheets, and only for sheets", () => {
    const registry = fieldProviderRegistry();
    expect(registry.fieldsFor("doc.sheet").map((f) => f.path)).toEqual(expect.arrayContaining(["discipline", "set_order"]));
    expect(registry.fieldsFor("arch.wall").some((f) => f.path === "set_order")).toBe(false);
    expect(() => rowsOf(set(), list({ sort: [{ path: "sort_order", direction: "asc" }] }))).toThrow(/Did you mean "set_order"/);
  });
});

it("says a discipline as its drawings are headed, and leaves any other label alone", () => {
  const firm = (id: string, label: string): DisciplineDef => ({ id: `firm:${id}`, label, display: { colour: "#334155" } });
  const packs = PackSet.create([], { firm: [contribute(DISCIPLINE_POINT, [firm("site", "Landscape architecture"), firm("ffe", "Furniture")])] });
  expect(["structure", "civil", "firm:site", "firm:ffe"].map((id) => disciplineOnDrawings(id, packs))).toEqual(["Structural", "Civil", "Landscape architectural", "Furniture"]);
});
