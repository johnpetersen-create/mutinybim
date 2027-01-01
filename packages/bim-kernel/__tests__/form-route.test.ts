/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, formRoute, formScheduleSupport, FORM_SCHEDULE_POINT, type FormRoute, type FormScheduleDef, type FormScheduleDefinition, type ModelState } from "../src";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "../src/packs";

const model: ModelState = { modelId: "form-route", revision: asRevision(3), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const def: FormScheduleDefinition = { kind: "zz_route", template: { name: "R", title: "R", header: { fields: [], columns: 1 }, notes: [], body: { layout: "rows", columns: [] } } };
const p = (x: number) => ({ x, y: 0, z: 0 });
const route: FormRoute = { snapshot: "sha512:test", units: "metric", quantities: [{ id: "flow", label: "Flow", unit: "L/s", places: 2 }],
  sections: [{ id: "a", parent: -1, from: p(0), to: p(5), lengthMm: 5, governs: true, values: { flow: 1 } }, { id: "b", parent: 0, from: p(5), to: p(9), lengthMm: 4, governs: false, values: { flow: 0.5 } }],
  marks: [{ id: "a", kind: "entry", label: "Entry", note: "", section: 0, alongMm: 0, at: p(0), governs: false }] };
const read = (change: Partial<FormScheduleDef>, m = model) => {
  const row: FormScheduleDef = { kind: def.kind, evaluate: (_m, d) => formScheduleSupport.empty(d, "", "unused"), ...change };
  const pack = definePack({ id: "zz_route", name: "Route", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}`, description: "Test" }, [contribute(FORM_SCHEDULE_POINT, [row])]);
  return withPackSet(PackSet.create([pack]), () => formRoute(m, def));
};

it("draws what the pack solved", () => expect(read({ routeOf: () => route })).toEqual({ route }));

it.each<[string, Partial<FormScheduleDef>, ModelState, RegExp]>([
  ["a kind with none", {}, model, /has no route/],
  ["a partial copy", { routeOf: () => route, requiresWholeModel: true }, { ...model, partialRead: true }, /INCOMPLETE_SCOPE/],
  ["a pack that refuses", { routeOf: () => { throw Error("No system"); } }, model, /No system/],
  ["a repeated quantity", { routeOf: () => ({ ...route, quantities: [...route.quantities, ...route.quantities] }) }, model, /can't be drawn/],
  ["a precision the drawing cannot print", { routeOf: () => ({ ...route, quantities: route.quantities.map(q => ({ ...q, places: 101 })) }) }, model, /can't be drawn/],
  ["an unknown unit", { routeOf: () => ({ ...route, quantities: route.quantities.map(q => ({ ...q, unit: "unknown" as typeof q.unit })) }) }, model, /can't be drawn/],
  ["a mark beyond the section", { routeOf: () => ({ ...route, marks: route.marks.map(m => ({ ...m, alongMm: 6 })) }) }, model, /can't be drawn/],
  ["an empty route", { routeOf: () => ({ ...route, sections: [] }) }, model, /can't be drawn/],
  ["a section before its parent", { routeOf: () => ({ ...route, sections: route.sections.map((s) => ({ ...s, parent: 1 })) }) }, model, /can't be drawn/],
  ["a point nowhere", { routeOf: () => ({ ...route, sections: [{ ...route.sections[0]!, to: p(NaN) }] }) }, model, /can't be drawn/],
  ["a missing value", { routeOf: () => ({ ...route, sections: [{ ...route.sections[0]!, values: {} }] }) }, model, /can't be drawn/],
  ["a missing section", { routeOf: () => ({ ...route, sections: Object.assign([...route.sections], { 3: { ...route.sections[1]!, id: "d", parent: 1 } }) }) }, model, /can't be drawn/],
  ["a section fed by a missing one", { routeOf: () => ({ ...route, sections: Object.assign([route.sections[0]!], { 2: { ...route.sections[1]!, parent: 1 } }) }) }, model, /can't be drawn/],
  ["a parent between two sections", { routeOf: () => ({ ...route, sections: route.sections.map((s, i) => ({ ...s, parent: i - 0.5 })) }) }, model, /can't be drawn/],
  ["a parent just before the entry", { routeOf: () => ({ ...route, sections: [{ ...route.sections[0]!, parent: -0.5 }] }) }, model, /can't be drawn/],
  ["a missing mark", { routeOf: () => ({ ...route, marks: Object.assign([...route.marks], { 2: route.marks[0]! }) }) }, model, /can't be drawn/],
  ["an undefined mark", { routeOf: () => ({ ...route, marks: [route.marks[0]!, undefined as unknown as FormRoute["marks"][number]] }) }, model, /can't be drawn/],
  ["a missing quantity", { routeOf: () => ({ ...route, quantities: Object.assign([...route.quantities], { 2: route.quantities[0]! }) }) }, model, /can't be drawn/],
  ["a mark on no section", { routeOf: () => ({ ...route, marks: [{ ...route.marks[0]!, section: 9 }] }) }, model, /can't be drawn/],
])("refuses %s", (_name, row, m, words) => {
  const out = read(row, m);
  expect("refused" in out && out.refused).toMatch(words);
});
