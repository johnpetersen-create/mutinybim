/**
 * @jest-environment node
 *
 * #2265 linked IFC rooms slice: `similarSpaces` with opt-in `includeLinked`
 * and `linkedModelIds` compares rooms from linked IFC models alongside native
 * rooms by use/occupancy, area, aspect, height, exterior wall length, doors,
 * and honest assembly reporting — tagging every match with `source: "native" | "linked"`,
 * `linkedModelId`, and `linkedModelName`.
 */
import { asElementId, type BimElement, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState } from "../src";
import { linkedSpaceId, similarSpaces } from "../src/spaces/similar-spaces";
import { Log } from "./a13a-fixtures";
import { modelWith, wall } from "./a13b-fixtures";

const OFFICE = { libraryId: "test", useId: "office", name: "Office" };
const STORE = { libraryId: "test", useId: "storage", name: "Storage" };

function buildNative(): ModelState {
  const m = new Log(
    modelWith(
      [
        wall("A-s", { x: 0, y: 0 }, { x: 6000, y: 0 }, { wallType: "Exterior 8in" }),
        wall("A-e", { x: 6000, y: 0 }, { x: 6000, y: 4000 }),
        wall("A-n", { x: 6000, y: 4000 }, { x: 0, y: 4000 }, { wallType: "Exterior 8in" }),
        wall("A-w", { x: 0, y: 4000 }, { x: 0, y: 0 }, { wallType: "Exterior 8in" }),
        {
          id: asElementId("A-door"), kind: "opening", version: 1, authoredRev: {},
          partition: { level: "Level 1", zone: "A", discipline: "architecture" },
          openingType: "door", mark: "D-1", hostId: "A-e", offset: 2000, width: 900, height: 2100,
          position: { x: 6000, y: 2000 },
        } as unknown as BimElement,
        wall("B-s", { x: 6000, y: 0 }, { x: 10000, y: 0 }),
        wall("B-e", { x: 10000, y: 0 }, { x: 10000, y: 4000 }),
        wall("B-n", { x: 10000, y: 4000 }, { x: 6000, y: 4000 }),
      ],
      "similar-linked",
    ),
  );
  m.ok({ type: "place_space_in_walls", spaceId: "s-a", levelId: "L1", seed: { x: 3000, y: 2000 }, number: "101", name: "Office A", use: OFFICE });
  m.ok({ type: "place_space_in_walls", spaceId: "s-b", levelId: "L1", seed: { x: 8000, y: 2000 }, number: "102", name: "Store B", use: STORE });
  m.ok({ type: "edit_space", spaceId: "s-a", ceilingHeightMm: 3000 });
  m.ok({ type: "edit_space", spaceId: "s-b", ceilingHeightMm: 3000 });
  return m.head;
}

