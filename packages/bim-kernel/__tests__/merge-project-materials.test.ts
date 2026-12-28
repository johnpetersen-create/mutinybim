/**
 * @jest-environment node
 *
 * A merge knows which of the project's materials and layer sets a record names, as the edit gate and
 * `delete_catalog_entry` do. The material lands first, and it can't be removed from under something that uses it.
 *
 * Fails on the previous code: a merge read hosts, levels, types and systems, and never a material.
 */
import {
  asElementId,
  mergeDependencies,
  mergeReferencedIds,
  planBranchMergeInto,
  threeWayMerge,
  type BimElement,
  type ElementAt,
  type ElementId,
} from "../src/index";

const PARTITION = { level: "*", zone: "*", discipline: "architecture" };
// Minimal records: the merge reads ids, references and content.
const record = (id: string, kind: string, fields: object) => ({ id, kind, version: 1, authoredRev: {}, partition: PARTITION, ...fields }) as unknown as BimElement;
const material = (word: string, color = "#b08d57") => record(`etype:material:PROJECT.${word.toUpperCase()}`, "service_catalog", { trade: "general", entry: { type: "material", id: `project.${word}`, name: `The ${word}`, color } });
const layerSet = (word: string, ...materials: string[]) =>
  record(`etype:layer_set:PROJECT.${word.toUpperCase()}`, "service_catalog", { trade: "general", entry: { type: "material_layer_set", id: `project.${word}`, name: `The ${word}`, layers: materials.map((materialId) => ({ materialId, thicknessMm: 20 })) } });
const partType = (id: string, definition: object) => record(id, "part_type", { definition: { familyName: "Unit", typeName: id, geometry: [], typeValues: {}, ...definition } });
const wall = (id: string, values: object) => record(id, "wall", { values });

const BRASS = asElementId("etype:material:PROJECT.BRASS");
const LINING = asElementId("etype:layer_set:PROJECT.LINING");
const materialsOf = (el: BimElement) => mergeReferencedIds(el).filter((id) => id.startsWith("etype:"));
const at = (records: readonly BimElement[]): ElementAt => {
  const byId = new Map(records.map((r) => [r.id, r] as const));
  return (id: ElementId) => byId.get(id) ?? null;
};
const depsOf = (branch: readonly BimElement[], main: readonly BimElement[] = [], removed: readonly ElementId[] = []) =>
  Object.fromEntries(mergeDependencies(new Map<ElementId, BimElement | null>([...branch.map((r) => [r.id, r] as const), ...removed.map((id) => [id, null] as const)]), { connectionsOf: () => [], targetOf: at(main) }));

/** One of everything that can name a project material or layer set. */
const USERS: readonly (readonly [string, BimElement, ElementId])[] = [
  ["a part type's solid", partType("solid", { geometry: [{ kind: "box", center: [0, 0, 0], size: [1, 1, 1], material: "project.brass" }] }), BRASS],
  ["a part type's modeled feature", partType("feature", { model: { features: [{ id: "f", kind: "box", material: "project.brass" }] } }), BRASS],
  ["one surface of a part type's skin", partType("skin", { model: { features: [{ id: "f", kind: "skin", patches: [{ material: "project.brass" }] }] } }), BRASS],
  ["one span of a part type's skin", partType("span", { model: { features: [{ id: "f", kind: "skin", patches: [{ materials: [{ material: "project.brass" }] }] }] } }), BRASS],
  ["a part type's own value", partType("value", { typeValues: { "material.id": "project.brass" } }), BRASS],
  ["a layer set", layerSet("lining", "project.brass"), BRASS],
  ["an element's face", wall("w1", { "material.exterior_id": "project.brass" }), BRASS],
  ["an element's layer set", wall("w2", { "material.layer_set": "project.lining" }), LINING],
  ["an element type's layer set", record("wt", "element_type", { name: "Lined", values: { "material.layer_set": "project.lining" } }), LINING],
  ["a name in other letter case, with spaces", wall("w3", { "material.id": " Project.Brass " }), BRASS],
];

