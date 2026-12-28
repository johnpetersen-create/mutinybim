/** @jest-environment node */
// A 100 mm box slides 2 m past one bare record. Nothing in the record says where it is, so only its kind can decide.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENT_KIND_POINT, elementKindTable, kernelKindRow, kernelKindRowKinds, kindNatureOf, kindRowOf,
  type BimElement, type ElementKindItem, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-kernel/packs";
import { checkStraightMove, type MoveAnswer } from "../src";

installFirstPartyAddOns();
type Data = Record<string, unknown>;
const rec = (id: string, kind: string, data: Data = {}) => ({ id, kind, version: 1, authoredRev: {}, ...data }) as unknown as BimElement;
const probe = [
  rec("floor", "level", { name: "floor", elevationMm: 0 }),
  rec("probe-type", "part_type", { definition: { familyName: "Test", typeName: "Test", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [100, 100, 100] }], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } }),
  rec("probe", "part", { typeId: "probe-type", levelId: "floor", position: { x: 0, y: 0 }, offsetMm: 100, rotationDeg: 0, values: {}, mark: "P" }),
];
function past(kind: string, data: Data = {}): MoveAnswer {
  const elements = Object.fromEntries([...probe, rec("other", kind, data)].map(e => [e.id, e]));
  const model: ModelState = { modelId: "records", revision: 1 as ModelState["revision"], elements, connections: [], settings: DEFAULT_SETTINGS };
  return checkStraightMove(model, { partId: "probe", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 2000 }, []);
}
const other = (a: MoveAnswer) => a.coverage.find(c => c.id === "other");

const kinds = [...kernelKindRowKinds(), ...elementKindTable().kinds].map(kind => kernelKindRow(kind) ?? elementKindTable().row(kind))
  .filter((row): row is ElementKindItem => row !== undefined);
const notBuilt = kinds.filter(row => ["intent", "record", "document"].includes(kindNatureOf(row)));
/** Physical by their row, for where they sit and what they measure, with nothing there to touch. */
const DATUMS = ["grid", "level", "load_point", "mounting_plane", "room", "space", "space_separator", "zone"];

it.each(notBuilt.map(row => row.kind))("%s has no body, and does not stand in the way", (kind) => {
  const row = kindRowOf(kind);
  expect([row?.solid, row?.displaySupplement, row?.surfaceQuery, row?.connectorEnds]).toEqual([undefined, undefined, undefined, undefined]);
  expect(past(kind)).toMatchObject({ state: "clear", unresolved: [], clearBeforeMm: 2000 });
});

it("lists a record it left out, with the reason", () => {
  expect(other(past("mechanical.control_point"))).toEqual({ id: "other", grade: "reference", reason: "record-not-a-built-thing" });
  expect(other(past("struct.pad_calc_record"))).toEqual({ id: "other", grade: "reference", reason: "intent-not-a-built-thing" });
});

it("leaves out what an add-on says is never part of the building, and a ceiling with no board", () => {
  expect(other(past("vertical_run", { role: "stack", number: "1", pipeId: "p" }))).toEqual({ id: "other", grade: "reference", reason: "record-not-a-built-thing" });
  const ceiling = { levelId: "floor", outline: [{ x: 0, y: -500 }, { x: 900, y: -500 }, { x: 900, y: 500 }, { x: 0, y: 500 }], heightMm: 100 };
  expect(other(past("ceiling", { ...ceiling, form: "open_to_structure" }))).toEqual({ id: "other", grade: "reference", reason: "ceiling-without-a-board" });
  expect(past("ceiling", { ...ceiling, form: "flat" }).state).toBe("not-proven");
});

it("a physical kind with an unreadable body still stops a clear answer", () => {
  const physical = kinds.filter(row => kindNatureOf(row) === "physical").map(row => row.kind);
  // A level is only known to have nothing on it in the way when its height is known.
  const data = (kind: string): Data => (kind === "level" ? { name: "other", elevationMm: 3000 } : {});
  expect(physical.filter(kind => past(kind, data(kind)).state === "clear").sort()).toEqual(DATUMS);
  expect(past("level")).toMatchObject({ state: "not-proven", unresolved: ["other"] });
});

describe("what a row or record can say that keeps it in the way", () => {
  const thing = (row: Omit<ElementKindItem, "kind" | "label">, data?: Data) => withPackSet(PackSet.create([
    definePack({ id: "test", name: "Test records", version: "1.0.0", kernel: "^1.15.0" }, [
      contribute(ELEMENT_KIND_POINT, [{ kind: "test.thing", label: "Thing", ...row }]),
    ]),
  ]), () => past("test.thing", data));

  it("an add-on's plain record is left out", () => expect(thing({ nature: "record" }).state).toBe("clear"));
  it.each<[string, Omit<ElementKindItem, "kind" | "label">, Data?]>([
    ["no nature, which reads as physical", {}],
    ["the add-on's own nature", { nature: "test.ghost" }],
    ["a body", { nature: "record", solid: () => null }],
    ["a body only the 3D view draws", { nature: "record", displaySupplement: () => null }],
    ["its own word on each record", { nature: "record", moveObstacle: () => null }],
    ["a class this build does not know", { nature: "record" }, { classId: "vendor.crane" }],
  ])("%s", (_name, row, data = {}) => {
    expect(thing(row, data)).toMatchObject({ state: "not-proven", unresolved: ["other"], clearBeforeMm: 0 });
  });
  it("a kind no row names", () => expect(past("vendor.thing")).toMatchObject({ state: "not-proven", unresolved: ["other"] }));
});
