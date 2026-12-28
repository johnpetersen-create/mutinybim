/**
 * @jest-environment node
 *
 * A sheet that is open is drawn again only when something it is drawn from changes, and Print counts the unsaved edits
 * that reach it. Both ask `sheetDependsOn`. A plan draws more than what stands on its level: here each of those changes
 * redraws the sheet, and an edit it doesn't show does not.
 */
import * as kernel from "../src";
import { buildSheetSceneFor, sheetDependsOn, type BimElement, type ModelState } from "../src";
import { bindModelPacks, contribute, definePack, PACK_CONTRACT_VERSION, PackSet, unbindModelPacks } from "../src/packs";
import { ELEMENT_KIND_POINT } from "../src/registry/element-kind-point";
import { GLOBAL_PARTITION } from "../src/partition";
import { carryRevision } from "../src/revision-carry";
import { commit, FT, rect } from "./c7c-fixtures";

type Raw = { readonly type: string } & Record<string, unknown>;

const SHEET = "s-1";
const drain = (partId: string, levelId: string, x: number): Raw => ({ type: "place_part", partId, typeId: "test.drain", levelId, discipline: "plumbing", position: { x: x * FT, y: 8 * FT }, mark: partId.toUpperCase() });

/** Four storeys. The sheet has a plan of Level 1, with a tag and a dimension that name a drain on Level 4. */
function storeys(): ModelState {
  let m: ModelState = { modelId: "other-levels", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS };
  const add = (c: Raw) => (m = commit(m, c));
  for (const n of [1, 2, 3, 4]) {
    add({ type: "create_level", levelId: `lvl-${n}`, name: `Level ${n}`, elevationMm: (n - 1) * 13 * FT });
    add({ type: "create_space", spaces: [{ spaceId: `hall-${n}`, number: `${n}00`, name: "Hall", levelId: `lvl-${n}`, outline: rect(0, 0, 40 * FT, 30 * FT) }] });
    add({ ...drain(`fd-${n}`, `lvl-${n}`, 10), ...(n === 1 ? { partType: kernel.exampleFloorDrain() } : {}) });
  }
  add({ type: "create_view", viewId: "v-1", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1", scale: 96 }, crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 60 * FT, y: 40 * FT } } });
  add({ type: "create_sheet", sheetId: SHEET, number: "P-101", name: "Plan" });
  add({ type: "place_viewport", viewportId: "vp-1", sheetId: SHEET, viewId: "v-1", center: { x: 300, y: 300 } });
  add({ type: "add_drawing_item", itemId: "t-above", ownerId: "v-1", shape: "tag", points: [{ x: 50 * FT, y: 8 * FT }], tag: { elementId: "fd-4", template: "mark", leader: false } });
  add({ type: "add_drawing_item", itemId: "d-above", ownerId: "v-1", shape: "dimension", points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 8 * FT }], dim: { kind: "aligned", refs: [null, { elementId: "hall-3", anchor: "center" }], offsetMm: 8 } });
  return m;
}

const model = storeys();
/** One record written over (or a new one), what is kept carried on as every edit carries it. */
function wrote(id: string, more: object, m = model): ModelState {
  const elements = { ...m.elements, [id]: { id, version: 1, authoredRev: {}, ...m.elements[id], ...more } as BimElement };
  carryRevision(m.elements, elements, [id]);
  return { ...m, elements };
}
const drawn = (m: ModelState, sheetId = SHEET) => buildSheetSceneFor(m, sheetId, { projectName: "Test" });
/** Drawn with nothing kept. */
const redrawn = (m: ModelState, sheetId = SHEET) => drawn({ ...m, elements: { ...m.elements } }, sheetId);
const above = { ...model.elements["fd-4"]?.partition };

it.each<[string, () => ModelState]>([
  ["a drain on the storey above, whose pipe hangs into this one", () => commit(model, drain("fd-9", "lvl-2", 20))],
  ["the mark of a drain far above that a tag here prints", () => wrote("fd-4", { mark: "FD-4B" })],
  ["the outline of a room far above that a dimension here follows", () => commit(model, { type: "edit_space", spaceId: "hall-3", outline: rect(0, 0, 20 * FT, 30 * FT) })],
  ["the name of a room on this level", () => commit(model, { type: "edit_space", spaceId: "hall-1", name: "Gallery" })],
  ["a grid stored on another level", () => wrote("g-9", { kind: "grid", label: "9", start: { x: 20 * FT, y: 0 }, end: { x: 20 * FT, y: 30 * FT }, partition: above })],
])("draws the sheet again for %s", (_name, edit) => {
  const before = drawn(model);
  const next = edit();
  const after = drawn(next);
  expect(after.primitives).toEqual(redrawn(next).primitives);
  expect(after.primitives).not.toEqual(before.primitives);
});