describe("a merge and the project materials its records name", () => {
  it.each(USERS)("reads %s", (_what, user, names) => {
    expect(mergeReferencedIds(user)).toContain(names);
    const named = names === BRASS ? material("brass") : layerSet("lining", "arch.gypsum");
    expect(depsOf([user, named])).toEqual({ [user.id]: [names] });
  });

  it("asks nothing of an add-on's material, a part type's own, or a record it can't read", () => {
    const quiet = [
      partType("broken", { geometry: { unexpected: true } }),
      partType("missing", { geometry: [null, 7] }),
      partType("own", { geometry: [{ kind: "box", material: "part.seat" }, { kind: "box", material: "arch.brick" }], materials: [{ id: "part.seat", name: "Seat", color: "#111111" }] }),
      wall("w", { "material.id": "arch.brick", "material.layer_set": 7, note: "project.brass" }),
      record("etype:layer_set:PROJECT.ODD", "service_catalog", { trade: "general", entry: { type: "material_layer_set", id: "project.odd", layers: [null, { materialId: 3 }] } }),
    ];
    for (const el of quiet) expect(materialsOf(el)).toEqual([]);
  });

  it.each([
    ["none", undefined],
    ["null", null],
    ["not a list", { 0: { material: "project.steel" } }],
    ["text", "project.steel"],
    ["a list with damaged entries", [null, 7, "project.steel", { material: 3 }, []]],
  ])("still reads a part type's modeled features when its stored solids are damaged: %s", (_what, geometry) => {
    const features = [null, { id: "f", kind: "box", material: "project.brass" }];
    expect(materialsOf(partType("damaged", { geometry, model: { features } }))).toEqual([BRASS]);
    expect(materialsOf(partType("damaged", { geometry, model: { features: "none" } }))).toEqual([]);
  });

  it("still reads the good solids beside a damaged one", () => {
    expect(materialsOf(partType("damaged", { geometry: [null, { kind: "box", material: "project.brass" }] }))).toEqual([BRASS]);
  });

  it("holds nothing back for a material the receiving side already has", () => {
    const user = USERS[0]![1];
    expect(depsOf([user, material("brass", "#ffffff")], [material("brass")])).toEqual({});
  });

  it("removes a material only once what used it has let go", () => {
    const user = USERS[0]![1];
    expect(depsOf([partType("solid", {})], [user, material("brass")], [BRASS])).toEqual({ [BRASS]: ["solid"] });
  });

  it.each(USERS)("keeps a material the branch removed while Main newly names it: %s", (_what, user, names) => {
    const base = [names === BRASS ? material("brass") : layerSet("lining", "arch.gypsum")];
    const merged = threeWayMerge(at(base), at([...base, user]), at([]), [names], [user.id]);
    expect(merged.writes).toEqual([]);
    expect(merged.conflicts).toMatchObject([{ elementId: names, kind: "deleted_on_branch", dependentIds: [user.id], words: expect.stringMatching(names === BRASS ? /removes The brass, / : /removes The lining, /) }]);
  });

  it("lets an edit through when Main's own copy already names the material Main lost, and stops one that newly names it", () => {
    const door = (mark: string, id = "project.brass") => record("d1", "door", { version: mark === "D-1" ? 1 : 2, mark, values: { "material.id": id } });
    const lost = threeWayMerge(at([material("brass"), door("D-1")]), at([door("D-1")]), at([material("brass"), door("D-2")]), [asElementId("d1")], [BRASS]);
    expect(lost.conflicts).toEqual([]);
    expect(lost.writes).toMatchObject([{ elementId: "d1", record: { mark: "D-2" } }]);
    const plain = door("D-1", "arch.brick");
    const newly = threeWayMerge(at([material("brass"), plain]), at([plain]), at([material("brass"), door("D-2")]), [asElementId("d1")], [BRASS]);
    expect(newly.writes).toEqual([]);
    expect(newly.conflicts).toMatchObject([{ elementId: "d1", kind: "deleted_on_main", dependentIds: [BRASS] }]);
  });

  it("stops a branch-to-branch merge bringing a part type whose material the target removed", () => {
    const user = USERS[0]![1];
    const base = [material("brass")];
    const plan = planBranchMergeInto({ base: at(base), target: at([]), source: at([...base, user]), changedOnSource: [user.id], changedOnTarget: [BRASS] });
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toMatchObject([{ elementId: "solid", kind: "deleted_on_main", dependentIds: [BRASS], words: expect.stringMatching(/^Unit solid uses The brass, which the target branch removed/) }]);
  });
});
