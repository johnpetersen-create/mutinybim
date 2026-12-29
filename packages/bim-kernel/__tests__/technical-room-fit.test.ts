/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { ImportedBodyStore, setImportedBodySource, asElementId, asRevision, DEFAULT_SETTINGS, exampleFoldingLeaves, isPartModel3, partBodyPoses, partClearances, setPartMeshProvider, technicalRoomFitSchedule, type ModelState, type PartInstance, type PartTypeDefinition, type PartTypeElement, type Space } from "../src";
import { applyMat4 } from "../src/part-model/mat4";
import { boxCorners } from "../src/part-model/resolve-2";

const pt = (x:number,y:number) => ({x,y});
const id = asElementId;
const meta = (key:string) => ({id:id(key),version:1,authoredRev:{}});
const part: PartInstance = { ...meta("part"),kind:"part",typeId:id("type"),levelId:id("L1"),position:pt(2000,2000),rotationDeg:90,offsetMm:0,mark:"TF-01",values:{} };
const type: PartTypeElement = { ...meta("type"),kind:"part_type",definition:{
  familyName:"Cabinet",typeName:"Sample",category:"generic",typeParams:[],typeValues:{},instanceParams:[],
  geometry:[{kind:"box",center:[0,0,350],size:[2000,800,700]}],symbol:[{kind:"rect",center:[0,0],size:[2000,800]}],
  clearances:[{id:"service",name:"Sample service",purpose:"service_access",face:"front",depth:500}],
  connectors:[{id:"in",label:"Inlet",shape:"rect",domain:"duct",systemKind:"return_air",position:[0,-400,200],direction:[0,-1,0],width:300,height:200}],
  tagFields:[],source:{kind:"builtin",libraryVersion:"test"},
}};
const wide = [pt(0,0),pt(4400,0),pt(4400,4500),pt(0,4500)];
const notch = [pt(0,0),pt(4400,0),pt(4400,4500),pt(2150,4500),pt(2150,2100),pt(1800,2100),pt(1800,4500),pt(0,4500)];
const space = (key:string, outline:readonly {x:number;y:number}[]): Space => ({ ...meta(key),kind:"space",name:key,number:key,
  levelId:id("L1"),origin:{kind:"drawn"},bounds:{kind:"outline",outline} });
const model: ModelState = {modelId:"fit-model",revision:asRevision(10),settings:DEFAULT_SETTINGS,connections:[],elements:{
  L1:{...meta("L1"),kind:"level",name:"Floor",elevationMm:0},part,type,
  drawing:{...meta("drawing"),kind:"sheet",number:"Q-1",title:"Sample plan",viewIds:[]},
  roomy:space("roomy",wide),notched:space("notched",notch),
}};
const selection = { equipmentId:"part",drawingBasisIds:["drawing"],inletIds:["in","unused"],clearanceIds:["service","headroom"],
  variants:[{name:"Wide",regionId:"roomy"},{name:"Notched",regionId:"notched"}] };

it("uses the same rotated envelope and inlet for both plans, including where all footprint corners alone would pass", () => {
  const report = technicalRoomFitSchedule(model,selection);
  expect(report).toMatchObject({review:"geometry_only",basis:{drawingBasis:[{elementId:"drawing",version:1}],equipment:{orientationDeg:90,typeVersion:1},
    inlets:[{id:"in",atMm:{x:2400,y:2000,z:200}}, {id:"unused",atMm:null}]},variants:[
    {name:"Wide",regionName:"roomy roomy",footprint:{status:"inside_plan"},clearances:[{id:"service",status:"inside_plan"},{id:"headroom",status:"unmeasurable"}]},
    {name:"Notched",footprint:{status:"crosses_plan"},inlets:[{id:"in",status:"inside_plan"},{id:"unused",status:"unmeasurable"}]},
  ]});
  expect(technicalRoomFitSchedule(model,{...selection,variants:[...selection.variants].reverse()}).basisId).toBe(report.basisId);
  expect(technicalRoomFitSchedule({...model,elements:{...model.elements,part:{...part,rotationDeg:0}}},selection).basisId).not.toBe(report.basisId);
  expect(report.notChecked).toContain("code compliance and approval");
});

