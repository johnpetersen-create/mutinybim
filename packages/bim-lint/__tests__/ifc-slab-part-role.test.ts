/**
 * @jest-environment node
 *
 * A slab brought in from IFC as a generic model of its exact shape (a roof plate cut on a slant) is building fabric in
 * coordination, as a native slab is: a duct through it is still found, but resting on a wall or meeting the next
 * plate starts no clash of its own. Any other generic part keeps the role it had.
 *
 * Fails before the fix: every such plate was a service (`mep`), and a plate on a wall or beside another was a clash.
 */
import { asElementId, withUpgradePolicy, type BimElement, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { config, engineFor, FT, Model, SUPPLY } from "./fixtures";

const WALL = 200;
const HEIGHT = 3000;

/** A plate 4 m by 2 m, 200 thick, standing on its insertion point; from IFC as `entity`, or a library part. */
function plate(entity: string | null): PartTypeDefinition {
  return {
    familyName: "Roof plate", typeName: entity ?? "Library", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [2000, 1000, 100], size: [4000, 2000, 200] }],
    symbol: [{ kind: "rect", center: [2000, 1000], size: [4000, 2000] }],
    // As the import stores it: the file's entity, and its PredefinedTypes as the export class.
    source: entity ? { kind: "ifc", entity, typeName: "Roof plate", boundingBoxGeometry: true, exportClass: { occurrence: "ROOF", type: "ROOF" } } : { kind: "builtin", libraryVersion: "test" },
  };
}

/** A wall along x, its top at 3 m, and two plates side by side resting on it, the second touching the first. */
function roof(entity: string | null): Model {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "lvl-1", size: { thicknessMm: WALL, heightMm: HEIGHT }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 10_000, y: 0 } } }));
  for (const [id, x] of [["rp1", 0], ["rp2", 4000]] as const) {
    withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: id, typeId: `type-${id}`, partType: plate(entity), levelId: "lvl-1", position: { x, y: -100 }, offsetMm: HEIGHT, mark: id.toUpperCase() }));
  }
  return m;
}

const findings = (m: Model) => engineFor(m.head).check({ config: config({ ruleset: "coordination" }) }).filter((f) => /^clash-|clearance/.test(f.rule)).map((f) => `${f.rule}: ${f.elementIds.join(" + ")}`).sort();

describe("a slab brought in from IFC as a part is building fabric in coordination", () => {
  it("control: library plates on a wall and side by side are services, as before", () => {
    expect(findings(roof(null)).length).toBeGreaterThan(0);
  });

  it("IFC slab plates on a wall and side by side start no clash", () => {
    expect(findings(roof("IfcSlab"))).toEqual([]);
  });

  it("a part from another IFC entity keeps its role", () => {
    expect(findings(roof("IfcCovering"))).toEqual(findings(roof(null)));
  });

  it("a duct through an IFC slab plate is still found, from the duct", () => {
    const m = roof("IfcSlab");
    m.duct("sa", SUPPLY, [[2, 3], [20, 3]], (HEIGHT + 100) / FT);
    const got = findings(m);
    expect(got.some((f) => f.startsWith("clash-hard:") && f.includes("rp1"))).toBe(true);
  });

  it("keeps that role after its type is edited and saved, and for a copy of the part", () => {
    const m = roof("IfcSlab");
    const type = m.head.elements["type-rp1"] as unknown as { readonly definition: PartTypeDefinition };
    // An edit in the editor saves the whole definition again, its source with it.
    m.ok({ type: "save_part_types", types: [{ typeId: "type-rp1", definition: { ...type.definition, typeName: "Edited plate" } }] });
    // A copy beside the second plate, touching it.
    m.ok({ type: "copy_elements", ids: ["rp2"], newIds: ["rp3"], delta: { x: 4000, y: 0 } });
    expect(m.head.elements["rp3"]).toBeDefined();
    expect(findings(m)).toEqual([]);
  });

  it("a slab plate past the building's footprint is a slab there too, not equipment outside the building", () => {
    // A room traced 0 to 20 ft, and a plate 30 ft east of it, at floor level: a stoop or a balcony past the floor's edge.
    const outside = (entity: string | null) => {
      const m = new Model();
      m.put({ id: asElementId("room-1"), kind: "room", number: "1", name: "Room", outline: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }, { x: 0, y: 20 * FT }], areaSqM: 1, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" }, version: 0, authoredRev: {} } as BimElement);
      withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "stoop", typeId: "type-stoop", partType: plate(entity), levelId: "lvl-1", position: { x: 30 * FT, y: 0 }, mark: "ST" }));
      return engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ["outside-building"] }).filter((f) => f.elementIds.includes(asElementId("stoop")));
    };
    expect(outside(null)).toHaveLength(1);
    expect(outside("IfcSlab")).toEqual([]);
  });
});
