/**
 * @jest-environment node
 *
 * #2286, second slice: a checklist template can narrow its elements to
 * construction stages and to grid locations. A grid location is the crossing
 * of two grid lines, as drawn, nearest where the element stands ("1/A"),
 * counting only lines the element stands alongside. The
 * live schedule filters the same way, by the stage's id and the crossing's
 * name, so it follows a stage rename and a move. An element in no stage is
 * in none of the named stages; one past the ends of the grid lines is at
 * none of the named crossings. One with no plan point to place it by is
 * reported, never dropped.
 */
import {
  CHECKLIST_NO_GRID,
  DEFAULT_SETTINGS,
  checklist,
  checklistScheduleDefinition,
  checklistTemplateProblem,
  gridCrossings,
  gridLocationOf,
  type BimElement,
  type ChecklistTemplate,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";

const typeOf = (familyName: string, typeName: string): PartTypeDefinition => ({
  familyName,
  typeName,
  category: "duct_accessory",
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
const part = (id: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  el({
    id, kind: "part", typeId: "t.fd", levelId: "L1", position: at, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {},
    partition: { level: "Level 1", zone: "Z1", discipline: "mechanical" },
    ...extra,
  });
const grid = (id: string, label: string, start: { x: number; y: number }, end: { x: number; y: number }) => el({ id, kind: "grid", levelId: "L1", label, start, end });
const stage = (id: string, name: string, order: number) => el({ id, kind: "construction_stage", stage: { name, order } });

/**
 * Grid lines 1 and 2 (6 m apart, running north) cross A and B (6 m apart,
 * running east). A second, separate grid X/Y stands 100 m east: its lines
 * never meet 1, 2, A or B where they are drawn.
 */
function model(extra: BimElement[] = []): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "t.fd", kind: "part_type", definition: typeOf("Fire damper", "12x12") }),
    grid("g1", "1", { x: 0, y: -2000 }, { x: 0, y: 8000 }),
    grid("g2", "2", { x: 6000, y: -2000 }, { x: 6000, y: 8000 }),
    grid("ga", "A", { x: -2000, y: 0 }, { x: 8000, y: 0 }),
    grid("gb", "B", { x: -2000, y: 6000 }, { x: 8000, y: 6000 }),
    grid("gx", "X", { x: 100_000, y: -2000 }, { x: 100_000, y: 8000 }),
    grid("gy", "Y", { x: 98_000, y: 3000 }, { x: 108_000, y: 3000 }),
    stage("st-rough", "Rough-in", 1),
    stage("st-close", "Close-in", 2),
    // Near 1/A, in rough-in.
    part("fd-1", { x: 500, y: 400 }, { constructionStageId: "st-rough" }),
    // Near 2/B, in rough-in.
    part("fd-2", { x: 5600, y: 5500 }, { constructionStageId: "st-rough" }),
    // Near 2/A, in close-in.
    part("fd-3", { x: 5800, y: 300 }, { constructionStageId: "st-close" }),
    // Near X/Y: the far grid, in no stage.
    part("fd-4", { x: 100_500, y: 3200 }),
    ...extra,
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}
const state = (elements: Record<string, BimElement>) => ({ modelId: "checklist", revision: 1 as Revision, elements, connections: [], settings: DEFAULT_SETTINGS });
const rows = (elements: Record<string, BimElement>, template: ChecklistTemplate) =>
  openScheduleWithFallback(state(elements), checklistScheduleDefinition(elements, template), { viewId: "v", revision: 1 as Revision }).rows();

const ROUGH_IN: ChecklistTemplate = {
  name: "Rough-in dampers",
  filter: { classes: ["mep.duct_accessory"], stages: ["rough-in"] },
  items: ["Installed as shown", "Sleeve sealed"],
};

describe("grid location (#2286)", () => {
  it("names the crossing nearest an element by its two grid lines, crossings as drawn only", () => {
    const els = model();
    // 1, 2 × A, B, and X × Y. The far lines never meet the near ones where they are drawn.
    expect(gridCrossings(els).map((c) => c.name)).toEqual(["1/A", "1/B", "2/A", "2/B", "X/Y"]);
    expect(gridLocationOf(els, els["fd-1"]!)?.name).toBe("1/A");
    expect(gridLocationOf(els, els["fd-2"]!)?.name).toBe("2/B");
    expect(gridLocationOf(els, els["fd-4"]!)?.name).toBe("X/Y");
    // Out between the two grids, past the ends of every line: no grid location.
    const between = model([part("fd-6", { x: 50_000, y: 3000 })]);
    expect(gridLocationOf(between, between["fd-6"]!)).toBeNull();
    // Just inside the drawn ends of 2 and B counts; the crossing is the nearest one.
    const corner = model([part("fd-7", { x: 7900, y: 7900 })]);
    expect(gridLocationOf(corner, corner["fd-7"]!)?.name).toBe("2/B");
    // A grid line has no grid location of its own.
    expect(gridLocationOf(els, els.g1!)).toBeNull();
    // No crossing grid lines: no grid location, never a guess.
    const bare = Object.fromEntries(Object.entries(els).filter(([, e]) => e.kind !== "grid"));
    expect(gridLocationOf(bare, bare["fd-1"]!)).toBeNull();
  });
});

describe("checklist stage and grid filters (#2286)", () => {
  it("takes the stages it names, by name (case-insensitive) or id, and carries each element's stage and grid", () => {
    const els = model();
    const list = checklist(els, ROUGH_IN);
    expect(list.elements.map((e) => e.elementId)).toEqual(["fd-1", "fd-2"]);
    expect(list.elements[0]).toMatchObject({ stage: { id: "st-rough", name: "Rough-in" }, grid: "1/A" });
    expect(list.rows[0]).toMatchObject({ stageId: "st-rough", stage: "Rough-in", grid: "1/A", item: "Installed as shown" });
    expect(checklist(els, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], stages: ["st-close"] } }).elements.map((e) => e.elementId)).toEqual(["fd-3"]);
    // Omitted: every stage, and an element in none is listed.
    expect(checklist(els, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"] } }).elements.find((e) => e.elementId === "fd-4")).toMatchObject({ stage: null, grid: "X/Y" });
    expect(checklist(els, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], stages: [] } }).rows).toEqual([]);
  });

  it("leaves out an element in no stage: it is in none of the named stages", () => {
    const list = checklist(model(), { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], stages: ["Rough-in", "Close-in"] } });
    expect(list.elements.map((e) => e.elementId)).toEqual(["fd-1", "fd-2", "fd-3"]);
    expect(list.problems).toEqual([]);
    // A deleted stage is no stage: fd-3 is in none, and the read refuses to name it.
    const gone = model([el({ ...model()["st-close"]!, deleted: true })]);
    expect(checklist(gone, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"] } }).elements.find((e) => e.elementId === "fd-3")?.stage).toBeNull();
    expect(checklistTemplateProblem({ ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], stages: ["Close-in"] } }, gone)).toMatch(/"Close-in" isn't a construction stage here/);
  });

  it("takes the grid locations it names, either order and any case", () => {
    const els = model();
    const at = (grids: string[]) => checklist(els, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], grids } }).elements.map((e) => e.elementId);
    expect(at(["1/A"])).toEqual(["fd-1"]);
    expect(at(["a/1", "B / 2"])).toEqual(["fd-1", "fd-2"]);
    expect(at(["2/A", "X/Y"])).toEqual(["fd-3", "fd-4"]);
    expect(at([])).toEqual([]);
    // Stage and grid together: rough-in at 2/B only.
    expect(checklist(els, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], stages: ["Rough-in"], grids: ["2/B"] } }).elements.map((e) => e.elementId)).toEqual(["fd-2"]);
  });

  it("names an element with no plan point when the filter names grids, and leaves out one past the grid", () => {
    // A part with no position stored: nothing says where it stands.
    const els = model([
      el({ id: "fd-5", kind: "part", typeId: "t.fd", levelId: "L1", offsetMm: 0, rotationDeg: 0, mark: "FD-5", values: {} }),
      part("fd-6", { x: 50_000, y: 3000 }),
    ]);
    const list = checklist(els, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], grids: ["1/A"] } });
    expect(list.elements.map((e) => e.elementId)).toEqual(["fd-1"]);
    expect(list.problems).toEqual([{ elementId: "fd-5", message: "FD-5: it has no plan point, so the grid filter can't take or leave it" }]);
    expect(list.summary).toContain("1 element has no plan point and left out; see problems.");
    // With no grid filter, fd-6 is listed with no grid location.
    expect(checklist(els, { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"] } }).elements.find((e) => e.elementId === "fd-6")?.grid).toBeNull();
  });

  it("refuses a stage or grid location the model doesn't have, with the reason", () => {
    const els = model();
    const problem = (filter: Record<string, unknown>) => checklistTemplateProblem({ ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], ...filter } }, els);
    expect(problem({ stages: ["Framing"] })).toBe('"Framing" isn\'t a construction stage here; the stages are "Rough-in", "Close-in"');
    expect(problem({ stages: [""] })).toMatch(/can't hold a blank entry/);
    expect(checklistTemplateProblem(ROUGH_IN, model([stage("st-twin", "rough-in", 3)]))).toMatch(/two construction stages are named "rough-in"; give its id \(st-rough or st-twin\)/);
    expect(problem({ grids: ["1"] })).toBe('"1" isn\'t a grid location; name the crossing of two grid lines, like "1/A"');
    expect(problem({ grids: ["1/Q"] })).toMatch(/^"Q" isn't a grid line that crosses another here; the grid lines are /);
    expect(problem({ grids: ["1/X"] })).toBe("grid lines 1 and X don't cross where they are drawn");
    expect(problem({ grids: ["1/2"] })).toBe("grid lines 1 and 2 don't cross where they are drawn");
    expect(problem({ grids: ["A/a"] })).toBe("grid lines A and A don't cross where they are drawn");
  });
});

