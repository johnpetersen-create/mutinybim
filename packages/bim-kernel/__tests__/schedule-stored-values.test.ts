/**
 * @jest-environment node
 *
 * A value stored on elements under a name nothing declares
 * (`values: { "demo.source": "A" }`) is a schedule column like any other:
 * shown, filtered, sorted, grouped, used in a formula and typed over. Its type
 * is that of the values. A name no element stores is still refused.
 */
import type { ModelState, ParamValue, ScheduleColumnDef, ScheduleDefinitionV2 } from "../src";
import { openScheduleWithFallback, scheduleChangeFromChangeset, storedScheduleFields, validateScheduleDefinition } from "../src/schedules/engine";
import { twoLevels, type Log } from "./a13a-fixtures";

const BEAMS: ScheduleDefinitionV2 = {
  name: "Beams",
  source: { kind: "classes", classes: ["struct.beam"], includeSubclasses: true },
  columns: [],
  filters: [],
  sort: [],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
};
const field = (path: string, kind: "field" | "parameter" = "field"): ScheduleColumnDef => ({ id: path, kind, path });
const schedule = (paths: readonly string[], more: Partial<ScheduleDefinitionV2> = {}): ScheduleDefinitionV2 => ({ ...BEAMS, columns: paths.map((p) => field(p)), ...more });

function beam(m: Log, elementId: string, values?: Readonly<Record<string, ParamValue>>, typeId?: string): void {
  const y = Object.keys(m.head.elements).length * 1000;
  m.ok({ type: "create_element", elementId, kind: "beam", levelId: "L1", placement: { kind: "line", start: { x: 0, y }, end: { x: 5000, y } }, ...(values ? { values } : {}), ...(typeId ? { typeId } : {}) });
}

function three(): Log {
  const m = twoLevels("stored-values");
  beam(m, "b1", { "demo.source": "B", "demo.crew_size": 10, "demo.checked": true });
  beam(m, "b2", { "demo.source": "A", "demo.crew_size": 9.5, "demo.checked": false });
  beam(m, "b3");
  return m;
}

const open = (m: ModelState, def: ScheduleDefinitionV2) => openScheduleWithFallback(m, def, { viewId: "v", revision: Number(m.revision) });
const rows = (m: ModelState, def: ScheduleDefinitionV2) => open(m, def).rows();
const problems = (m: ModelState, def: ScheduleDefinitionV2) => validateScheduleDefinition(m, def, { viewId: "v", revision: Number(m.revision) }).map((p) => p.message);

