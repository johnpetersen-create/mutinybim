/**
 * @jest-environment node
 *
 * Built-in panelboards and switchboards, version 2. A coordination run placed
 * `builtin:panelboard-125-208-1ph@1` at 5'-0" and it stood from 5'-11 13/16" to
 * 8'-5 13/16": version 1 drew the enclosure 300 mm above the part's height.
 * It also had no NEC 110.26(E) dedicated space, so a duct over the panel was
 * never flagged. Version 2 mounts by the bottom of the enclosure and carries
 * the dedicated space; version 1 stays readable, unchanged, for the models
 * that placed it.
 */
import { localBounds, resolveConnectors, resolveGeometry, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { electricalStarterTypes, supersededElectricalStarterTypes } from "@permitzip/bim-pack-electrical";
import { config, engineFor, FT, Model } from "../../bim-lint/__tests__/fixtures";

const IN = 25.4;
const current = electricalStarterTypes("1.0.0");
const earlier = supersededElectricalStarterTypes("1.0.0");
const find = (list: typeof current, id: string): PartTypeDefinition => {
  const t = list.find((x) => x.id === id);
  if (!t) throw new Error(`no built-in ${id}`);
  return t.definition;
};

const CABINETS = [
  "builtin:panelboard-125-208-1ph",
  "builtin:panelboard-225-480",
  "builtin:panelboard-225-mcb",
  "builtin:panelboard-225-480-mcb",
  "builtin:switchboard-800-480",
] as const;

describe("version 2 wall cabinets", () => {
  it.each(CABINETS)("%s@2 is offered and @1 is kept but not offered", (base) => {
    expect(current.map((t) => t.id)).toContain(`${base}@2`);
    expect(current.map((t) => t.id)).not.toContain(`${base}@1`);
    expect(earlier.map((t) => t.id)).toContain(`${base}@1`);
  });

  it.each(CABINETS)("%s@2: the enclosure runs from the insertion height up by the type's height", (base) => {
    const def = find(current, `${base}@2`);
    const box = localBounds(resolveGeometry(def));
    expect(box.min[2]).toBeCloseTo(0, 6);
    expect(box.max[2]).toBeCloseTo(Number(def.typeValues.height), 6);
    // The feeder lands on top of the enclosure.
    expect(resolveConnectors(def).find((c) => c.id === "feeder")?.position[2]).toBeCloseTo(Number(def.typeValues.height), 6);
  });

  it.each(CABINETS)("%s@1 is unchanged: the enclosure 300 mm above the insertion height", (base) => {
    const def = find(earlier, `${base}@1`);
    const box = localBounds(resolveGeometry(def));
    expect(box.min[2]).toBeCloseTo(300, 6);
    expect(def.clearances?.map((z) => z.purpose)).toEqual(["working_space"]);
  });

  it.each(CABINETS)("%s@2 keeps the version 1 working space and adds the NEC 110.26(E)(1)(a) dedicated space above", (base) => {
    const v1 = find(earlier, `${base}@1`);
    const v2 = find(current, `${base}@2`);
    expect(v2.clearances?.[0]).toEqual(v1.clearances?.[0]);
    expect(v2.clearances?.[1]).toMatchObject({
      id: "dedicated_space", purpose: "dedicated_space", face: "top", depth: 6 * 12 * IN,
      excludes: "foreign_systems", toStructure: true, endsAtSuspendedCeiling: true, cite: "NEC 110.26(E)(1)(a)",
    });
    // Only the heights moved: same plan, same parameters.
    expect(v2.symbol).toEqual(v1.symbol);
    expect(v2.typeValues).toEqual(v1.typeValues);
    expect(v2.description).toMatch(/bottom of the enclosure/);
  });
});

describe("the load center placed at 5'-0\" in a coordination run", () => {
  const id = "builtin:panelboard-125-208-1ph@2";
  const def = find(current, id);
  const DUCT = {
    familyName: "Test duct",
    typeName: "12 x 8 piece",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 4 * IN], size: [48 * IN, 12 * IN, 8 * IN] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [48 * IN, 12 * IN] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
  } as unknown as PartTypeDefinition;

  function model(ductBottomMm: number): Model {
    const m = new Model();
    m.ok({ type: "place_part", partId: "lp", typeId: id, partType: def, levelId: "lvl-1", position: { x: 20 * FT, y: 20 * FT }, rotationDeg: 0, offsetMm: 5 * FT, mark: "LP-1" });
    // The duct runs along the wall, centred over the panel's 4 in. depth.
    m.ok({ type: "place_part", partId: "duct", typeId: "test:duct@1", partType: DUCT, levelId: "lvl-1", position: { x: 20 * FT, y: 20 * FT + 2 * IN }, rotationDeg: 0, offsetMm: ductBottomMm, mark: "D-1" });
    return m;
  }

  const findings = (m: Model) => engineFor(m.head).check({ config: config({ ruleset: "issue" }) })
    .filter((f) => f.rule === "dedicated-space-intrusion" || f.rule === "clash-hard");

  it("stands from 5'-0\" to 7'-6\", not 300 mm higher", () => {
    const box = localBounds(resolveGeometry(def));
    expect(5 * FT + box.min[2]).toBeCloseTo(5 * FT, 6);
    expect(5 * FT + box.max[2]).toBeCloseTo(7.5 * FT, 6);
  });

  it("a duct 1 ft over it is in its dedicated space", () => {
    const [found, ...rest] = findings(model(8.5 * FT));
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ rule: "dedicated-space-intrusion", elementIds: ["duct", "lp"], severity: "error" });
    expect(found?.message).toMatch(/dedicated space above LP-1/);
  });

  it("a duct more than 6 ft above it is not", () => {
    expect(findings(model(7.5 * FT + 6 * FT + 2 * IN))).toEqual([]);
  });
});
