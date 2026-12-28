/**
 * @jest-environment node
 *
 * A live list of the sheets, placed on a cover sheet, follows them. Once the
 * cover had been drawn, a change to another sheet left the old list on it: only
 * the older kind of sheet list was drawn again.
 */
import { buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, executeCommand, sheetDependsOn, type ModelState, type ViewProps } from "../src";

type Raw = { readonly type: string } & Record<string, unknown>;

function run(model: ModelState, ...commands: readonly Raw[]): ModelState {
  return commands.reduce((m, command) => {
    const r = executeCommand(m, commandSchema.parse(command));
    if (!r.ok) throw new Error(r.error.message);
    return { ...r.model, revision: (m.revision + 1) as ModelState["revision"] };
  }, model);
}

/** A live list of `cls`, of the A sheets only when it lists sheets. */
const live = (cls: string, columns: readonly string[]): ViewProps => ({
  scheduleV2: {
    name: "Index",
    source: { kind: "classes", classes: [cls], includeSubclasses: true },
    columns: columns.map((path) => ({ id: path, kind: "field", path })),
    filters: cls === "doc.sheet" ? [{ path: "number", op: "contains", value: "A-" }] : [],
    sort: [],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NONE" },
  },
});
const COLUMNS = ["number", "name", "revision"];
const INDEX = live("doc.sheet", COLUMNS);
const OLD_INDEX: ViewProps = { schedule: { category: "sheet_list", columns: COLUMNS.map((field) => ({ field })), filters: [{ field: "number", op: "contains", value: "A-" }] } };

/** A cover with this schedule on it, a sheet the list shows, one it doesn't, and a sheet with a list of walls. */
function set(index: ViewProps): ModelState {
  const empty: ModelState = { modelId: "cover", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(
    empty,
    ...[["G", "G-001", "Cover"], ["A", "A-101", "Floor plan"], ["S", "S-101", "Framing plan"], ["W", "A-601", "Wall types"]].map(([sheetId, number, name]) => ({ type: "create_sheet", sheetId, number, name })),
    { type: "create_view", viewId: "index", name: "Index", viewType: "schedule", props: index },
    { type: "place_viewport", viewportId: "vp-index", sheetId: "G", viewId: "index", center: { x: 200, y: 150 } },
    { type: "create_view", viewId: "walls", name: "Walls", viewType: "schedule", props: live("arch.wall", ["mark"]) },
    { type: "place_viewport", viewportId: "vp-walls", sheetId: "W", viewId: "walls", center: { x: 200, y: 150 } },
  );
}

const drawn = (m: ModelState, sheetId = "G") => buildSheetSceneFor(m, sheetId, { projectName: "Test" }).primitives;
/** Drawn with nothing kept. */
const redrawn = (m: ModelState) => drawn({ ...m, elements: { ...m.elements } });
const words = (m: ModelState) => drawn(m).flatMap((p) => (p.kind === "text" ? [p.text] : []));

const RENAME: Raw = { type: "set_sheet_properties", sheetId: "A", name: "Ground floor plan" };
const EDITS: readonly (readonly [string, Raw])[] = [
  ["added", { type: "create_sheet", sheetId: "A2", number: "A-102", name: "Second floor plan" }],
  ["renamed", RENAME],
  ["renumbered", { type: "set_sheet_properties", sheetId: "A", number: "A-100" }],
  ["removed", { type: "delete_sheet", sheetId: "A" }],
  ["revised", { type: "set_sheet_properties", sheetId: "A", revisions: [{ number: "7", date: "2026-01-05", description: "Bulletin 7" }] }],
  ["renumbered into the list's filter", { type: "set_sheet_properties", sheetId: "S", number: "A-201" }],
  ["renumbered out of the list's filter", { type: "set_sheet_properties", sheetId: "A", number: "S-201" }],
];

describe.each([["a live list", INDEX], ["the older sheet list", OLD_INDEX]])("%s of the sheets, on a cover that was already drawn", (_name, index) => {
  it.each(EDITS)("shows a sheet that was %s since", (_what, edit) => {
    const m = set(index);
    const before = drawn(m);
    const next = run(m, edit);
    expect(drawn(next)).toEqual(redrawn(next));
    expect(drawn(next)).not.toEqual(before);
  });

  it.each([["moved in the set", { sortOrder: 1 }], ["given another discipline", { discipline: "civil" }]])("matches a full redraw after a sheet is %s", (_what, props) => {
    const m = set(index);
    drawn(m);
    const next = run(m, { type: "set_sheet_properties", sheetId: "A", ...props });
    expect(drawn(next)).toEqual(redrawn(next));
  });

  it("follows edits made one after another, and an undo", () => {
    const m = set(index);
    expect(words(m)).toContain("Floor plan");
    const renamed = run(m, RENAME);
    expect(words(renamed)).toContain("Ground floor plan");
    const back = run(renamed, { type: "set_sheet_properties", sheetId: "A", name: "Floor plan" });
    expect(words(back)).toContain("Floor plan");
    expect(words(back)).not.toContain("Ground floor plan");
  });

  it("counts each unsaved change to another sheet as one that prints on the cover", () => {
    const m = set(index);
    for (const [what, edit] of [...EDITS, ["moved", { type: "set_sheet_properties", sheetId: "A", sortOrder: 1 }] as const]) {
      const next = run(m, edit);
      const depends = sheetDependsOn(next, "G");
      const id = String(edit.sheetId);
      expect([what, depends(id, next.elements[id])]).toEqual([what, true]);
    }
  });
});

it("draws again only the sheet that carries a list of the sheets", () => {
  const m = set(INDEX);
  const [cover, walls, framing] = ["G", "W", "S"].map((id) => drawn(m, id));
  const next = run(m, RENAME);
  expect(drawn(next, "G")).not.toBe(cover);
  expect(drawn(next, "W")).toBe(walls);
  expect(drawn(next, "S")).toBe(framing);
  expect(["W", "S"].filter((id) => sheetDependsOn(next, id)("A", next.elements.A))).toEqual([]);
});

it("keeps a cover whose live list can't be built, which prints why, until the list itself changes", () => {
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  const broken = live("doc.sheet", ["no_such_field"]);
  const m: ModelState = set(INDEX);
  const view = m.elements.index;
  const bad = { ...m, elements: { ...m.elements, index: { ...view, props: broken } } } as ModelState;
  expect(sheetDependsOn(bad, "G")("A", bad.elements.A)).toBe(false);
  expect(sheetDependsOn(bad, "G")("index", bad.elements.index)).toBe(true);
});
