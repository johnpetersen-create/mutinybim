/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { serverProtocol } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { MeshCache } from "@permitzip/bim-geometry";
import {
  asRevision, DEFAULT_SETTINGS, executeCommand, setPartMeshProvider, withUpgradePolicy,
  type BimElement, type Command, type ModelState, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { danglingReferences, entityCounts, exportIfc, exportIfc4Architecture, readStep } from "@permitzip/bim-ifc";
import { building, defineScript, documents, runScript, sliceModel, units } from "@permitzip/bim-script";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import example from "../../bim-script/examples/ifc-interchange-mep-equipment";
import { describeScriptExports, scriptExportManifest } from "../src/scripts/deferred-export";
import { exportScriptRequests } from "../src/scripts/export-files";

beforeAll(() => { installFirstPartyAddOns(); });
afterEach(() => { setPartMeshProvider(null); });

const project = { id: "c1b2a3d4-5e6f-47a8-9b0c-1d2e3f4a5b6c", name: "MEP equipment IFC4 study" };
const options = { project, timeStamp: "2026-12-30T00:00:00" };

let model: ModelState;
let requests: Parameters<typeof exportScriptRequests>[1];

const apply = (start: ModelState, commands: readonly Command[]): ModelState => {
  let m = start;
  for (const command of commands) {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  }
  return m;
};

beforeAll(async () => {
  const empty: ModelState = { modelId: "mep-equipment", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "mep-equipment-example" });
  if (out.kind !== "edits" || !out.exports) throw new Error("Missing IFC4 export request");
  model = apply(empty, out.batches.flatMap((b) => b.commands));
  requests = out.exports;
});

const edit = (m: ModelState, id: string, change: (el: BimElement) => BimElement): ModelState => {
  const el = m.elements[id];
  if (!el) throw new Error(`Missing ${id}`);
  return { ...m, elements: { ...m.elements, [id]: change(el) } };
};