function linkedSourceA(): LinkedSurfaceSource {
  // Room 301: 5.8 m x 3.8 m (matches Office A's interior outline ~22.04 m2, aspect 5.8/3.8, height 3000 mm)
  // surrounded by 3 exterior walls and 1 interior wall with 1 door.
  const elements: LinkedSurfaceElement[] = [
    {
      globalId: "IFC-SP-301",
      name: "Linked Office 301",
      number: "301",
      ifcClass: "IfcSpace",
      kind: "space",
      storey: "Level 1",
      occupancyType: "Office",
      box: [30000, 0, 0, 35800, 3800, 3000],
      footprint: [30000, 0, 35800, 0, 35800, 3800, 30000, 3800],
      footprintSource: "mesh",
    },
    {
      globalId: "IFC-W-S",
      name: "Exterior Wall S",
      typeName: "Linked Curtain Wall",
      ifcClass: "IfcWall",
      kind: "wall",
      isExternal: true,
      box: [30000, -200, 0, 35800, 0, 3000],
    },
    {
      globalId: "IFC-W-N",
      name: "Exterior Wall N",
      typeName: "Linked Curtain Wall",
      ifcClass: "IfcWall",
      kind: "wall",
      isExternal: true,
      box: [30000, 3800, 0, 35800, 4000, 3000],
    },
    {
      globalId: "IFC-W-W",
      name: "Exterior Wall W",
      typeName: "Linked Curtain Wall",
      ifcClass: "IfcWall",
      kind: "wall",
      isExternal: true,
      box: [29800, 0, 0, 30000, 3800, 3000],
    },
    {
      globalId: "IFC-W-E",
      name: "Interior Partition E",
      typeName: "Linked GWB Partition",
      ifcClass: "IfcWall",
      kind: "wall",
      isExternal: false,
      box: [35800, 0, 0, 36000, 3800, 3000],
    },
    {
      globalId: "IFC-D-1",
      name: "Office Door",
      ifcClass: "IfcDoor",
      kind: "door",
      hostGlobalId: "IFC-W-E",
      box: [35750, 1450, 0, 36050, 2350, 2100],
    },
    // Room 302: no occupancyType, no walls around it, different size.
    {
      globalId: "IFC-SP-302",
      name: "Linked Mechanical",
      number: "302",
      ifcClass: "IfcSpace",
      kind: "space",
      storey: "Level 2",
      box: [60000, 0, 4000, 72000, 8000, 8500],
      footprint: [60000, 0, 72000, 0, 72000, 8000, 60000, 8000],
      footprintSource: "mesh",
    },
  ];
  return { modelId: "ifc-arch-a", label: "Building A Arch.ifc", elements };
}

function linkedSourceB(): LinkedSurfaceSource {
  return {
    modelId: "ifc-arch-b",
    label: "Building B Arch.ifc",
    elements: [
      {
        globalId: "IFC-SP-401",
        name: "Linked Storage 401",
        number: "401",
        ifcClass: "IfcSpace",
        kind: "space",
        storey: "Level 1",
        occupancyType: "Storage",
        box: [90000, 0, 0, 94000, 4000, 3000],
        footprint: [90000, 0, 94000, 0, 94000, 4000, 90000, 4000],
        footprintSource: "mesh",
      },
    ],
  };
}