it("keeps the sheet for work its plan can't show", () => {
  const before = drawn(model);
  for (const next of [commit(model, drain("fd-9", "lvl-3", 20)), wrote("fd-3", { mark: "FD-3B" }), commit(model, { type: "edit_space", spaceId: "hall-4", name: "Gallery" })]) {
    expect(drawn(next).primitives).toBe(before.primitives);
    expect(redrawn(next).primitives).toEqual(before.primitives);
  }
});

it("counts an unsaved edit of any of them as one on the sheet", () => {
  const depends = sheetDependsOn(model, SHEET);
  const reaches = (id: string) => depends(id, model.elements[id]);
  expect(["fd-1", "fd-2", "fd-4", "hall-1", "hall-3"].filter((id) => !reaches(id))).toEqual([]);
  expect(["fd-3", "hall-4"].filter(reaches)).toEqual([]);
});

it("takes a record stored under no level as one any plan can show, unless it is only a record", () => {
  const m = commit(model, { type: "create_sheet", sheetId: "s-notes", number: "G-001", name: "Notes" });
  const [plan, notes] = [SHEET, "s-notes"].map((id) => sheetDependsOn(m, id));
  const stored = (kind: string) => ({ id: "x", version: 1, authoredRev: {}, kind, partition: GLOBAL_PARTITION }) as unknown as BimElement;
  const reached = ["zone", "a kind from an add-on", "determination", "question"].map((kind) => [plan, notes].map((depends) => depends?.("x", stored(kind))));
  expect(reached).toEqual([[true, false], [true, false], [false, false], [false, false]]);
});