describe("checklist schedule stage and grid filters (#2286)", () => {
  it("prints the read's elements, filtering by stage id and grid location, with a GRID column when grids are named", () => {
    const els = model();
    const both: ChecklistTemplate = { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], stages: ["Rough-in", "close-in"], grids: ["1/A", "2/A", "X/Y"] } };
    const grid = rows(els, both);
    expect(grid.elementIds).toEqual(checklist(els, both).elements.map((e) => e.elementId));
    expect(grid.elementIds).toEqual(["fd-1", "fd-3"]);
    const def = checklistScheduleDefinition(els, both);
    expect(def.filters).toContainEqual({ path: "construction_stage_id", op: "in", value: ["st-rough", "st-close"] });
    expect(def.filters).toContainEqual({ path: "grid_location", op: "in", value: ["1/A", "2/A", "X/Y"] });
    expect(def.columns.map((c) => c.heading)).toEqual(["TAG", "ELEMENT", "TYPE", "LEVEL", "ROOM", "GRID", "SHEET", "INSTALLED AS SHOWN", "SLEEVE SEALED", "INITIALS / DATE"]);
    const col = grid.values.get("grid");
    expect(col?.type === "text" && [...col.values]).toEqual(["1/A", "2/A"]);
    // No grids named: no GRID column.
    expect(checklistScheduleDefinition(els, ROUGH_IN).columns.map((c) => c.id)).not.toContain("grid");
  });

  it("follows a stage rename and a move, as the read does", () => {
    const els = model();
    const def = checklistScheduleDefinition(els, ROUGH_IN);
    const renamed = { ...els, "st-rough": el({ ...els["st-rough"], stage: { name: "Above-ceiling", order: 1 } }) };
    expect(openScheduleWithFallback(state(renamed), def, { viewId: "v", revision: 1 as Revision }).rows().elementIds).toEqual(["fd-1", "fd-2"]);
    const atA: ChecklistTemplate = { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], grids: ["1/A"] } };
    const moved = { ...els, "fd-2": el({ ...els["fd-2"], position: { x: 300, y: 200 } }) };
    const gridDef = checklistScheduleDefinition(els, atA);
    expect(openScheduleWithFallback(state(moved), gridDef, { viewId: "v", revision: 1 as Revision }).rows().elementIds).toEqual(checklist(moved, atA).elements.map((e) => e.elementId));
    expect(checklist(moved, atA).elements.map((e) => e.elementId)).toEqual(["fd-1", "fd-2"]);
  });

  it("refreshes both admitted and excluded rows when a grid moves, a stage changes, or the grid returns", () => {
    const original = model();
    const template: ChecklistTemplate = { ...ROUGH_IN, filter: { ...ROUGH_IN.filter, grids: ["1/A", "2/A"] } };
    const definition = checklistScheduleDefinition(original, template);
    const session = openScheduleWithFallback(state(original), definition, { viewId: "grid-move", revision: 1 as Revision });
    expect(session.rows().elementIds).toEqual(["fd-1"]);
    const moved = { ...original,
      ga: grid("ga", "A", { x: -2000, y: 5500 }, { x: 8000, y: 5500 }),
      gb: grid("gb", "B", { x: -2000, y: 0 }, { x: 8000, y: 0 }),
    };
    session.apply({ model: state(moved), revision: 2, changedIds: ["ga", "gb"] });
    expect(session.rows().elementIds).toEqual(["fd-2"]);
    expect(session.rows().elementIds).toEqual(checklist(moved, template).elements.map(e => e.elementId));
    const restaged = { ...moved, "fd-2": el({ ...original["fd-2"], constructionStageId: "st-close" }) };
    session.apply({ model: state(restaged), revision: 3, changedIds: ["fd-2"] });
    expect(session.rows().elementIds).toEqual([]);
    session.apply({ model: state(original), revision: 4, changedIds: ["ga", "gb", "fd-2"] });
    expect(session.rows().elementIds).toEqual(["fd-1"]);
    expect(session.rows().elementIds).toEqual(rows(original, template).elementIds);
  });

  it("prints NO GRID, never a blank, where an element has no grid location", () => {
    const els = model([el({ id: "fd-5", kind: "part", typeId: "t.fd", levelId: "L1", offsetMm: 0, rotationDeg: 0, mark: "FD-5", values: {} })]);
    // A grid filter leaves fd-5 out; the column is there whenever grids are named.
    const all: ChecklistTemplate = { ...ROUGH_IN, filter: { classes: ["mep.duct_accessory"], grids: ["1/A", "2/A", "2/B", "X/Y"] } };
    expect(rows(els, all).elementIds).not.toContain("fd-5");
    const def = checklistScheduleDefinition(els, all);
    expect(def.columns.find((c) => c.id === "grid")).toMatchObject({ expression: `coalesce({grid_location}, "${CHECKLIST_NO_GRID}")` });
  });
});

