/**
 * @jest-environment node
 *
 * #2286: checklists read from the model. A template (classes, optional
 * families and levels, checks in words) expands to one row per matching
 * element per check, with the element's tag, level, room and the sheet that
 * locates it. Elements it can't place are reported, never dropped; the live
 * schedule template prints the same elements in the same order.
 */
import { partDisplayName } from "../src/part-display-name";
import {
  CHECKLIST_BOX,
  CHECKLIST_NO_ROOM,
  CHECKLIST_NO_SHEET,
  DEFAULT_SETTINGS,
  checklist,
  checklistItemColumnId,
  checklistScheduleDefinition,
  checklistTemplateProblem,
  shownOnSheets,
  type BimElement,
  type ChecklistTemplate,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";

const typeOf = (familyName: string, typeName: string, category: PartTypeDefinition["category"]): PartTypeDefinition => ({
  familyName,
  typeName,
  category,
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 150], size: [300, 300, 300] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const part = (id: string, typeId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  el({
    id, kind: "part", typeId, levelId: "L1", position: at, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {},
    // Plans draw by the partition's level name. The checklist filters by levelId.
    partition: { level: extra.levelId === "L2" ? "Level 2" : "Level 1", zone: "Z1", discipline: "mechanical" },
    ...extra,
  });
const square = (x0: number, y0: number, size: number) => [{ x: x0, y: y0 }, { x: x0 + size, y: y0 }, { x: x0 + size, y: y0 + size }, { x: x0, y: y0 + size }];
const plan = (id: string, level: string, discipline: string) =>
  el({ id, kind: "view", name: id, viewType: "floor_plan", cropMin: { x: 0, y: 0 }, cropMax: { x: 20_000, y: 20_000 }, props: { level, discipline } });
const sheet = (id: string, number: string, viewIds: string[], discipline: string) => el({ id, kind: "sheet", number, title: `${number} plan`, viewIds, props: { discipline } });

function model(extra: BimElement[] = []): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "L2", kind: "level", name: "Level 2", elevationMm: 4000 }),
    el({ id: "sp-101", kind: "space", number: "101", name: "Corridor", levelId: "L1", bounds: { kind: "outline", outline: square(0, 0, 10_000) }, origin: { kind: "drawn" } }),
    el({ id: "t.fd", kind: "part_type", definition: typeOf("Fire damper", "12x12", "duct_accessory") }),
    el({ id: "t.vd", kind: "part_type", definition: typeOf("Volume damper", "8 in round", "duct_accessory") }),
    el({ id: "t.ahu", kind: "part_type", definition: typeOf("Air handler", "AHU", "mechanical_equipment") }),
    part("fd-2", "t.fd", { x: 3000, y: 3000 }),
    part("fd-1", "t.fd", { x: 2000, y: 2000 }),
    // Outside every room and every plan's crop.
    part("vd-1", "t.vd", { x: 90_000, y: 90_000 }),
    part("fd-3", "t.fd", { x: 2000, y: 2000 }, { levelId: "L2" }),
    part("ahu-1", "t.ahu", { x: 1000, y: 1000 }),
    // Not placed yet.
    part("fd-9", "t.fd", { x: 0, y: 0 }, { planned: { by: "test" } }),
    // The architectural sheet carries a shared plan that also shows mechanical work.
    plan("v-a101", "Level 1", "general"),
    plan("v-m101", "Level 1", "mechanical"),
    sheet("sh-a101", "A-101", ["v-a101"], "architectural"),
    sheet("sh-m101", "M-101", ["v-m101"], "mechanical"),
    // A section shows everything of its discipline: it locates nothing.
    el({ id: "v-sec", kind: "view", name: "Section", viewType: "section", cropMin: { x: 0, y: 0 }, cropMax: { x: 1, y: 1 }, props: {} }),
    sheet("sh-m301", "M-301", ["v-sec"], "mechanical"),
    ...extra,
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}
const state = (elements: Record<string, BimElement>) => ({ modelId: "checklist", revision: 1 as Revision, elements, connections: [], settings: DEFAULT_SETTINGS });

const DAMPERS: ChecklistTemplate = {
  name: "Above-ceiling, before close-in",
  filter: { classes: ["mep.duct_accessory"], levels: ["Level 1"] },
  items: ["Installed as shown", "Access door within reach", "Blade moves freely"],
};