it("counts a kind that runs through storeys when the model's add-on is the one that says so", () => {
  const LIFT = definePack({ id: "zzlift", name: "Lifts (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(ELEMENT_KIND_POINT, [{ kind: "zzlift.shaft", label: "Lift", nature: "physical", spansLevels: true }])]);
  const lift = { id: "x", version: 1, authoredRev: {}, kind: "zzlift.shaft", partition: above } as unknown as BimElement;
  expect(sheetDependsOn(model, SHEET)("x", lift)).toBe(false);
  bindModelPacks(model.modelId, PackSet.create([LIFT]));
  try {
    expect(sheetDependsOn(model, SHEET)("x", lift)).toBe(true);
  } finally {
    unbindModelPacks(model.modelId);
  }
});

describe("what a sheet shows of other sheets, views and connected work", () => {
  const all = (m: ModelState, ...commands: Raw[]) => commands.reduce((at, c) => commit(at, c), m);
  const crop = { min: { x: -5 * FT, y: -5 * FT }, max: { x: 60 * FT, y: 60 * FT } };
  const section = (viewId: string, x: number): Raw => ({ type: "create_view", viewId, name: `Section ${viewId}`, viewType: "section", crop, props: { scale: 96, section: { start: { x: x * FT, y: -2 * FT }, end: { x: x * FT, y: 32 * FT }, direction: 1, depthMm: 60 * FT } } });
  const place = (sheetId: string, viewId: string): Raw => ({ type: "place_viewport", viewportId: `vp-${viewId}`, sheetId, viewId, center: { x: 300, y: 300 } });
  const sheet = (sheetId: string, viewId: string): Raw[] => [{ type: "create_sheet", sheetId, number: sheetId.toUpperCase(), name: "Other" }, place(sheetId, viewId)];
  /** A riser on this level, carried on by one that belongs to a level this plan doesn't reach. */
  const riser = (id: string, z: readonly [number, number], links: object, partition: object, levelId: string) => ({ kind: "run_segment", id, version: 1, authoredRev: {}, domain: "pipe", systemId: "sys", levelId, partition, start: { x: 20 * FT, y: 20 * FT, z: z[0] }, end: { x: 20 * FT, y: 20 * FT, z: z[1] }, size: { shape: "pipe", nominalMm: 100, material: "copper" }, links, branches: [], flow: 0 });
  const link = (elementId: string) => ({ elementId, port: "a" });

  it.each<[string, string, () => ModelState, (m: ModelState) => ModelState]>([
    ["a section cut through its plan", SHEET, () => model, (m) => commit(m, section("cut", 20))],
    ["a section moved across its plan", SHEET, () => commit(model, section("cut", 500)), (m) => wrote("cut", { props: { scale: 96, section: { start: { x: 20 * FT, y: 0 }, end: { x: 20 * FT, y: 20 * FT }, direction: 1, depthMm: 60 * FT } } }, m)],
    ["the plan its section is cut on, once that is placed", "a-301", () => all(model, { type: "create_view", viewId: "v-3", name: "Level 3", viewType: "floor_plan", props: { level: "Level 3", scale: 96 }, crop }, section("cut", 20), { type: "remove_viewport", viewportId: "vp-1" }, ...sheet("a-301", "cut"), { type: "create_sheet", sheetId: "a-103", number: "A-103", name: "Plan" }), (m) => commit(m, place("a-103", "v-3"))],
    ["a plan that grows to take in the section shown here", "a-301", () => all(model, { type: "create_view", viewId: "v-3", name: "Level 3", viewType: "floor_plan", props: { level: "Level 3", scale: 96 }, crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 60 * FT, y: 60 * FT } } }, { type: "remove_viewport", viewportId: "vp-1" }, section("cut", 100), ...sheet("a-301", "cut"), ...sheet("a-103", "v-3")), (m) => wrote("v-3", { cropMax: { x: 200 * FT, y: 60 * FT } }, m)],
    ["a detail newly linked to the element a tag names", SHEET, () => all(wrote("detail", { kind: "view", name: "Detail", viewType: "detail", cropMin: { x: 0, y: 0 }, cropMax: { x: 1000, y: 1000 }, props: { scale: 12 }, partition: model.elements["v-1"]?.partition }), ...sheet("p-501", "detail"), { type: "add_drawing_item", itemId: "t-detail", ownerId: "v-1", shape: "tag", points: [{ x: 50 * FT, y: 20 * FT }], tag: { elementId: "fd-1", template: "mark", leader: false, showDetailRef: true } }), (m) => wrote("detail", { props: { scale: 12, linkedElementIds: ["fd-1"] } }, m)],
    ["the number of the sheet with the detail a tag refers to", SHEET, () => all(wrote("detail", { kind: "view", name: "Detail", viewType: "detail", cropMin: { x: 0, y: 0 }, cropMax: { x: 1000, y: 1000 }, props: { scale: 12, linkedElementIds: ["fd-1"] }, partition: model.elements["v-1"]?.partition }), ...sheet("p-501", "detail"), { type: "add_drawing_item", itemId: "t-detail", ownerId: "v-1", shape: "tag", points: [{ x: 50 * FT, y: 20 * FT }], tag: { elementId: "fd-1", template: "mark", leader: false, showDetailRef: true } }), (m) => commit(m, { type: "set_sheet_properties", sheetId: "p-501", number: "P-502" })],
    ["the pipe a riser here is carried on by", SHEET, () => [
      riser("r-1", [-300, 1000], { end: link("r-2") }, { ...model.elements["fd-1"]?.partition }, "lvl-1"),
      riser("r-2", [1000, 30 * FT], { start: link("r-1") }, above, "lvl-4"),
    ].reduce((m, el) => wrote(el.id, el, m), wrote("sys", { kind: "mep_system", name: "Cold water", systemKind: "domestic_cold_water", domain: "pipe", partition: GLOBAL_PARTITION })), (m) => wrote("r-2", { end: { x: 20 * FT, y: 20 * FT, z: 1100 } }, m)],
    ["the section that a drawing on its cut is hosted on", "a-301", () => wrote("cad", { kind: "drawing_underlay", levelId: "lvl-1", partition: GLOBAL_PARTITION, source: { kind: "cad", fileName: "a.dxf" }, placement: { kind: "view_plane", viewId: "cut" }, calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 1, rotationDeg: 0, method: "cad_units" }, vectors: { cadUnit: "mm", layers: [{ name: "A", visible: true }], segments: [[0, 0, 5000, 3000, 0]] } }, all(model, section("cut", 20), section("same", 21), ...sheet("a-301", "same"))), (m) => wrote("cut", { props: { scale: 96, section: { start: { x: 500 * FT, y: 0 }, end: { x: 500 * FT, y: 20 * FT }, direction: 1, depthMm: 60 * FT } } }, m)],
  ])("draws the sheet again for %s", (_name, sheetId, start, edit) => {
    const m = start();
    const before = drawn(m, sheetId);
    const next = edit(m);
    expect(redrawn(next, sheetId).primitives).not.toEqual(before.primitives);
    expect(drawn(next, sheetId).primitives).toEqual(redrawn(next, sheetId).primitives);
  });

  it.each<[string, () => ModelState]>([
    ["a section cut clear of its plan", () => commit(model, section("cut", 500))],
    ["another sheet's number, with no mark here that names one", () => all(model, { type: "create_sheet", sheetId: "p-501", number: "P-501", name: "Other" })],
  ])("keeps the sheet for %s", (_name, edit) => {
    const before = drawn(model);
    expect(drawn(edit()).primitives).toBe(before.primitives);
  });
});