it("does not accept stale open, undrawn, or cross-level plan geometry", () => {
  const missing = {...model,elements:{...model.elements,notched:{...space("notched",notch),
    bounds:{kind:"bounded" as const,seed:pt(2000,2000),levelId:id("L1"),outline:notch,boundary:[],open:{near:pt(200,100)}}}}};
  expect(technicalRoomFitSchedule(missing,selection).variants[1]).toMatchObject({outline:null,footprint:{status:"unmeasurable"}});
  const wrongLevel = {...model,elements:{...model.elements,notched:{...space("notched",notch),levelId:id("other")}}};
  expect(technicalRoomFitSchedule(wrongLevel,{...selection,clearanceIds:[]}).variants[1]).toMatchObject({
    footprint:{status:"unmeasurable"},clearances:[{id:null,status:"unmeasurable"}],
  });
  expect(() => technicalRoomFitSchedule(model,{...selection,drawingBasisIds:["absent"]})).toThrow(/existing plan/);
});

describe("room fit for a travel whose sweep is uncertified", () => {
  const movingDef = (pivot: "nonlinear" | "affine"): PartTypeDefinition => {
    const base = exampleFoldingLeaves();
    if (!base.model || !isPartModel3(base.model)) throw new Error("schema 3 folding leaves");
    return {
      ...base,
      positions: base.positions?.map((position) => position.sweep
        ? { ...position, sweep: { ...position.sweep, steps: 4 } }
        : position),
      model: {
        ...base.model,
        closures: [],
        joints: base.model.joints.map((joint) => joint.kind !== "revolute" ? joint : {
          ...joint,
          value: joint.id === "pivot"
            ? pivot === "nonlinear" ? { formula: "90 * sin(fold_q * 720)" } : { formula: "90 * fold_q" }
            : 0,
        }),
      },
    };
  };

  const placedModel = (definition: PartTypeDefinition): { model: ModelState; part: PartInstance } => {
    const placedPart = { ...part, position: pt(3000, 3000), rotationDeg: 90 };
    const placedType = { ...type, definition };
    return {
      model: { ...model, elements: { ...model.elements, part: placedPart, type: placedType } },
      part: placedPart,
    };
  };

  const fitSpec = (clearanceId: string, regionIds: readonly [string, string]) => ({
    equipmentId: "part",
    drawingBasisIds: ["drawing"],
    inletIds: ["in"],
    clearanceIds: [clearanceId],
    variants: [{ name: "Tight", regionId: regionIds[0] }, { name: "Wide", regionId: regionIds[1] }],
  });

  const rectangle = (minX: number, minY: number, maxX: number, maxY: number) => [
    pt(minX, minY), pt(maxX, minY), pt(maxX, maxY), pt(minX, maxY),
  ];

  it("does not report sampled-only travel inside when an intermediate pose escapes the room", () => {
    const definition = movingDef("nonlinear");
    const { model: placed, part: placedPart } = placedModel(definition);
    const travel = partClearances(placed, placedPart).find((zone) => zone.id === "travel.swept");
    if (!travel) throw new Error("no travel envelope");
    expect(travel.uncertified).toBeDefined();
    expect(travel.reach).toBeDefined();

    const tightMinX = Math.min(...travel.corners.map((corner) => corner.x)) - 1;
    const tightMinY = Math.min(...travel.corners.map((corner) => corner.y)) - 1;
    const tightMaxX = Math.max(...travel.corners.map((corner) => corner.x)) + 1;
    const tightMaxY = Math.max(...travel.corners.map((corner) => corner.y)) + 1;
    const tight = rectangle(tightMinX, tightMinY, tightMaxX, tightMaxY);
    const fitModel = { ...placed, elements: {
      ...placed.elements,
      tight: space("tight", tight),
      wide: space("wide", rectangle(placedPart.position.x - 10000, placedPart.position.y - 10000, placedPart.position.x + 10000, placedPart.position.y + 10000)),
    } };

    const pointsAt = (fold_q: number) => partBodyPoses(definition, { fold_q }).flatMap((body) => body.drawnBounds.flatMap((bounds) =>
      boxCorners(bounds).map((corner) => {
        const [x, y] = applyMat4(body.transform, corner);
        return pt(placedPart.position.x - y, placedPart.position.y + x);
      }),
    ));
    const withinTight = (fold_q: number) => pointsAt(fold_q).every((point) =>
      point.x >= tightMinX && point.x <= tightMaxX && point.y >= tightMinY && point.y <= tightMaxY);
    expect(withinTight(0)).toBe(true);
    expect(withinTight(1)).toBe(true);
    expect(withinTight(0.125)).toBe(false);

    const report = technicalRoomFitSchedule(fitModel, fitSpec("travel.swept", ["tight", "wide"]));
    expect(report.variants[0]?.clearances).toMatchObject([{ id: "travel.swept", status: "crosses_plan" }]);
    expect(report.variants[1]?.clearances).toMatchObject([{ id: "travel.swept", status: "inside_plan" }]);

    const certified = placedModel(movingDef("affine"));
    const certifiedTravel = partClearances(certified.model, certified.part).find((zone) => zone.id === "travel.swept");
    expect(certifiedTravel).toBeDefined();
    expect(certifiedTravel?.uncertified).toBeUndefined();
    const certifiedReport = technicalRoomFitSchedule({ ...certified.model, elements: {
      ...certified.model.elements,
      wide: space("wide", rectangle(placedPart.position.x - 10000, placedPart.position.y - 10000, placedPart.position.x + 10000, placedPart.position.y + 10000)),
    } }, fitSpec("travel.swept", ["roomy", "wide"]));
    expect(certifiedReport.variants[1]?.clearances).toMatchObject([{ id: "travel.swept", status: "inside_plan" }]);
  });

  it("reports an uncertified travel without proven reach as unmeasurable", () => {
    const definition = movingDef("nonlinear");
    const { model: placed, part: placedPart } = placedModel(definition);
    setPartMeshProvider({
      get: () => { throw new Error("mesh unavailable"); },
      pieces: () => { throw new Error("convex pieces unavailable"); },
    });
    try {
      const withoutReach = partClearances(placed, placedPart).find((zone) => zone.id === "travel.swept");
      expect(withoutReach?.uncertified).toBeDefined();
      expect(withoutReach?.reach).toBeUndefined();
      const report = technicalRoomFitSchedule(placed, fitSpec("travel.swept", ["roomy", "notched"]));
      expect(report.basis.clearances).toMatchObject([{ id: "travel.swept", envelope: null, heightBandMm: null }]);
      expect(report.variants[0]?.clearances).toMatchObject([{
        id: "travel.swept",
        status: "unmeasurable",
        reason: expect.stringMatching(/no proven reach/i),
      }]);
    } finally {
      setPartMeshProvider(null);
    }
    expect(partClearances(placed, placedPart).find((zone) => zone.id === "travel.swept")?.reach).toBeDefined();
  });
});