it("writes return/exhaust ducts, elbows, mounted terminals, and pipe-connected pump/boiler/AHU in IFC4 via level-scoped exportModel", async () => {
  expect(requests).toMatchObject([{ target: "ifc", schema: "IFC4", scope: { kind: "level", levelId: "mep4-deck" }, fileName: "mep-equipment-ifc4.ifc" }]);
  expect(scriptExportManifest({ project_id: "local", model_id: "mep-equipment" }, "edits", 0, requests).files[0]?.options).toEqual({ schema: "IFC4" });
  expect(describeScriptExports(requests)).toEqual([expect.stringContaining("(level mep4-deck, bounded IFC4 profile)")]);

  const files: string[] = [];
  await exportScriptRequests(model, requests, { ...options, persist: async ({ bytes }) => { files.push(new TextDecoder().decode(bytes)); } });
  const text = files[0]!;
  const file = readStep(text);
  expect(file.schemas).toEqual(["IFC4"]);
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({
    IFCUNITARYEQUIPMENT: 2,
    IFCUNITARYEQUIPMENTTYPE: 2,
    IFCAIRTERMINAL: 2,
    IFCAIRTERMINALTYPE: 2,
    IFCPUMP: 1,
    IFCPUMPTYPE: 1,
    IFCBOILER: 1,
    IFCBOILERTYPE: 1,
    IFCDISTRIBUTIONSYSTEM: 6,
  });
  expect(text).toMatch(/IFCPUMP\(.*\.CIRCULATOR\.\);/);
  expect(text).toMatch(/IFCBOILER\(.*\.WATER\.\);/);
  expect(text).toMatch(/IFCDISTRIBUTIONSYSTEM\(.*\.EXHAUST\.\);/);
  expect(text).toMatch(/IFCDISTRIBUTIONSYSTEM\(.*\.HEATING\.\);/);
  expect(text).toMatch(/IFCDISTRIBUTIONSYSTEM\(.*\.DOMESTICCOLDWATER\.\);/);
  expect(text).toMatch(/IFCDISTRIBUTIONSYSTEM\(.*\.DOMESTICHOTWATER\.\);/);
  // Verify every IFCCARTESIANPOINTLIST3D uses IFC4 1-arg layout (no TagList).
  const pointLists = [...file.entities.values()].filter((row) => row.type === "IFCCARTESIANPOINTLIST3D");
  expect(pointLists.length).toBeGreaterThan(0);
  expect(pointLists.every((row) => row.args.length === 1)).toBe(true);

  // Verify system membership: AHU belongs to return_air, heating_water_supply, and heating_water_return;
  // pump belongs to heating_water_supply; water heater belongs to domestic cold & hot water;
  // exhaust grille + fan belong to EXHAUST.
  const rows = [...file.entities.values()];
  const membersByName = (sysName: string) => {
    const sys = rows.find((r) => r.type === "IFCDISTRIBUTIONSYSTEM" && r.args[2]?.kind === "string" && r.args[2].value === sysName);
    const assign = rows.find((r) => r.type === "IFCRELASSIGNSTOGROUP" && r.args[6]?.kind === "ref" && file.entities.get(r.args[6].id) === sys);
    const list = assign?.args[4];
    return list?.kind === "list" ? list.items.map((item) => item.kind === "ref" ? file.entities.get(item.id)?.type : null).sort() : [];
  };
  expect(membersByName("Witness return air")).toEqual(["IFCAIRTERMINAL", "IFCDUCTSEGMENT", "IFCUNITARYEQUIPMENT"]);
  expect(membersByName("Witness exhaust air")).toEqual(expect.arrayContaining(["IFCAIRTERMINAL", "IFCDUCTFITTING", "IFCDUCTSEGMENT", "IFCUNITARYEQUIPMENT"]));
  expect(membersByName("Witness heating water supply")).toEqual(expect.arrayContaining(["IFCPIPEFITTING", "IFCPIPESEGMENT", "IFCPUMP", "IFCUNITARYEQUIPMENT"]));
  expect(membersByName("Witness heating water return")).toEqual(["IFCPIPESEGMENT", "IFCUNITARYEQUIPMENT"]);
  expect(membersByName("Witness domestic cold water")).toEqual(["IFCBOILER", "IFCPIPESEGMENT"]);
  expect(membersByName("Witness domestic hot water")).toEqual(["IFCBOILER", "IFCPIPESEGMENT"]);
});

it("exports a compliant level in IFC4 even when another level holds unsupported kinds, and refuses the unsupported level", async () => {
  // Add a second level with a slab (outside the bounded IFC4 profile) using the script kit.
  const addRoof = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
    const roof = building.level(ctx, { id: "mep4-roof", name: "Unsupported roof", elevation: units.mm(6400) });
    building.floor(ctx, {
      id: "mep4-roof-slab", level: roof, thickness: units.mm(200),
      points: [{ x: units.mm(0), y: units.mm(0) }, { x: units.mm(4000), y: units.mm(0) }, { x: units.mm(4000), y: units.mm(4000) }, { x: units.mm(0), y: units.mm(4000) }],
    });
  } });
  const roofOut = await runScript(addRoof, { slice: sliceModel(model, addRoof.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "add-roof" });
  if (roofOut.kind !== "edits") throw new Error("Expected edits");
  const multi = apply(model, roofOut.batches.flatMap((b) => b.commands));

  // Whole-model IFC4 must refuse because of the roof slab.
  expect(() => exportIfc4Architecture({ model: multi, ...options })).toThrow(/mep4-roof-slab \(slab\) is outside/);

  // Level-scoped IFC4 on the compliant deck succeeds and writes IFC4!
  const deckFiles: string[] = [];
  await exportScriptRequests(multi, requests, { ...options, persist: async ({ bytes }) => { deckFiles.push(new TextDecoder().decode(bytes)); } });
  expect(deckFiles).toHaveLength(1);
  const deckStep = readStep(deckFiles[0]!);
  expect(deckStep.schemas).toEqual(["IFC4"]);
  expect(entityCounts(deckStep).IFCBUILDINGSTOREY).toBe(1);

  // Level-scoped IFC4 on the roof level refuses with a clear reason and writes nothing!
  const roofReq = [{ target: "ifc", schema: "IFC4" as const, scope: { kind: "level" as const, levelId: "mep4-roof" }, label: "Roof IFC4" }];
  const roofFiles: string[] = [];
  await expect(exportScriptRequests(multi, roofReq, { ...options, persist: async ({ bytes }) => { roofFiles.push(new TextDecoder().decode(bytes)); } }))
    .rejects.toThrow(/mep4-roof-slab \(slab\) is outside/);
  expect(roofFiles).toEqual([]);

  // Default IFC4X3_ADD2 whole-model export remains completely unchanged and writes both storeys + slab!
  const full43 = exportIfc({ model: multi, ...options });
  const step43 = readStep(full43.text);
  expect(step43.schemas).toEqual(["IFC4X3_ADD2"]);
  expect(entityCounts(step43)).toMatchObject({ IFCBUILDINGSTOREY: 2, IFCSLAB: 1 });
});