describe("schedule columns for values elements store that nothing declares", () => {
  it("shows text, numbers and yes/no, blank where an element has none, and never guesses a unit", () => {
    const set = rows(three().head, schedule(["demo.source", "demo.crew_size", "demo.checked"]));
    expect(set.columns.map((c) => [c.heading, c.valueType, c.quantityKind, c.unit])).toEqual([
      ["SOURCE", "text", undefined, undefined],
      ["CREW SIZE", "quantity", "dimensionless", "1"],
      ["CHECKED", "boolean", undefined, undefined],
    ]);
    expect(set.rowKeys).toEqual(["b1", "b2", "b3"]);
    expect(set.values.get("demo.source")?.values).toEqual(["B", "A", null]);
    expect(Array.from<unknown>(set.values.get("demo.crew_size")?.values ?? [])).toEqual([10, 9.5, Number.NaN]);
    expect(Array.from<unknown>(set.values.get("demo.checked")?.values ?? [])).toEqual([1, 0, -1]);
  });

  it("filters, sorts by number, groups and computes with them", () => {
    const m = three().head;
    expect(rows(m, schedule(["demo.source"], { filters: [{ path: "demo.source", op: "equals", value: "a" }] })).rowKeys).toEqual(["b2"]);
    expect(rows(m, schedule(["demo.source"], { filters: [{ path: "demo.crew_size", op: "greater_than", value: "9.6" }] })).rowKeys).toEqual(["b1"]);
    expect(rows(m, schedule(["demo.source"], { filters: [{ path: "demo.source", op: "present" }], sort: [{ path: "demo.crew_size", direction: "asc" }] })).rowKeys).toEqual(["b2", "b1"]);
    expect(rows(m, schedule(["demo.source"], { groups: [{ path: "demo.source", header: true, footer: false, totals: false }] })).groups?.map((g) => g.label)).toEqual(["SOURCE: (none)", "SOURCE: A", "SOURCE: B"]);
    const doubled = rows(m, schedule([], { columns: [{ id: "twice", kind: "formula", expression: "{demo.crew_size} * 2" }] }));
    expect(Array.from<unknown>(doubled.values.get("twice")?.values ?? []).slice(0, 2)).toEqual([20, 19]);
  });

  it("reads the element type's value where an element has none of its own", () => {
    const m = twoLevels("stored-values-type");
    m.ok({ type: "create_element_type", typeId: "t1", name: "Shop beam", forKinds: ["beam"], values: { "demo.source": "Shop" } });
    beam(m, "b1", undefined, "t1");
    beam(m, "b2", { "demo.source": "Field" }, "t1");
    expect(rows(m.head, schedule(["demo.source"])).values.get("demo.source")?.values).toEqual(["Shop", "Field"]);
  });

  it("still refuses a name no listed element stores, and offers the one it looks like", () => {
    const m = three();
    m.ok({ type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -900 }, end: { x: 4000, y: -900 } }, values: { "demo.finish": "Brick" } });
    for (const kind of ["field", "parameter"] as const) {
      expect(problems(m.head, { ...BEAMS, columns: [field("demo.sorce", kind)] })).toEqual([expect.stringMatching(/"demo\.sorce" isn't a field of Beams?\. Did you mean "demo\.source"\?/)]);
      expect(problems(m.head, { ...BEAMS, columns: [field("demo.source", kind)] })).toEqual([]);
    }
    expect(problems(m.head, schedule(["demo.finish"]))).toEqual([expect.stringMatching(/isn't a field of Beams?\..*store a value under that name/)]);
    expect(problems(m.head, schedule(["mark"], { filters: [{ path: "demo.finish", op: "present" }] }))).toHaveLength(1);
  });

  it("types a cell back into the element, keeping the kind of value", () => {
    const m = three();
    const session = open(m.head, schedule(["demo.source", "demo.crew_size", "demo.checked"]));
    const plan = (columnId: string, value: string | number | boolean | null) => {
      const p = session.planEdit({ rowKey: "b3", columnId, value });
      if (!p.ok) throw new Error(p.reason);
      return p.commands;
    };
    expect(plan("demo.source", "C")).toEqual([{ type: "set_element_values", elementIds: ["b3"], values: { "demo.source": "C" } }]);
    for (const command of [...plan("demo.source", "C"), ...plan("demo.crew_size", 4), ...plan("demo.checked", true)]) m.ok({ ...command });
    expect(m.head.elements.b3).toMatchObject({ values: { "demo.source": "C", "demo.crew_size": 4, "demo.checked": true } });
    expect(session.planEdit({ rowKey: "b3", columnId: "demo.crew_size", value: "four" })).toMatchObject({ ok: false });
  });

  it("reads a name with different kinds of value as text and locks it", () => {
    const m = three();
    beam(m, "b4", { "demo.crew_size": "two shifts" });
    const session = open(m.head, schedule(["demo.crew_size"]));
    expect(session.rows().values.get("demo.crew_size")?.values).toEqual(["10", "9.5", null, "two shifts"]);
    expect(session.planEdit({ rowKey: "b1", columnId: "demo.crew_size", value: "11" })).toMatchObject({ ok: false, reason: expect.stringContaining("different kinds of value") });
  });

  it("keeps CAD opening provenance readable by path without offering it as an editable field", () => {
    const m = three();
    const values = {
      "opening.cad_underlay": "linked-drawing",
      "opening.cad_layer": "A-OPENING",
      "opening.cad_line": "2400,0 3500,0",
    };
    m.ok({ type: "set_element_values", elementIds: ["b1"], values });
    const offered = storedScheduleFields(m.head)(["struct.beam"]).map(f => f.path);
    expect(offered).toContain("demo.source");
    for (const [path, value] of Object.entries(values)) {
      expect(offered).not.toContain(path);
      const session = open(m.head, schedule([path]));
      expect(session.rows().values.get(path)?.values[0]).toBe(value);
      expect(session.rows().columns[0]?.writer).toBeNull();
      expect(session.planEdit({ rowKey: "b1", columnId: path, value: null })).toMatchObject({ ok: false });
    }
  });

  it("shows what the product keeps under its own names when asked, but neither offers nor edits it", () => {
    const m = three();
    m.ok({ type: "set_element_values", elementIds: ["b1"], values: { "struct.shop_note": "x", "opening.cut_above_mm": 12, plain: "y" } });
    for (const path of ["struct.shop_note", "opening.cut_above_mm", "plain"]) {
      const session = open(m.head, schedule([path]));
      expect(session.rows().columns[0]).toMatchObject({ writer: null, lockedReason: expect.stringContaining("kept by MutinyBIM or an add-on") });
      expect(session.rows().rowCount).toBe(3);
      expect(session.planEdit({ rowKey: "b1", columnId: path, value: null })).toMatchObject({ ok: false });
    }
    expect(storedScheduleFields(m.head)(["struct.beam"]).map((f) => f.path)).toEqual(["demo.checked", "demo.crew_size", "demo.source"]);
  });

  it("reads a wall's boundary condition by name without offering it as an editable script value", () => {
    const m = twoLevels("wall-boundary");
    m.ok({
      type: "create_element", elementId: "w1", kind: "wall", levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
      values: { "boundary.condition": "exterior", "demo.side": "South" },
    });
    const classes = ["arch.wall"];
    const path = "boundary.condition";
    const session = open(m.head, schedule([path], { source: { kind: "classes", classes, includeSubclasses: true } }));
    expect(session.rows().values.get(path)?.values).toEqual(["exterior"]);
    expect(session.rows().columns[0]).toMatchObject({ writer: null, lockedReason: expect.stringContaining("kept by MutinyBIM or an add-on") });
    expect(session.planEdit({ rowKey: "w1", columnId: path, value: "adiabatic" })).toMatchObject({ ok: false });
    expect(storedScheduleFields(m.head)(classes).map((f) => [f.path, f.editable])).toEqual([["demo.side", true]]);
  });

  it("follows edits like a rebuild, and asks to be opened again when a column's type no longer fits", () => {
    const m = three();
    const def = schedule(["demo.source", "demo.crew_size"], { sort: [{ path: "demo.crew_size", direction: "desc" }] });
    const session = open(m.head, def);
    const edit = m.ok({ type: "set_element_values", elementIds: ["b3"], values: { "demo.source": "Z", "demo.crew_size": 30 } });
    const change = scheduleChangeFromChangeset(edit, m.head);
    expect(session.needsReopen?.(change)).toBe(false);
    session.apply(change);
    expect(session.rows()).toEqual(rows(m.head, def));
    expect(session.rows().rowKeys).toEqual(["b3", "b1", "b2"]);

    const text = m.ok({ type: "set_element_values", elementIds: ["b3"], values: { "demo.crew_size": "many" } });
    expect(session.needsReopen?.(scheduleChangeFromChangeset(text, m.head))).toBe(true);
    // Another class's value under the same name says nothing about this schedule's column.
    const wall = m.ok({ type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: -900 }, end: { x: 4000, y: -900 } }, values: { "demo.crew_size": "text" } });
    expect(session.needsReopen?.(scheduleChangeFromChangeset(wall, m.head))).toBe(false);
  });

  it("asks to be opened again when a number joins a text column, so typing can't turn it into text", () => {
    const m = three();
    const def = schedule(["demo.source"]);
    const session = open(m.head, def);
    const change = scheduleChangeFromChangeset(m.ok({ type: "set_element_values", elementIds: ["b3"], values: { "demo.source": 5 } }), m.head);
    expect(session.needsReopen?.(change)).toBe(true);
    const again = open(m.head, def);
    expect(again.planEdit({ rowKey: "b3", columnId: "demo.source", value: "6" })).toMatchObject({ ok: false, reason: expect.stringContaining("different kinds of value") });
    // Already mixed: another kind of value changes nothing about the column.
    const more = scheduleChangeFromChangeset(m.ok({ type: "set_element_values", elementIds: ["b2"], values: { "demo.source": true } }), m.head);
    expect(again.needsReopen?.(more)).toBe(false);
  });

  it("lists them for a field picker, without the fields the registry already names", () => {
    const m = three();
    m.ok({ type: "set_element_values", elementIds: ["b1"], values: { mark: "B-1" } });
    expect(storedScheduleFields(m.head)(["struct.beam"])).toEqual([
      { path: "demo.checked", label: "CHECKED", valueType: "boolean", editable: true },
      { path: "demo.crew_size", label: "CREW SIZE", valueType: "quantity", kind: "dimensionless", unit: "1", editable: true },
      { path: "demo.source", label: "SOURCE", valueType: "text", editable: true },
    ]);
    expect(storedScheduleFields(m.head)(["arch.wall"])).toEqual([]);
  });
});

it("lists what a type is used by, and not the type itself, when the type names the class of what uses it", () => {
  const m = twoLevels("typed-beams");
  m.ok({ type: "create_element_type", typeId: "t1", name: "Precast beam", classId: "struct.beam", forKinds: ["beam"], values: { "demo.source": "A" } });
  beam(m, "b1", undefined, "t1");
  const opened = open(m.head, schedule(["demo.source"]));
  expect(opened.rows().rowKeys).toEqual(["b1"]);
  // A list of the types themselves still has it.
  expect(rows(m.head, { ...schedule([]), source: { kind: "classes", classes: ["gen.element_type"], includeSubclasses: true } }).rowKeys).toEqual(["t1"]);
});