describe("similarSpaces over linked IFC rooms (#2265)", () => {
  const model = buildNative();
  const sources = [linkedSourceA(), linkedSourceB()];

  it("excludes linked rooms by default and tags native matches with source: native", () => {
    const r = similarSpaces(model.elements, asElementId("s-a"), {
      weights: { use: 1, area: 1, aspect: 1, ceilingHeight: 1 },
      linkedSources: sources,
    });
    if ("refused" in r) throw new Error(r.refused);
    expect(r.linked).toBeUndefined();
    expect(r.query.source).toBe("native");
    expect(r.results.map((m) => [m.spaceId, m.source])).toEqual([["s-b", "native"]]);
  });

  it("ranks linked IFC rooms alongside native rooms when includeLinked is true and tags provenance clearly", () => {
    const r = similarSpaces(model.elements, asElementId("s-a"), {
      weights: { use: 1, area: 1, aspect: 1, ceilingHeight: 1, exteriorWallLength: 1, doors: 1 },
      includeLinked: true,
      linkedSources: sources,
      limit: 10,
    });
    if ("refused" in r) throw new Error(r.refused);
    expect(r.linked).toEqual({
      models: [
        { id: "ifc-arch-a", name: "Building A Arch.ifc", spaces: 2 },
        { id: "ifc-arch-b", name: "Building B Arch.ifc", spaces: 1 },
      ],
    });
    expect(r.compared).toBe(4);
    const first = r.results[0];
    expect(first).toMatchObject({
      spaceId: linkedSpaceId({ linkedModelId: "ifc-arch-a", globalId: "IFC-SP-301" }),
      number: "301",
      name: "Linked Office 301",
      source: "linked",
      linkedModelId: "ifc-arch-a",
      linkedModelName: "Building A Arch.ifc",
      linkedGlobalId: "IFC-SP-301",
      storey: "Level 1",
      footprintSource: "mesh",
    });
    // Use, area, aspect, ceiling height, exterior wall length, and doors all match closely!
    expect(first?.weighted).toBeGreaterThan(0.95);
    expect(first?.missing).toEqual([]);
    expect(first?.extra.wallTypes).toEqual(["Linked Curtain Wall", "Linked GWB Partition"]);

    // Room 302 has no occupancyType and no surrounding linked walls: reported honestly as missing.
    const sp302 = r.results.find((m) => m.linkedGlobalId === "IFC-SP-302");
    expect(sp302?.source).toBe("linked");
    expect(sp302?.missing).toEqual(["use", "exteriorWallLength", "doors"]);
    expect(sp302?.properties.find((p) => p.name === "use")?.missing).toEqual({
      side: "match",
      reason: "linked IFC space states no occupancy type",
    });
  });

  it("reports linked IFC assemblies honestly as missing instead of fabricating layer sets", () => {
    const r = similarSpaces(model.elements, asElementId("s-a"), {
      weights: { use: 1, assemblies: 1 },
      includeLinked: true,
      linkedSources: sources,
    });
    if ("refused" in r) throw new Error(r.refused);
    const sp301 = r.results.find((m) => m.linkedGlobalId === "IFC-SP-301");
    expect(sp301?.missing).toContain("assemblies");
    expect(sp301?.properties.find((p) => p.name === "assemblies")?.parts?.find((p) => p.part === "walls")?.missing?.reason).toContain("linked IFC walls carry no layer set");
  });

  it("filters by linkedModelIds and supports querying from a linked IFC room", () => {
    const filtered = similarSpaces(model.elements, asElementId("s-a"), {
      weights: { use: 1, area: 1 },
      linkedModelIds: ["ifc-arch-b"],
      linkedSources: sources,
      limit: 10,
    });
    if ("refused" in filtered) throw new Error(filtered.refused);
    expect(filtered.linked?.models).toEqual([{ id: "ifc-arch-b", name: "Building B Arch.ifc", spaces: 1 }]);
    expect(filtered.results.filter((m) => m.source === "linked").map((m) => m.linkedModelId)).toEqual(["ifc-arch-b"]);

    // Query from the linked Office 301: native Office A should rank first!
    const fromLinked = similarSpaces(model.elements, linkedSpaceId({ linkedModelId: "ifc-arch-a", globalId: "IFC-SP-301" }), {
      weights: { use: 1, area: 1, aspect: 1, ceilingHeight: 1 },
      includeLinked: true,
      linkedSources: sources,
      limit: 10,
    });
    if ("refused" in fromLinked) throw new Error(fromLinked.refused);
    expect(fromLinked.query.source).toBe("linked");
    expect(fromLinked.results[0]?.spaceId).toBe("s-a");
    expect(fromLinked.results[0]?.source).toBe("native");
  });

  it("refuses contradictory, empty, or unknown linkedModelIds cleanly", () => {
    expect(similarSpaces(model.elements, asElementId("s-a"), { weights: { use: 1 }, includeLinked: false, linkedModelIds: ["ifc-arch-a"], linkedSources: sources })).toEqual({
      refused: "includeLinked: false cannot be combined with linkedModelIds.",
    });
    expect(similarSpaces(model.elements, asElementId("s-a"), { weights: { use: 1 }, linkedModelIds: [], linkedSources: sources })).toEqual({
      refused: "linkedModelIds must be a non-empty list of linked model ids.",
    });
    const unknown = similarSpaces(model.elements, asElementId("s-a"), { weights: { use: 1 }, linkedModelIds: ["no-such-ifc"], linkedSources: sources });
    expect("refused" in unknown && unknown.refused).toMatch(/Linked model no-such-ifc is not loaded/);
  });
});