it("writes modeled equipment bodies (procedural CAD, mounted on_side) as closed IFC4 tessellations and refuses when engine is unloaded", async () => {
  const modeledDef: PartTypeDefinition = {
    familyName: "Modeled exhaust fan",
    typeName: "Stepped housing",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: [
      // Drawn with inlet on -Z; mount: "on_side" maps (x, y, z) -> (-z, y, x): [300, 0, -200] -> [200, 0, 300], [0, 0, -1] -> [1, 0, 0].
      { id: "inlet", label: "Inlet", domain: "duct", systemKind: "exhaust_air", flowDirection: "in", position: [300, 0, -200], direction: [0, 0, -1], shape: "round", diameter: 200 },
    ],
    geometry: [{ kind: "box", center: [300, 0, 0], size: [600, 400, 400] }],
    symbol: [{ kind: "rect", center: [300, 0], size: [600, 400] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "example" },
    model: {
      id: "stepped-fan",
      planDisplay: "both",
      referencePlanes: [],
      sketches: [{
        id: "base-sk",
        name: "Base",
        plane: "base",
        points: [
          { id: "p0", u: 0, v: -200 },
          { id: "p1", u: 600, v: -200 },
          { id: "p2", u: 600, v: 200 },
          { id: "p3", u: 0, v: 200 },
        ],
        entities: [{ kind: "rectangle", id: "r1", corners: ["p0", "p1", "p2", "p3"] }],
        constraints: [],
      }],
      features: [{
        kind: "extrude",
        id: "body",
        name: "Housing",
        sketch: "base-sk",
        start: -200,
        end: 200,
        operation: "join",
      }],
      types: [],
    },
  };

  const base: ModelState = { modelId: "modeled-eq4", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const modeledModel = apply(base, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", label: "Modeled fan", types: [{ typeId: "m4.fan", definition: modeledDef }] },
    { type: "place_part", partId: "m4-fan", typeId: "m4.fan", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mount: "on_side", mark: "EF-M1" },
    {
      type: "route_run", domain: "duct", levelId: "L1", idPrefix: "m4-ea",
      system: { id: "m4-ea-sys", kind: "exhaust_air", name: "Exhaust air" },
      size: { shape: "round", diameter: 200 }, points: [{ x: 2000, y: 0 }],
      from: { kind: "part", partId: "m4-fan", connectorId: "inlet" },
    },
  ]);

  // Without geometry engine loaded: fail closed — refuse instead of falling back to a box!
  setPartMeshProvider(null);
  expect(() => exportIfc4Architecture({ model: modeledModel, ...options })).toThrow(/geometry engine or mesh file is not loaded/);

  // With empty mesh provider (0 triangles): fail closed!
  setPartMeshProvider({
    get: () => ({ positions: new Float32Array(), indices: new Uint32Array(), triangleCount: 0, bounds: { min: [0, 0, 0], max: [0, 0, 0] } }),
    pieces: () => { throw new Error("unexpected clash read"); },
  });
  expect(() => exportIfc4Architecture({ model: modeledModel, ...options })).toThrow(/no triangles|no body/);

  // With real geometry engine loaded: writes closed IFC4 IFCTRIANGULATEDFACESET (Tessellation) with 1-arg IFCCARTESIANPOINTLIST3D!
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  const out = exportIfc4Architecture({ model: modeledModel, ...options });
  const file = readStep(out.text);
  expect(file.schemas).toEqual(["IFC4"]);
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({
    IFCUNITARYEQUIPMENT: 1,
    IFCUNITARYEQUIPMENTTYPE: 1,
    IFCDUCTSEGMENT: 1,
    IFCTRIANGULATEDFACESET: 1,
    IFCRELCONNECTSPORTS: 1,
  });
  const faceSet = [...file.entities.values()].find((r) => r.type === "IFCTRIANGULATEDFACESET");
  expect(faceSet?.args[2]).toEqual({ kind: "enum", value: "T" });
});

it("writes mounted extrusions (turned_over and on_side) and tanks/valves/meters/sanitary fixtures on water pipes in IFC4", () => {
  const wedge: [number, number][] = [[-200, -150], [200, -150], [0, 200]];
  const base: ModelState = { modelId: "pipe-and-extrusion", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const built = apply(base, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "save_part_types",
      label: "Mounted extrusion and pipe accessories",
      types: [
        {
          typeId: "p4.extruded-grille",
          definition: {
            familyName: "Triangular return grille",
            typeName: "Turned over",
            category: "air_terminal",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            connectors: [{ id: "neck", label: "Neck", domain: "duct", systemKind: "return_air", flowDirection: "out", position: [200, 0, -100], direction: [1, 0, 0], shape: "round", diameter: 150 }],
            geometry: [{ kind: "extrusion", profile: wedge, z: -200, height: 200 }],
            symbol: [{ kind: "polyline", points: wedge, closed: true }],
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
        {
          typeId: "p4.tank",
          definition: {
            familyName: "Expansion tank",
            typeName: "20 L",
            category: "pipe_accessory",
            typeParams: [{ name: "default_connection_type", label: "Connection type", kind: "text" }],
            typeValues: { default_connection_type: "ET" },
            instanceParams: [],
            connectors: [{ id: "conn", label: "Connection", domain: "pipe", systemKind: "heating_water_supply", flowDirection: "bidirectional", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 25.4 }],
            geometry: [{ kind: "cylinder", center: [0, 0, 200], radius: 150, height: 400, axis: "z" }],
            symbol: [{ kind: "circle", center: [0, 0], radius: 150 }],
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
        {
          typeId: "p4.valve",
          definition: {
            familyName: "Isolation ball valve",
            typeName: "25 mm",
            category: "pipe_accessory",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            connectors: [{ id: "in", label: "Inlet", domain: "pipe", systemKind: "domestic_cold_water", flowDirection: "in", position: [-100, 0, 100], direction: [-1, 0, 0], shape: "round", diameter: 25.4 }],
            geometry: [{ kind: "box", center: [0, 0, 100], size: [200, 100, 100] }],
            symbol: [{ kind: "rect", center: [0, 0], size: [200, 100] }],
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "example" },
          },
        },
      ],
    },
    { type: "place_part", partId: "p4-rg", typeId: "p4.extruded-grille", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 1000, rotationDeg: 0, mount: "turned_over", mark: "RG-E1" },
    { type: "place_part", partId: "p4-et", typeId: "p4.tank", levelId: "L1", position: { x: 0, y: 2000 }, offsetMm: 1000, rotationDeg: 0, mount: "on_side", mark: "ET-1" },
    { type: "place_part", partId: "p4-v", typeId: "p4.valve", levelId: "L1", position: { x: 2000, y: 4000 }, offsetMm: 1000, rotationDeg: 0, mark: "V-1" },
    { type: "route_run", domain: "duct", levelId: "L1", idPrefix: "p4-ra", system: { id: "p4-ra-sys", kind: "return_air", name: "Return" }, size: { shape: "round", diameter: 150 }, points: [{ x: 2000, y: 0 }], from: { kind: "part", partId: "p4-rg", connectorId: "neck" } },
    { type: "route_run", domain: "pipe", levelId: "L1", idPrefix: "p4-hws", system: { id: "p4-hws-sys", kind: "heating_water_supply", name: "HWS" }, size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, points: [{ x: 2000, y: 2000 }], from: { kind: "part", partId: "p4-et", connectorId: "conn" } },
    { type: "route_run", domain: "pipe", levelId: "L1", idPrefix: "p4-dcw", system: { id: "p4-dcw-sys", kind: "domestic_cold_water", name: "DCW" }, size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, points: [{ x: 0, y: 4000 }], to: { kind: "part", partId: "p4-v", connectorId: "in" } },
  ]);

  const out = exportIfc4Architecture({ model: built, ...options });
  const file = readStep(out.text);
  expect(file.schemas).toEqual(["IFC4"]);
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({
    IFCAIRTERMINAL: 1,
    IFCTANK: 1,
    IFCTANKTYPE: 1,
    IFCVALVE: 1,
    IFCVALVETYPE: 1,
    IFCARBITRARYCLOSEDPROFILEDEF: 1,
    IFCCIRCLEPROFILEDEF: 4, // 1 mounted cylinder tank + 1 round duct + 2 pipes
  });
  expect(out.text).toMatch(/IFCTANK\(.*\.EXPANSION\.\);/);
  // USERDEFINED valve carries its familyName in ObjectType and ElementType.
  expect(out.text).toMatch(/IFCVALVE\(.*'Isolation ball valve'.*\.USERDEFINED\.\);/);
  expect(out.text).toMatch(/IFCVALVETYPE\(.*'Isolation ball valve',\.USERDEFINED\.\);/);
});

it("refuses unsupported pipe equipment classifiers, mismatched connector domains, and non-level IFC4 scopes", async () => {
  const refusals: Array<[string, ModelState, RegExp]> = [
    ["grease interceptor classifier (IfcInterceptor)", edit(model, "mep4.pump", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, typeValues: { default_connection_type: "GI" } } } : el), /outside this bounded IFC4 profile/],
    ["gas meter classifier", edit(model, "mep4.pump", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, typeValues: { default_connection_type: "GM" } } } : el), /outside this bounded IFC4 profile/],
    ["custom type parameter on pump", edit(model, "mep4.pump", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, typeParams: [...el.definition.typeParams, { name: "gpm", label: "Flow", kind: "number" }] } } : el), /type parameter "gpm" outside/],
    ["custom type parameter on AHU", edit(model, "mep4.ahu", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, typeParams: [{ name: "heater_kind", label: "Kind", kind: "text" }] } } : el), /type parameters or values outside/],
    ["rectangular pipe connector", edit(model, "mep4.pump", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, connectors: el.definition.connectors.map((c) => ({ ...c, shape: "rect" as const, diameter: undefined, width: 25, height: 25 })) } } : el), /fixed supported duct or pipe opening/],
    ["pipe connector on air terminal", edit(model, "mep4.return-grille", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, connectors: [{ ...el.definition.connectors[0]!, domain: "pipe", systemKind: "heating_water_supply", shape: "round", diameter: 25.4, width: undefined, height: undefined }] } } : el), /fixed supported duct or pipe opening/],
    ["duct connector on pipe accessory", edit(model, "mep4.pump", (el) => el.kind === "part_type" ? { ...el, definition: { ...el.definition, connectors: [{ ...el.definition.connectors[0]!, domain: "duct", systemKind: "supply_air" }] } } : el), /fixed supported duct or pipe opening/],
  ];
  for (const [, bad, reason] of refusals) {
    expect(() => exportIfc4Architecture({ model: bad, ...options })).toThrow(reason);
  }

  // Non-level, non-model scopes (view, elements) are still refused before export.
  const viewScript = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
    const v = documents.planView(ctx, { name: "MEP Plan", level: "mep4-deck" });
    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", scope: { view: v } });
  } });
  await expect(runScript(viewScript, { slice: sliceModel(model, viewScript.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "ifc4-view-scope" }))
    .rejects.toThrow(/whole model or one level/);
});