describe("checklist read (#2286)", () => {
  it("expands a template to one row per element per check, in print order", () => {
    const list = checklist(model(), DAMPERS);
    expect(list.name).toBe("Above-ceiling, before close-in");
    // Level 1 only; sorted by level, room (blank first), tag.
    expect(list.elements.map((e) => e.tag)).toEqual(["VD-1", "FD-1", "FD-2"]);
    expect(list.rows).toHaveLength(9);
    expect(list.rows.slice(0, 3).map((r) => [r.tag, r.itemNumber, r.item])).toEqual([
      ["VD-1", 1, "Installed as shown"], ["VD-1", 2, "Access door within reach"], ["VD-1", 3, "Blade moves freely"],
    ]);
    const fd1 = list.elements.find((e) => e.elementId === "fd-1")!;
    expect(fd1).toMatchObject({ classId: "mep.duct_accessory", type: "Fire damper: 12x12", level: { id: "L1", name: "Level 1" }, room: { id: "sp-101", label: "101 Corridor" } });
    // Its own discipline's plan first; the section sheet never locates it.
    expect(fd1.sheets.map((s) => s.number)).toEqual(["M-101", "A-101"]);
    expect(list.rows.find((r) => r.elementId === "fd-1")).toMatchObject({ sheet: "M-101", sheetId: "sh-m101", room: "101 Corridor", roomId: "sp-101", levelId: "L1" });
    expect(list.notPlaced).toEqual(["fd-9"]);
    expect(list.problems).toEqual([]);
  });

  it("reports an element with no room and no locating sheet instead of guessing", () => {
    const list = checklist(model(), DAMPERS);
    const vd = list.elements.find((e) => e.elementId === "vd-1")!;
    expect(vd.room).toBeNull();
    expect(vd.sheet).toBeNull();
    expect(list.summary).toEqual([
      "3 elements × 3 checks = 9 rows.",
      "1 of 3 elements is in no room.",
      "1 of 3 elements is on no plan or detail sheet.",
      "1 part isn't placed yet and gets no rows.",
    ]);
  });

  it("filters by family (case-insensitive) and level by id or name; empty lists take nothing", () => {
    expect(checklist(model(), { ...DAMPERS, filter: { classes: ["mep.duct_accessory"], families: ["fire DAMPER"], levels: ["L1"] } }).elements.map((e) => e.elementId)).toEqual(["fd-1", "fd-2"]);
    expect(checklist(model(), { ...DAMPERS, filter: { classes: ["mep.duct_accessory"], levels: ["level 2"] } }).elements.map((e) => e.elementId)).toEqual(["fd-3"]);
    // Omitted levels: every level.
    expect(checklist(model(), { ...DAMPERS, filter: { classes: ["mep.duct_accessory"] } }).elements).toHaveLength(4);
    const none = checklist(model(), { ...DAMPERS, filter: { classes: ["mep.duct_accessory"], families: [] } });
    expect(none.rows).toEqual([]);
    expect(none.summary[0]).toBe("No element matches the checklist's filter.");
    expect(checklist(model(), { ...DAMPERS, filter: { classes: ["mep.duct_accessory"], levels: [] } }).rows).toEqual([]);
    // A parent class takes its subclasses: MEP equipment takes the air handler.
    expect(checklist(model(), { ...DAMPERS, filter: { classes: ["mep.equipment"] } }).elements.map((e) => e.tag)).toEqual(["AHU-1"]);
  });

  it("names an element on no level when the filter names levels, and lists it when it doesn't", () => {
    const lost = model([part("fd-x", "t.fd", { x: 2500, y: 2500 }, { levelId: "gone", partition: undefined })]);
    const byLevel = checklist(lost, DAMPERS);
    expect(byLevel.elements.map((e) => e.elementId)).not.toContain("fd-x");
    expect(byLevel.problems).toEqual([{ elementId: "fd-x", message: "FD-X: it is on no level, so the level filter can't take or leave it" }]);
    expect(byLevel.summary).toContain("1 element is on no level and left out; see problems.");
    const all = checklist(lost, { ...DAMPERS, filter: { classes: ["mep.duct_accessory"] } });
    expect(all.elements.find((e) => e.elementId === "fd-x")).toMatchObject({ level: null, room: null });
    expect(all.problems).toEqual([]);
  });

  it("refuses a template it can't read, with the reason", () => {
    const els = model();
    const problem = (t: unknown) => checklistTemplateProblem(t, els);
    expect(problem(DAMPERS)).toBeNull();
    expect(problem({ ...DAMPERS, items: new Array<string>(2) })).toMatch(/list of checks/);
    expect(problem({ ...DAMPERS, filter: { classes: new Array<string>(1) } })).toMatch(/list of words/);
    expect(problem({ ...DAMPERS, owner: "me" })).toMatch(/owner isn't part of a checklist/);
    expect(problem({ ...DAMPERS, name: " " })).toMatch(/give the checklist a name/);
    expect(problem({ ...DAMPERS, items: [] })).toMatch(/at least one check/);
    expect(problem({ ...DAMPERS, items: ["Sealed", "sealed "] })).toMatch(/"sealed" is listed twice/);
    expect(problem({ ...DAMPERS, items: ["Seal {unit}"] })).toMatch(/braces or double quotes/);
    expect(problem({ ...DAMPERS, items: Array.from({ length: 11 }, (_, i) => `Check ${i}`) })).toMatch(/at most 10 checks/);
    expect(problem({ ...DAMPERS, filter: { classes: [] } })).toMatch(/at least one class/);
    expect(problem({ ...DAMPERS, filter: { levels: ["L1"] } })).toMatch(/give filter.classes/);
    expect(problem({ ...DAMPERS, filter: { classes: ["mep.damper"] } })).toMatch(/"mep.damper" isn't a class; did you mean .*mep.duct_accessory/);
    expect(problem({ ...DAMPERS, filter: { classes: ["mep.duct_accessory"], levels: ["Level 9"] } })).toBe('"Level 9" isn\'t a level here; the levels are "Level 1", "Level 2"');
    expect(problem({ ...DAMPERS, filter: { classes: ["mep.duct_accessory"], families: [""] } })).toMatch(/can't hold a blank entry/);
    expect(problem({ ...DAMPERS, filter: { classes: ["mep.duct_accessory"], stage: "S1" } })).toMatch(/stage isn't a checklist filter/);
    const twin = model([el({ id: "L1b", kind: "level", name: "level 1", elevationMm: 100 })]);
    expect(checklistTemplateProblem(DAMPERS, twin)).toMatch(/two levels are named "Level 1"; give its id \(L1 or L1b\)/);
    expect(() => checklist(els, { ...DAMPERS, items: [] })).toThrow(/at least one check/);
  });

  it("locates an element only by plan, linked detail or the sheet itself", () => {
    // An unpartitioned part draws on the default floor (L1) and takes its ranking
    // discipline from the caller. Give that legacy floor its actual name here.
    const els = model([
      el({ id: "L1", kind: "level", name: "L1", elevationMm: 0 }),
      part("fd-1", "t.fd", { x: 2000, y: 2000 }, { partition: undefined }),
      plan("v-a101", "L1", "architectural"),
      plan("v-m101", "L1", "mechanical"),
    ]);
    expect(shownOnSheets(els, els["fd-1"]!).map((s) => s.number)).toEqual(["A-101", "M-101"]);
    expect(shownOnSheets(els, els["fd-1"]!, "mechanical").map((s) => s.number)).toEqual(["M-101", "A-101"]);
    expect(shownOnSheets(els, els["fd-3"]!)).toEqual([]);
  });
});

describe("checklist schedule (#2286)", () => {
  const rows = (elements: Record<string, BimElement>, template: ChecklistTemplate) =>
    openScheduleWithFallback(state(elements), checklistScheduleDefinition(elements, template), { viewId: "v", revision: 1 as Revision }).rows();

  it("prints the read's elements in the read's order, a box per check and NO ROOM / NO SHEET, never a blank", () => {
    const els = model();
    const grid = rows(els, DAMPERS);
    expect(grid.elementIds).toEqual(checklist(els, DAMPERS).elements.map((e) => e.elementId));
    const text = (id: string) => {
      const col = grid.values.get(id);
      return col?.type === "text" ? [...col.values] : null;
    };
    const at = (id: string, row: string) => text(id)?.[grid.elementIds.indexOf(row)];
    expect(at("tag", "fd-1")).toBe("FD-1");
    expect(at("room", "fd-1")).toBe("101 Corridor");
    expect(at("sheet", "fd-1")).toBe("M-101");
    expect(at("room", "vd-1")).toBe(CHECKLIST_NO_ROOM);
    expect(at("sheet", "vd-1")).toBe(CHECKLIST_NO_SHEET);
    expect(at(checklistItemColumnId(3), "fd-2")).toBe(CHECKLIST_BOX);
    const def = checklistScheduleDefinition(els, DAMPERS);
    expect(def.columns.map((c) => c.heading)).toEqual(["TAG", "ELEMENT", "TYPE", "LEVEL", "ROOM", "SHEET", "INSTALLED AS SHOWN", "ACCESS DOOR WITHIN REACH", "BLADE MOVES FREELY", "INITIALS / DATE"]);
    expect(def.source).toEqual({ kind: "classes", classes: ["mep.duct_accessory"], includeSubclasses: true });
    expect(def.filters).toContainEqual({ path: "level_id", op: "in", value: ["L1"] });
  });

  it("locates only on visible plans and preserves model order for tied rows", () => {
    const els = model([
      part("z", "t.fd", { x: 2200, y: 2200 }, { mark: "" }),
      part("a", "t.fd", { x: 2200, y: 2300 }, { mark: "" }),
      ...["v-m101", "v-a101"].map((id) => el({ ...plan(id, "Level 1", "general"), props: { level: "Level 1", hiddenElementIds: ["fd-1"] } })),
    ]);
    const list = checklist(els, DAMPERS);
    const grid = rows(els, DAMPERS);
    expect(grid.elementIds).toEqual(list.elements.map((e) => e.elementId));
    expect(grid.elementIds.indexOf("z")).toBeLessThan(grid.elementIds.indexOf("a"));
    expect(list.elements.find((e) => e.elementId === "fd-1")?.sheet).toBeNull();
    expect(list.elements.find((e) => e.elementId === "fd-2")?.sheet?.number).toBe("M-101");
    const sheets = grid.values.get("sheet");
    expect(sheets?.type === "text" && sheets.values[grid.elementIds.indexOf("fd-1")]).toBe(CHECKLIST_NO_SHEET);
  });

  it("keeps a level by exact id across renames, duplicate names and case-distinct ids", () => {
    const els = model([
      el({ id: "l1", kind: "level", name: "Level 1", elevationMm: 500 }),
      part("lower", "t.fd", { x: 2200, y: 2200 }, { levelId: "l1" }),
    ]);
    const spec = { ...DAMPERS, filter: { ...DAMPERS.filter, levels: ["L1"] } };
    const def = checklistScheduleDefinition(els, spec);
    const renamed = { ...els, L1: el({ ...els.L1, name: "Ground" }) };
    for (const current of [els, renamed]) {
      const grid = openScheduleWithFallback(state(current), def, { viewId: "v", revision: 1 as Revision }).rows();
      expect(grid.elementIds).toEqual(["vd-1", "fd-1", "fd-2"]);
    }
  });

  it("opens a non-part source, then a mixed source excluding planned parts", () => {
    const els = model([el({ id: "run", kind: "run_segment", domain: "duct", systemId: "sa", levelId: "L1",
      size: { shape: "rect", width: 400, height: 200 }, links: {}, branches: [],
      start: { x: 0, y: 0, z: 0 }, end: { x: 3000, y: 0, z: 0 } })]);
    for (const classes of [["mep.duct"], ["mep.duct", "mep.duct_accessory"]]) {
      const spec = { ...DAMPERS, filter: { classes } };
      const grid = rows(els, spec);
      expect(grid.elementIds).toContain("run");
      expect(grid.elementIds).not.toContain("fd-9");
      expect(grid.elementIds).toEqual(checklist(els, spec).elements.map((e) => e.elementId));
    }
  });

  it("follows families and levels like the read, and an empty list prints nothing", () => {
    const els = model();
    const fire: ChecklistTemplate = { ...DAMPERS, filter: { classes: ["mep.duct_accessory"], families: ["Fire damper"], levels: ["L1", "L2"] } };
    expect(rows(els, fire).elementIds).toEqual(checklist(els, fire).elements.map((e) => e.elementId));
    expect(rows(els, fire).elementIds).toEqual(["fd-1", "fd-2", "fd-3"]);
    expect(rows(els, { ...DAMPERS, filter: { classes: ["mep.duct_accessory"], families: [] } }).rowCount).toBe(0);
    expect(rows(els, { ...DAMPERS, filter: { classes: ["mep.duct_accessory"], levels: [] } }).rowCount).toBe(0);
    expect(() => checklistScheduleDefinition(els, { ...DAMPERS, filter: { classes: ["mep.nope"] } })).toThrow(/isn't a class/);
  });
});

it("displays measured type labels in model units without rewriting the catalog or an author's name", () => {
  const part = typeOf("Example", '8" round', "duct_accessory");
  const def: PartTypeDefinition = {
    ...part,
    dimensionLabel: { originalName: part.typeName, parameter: "diameter", suffix: " round" },
    typeParams: [{ name: "diameter", label: "Diameter", kind: "length", unit: "mm" }],
    typeValues: { diameter: 203.2 },
  };
  expect(partDisplayName(def, "imperial")).toBe(part.typeName);
  expect(partDisplayName(def, "metric")).toMatch(/^203\s*mm round$/);
  expect(partDisplayName({ ...def, typeValues: { diameter: 250 } }, "metric")).toMatch(/^250\s*mm round$/);
  expect(partDisplayName({ ...def, typeName: "Model 8" }, "metric")).toBe("Model 8");
  expect(partDisplayName(part, "metric")).toBe(part.typeName);
});
