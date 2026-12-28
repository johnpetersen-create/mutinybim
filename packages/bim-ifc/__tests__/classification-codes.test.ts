/**
 * @jest-environment node
 *
 * Classification codes in the IFC export (#2145). A person stores codes on element types and instances
 * (`set_classification`); the file had none of them, so a cost estimator grouping by code in another tool found
 * nothing. The export now writes one IfcClassification per system, one IfcClassificationReference per code and one
 * IfcRelAssociatesClassification per code: a type's codes on its type object, an instance's own codes on the
 * occurrence. Only stored codes are written: a title only when a loaded list holds it, and no licence note.
 */
import { CLASSIFICATION_POINT, type ModelState } from "@permitzip/bim-kernel";
import { contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { danglingReferences, ifcCensus, exportIfc, exportIfc4Architecture, exportIfcSelection, readStep, type ReadEntity, type StepFile } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { PROJECT, ofType, ref, refs, text } from "./a13a-ifc-support";

const TIME_STAMP = "2026-12-28T00:00:00";
const CODES = definePack({ id: "zz", name: "Test codes", version: "1.0.0", kernel: "^1.0.0" }, [
  contribute(CLASSIFICATION_POINT, [{ id: "zz.codes", label: "Test widget codes", version: "2026", licenceNote: "Synthetic test codes, free to use. NOT FOR THE FILE.", codes: [{ code: "TEST-0300", label: "Test widgets" }] }]),
]);
const SET = PackSet.create([CODES]);

function model(): ModelState {
  const m = twoLevels("classified");
  m.ok({ type: "create_element_type", typeId: "wt", name: "Partition A", forKinds: ["wall"] });
  const wall = (id: string, y: number, typeId?: string) =>
    m.ok({ type: "create_element", elementId: id, levelId: "L1", kind: "wall", ...(typeId ? { typeId } : {}), size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } });
  wall("w1", 0, "wt");
  wall("w2", 2000, "wt");
  wall("w3", 4000);
  wall("w4", 6000);
  // The type's code reaches w1 and w2 through their type; w2 also has its own code in the same system.
  m.ok({ type: "set_classification", elementIds: ["wt"], system: "firm:csi_2018", code: "09 21 16" });
  m.ok({ type: "set_classification", elementIds: ["w2"], system: "firm:csi_2018", code: "09 22 16" });
  m.ok({ type: "set_classification", elementIds: ["w3"], system: "firm:cost_codes", code: "PL-01" });
  m.ok({ type: "set_classification", elementIds: ["w1", "w3"], system: "zz.codes", code: "TEST-0300" });
  m.ok({ type: "set_classification", elementIds: ["w1"], system: "zz.codes", code: "TEST-0300" });
  return m.head;
}

const run = (m: ModelState) => withPackSet(SET, () => exportIfc({ model: m, project: PROJECT, timeStamp: TIME_STAMP }));

/** Each code's system name and edition, its identification and title, and the GlobalIds or type names of what carries it. */
function codesIn(file: StepFile) {
  const byId = (id: number): ReadEntity | undefined => file.entities.get(id);
  return ofType(file, "IFCRELASSOCIATESCLASSIFICATION").map((rel) => {
    const reference = byId(ref(rel, 5));
    const system = reference ? byId(ref(reference, 3)) : undefined;
    return {
      system: text(system, 3), edition: text(system, 1),
      code: text(reference, 1), title: text(reference, 2),
      on: refs(rel, 4).map((id) => { const o = byId(id); return o?.type.endsWith("TYPE") ? `type ${text(o, 2)}` : text(o, 2); }).sort(),
    };
  });
}