describe("the way out for the equipment", () => {
  // The part is turned 90°: its footprint is x 1600–2400, y 1000–3000, so its narrow side is 800 mm. Its service clearance is y 3000–3500.
  const wall = (key: string, start: {x:number;y:number}, end: {x:number;y:number}) => ({ ...meta(key), kind: "wall" as const, levelId: id("L1"),
    start, end, thickness: 200, height: 3000, wallType: "basic" });
  const door = (key: string, hostId: string, offset: number, width: number, openingType = "door") => ({ ...meta(key), kind: "opening" as const,
    openingType, mark: key, hostId: id(hostId), offset, width, height: 2100, position: pt(0, 0) });
  const pumpType: PartTypeElement = { ...meta("pump-type"), kind: "part_type", definition: { ...type.definition, clearances: [], connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 150], size: [300, 300, 300] }], symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }] } };
  const pump = (key: string, at: {x:number;y:number}): PartInstance => ({ ...part, ...meta(key), typeId: id("pump-type"), position: at, rotationDeg: 0, mark: key });
  // The back wall's lower face is the top of "roomy" (y = 4500). Door D1 is 1000 mm wide at x 1500–2500; D2 is 700 mm wide.
  // A side wall at x = 3000 holds door D3 at y 2550–3450, its faces at x 2900 and 3100.
  const withDoors: ModelState = { ...model, elements: { ...model.elements, "pump-type": pumpType,
    back: wall("back", pt(0, 4600), pt(4400, 4600)), side: wall("side", pt(3000, 0), pt(3000, 4400)),
    d1: door("d1", "back", 2000, 1000), d2: door("d2", "back", 2000, 700), d3: door("d3", "side", 3000, 900), w1: door("w1", "back", 3800, 600, "window"),
    far: pump("far", pt(3600, 3500)) } };
  const straight = { doorId: "d1", path: [pt(2000, 2000), pt(2000, 4500)], hinge: "start" as const, swingsTo: "left" as const };
  const fit = (state: ModelState, removal: object, reads?: { partsRead?: boolean }) => technicalRoomFitSchedule(state, { ...selection,
    variants: [{ name: "Wide", regionId: "roomy", removal }, { name: "Notched", regionId: "notched", removal }] } as never, reads);

  it("passes a clear path to a wide enough door, and keeps the drawing basis and its id", () => {
    const report = fit(withDoors, straight);
    expect(report.variants[0]?.removal).toMatchObject({ status: "clear", startsAtEquipment: true, pathInRegion: true, reachesDoor: true,
      doorWideEnough: true, equipmentWidthMm: 800, doorWidthMm: 1000, blockedBy: [], doorFace: [pt(1500, 4500), pt(2500, 4500)] });
    expect(report.variants[0]?.removal?.notChecked).toEqual(expect.arrayContaining(["door height", "turning space at corners", "floor capacity", "lifting points"]));
    expect(report.basisId).toBe(technicalRoomFitSchedule(withDoors, { ...selection, variants: [{ name: "Wide", regionId: "roomy" }, { name: "Notched", regionId: "notched" }] }).basisId);
    expect(report.notChecked).not.toContain("access and removal path");
    expect(technicalRoomFitSchedule(model, selection).variants[0]?.removal).toBeNull();
  });

  it("blocks a path that leaves the region or misses the door", () => {
    const removal = fit(withDoors, straight).variants[1]?.removal;
    // The notch cuts across x = 2000, and the door's face lies in the notch, off the region's outline.
    expect(removal).toMatchObject({ status: "blocked", pathInRegion: false, reachesDoor: false, doorFace: null });
    expect(removal?.reasons.join(" ")).toMatch(/Neither face of the door/);
    expect(fit(withDoors, { ...straight, path: [pt(2000, 2000), pt(2000, 4400)] }).variants[0]?.removal)
      .toMatchObject({ status: "blocked", pathInRegion: true, reachesDoor: false });
    expect(fit(withDoors, { ...straight, path: [pt(500, 500), pt(2000, 4500)] }).variants[0]?.removal)
      .toMatchObject({ status: "blocked", startsAtEquipment: false });
  });

  it("blocks a door narrower than the equipment's narrow side", () => {
    expect(fit(withDoors, { ...straight, doorId: "d2" }).variants[0]?.removal)
      .toMatchObject({ status: "blocked", doorWideEnough: false, doorWidthMm: 700, equipmentWidthMm: 800 });
  });

  it("names a part that stands in the aisle, the equipment's own width wide", () => {
    const state = { ...withDoors, elements: { ...withDoors.elements, near: pump("near", pt(2300, 3500)) } };
    // "near" is 150 mm from the path's line (x 2150–2450): inside the 400 mm half-width. "far" is 1450 mm away.
    expect(fit(state, straight).variants[0]?.removal).toMatchObject({ status: "blocked", blockedBy: ["near"] });
  });

  it("ignores an unplaced pump's placeholder, then finds its footprint in the aisle and swing once placed there", () => {
    const located = pump("near", pt(0, 0));
    const way = { ...straight, doorId: "origin", path: [pt(2000, 2000), pt(0, 0)] };
    const check = (near: PartInstance) => fit({ ...withDoors, elements: { ...withDoors.elements, near,
      roomy: space("roomy", [pt(-2000, 0), pt(4400, 0), pt(4400, 4500), pt(-2000, 4500)]),
      front: wall("front", pt(-2000, -100), pt(4400, -100)),
      origin: door("origin", "front", 2000, 1000),
    } }, way).variants[0]?.removal;
    expect(check({ ...located, planned: { levelHint: id("L1") } })).toMatchObject({
      status: "clear", blockedBy: [], swingSweeps: { parts: [] },
    });
    expect(check(located)).toMatchObject({ status: "blocked", blockedBy: ["near"], swingSweeps: { parts: ["near"] } });
  });

  it("withholds the aisle and swing checks when a placed part has no readable type", () => {
    const near = { ...pump("near", pt(2000, 3500)), typeId: id("missing") };
    const state = { ...withDoors, elements: { ...withDoors.elements, near } };
    expect(fit(state, straight).variants[0]?.removal).toMatchObject({
      status: "not_checked", blockedBy: "not_checked", swingSweeps: { parts: "not_checked" },
    });
  });

  it("withholds the verdict until an imported pump body loads, then measures that same instance", () => {
    const store = new ImportedBodyStore();
    setImportedBodySource(store);
    try {
      const body = { fileId: "file-1", format: "gltf" as const, contentHash: "sha256:pump", mmPerUnit: 1 };
      const imported: PartTypeElement = { ...pumpType, definition: { ...pumpType.definition, geometry: [], model: {
        schema: 3, id: "pump", referencePlanes: [], symbols: [], planDisplay: "model", types: [], sketches: [], profiles: [], joints: [], closures: [],
        bodies: [{ id: "block", name: "Pump", features: ["housing"] }],
        features: [{ kind: "imported", id: "housing", name: "Housing", operation: "join", body, at: { x: 0, y: 0, z: 0 } }],
      } } };
      const state: ModelState = { ...withDoors, elements: { ...withDoors.elements,
        "pump-type": imported, near: pump("near", pt(1400, 3500)),
      } };
      expect(fit(state, straight).variants[0]?.removal).toMatchObject({
        status: "not_checked", blockedBy: "not_checked", swingSweeps: { parts: "not_checked" },
      });
      const positions = new Float32Array([0, 0, 0, 300, 0, 0, 0, 300, 0, 0, 0, 300]);
      store.put(body.contentHash, { fine: { positions, indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
        triangleCount: 4, bounds: { min: [0, 0, 0], max: [300, 300, 300] } } });
      expect(fit(state, straight).variants[0]?.removal).toMatchObject({ status: "blocked", blockedBy: ["near"] });
    } finally {
      setImportedBodySource(null);
    }
  });

  it("reports what the declared leaf sweeps", () => {
    const toSide = { doorId: "d3", path: [pt(2000, 2800), pt(2900, 2800)], hinge: "start" as const };
    // Opening to the left of the side wall (toward -x), hinged at y = 2550: over the service clearance and the equipment.
    expect(fit(withDoors, { ...toSide, swingsTo: "left" }).variants[0]?.removal).toMatchObject({
      status: "clear", doorFace: [pt(2900, 2550), pt(2900, 3450)], swingSweeps: { clearances: ["service"], parts: ["part"] },
    });
    // Opening the other way, it misses the clearance but sweeps the pump beyond the wall.
    expect(fit(withDoors, { ...toSide, swingsTo: "right" }).variants[0]?.removal).toMatchObject({ swingSweeps: { clearances: [], parts: ["far"] } });
  });

  it("says not checked, never clear, when not every part was read", () => {
    const state = { ...withDoors, elements: { ...withDoors.elements, near: pump("near", pt(2300, 3500)) } };
    const removal = fit(state, straight, { partsRead: false }).variants[0]?.removal;
    expect(removal).toMatchObject({ status: "not_checked", blockedBy: "not_checked", swingSweeps: { parts: "not_checked" } });
    expect(removal?.reasons.join(" ")).toMatch(/Not every part was read/);
  });

  it("refuses a malformed way out", () => {
    expect(() => fit(withDoors, { ...straight, doorId: "w1" })).toThrow(/live door/);
    expect(() => fit(withDoors, { ...straight, doorId: "absent" })).toThrow(/live door/);
    expect(() => fit(withDoors, { ...straight, path: [pt(2000, 2000)] })).toThrow(/2 to 64 plan points/);
    expect(() => fit(withDoors, { ...straight, hinge: "middle" })).toThrow(/hinges/);
    expect(() => fit(withDoors, { ...straight, swingsTo: "up" })).toThrow(/leaf opens/);
  });
});
