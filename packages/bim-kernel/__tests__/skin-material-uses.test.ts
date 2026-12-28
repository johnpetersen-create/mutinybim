/**
 * @jest-environment node
 *
 * A project material named only on a part type's skin (one patch, some of its rings, or a surface that comes from a
 * file) is in use: deleting it is refused, and a rename carries it, as for a solid's material.
 *
 * Fails on the previous code: only solids and each feature's own material were read, so the material was deleted from
 * under the part, or renamed without it.
 */
import { partBodyMaterials, partDefinition, type BimElement, type PartFeature2, type PartTypeDefinition } from "../src";
import { twoLevels, type Log } from "./a13a-fixtures";

type Skin = Extract<PartFeature2, { kind: "skin" }>;
type Patch = Skin["patches"][number];

const ring = (x: number, z = 0) => ({ at: { x, y: 0, z }, radius: 20 });
const patch = (more: Partial<Patch> = {}): Patch => ({ rings: [ring(-200), ring(0), ring(200)], around: 8, ...more });
/** A second patch, clear of the first. */
const above = (more: Partial<Patch> = {}): Patch => patch({ rings: [ring(-200, 100), ring(0, 100), ring(200, 100)], ...more });
const sleeve = (more: Partial<Skin>): PartTypeDefinition =>
  partDefinition("Sleeve", {
    typeName: "Sleeve", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: [], source: { kind: "script" },
    model: {
      schema: 3, id: "sleeve", referencePlanes: [], sketches: [], profiles: [], symbols: [], planDisplay: "model", types: [], bodies: [], joints: [], closures: [],
      features: [{ kind: "skin", id: "skin", name: "Skin", operation: "join", patches: [patch()], ...more }],
    },
  });

const save = (id: string) => ({ type: "save_catalog_entry", entry: { type: "material", id, name: "Brass", color: "#b08d57" } });
const remove = { type: "delete_catalog_entry", entryType: "material", name: "project.brass" };
const definitionOf = (m: Log): PartTypeDefinition => {
  const el = m.head.elements.sleeve;
  if (el?.kind !== "part_type") throw new Error("no part type");
  return el.definition;
};
/** A model holding the part type as stored: a surface from a file needs no file to be read for its materials. */
function holding(definition: PartTypeDefinition): Log {
  const m = twoLevels("skin-material-uses");
  m.ok(save("project.brass"));
  const made: Record<string, unknown> = { id: "sleeve", kind: "part_type", version: 1, authoredRev: {}, partition: { level: "*", zone: "*", discipline: "architecture" }, definition };
  m.head = { ...m.head, elements: { ...m.head.elements, sleeve: made as unknown as BimElement } };
  return m;
}

const surface = { fileId: "f", contentHash: "h", bones: ["ground"], materials: ["#445544", "project.brass"] } as unknown as NonNullable<Skin["surface"]>;
const WORN: readonly (readonly [string, Partial<Skin>])[] = [
  ["one patch", { patches: [patch(), above({ material: "project.brass" })] }],
  ["some of a patch's rings", { patches: [patch({ material: "#445544", materials: [{ material: "#101010", rings: [0, 1] }, { material: "project.brass", rings: [1, 2] }] })] }],
  ["a surface from a file", { patches: [], surface }],
  ["a name in other letter case", { patches: [patch({ material: "Project.Brass" })] }],
  ["the whole skin", { material: "project.brass" }],
];

describe("a project material named on a part type's skin", () => {
  it.each(WORN)("can't be deleted while it is used, on %s", (_where, skin) => {
    const m = holding(sleeve(skin));
    expect(m.refused(remove)).toMatch(/used by Sleeve/);
  });

  it.each(WORN)("keeps its uses through a rename, on %s", (_where, skin) => {
    const m = holding(sleeve(skin));
    const others = partBodyMaterials(definitionOf(m)).filter((name) => name.toLowerCase() !== "project.brass");
    m.ok({ ...save("project.old_brass"), replaces: "project.brass" });
    expect([...partBodyMaterials(definitionOf(m))].sort()).toEqual([...others, "project.old_brass"].sort());
    expect(m.refused({ ...remove, name: "project.old_brass" })).toMatch(/used by Sleeve/);
  });

  it("changes nothing else on the skin when it is renamed", () => {
    const skin = { patches: [patch({ materials: [{ material: "project.brass", rings: [1, 2] }] }), above({ around: 12 })], bothSides: true };
    const m = holding(sleeve(skin));
    const before = JSON.stringify(definitionOf(m));
    m.ok({ ...save("project.old_brass"), replaces: "project.brass" });
    expect(definitionOf(m)).toEqual(JSON.parse(before.replaceAll("project.brass", "project.old_brass")));
  });

  it("reads nothing from a skin that can't be read, rather than failing", () => {
    const damaged = sleeve({ patches: [null, { material: 7, materials: "none" }] as unknown as Patch[], surface: { materials: "none" } as unknown as NonNullable<Skin["surface"]> });
    expect(partBodyMaterials(damaged)).toEqual([]);
    expect(partBodyMaterials(sleeve({ patches: "none" as unknown as Patch[], material: "project.brass" }))).toEqual(["project.brass"]);
  });

  it("is still found on the readable patches of a damaged skin", () => {
    const m = holding(sleeve({ patches: [null, patch({ material: "project.brass" })] as unknown as Patch[] }));
    expect(m.refused(remove)).toMatch(/used by Sleeve/);
  });

  it("is refused through a type saved the usual way, and goes once the type lets it go", () => {
    const m = twoLevels("skin-material-saved");
    m.ok(save("project.brass"));
    m.ok({ type: "save_part_types", types: [{ typeId: "sleeve", definition: sleeve({ patches: [patch({ material: "project.brass" })] }) }] });
    expect(m.refused(remove)).toMatch(/used by Sleeve/);
    m.ok({ type: "save_part_types", types: [{ typeId: "sleeve", definition: sleeve({}) }] });
    m.ok(remove);
  });
});
