import { activeClassRegistry, asElementId, asRevision, DEFAULT_SETTINGS, type Level, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, exportIfc4Architecture, Ifc4ArchitectureRefusal, readIfcSource, readStep } from "../src";

function makeBridgeModel(): ModelState {
  const substructure: Level = {
    id: asElementId("lv-sub"),
    kind: "level",
    version: 1,
    authoredRev: {},
    name: "Bridge Substructure",
    elevationMm: 0,
  };
  const deck: Level = {
    id: asElementId("lv-deck"),
    kind: "level",
    version: 1,
    authoredRev: {},
    name: "Bridge Deck",
    elevationMm: 8500,
  };
  return {
    modelId: "bridge-facility-test",
    revision: asRevision(1),
    elements: {
      [substructure.id]: substructure,
      [deck.id]: deck,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("IFC 4.3 facility spatial hierarchy (IfcBridge / IfcBridgePart)", () => {
  it("retains a building floor's source offset beside a bridge part when the link moves", () => {
    const text = `ISO-10303-21;
HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,5.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCBUILDINGSTOREY('floor',$,'Floor',$,$,#3,$,$,.ELEMENT.,2.);
#5=IFCBRIDGEPART('deck',$,'Deck',$,$,#3,$,$,.ELEMENT.,.LONGITUDINAL.,.DECK.);
#6=IFCBUILDINGSTOREY('missing',$,'Missing',$,$,#99,$,$,.ELEMENT.,2.);
ENDSEC;
END-ISO-10303-21;`;
    const { storeys } = readIfcSource(text, {
      sourceId: "mixed", label: "Mixed", disciplines: ["civil"], placement: { dx: 0, dy: 0, dz: 7000, rotationDeg: 0 },
    });
    expect(storeys.find(s => s.sourceId === "floor")).toMatchObject({
      elevationMm: 12000, stated: { elevationMm: 2000, offsetMm: 3000 },
    });
    const deck = storeys.find(s => s.sourceId === "deck");
    expect(deck).toMatchObject({ facilityKind: "IFCBRIDGEPART", elevationMm: 12000 });
    expect(deck?.stated).toBeUndefined();
    expect(storeys.find(s => s.sourceId === "missing")).not.toHaveProperty("stated");
  });

  it("exports IfcBridge and IfcBridgePart with IFC4X3_ADD2 UsageType + PredefinedType order and re-imports as storeys", () => {
    const model = makeBridgeModel();
    const res = exportIfc({
      model,
      project: { id: "sample-viaduct", name: "Sample Test Viaduct" },
      facility: {
        kind: "bridge",
        predefinedType: "GIRDER",
        parts: [
          { levelId: "lv-sub", predefinedType: "SUBSTRUCTURE", usageType: "LATERAL" },
          { levelId: "lv-deck", predefinedType: "DECK", usageType: "VERTICAL" },
        ],
      },
      timeStamp: "2026-12-11T09:00:00Z",
    });

    const step = readStep(res.text);
    const bridges = [...step.entities.values()].filter((e) => e.type === "IFCBRIDGE");
    const bridgeParts = [...step.entities.values()].filter((e) => e.type === "IFCBRIDGEPART");
    const buildings = [...step.entities.values()].filter((e) => e.type === "IFCBUILDING");
    const storeys = [...step.entities.values()].filter((e) => e.type === "IFCBUILDINGSTOREY");

    expect(bridges).toHaveLength(1);
    expect(buildings).toHaveLength(0);
    expect(storeys).toHaveLength(0);
    expect(bridgeParts).toHaveLength(2);

    // IFC4X3_ADD2 arg order: UsageType at [9], PredefinedType at [10]
    const deckPart = bridgeParts.find((p) => p.args[2]?.kind === "string" && p.args[2].value === "Bridge Deck");
    expect(deckPart?.args[9]).toEqual({ kind: "enum", value: "VERTICAL" });
    expect(deckPart?.args[10]).toEqual({ kind: "enum", value: "DECK" });

    // Round-trip via readIfcSource recovers both bridge parts as spatial levels with elevations
    const read = readIfcSource(res.text, {
      sourceId: "bridge-rt",
      label: "bridge-rt",
      disciplines: ["structural", "civil"],
    });
    expect(read.storeys.map((s) => ({ name: s.name, z: s.elevationMm }))).toEqual([
      { name: "Bridge Substructure", z: 0 },
      { name: "Bridge Deck", z: 8500 },
    ]);
  });

  it("keeps default building exports unchanged (IfcBuilding + IfcBuildingStorey)", () => {
    const model = makeBridgeModel();
    const res = exportIfc({
      model,
      project: { id: "bldg-default", name: "Standard Building" },
      timeStamp: "2026-12-11T09:00:00Z",
    });
    const step = readStep(res.text);
    expect([...step.entities.values()].filter((e) => e.type === "IFCBUILDING")).toHaveLength(1);
    expect([...step.entities.values()].filter((e) => e.type === "IFCBUILDINGSTOREY")).toHaveLength(2);
    expect([...step.entities.values()].filter((e) => e.type === "IFCBRIDGE")).toHaveLength(0);
  });
});

describe("IFC 4.3 automatic facility selection", () => {
  function write(classes: string[], facility?: "building" | "road") {
    const registry = activeClassRegistry().extend()
      .addClass({ id: "sample.pier", label: "Pier", discipline: "structure", source: "library:sample@1", ifc: { entity: "IfcColumn", predefinedType: "PIERSTEM" } })
      .addClass({ id: "sample.track", label: "Track", discipline: "civil", source: "library:sample@1", ifc: { entity: "IfcRail" } })
      .addClass({ id: "sample.girder", label: "Girder", discipline: "structure", source: "library:sample@1", ifc: { entity: "IfcBeam", predefinedType: "GIRDER_SEGMENT" } })
      .addClass({ id: "sample.column", label: "Column", discipline: "structure", source: "library:sample@1", ifc: { entity: "IfcColumn" } })
      .addClass({ id: "sample.sleeper", label: "Sleeper", discipline: "civil", source: "library:sample@1", ifc: { entity: "IfcTrackElement" } })
      .addClass({ id: "sample.turnout", label: "Turnout", discipline: "civil", source: "library:sample@1", ifc: { entity: "IfcElementAssembly", predefinedType: "TURNOUTPANEL" } })
      .addClass({ id: "sample.axis", label: "Axis", discipline: "civil", source: "library:sample@1", ifc: { entity: "IfcAlignment" } })
      .addClass({ id: "sample.window", label: "Window", discipline: "architecture", source: "library:sample@1", ifc: { entity: "IfcWindow" } })
      .build();
    const model = makeBridgeModel();
    const elements = { ...model.elements };
    for (const classId of classes) {
      elements[classId] = {
        id: asElementId(classId), kind: "component", version: 1, authoredRev: {}, classId,
        typeName: "Sample", category: "furniture", position: { x: 0, y: 0 }, size: { x: 100, y: 100 }, rotationDeg: 0,
      };
    }
    const result = exportIfc({
      registry, model: { ...model, elements }, timeStamp: "2026-12-11T09:00:00Z", project: { id: "qc", name: "QC" },
      ...(facility ? { facility: { kind: facility } } : {}),
    });
    return [...readStep(result.text).entities.values()].map(e => e.type);
  }

  it.each([
    [["sample.pier"], "IFCBRIDGE", "IFCBRIDGEPART"],
    [["sample.girder"], "IFCBRIDGE", "IFCBRIDGEPART"],
    [["sample.column"], "IFCBUILDING", "IFCBUILDINGSTOREY"],
    [["sample.sleeper"], "IFCRAILWAY", "IFCRAILWAYPART"],
    [["sample.turnout"], "IFCRAILWAY", "IFCRAILWAYPART"],
    [["sample.axis", "sample.track"], "IFCRAILWAY", "IFCRAILWAYPART"],
    [["sample.axis"], "IFCBUILDING", "IFCBUILDINGSTOREY"],
    [["sample.window", "sample.track"], "IFCBUILDING", "IFCBUILDINGSTOREY"],
    [["sample.pier", "sample.track"], "IFCFACILITY", "IFCFACILITYPARTCOMMON"],
    [["sample.track", "sample.pier"], "IFCFACILITY", "IFCFACILITYPARTCOMMON"],
  ] as const)("uses occupied classes for %j", (classes, root, part) => {
    const types = write([...classes]);
    expect(types.filter(t => t === root)).toHaveLength(1);
    expect(types.filter(t => t === part)).toHaveLength(2);
  });

  it("preserves explicit facility choices", () => {
    expect(write(["sample.track"], "building")).toContain("IFCBUILDING");
    expect(write(["sample.pier"], "road")).toContain("IFCROADPART");
  });
});

describe("IFC4X3_ADD2 facility schema boundaries", () => {
  const opts = { model: makeBridgeModel(), timeStamp: "2026-12-11T09:00:00Z", project: { id: "facility-check", name: "Facility" } };
  it.each([
    ["facility", "IFCFACILITY", "IFCFACILITYPARTCOMMON", "SEGMENT"],
    ["bridge", "IFCBRIDGE", "IFCBRIDGEPART", "PYLON"],
    ["road", "IFCROAD", "IFCROADPART", "CARRIAGEWAY"],
    ["railway", "IFCRAILWAY", "IFCRAILWAYPART", "TRACK"],
    ["marine", "IFCMARINEFACILITY", "IFCMARINEPART", "BERTHINGSTRUCTURE"],
  ] as const)("writes concrete %s parts and reads them back as levels", (kind, root, part, type) => {
    const result = exportIfc({ ...opts, facility: { kind, parts: [{ levelId: "lv-deck", predefinedType: type }] } });
    const entities = [...readStep(result.text).entities.values()];
    expect(entities.filter((e) => e.type === root)).toHaveLength(1);
    expect(entities.some((e) => e.type === "IFCFACILITYPART")).toBe(false);
    const parts = entities.filter((e) => e.type === part);
    expect(parts).toHaveLength(2);
    expect(parts.some((e) => e.args[10]?.kind === "enum" && e.args[10].value === type)).toBe(true);
    const read = readIfcSource(result.text, { sourceId: "facility-parts", label: "parts", disciplines: ["civil"] });
    expect(read.storeys.map((s) => s.facilityKind)).toEqual([part, part]);
  });

  it("keeps a user-defined classification in ObjectType instead of inventing a railway enum", () => {
    const result = exportIfc({ ...opts, facility: { kind: "railway", predefinedType: "USERDEFINED", objectType: "TRACKSTRUCTURE" } });
    const rail = [...readStep(result.text).entities.values()].find((e) => e.type === "IFCRAILWAY");
    expect(rail?.args[4]).toEqual({ kind: "string", value: "TRACKSTRUCTURE" });
    expect(rail?.args[9]).toEqual({ kind: "enum", value: "USERDEFINED" });
  });

  it("refuses unbound or duplicate overrides before writing any storey", () => {
    expect(() => exportIfc({ ...opts, facility: { kind: "road", parts: [{ levelId: "absent" }] } })).toThrow(/Unknown facility level/);
    const part = { levelId: "lv-deck" };
    expect(() => exportIfc({ ...opts, facility: { kind: "road", parts: [part, part] } })).toThrow(/Duplicate facility part/);
  });

  it("refuses unsupported facility targets and enum values", () => {
    expect(() => exportIfc4Architecture({ ...opts, facility: { kind: "bridge" } })).toThrow(Ifc4ArchitectureRefusal);
    expect(() => exportIfc4Architecture({ ...opts, facility: { kind: "building" } })).toThrow(/needs a wall on a named storey/);
    expect(() => exportIfc({ ...opts, facility: { kind: "tunnel" } })).toThrow(/IFC4X3_ADD2.*IfcTunnel/);
    expect(() => exportIfc({ ...opts, facility: { kind: "railway", predefinedType: "TRACKSTRUCTURE" } })).toThrow(/TRACKSTRUCTURE/);
    expect(() => exportIfc({ ...opts, facility: { kind: "railway", predefinedType: "USERDEFINED" } })).toThrow(/ObjectType/);
    expect(() => exportIfc({ ...opts, facility: { kind: "bridge", parts: [{ levelId: "lv-deck", predefinedType: "PYLON_HEAD" }] } })).toThrow(/PYLON_HEAD/);
  });
});

import { collectSpatialLevels, type IfcFacilityExportSpec } from "../src/facility-tree";
import { IDENTITY } from "../src/import/frame";
import { str255 } from "../src/labels";

describe("spatial levels in mixed civil models", () => {
  const opts = { model: makeBridgeModel(), timeStamp: "2026-12-11T09:00:00Z", project: { id: "facility", name: "Test" } };
  it("uses explicit building labels and refuses impossible overrides including untyped input", () => {
    const text = exportIfc({ ...opts, facility: { kind: "building", objectType: "Plant" } }).text;
    expect(text).toContain("'Plant'");
    expect(str255("x".repeat(256))).toEqual({str:"x".repeat(255)});
    const invalid = [
      {kind:"unknown"}, {kind:"building", predefinedType:"TRACK"}, {kind:"facility", predefinedType:"TRACK"},
      {kind:"building", parts:[{levelId:"lv-sub"}]}, {kind:"building",objectType:"x".repeat(256)},
      {kind:"railway", parts:[{levelId:"lv-sub", usageType:"SIDEWAYS"}]},
    ];
    for (const spec of invalid) expect(() => exportIfc({ ...opts, facility: spec as IfcFacilityExportSpec })).toThrow(/Unknown|PredefinedType|storeys|label|UsageType/);
  });
  it("classifies common structural level names without conflating segments and their parents", () => {
    for (const [name,value] of [
      ["Abutment","ABUTMENT"], ["Pier segment","PIER_SEGMENT"], ["Pier","PIER"], ["Pile cap","FOUNDATION"],
      ["Deck segment","DECK_SEGMENT"], ["Girder","SUPERSTRUCTURE"], ["Wearing course","SURFACESTRUCTURE"], ["Other","NOTDEFINED"],
    ] as const) {
      const level = { ...opts.model.elements["lv-sub"]!, name };
      const model = { ...opts.model, elements: { ...opts.model.elements, "lv-sub": level } };
      const file = readStep(exportIfc({ ...opts, model, facility: {kind:"bridge"} }).text);
      const part = [...file.entities.values()].find(e => e.type === "IFCBRIDGEPART" && e.args[2]?.kind === "string" && e.args[2].value === name);
      expect(part?.args[10]).toEqual({kind:"enum",value});
    }
  });
  it("resolves long names and typed labels, de-duplicates ids and keeps direct containers", () => {
    const levels = (data: string) => {
      const file = readStep("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X3_ADD2'));ENDSEC;DATA;" + data + "ENDSEC;END-ISO-10303-21;");
      return collectSpatialLevels(file, type => [...file.entities.values()].filter(e => e.type === type), () => IDENTITY, new Set([1,2,3,4,5]));
    };
    expect(levels("#1=IFCBUILDING('a',$,$,$,$,$,$,IFCLABEL('Depot'));#2=IFCBUILDING('a');#3=IFCBUILDING();").storeys.map(s=>s.name)).toEqual(["Depot"]);
    const civil = levels("#1=IFCBRIDGE('a',$,$,$,$,$,$,$,$,.GIRDER.);#2=IFCROAD('b');#3=IFCBRIDGEPART('c',$,$,$,$,$,$,$,$,$,.PIER.);#4=IFCTUNNEL('d');#5=IFCSITE('e');");
    expect(civil.storeys.map(s=>s.name)).toEqual(expect.arrayContaining(["BRIDGE (GIRDER)","BRIDGE Part (PIER)","ROAD","TUNNEL","Site"]));
  });
});