describe("grid location of loads and on arc ends (#2286, review)", () => {
  const seg = (id: string, start: { x: number; y: number }, end: { x: number; y: number }) => el({
    id, kind: "run_segment", domain: "duct", levelId: "L1", systemId: "sys", size: { shape: "round", diameter: 200 },
    start: { ...start, z: 2700 }, end: { ...end, z: 2700 }, flow: 0, branches: [], links: {},
  });
  const load = (id: string, extra: Record<string, unknown>) => el({ id, kind: "load_point", connectionType: "", values: {}, mark: id.toUpperCase(), ...extra });

  it("places a load anchored at a point by its stored position", () => {
    const els = model([load("lp-1", { anchor: { kind: "point", levelId: "L1", position: { x: 300, y: 200 } } })]);
    expect(gridLocationOf(els, els["lp-1"]!)?.name).toBe("1/A");
    const list = checklist(els, { name: "Loads", filter: { classes: ["mep.load_point"], grids: ["1/A"] }, items: ["Checked"] });
    expect(list.elements.map((e) => e.elementId)).toEqual(["lp-1"]);
    expect(list.problems).toEqual([]);
  });

  it("places a load on a device where the device stands", () => {
    const els = model([load("lp-2", { anchor: { kind: "part", partId: "fd-3" } })]);
    expect(gridLocationOf(els, els["lp-2"]!)?.name).toBe("2/A");
  });

  it("moves an open schedule's load row when only its host run moves", () => {
    const els = model([seg("s-1", { x: 3000, y: 5500 }, { x: 5600, y: 5500 }), load("lp-3", { host: { elementId: "s-1", port: "end" } })]);
    expect(gridLocationOf(els, els["lp-3"]!)?.name).toBe("2/B");
    const atA: ChecklistTemplate = { name: "Loads", filter: { classes: ["mep.load_point"], grids: ["1/A"] }, items: ["Checked"] };
    const atB: ChecklistTemplate = { name: "Loads", filter: { classes: ["mep.load_point"], grids: ["2/B"] }, items: ["Checked"] };
    const sessionA = openScheduleWithFallback(state(els), checklistScheduleDefinition(els, atA), { viewId: "a", revision: 1 as Revision });
    const sessionB = openScheduleWithFallback(state(els), checklistScheduleDefinition(els, atB), { viewId: "b", revision: 1 as Revision });
    expect(sessionA.rows().elementIds).toEqual([]);
    expect(sessionB.rows().elementIds).toEqual(["lp-3"]);
    // The run moves; the load record itself is untouched.
    const moved = { ...els, "s-1": seg("s-1", { x: 3000, y: 200 }, { x: 300, y: 200 }) };
    sessionA.apply({ model: state(moved), revision: 2, changedIds: ["s-1"] });
    sessionB.apply({ model: state(moved), revision: 2, changedIds: ["s-1"] });
    expect(sessionA.rows().elementIds).toEqual(checklist(moved, atA).elements.map((e) => e.elementId));
    expect(sessionA.rows().elementIds).toEqual(["lp-3"]);
    expect(sessionB.rows().elementIds).toEqual([]);
  });

  it("takes a crossing at the drawn end of a part arc, and nothing past it", () => {
    // A quarter arc A of radius 1000 from (1000, 0) to (0, 1000), crossed at its start by straight line 1.
    const arc = el({
      id: "g-arc", kind: "grid", levelId: "L1", label: "A", start: { x: 1000, y: 0 }, end: { x: 0, y: 1000 },
      placement: { kind: "path", levelId: "L1", start: { x: 1000, y: 0 }, segments: [{ kind: "arc", to: { x: 0, y: 1000 }, bulge: Math.tan(Math.PI / 8) }], offsetMm: 0, lateral: "center" },
    });
    const line = grid("g-1", "1", { x: -2000, y: 0 }, { x: 3000, y: 0 });
    const els: Record<string, BimElement> = Object.fromEntries([arc, line, part("p-end", { x: 1000, y: 0 }), part("p-past", { x: 866, y: -500 })].map((e) => [e.id, e]));
    expect(gridCrossings(els).map((c) => c.name)).toEqual(["1/A"]);
    expect(gridLocationOf(els, els["p-end"]!)?.name).toBe("1/A");
    expect(gridLocationOf(els, els["p-past"]!)).toBeNull();
  });
});