describe("classification codes in an IFC export", () => {
  it("writes each stored code once, the type's on its type object and an instance's own on the occurrence", () => {
    const out = run(model());
    const file = readStep(out.text);
    expect(danglingReferences(file)).toEqual([]);
    expect(ofType(file, "IFCWALL")).toHaveLength(4);
    const name = (id: string) => text(ofType(file, "IFCWALL").find((w) => text(w, 0) === out.report.globalIds[id]), 2);
    expect(codesIn(file)).toEqual([
      { system: "Firm cost codes", edition: "1", code: "PL-01", title: null, on: [name("w3")] },
      { system: "firm:csi_2018", edition: null, code: "09 21 16", title: null, on: ["type Partition A"] },
      { system: "firm:csi_2018", edition: null, code: "09 22 16", title: null, on: [name("w2")] },
      { system: "Test widget codes", edition: "2026", code: "TEST-0300", title: "Test widgets", on: [name("w1"), name("w3")].sort() },
    ]);
    expect(ofType(file, "IFCCLASSIFICATION")).toHaveLength(3);
    expect(ofType(file, "IFCCLASSIFICATIONREFERENCE")).toHaveLength(4);
    expect(out.report.counts).toMatchObject({ classificationSystems: 3, classificationReferences: 4, classifiedObjects: 4 });
  });

  it("keeps the code on a pinned part type and a separate override on one of its parts", () => {
    const m = twoLevels("classified-parts");
    const partType = {
      familyName: "Air handler", typeName: "Air A", category: "mechanical_equipment",
      typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" },
      connectors: [], geometry: [{ kind: "box", center: [0, 0, 250], size: [500, 500, 500] }], symbol: [{ kind: "rect", center: [0, 0], size: [500, 500] }],
    };
    m.ok({ type: "place_part", partId: "p1", typeId: "air", partType, levelId: "L1", position: { x: 0, y: 0 }, mark: "AH-1" });
    m.ok({ type: "place_part", partId: "p2", typeId: "air", levelId: "L1", position: { x: 3000, y: 0 }, mark: "AH-2" });
    m.ok({ type: "set_classification", elementIds: ["air"], system: "firm:cost_codes", code: "AH-STD" });
    m.ok({ type: "set_classification", elementIds: ["p2"], system: "firm:cost_codes", code: "AH-CUSTOM" });
    const out = run(m.head);
    const file = readStep(out.text);
    expect(codesIn(file)).toMatchObject([{ code: "AH-CUSTOM", on: ["AH-2"] }, { code: "AH-STD", on: ["type Air A"] }]);
    const [type] = ofType(file, "IFCRELDEFINESBYTYPE");
    expect(type && refs(type, 4).map((id) => text(file.entities.get(id), 0)).sort()).toEqual([out.report.globalIds.p1, out.report.globalIds.p2].sort());
    expect(out.report.counts.classifiedObjects).toBe(2);
    const selected = exportIfcSelection({ model: m.head, project: PROJECT, timeStamp: TIME_STAMP },
      Object.values(m.head.elements).filter((el) => el.kind === "level" || el.id === "p1"));
    expect(codesIn(readStep(selected.text))).toMatchObject([{ code: "AH-STD", on: ["type Air A"] }]);
    expect(selected.text).not.toContain("AH-CUSTOM");
  });

  it("associates one code with all its spaces, zones and systems", () => {
    const m = twoLevels("spatial-codes");
    m.ok({ type: "create_space", spaces: [{ spaceId: "s", number: "101", name: "Shop", levelId: "L1",
      outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }] }] });
    m.ok({ type: "create_zone", zoneId: "z", name: "Shop zone", purpose: "thermal", spaceIds: ["s"] });
    m.ok({ type: "route_run", idPrefix: "wm", levelId: "L1", domain: "pipe", elevationMm: -1350,
      size: { shape: "pipe", nominalMm: 203.2, material: "steel", materialId: "civil.dip" },
      system: { id: "water", kind: "civil.water", name: "Site Potable Water" }, points: [{ x: 0, y: 0 }, { x: 12000, y: 0 }] });
    const ids = ["s", "z", "water"];
    m.ok({ type: "set_classification", elementIds: ids, system: "firm:cost_codes", code: "REGION-A" });
    const out = exportIfc({ model: m.head, project: PROJECT, timeStamp: TIME_STAMP });
    const file = readStep(out.text);
    const [relationship] = ofType(file, "IFCRELASSOCIATESCLASSIFICATION");
    expect(relationship && refs(relationship, 4).map((id) => text(file.entities.get(id), 0)).sort()).toEqual(ids.map((id) => out.report.globalIds[id]).sort());
    expect(out.report.counts).toMatchObject({ classificationReferences: 1, classifiedObjects: 3 });
  });

  it("keeps list and code in order even when their strings are swapped across two lists", () => {
    const m = twoLevels("swapped");
    m.ok({ type: "create_element", elementId: "w", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "set_classification", elementIds: ["w"], system: "a:code", code: "b:code" });
    m.ok({ type: "set_classification", elementIds: ["w"], system: "b:code", code: "a:code" });
    const file = readStep(run(m.head).text);
    expect(codesIn(file)).toMatchObject([{ system: "a:code", code: "b:code" }, { system: "b:code", code: "a:code" }]);
    expect(new Set(ofType(file, "IFCRELASSOCIATESCLASSIFICATION").map((r) => text(r, 0))).size).toBe(2);
  });

  it("reports a grid axis with no classifiable object and never assigns its code to other axes", () => {
    const m = twoLevels("grid-axis");
    const grid = (id: string, x: number, y: number) => m.ok({ type: "create_element", elementId: id, kind: "grid", levelId: "L1", label: id, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x, y } } });
    grid("A", 5000, 0);
    m.ok({ type: "set_classification", elementIds: ["A"], system: "firm:cost_codes", code: "GRID-1" });
    expect(codesIn(readStep(run(m.head).text))).toMatchObject([{ code: "GRID-1", on: ["Grid A"] }]);
    grid("B", 0, 5000);
    const out = run(m.head);
    expect(out.report.warnings).toContainEqual(expect.stringContaining("A: an IFC grid axis cannot carry classification codes"));
    expect(codesIn(readStep(out.text))).toEqual([]);
  });

  it("never writes a licence note, a code nobody stored, or a title the loaded lists don't hold", () => {
    const { text: source } = run(model());
    expect(source).not.toMatch(/NOT FOR THE FILE|free to use/);
    // Without the add-on in force its system isn't loaded: the stored id is the name, with no edition and no title.
    const bare = readStep(exportIfc({ model: model(), project: PROJECT, timeStamp: TIME_STAMP }).text);
    expect(codesIn(bare).find((c) => c.code === "TEST-0300")).toMatchObject({ system: "zz.codes", edition: null, title: null });
    // An unclassified wall (w4) carries nothing.
    expect(codesIn(bare).flatMap((c) => c.on)).toHaveLength(5);
  });

  it("puts a type's codes on an occurrence whose type isn't written as a type object, so none is lost", () => {
    const m = twoLevels("hole");
    m.ok({ type: "create_element", elementId: "w", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_element_type", typeId: "ot", name: "Pipe sleeve", forKinds: ["opening"] });
    m.ok({ type: "create_hosted", elementId: "o", kind: "opening", openingType: "opening", hostId: "w", s: 3000, side: 1, size: { widthMm: 600, heightMm: 600 }, typeId: "ot" });
    m.ok({ type: "set_classification", elementIds: ["ot"], system: "firm:cost_codes", code: "SL-1" });
    const out = exportIfc({ model: m.head, project: PROJECT, timeStamp: TIME_STAMP });
    const file = readStep(out.text);
    const hole = ofType(file, "IFCOPENINGELEMENT").find((e) => text(e, 0) === out.report.globalIds.o);
    expect(hole).toBeDefined();
    const rel = ofType(file, "IFCRELASSOCIATESCLASSIFICATION");
    expect(rel).toHaveLength(1);
    expect(refs(rel[0] as ReadEntity, 4)).toEqual([hole?.id]);
  });

  it("writes no classification entities for a model with no codes", () => {
    const m = twoLevels("unclassified");
    m.ok({ type: "create_element", elementId: "w", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    const out = exportIfc({ model: m.head, project: PROJECT, timeStamp: TIME_STAMP });
    expect(out.text).not.toMatch(/IFCCLASSIFICATION|IFCRELASSOCIATESCLASSIFICATION/);
    expect(out.report.counts).toMatchObject({ classificationSystems: 0, classificationReferences: 0, classifiedObjects: 0 });
  });

  it("reads back through the file census: every classified object names its system and code, its type's included", () => {
    const out = run(model());
    const census = ifcCensus(out.text);
    const facts = (id: string) => [...(census.objects.find((o) => o.globalId === out.report.globalIds[id])?.facts.classifications ?? [])].sort();
    expect(facts("w1")).toEqual(["Test widget codes: TEST-0300", "firm:csi_2018: 09 21 16"]);
    // A reader sees the type's code beside the occurrence's own in the same system; ours wins in MutinyBIM.
    expect(facts("w2")).toEqual(["firm:csi_2018: 09 21 16", "firm:csi_2018: 09 22 16"]);
    expect(facts("w3")).toEqual(["Firm cost codes: PL-01", "Test widget codes: TEST-0300"]);
    expect(facts("w4")).toEqual([]);
  });

  it("is written the same way, byte for byte, every time", () => {
    expect(run(model()).text).toBe(run(model()).text);
  });

  it("is written in the IFC4 architecture profile too", () => {
    // That profile writes walls with no element types.
    const m = twoLevels("ifc4");
    m.ok({ type: "create_element", elementId: "w", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "set_classification", elementIds: ["w"], system: "firm:csi_2018", code: "09 21 16" });
    const out = exportIfc4Architecture({ model: m.head, project: PROJECT, timeStamp: TIME_STAMP });
    expect(codesIn(readStep(out.text))).toEqual([{ system: "firm:csi_2018", edition: null, code: "09 21 16", title: null, on: ["Wall"] }]);
    expect(out.report.counts).toMatchObject({ classificationSystems: 1, classificationReferences: 1, classifiedObjects: 1 });
  });
});
