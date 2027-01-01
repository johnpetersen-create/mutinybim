// SPDX-License-Identifier: Apache-2.0
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { sliceModel, thermal, type ScriptContext } from "../src";
import { bindWorking } from "../src/working";

const spec = { spaceId: "hall", caseId: "winter", start: 0, intervals: 2, substeps: 30, maxCellM: 1 };
const mesh = { originM: [1,2,3], dimensionsM: [4,3,3], counts: [4,3,3], cells: 36, blockMeshDict: "private" };
const read = jest.fn(() => ({ mesh }));
const ctx = { edit: jest.fn(), model: { revision: 4, find: () => ({ kind: "space" }) }, read } as unknown as ScriptContext;

it("reuses the native mesh without returning executable inputs or approving a run", () => {
  const plan = thermal.planRoomExchange(ctx, spec);
  expect(read).toHaveBeenCalledWith("mechanical.room-mesh", { spaceId: "hall", maxCellM: 1, maxCells: 50000 });
  expect(plan).toMatchObject({ status: "review", spec, revision: 4, cells: 3600, counts: [16,15,15] });
  expect(JSON.stringify(plan)).not.toContain("private");
});

it("returns a useful refusal on a new model or wrong element without requesting a mesh", () => {
  for (const element of [undefined, { kind: "wall" }]) {
    const request = jest.fn();
    const partial = { edit: jest.fn(), model: { find: () => element }, read: request } as unknown as ScriptContext;
    expect(thermal.planRoomExchange(partial, spec)).toMatchObject({ refused: expect.stringContaining("space ID") });
    expect(request).not.toHaveBeenCalled();
  }
});

it("preserves shell refusals and rejects excessive or malformed requests", () => {
  const invalid = { model: ctx.model, edit: jest.fn(), read: () => ({ refused: "Open wall" }) } as unknown as ScriptContext;
  expect(thermal.planRoomExchange(invalid, spec)).toEqual({ refused: "Open wall" });
  for (const bad of [{ start: -1 }, { intervals: 49 }, { substeps: 0.5 }, { caseId: "" }, { maxCellM: NaN }]) {
    expect(thermal.planRoomExchange(ctx, { ...spec, ...bad })).toHaveProperty("refused");
  }
  read.mockReturnValueOnce({ mesh: { ...mesh, counts: [25,25,25] } });
  expect(thermal.planRoomExchange(ctx, spec)).toHaveProperty("refused");
  read.mockReturnValueOnce({ mesh: { ...mesh, dimensionsM: [101, 3, 3] } });
  expect(thermal.planRoomExchange(ctx, spec)).toMatchObject({ refused: expect.stringContaining("100 m") });
  const extra = { ...spec, approved: true };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/approved/);
});

it("requests a terminal case without accepting solver inputs from the script", () => {
  const plan = thermal.planRoomExchange(ctx, { ...spec, withTerminals: true });
  expect(plan).toMatchObject({ status: "review", spec: { ...spec, withTerminals: true } });
  if ("review" in plan) expect(plan.review.join(" ")).toContain("supply temperatures");
  const extra = { ...spec, terminals: [] };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/terminals/);
  expect(thermal.planRoomExchange(ctx, { ...spec, withTerminals: 1 as unknown as boolean })).toHaveProperty("refused");
});

it("prompts for sampling review and leaves seat selection to the host", () => {
  for (const withTerminals of [false, true]) {
    expect(thermal.planRoomExchange(ctx, { ...spec, withTerminals })).toMatchObject({
      review: expect.arrayContaining([expect.stringContaining("seat locations")]),
    });
  }
  const extra = { ...spec, occupied: { seats: [] } };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/occupied/);
});

it("requires explicit radiant intent without accepting protected clothing inputs", () => {
  const requested = { ...spec, withRadiation: true, withTerminals: true };
  expect(thermal.planRoomExchange(ctx, requested)).toMatchObject({
    spec: requested, review: expect.arrayContaining([expect.stringContaining("clothing")]),
  });
  expect(thermal.planRoomExchange(ctx, { ...spec, withRadiation: "yes" as unknown as boolean })).toHaveProperty("refused");
  const extra = { ...requested, radiation: { clothingSurfaceK: 306 } };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/radiation/);
});

it("requests variable-flow jet review only with terminals", () => {
  const requested = { ...spec, withLiveJets: true, withTerminals: true };
  expect(thermal.planRoomExchange(ctx, requested)).toMatchObject({
    spec: requested, review: expect.arrayContaining([expect.stringContaining("operating points")]),
  });
  expect(thermal.planRoomExchange(ctx, { ...spec, withLiveJets: true })).toHaveProperty("refused");
  const extra = { ...requested, operatingPoints: [] };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/operatingPoints/);
});

it("plans an ordered closed loop on one clock without disclosing host data", () => {
  const rooms = [{ spaceId: "A", caseId: "first" }, { spaceId: "B", caseId: "second" }] as const;
  const group = { rooms, maxCellM: 1, intervals: 1, start: 0, substeps: 900 };
  read.mockReturnValueOnce({ mesh }).mockReturnValueOnce({ mesh: { ...mesh, originM: [9,2,3] } });
  expect(thermal.planInterzoneExchange(ctx, group)).toMatchObject({
    status: "review", plans: rooms.map(room => ({ spec: { ...room, withTerminals: true, substeps: 900 } })),
  });
  expect(thermal.planInterzoneExchange(ctx, group)).toHaveProperty("refused");
  expect(thermal.planInterzoneExchange(ctx, { ...group, rooms: [rooms[0],rooms[0]] })).toHaveProperty("refused");
  const unsafe = { ...group, rooms: [{ ...rooms[0], approved: true }, rooms[1]] };
  expect(() => thermal.planInterzoneExchange(ctx, unsafe)).toThrow(/approved/);
});

it("plans outdoor air with terminals and leaves the node binding to the operator", () => {
  const request = { ...spec, withTerminals: true, withOutdoorAir: true };
  expect(thermal.planRoomExchange(ctx, request)).toMatchObject({
    spec: request, review: expect.arrayContaining([expect.stringContaining("relief path")]),
  });
  expect(thermal.planRoomExchange(ctx, { ...spec, withOutdoorAir: true })).toHaveProperty("refused");
  expect(() => thermal.planRoomExchange(ctx, { ...request, ...{ outdoorNode: "script" } })).toThrow(/outdoorNode/);
});

it("requests a pressure-driven case without taking opening schedules from the script", () => {
  const request = { ...spec, withOpenings: true };
  const plan = thermal.planRoomExchange(ctx, request);
  expect(plan).toMatchObject({ spec: request, review: expect.arrayContaining([expect.stringContaining("free-area")]) });
  expect(JSON.stringify(plan)).not.toContain("closed, passive");
  expect(thermal.planRoomExchange(ctx, { ...request, withTerminals: true })).toHaveProperty("spec");
  expect(thermal.planRoomExchange(ctx, { ...request, withTerminals: true, withOutdoorAir: true })).toHaveProperty("spec");
  for (const option of [{ withRadiation: true }, { withLiveJets: true }]) {
    expect(thermal.planRoomExchange(ctx, { ...request, withTerminals: true, ...option })).toHaveProperty("refused");
  }
  expect(() => thermal.planRoomExchange(ctx, { ...request, ...{ openings: [] } })).toThrow(/openings/);
});

it("bounds field playback by final grid, refined cadence and time window", () => {
  expect(thermal.planRoomExchange(ctx, { ...spec, playbackFrames: 6 })).toMatchObject({
    spec: { playbackFrames: 6 }, review: expect.arrayContaining([expect.stringContaining("offline report")]),
  });
  for (const playbackFrames of [0, -1, 2.5, 7, 60, NaN]) {
    expect(thermal.planRoomExchange(ctx, { ...spec, playbackFrames })).toHaveProperty("refused");
  }
  expect(thermal.planRoomExchange(ctx, { ...spec, intervals: 1, playbackFrames: 1 })).toHaveProperty("refused");
  expect(thermal.planRoomExchange(ctx, { ...spec, intervals: 24, playbackFrames: 6 })).toHaveProperty("refused");
  expect(() => thermal.planRoomExchange(ctx, { ...spec, ...{ outputFile: "x" } })).toThrow(/outputFile/);
});

it("reports the modeled opening movements and gaps without accepting agent-supplied travel", () => {
  const openingMotion = [{elementId:"D1",operation:"slide"},{elementId:"W1",operation:null}];
  const source = { ...ctx, read: () => ({mesh,openingMotion}) } as unknown as ScriptContext;
  const request = { ...spec, withOpenings:true, playbackFrames:1 };
  const plan = thermal.planRoomExchange(source,request);
  expect(plan).toMatchObject({spec:request,review:expect.arrayContaining([expect.stringContaining("D1 (slide), W1 (fixed or missing motion)")])});
  expect(() => thermal.planRoomExchange(source,{...request,...{travel:[0,1]}})).toThrow(/travel/);
});

it("reviews ceiling contacts and keeps model terminal inputs on the operator side", () => {
  const request = jest.fn((id: string) => id === "mechanical.room-mesh" ? { mesh } : { mapping: { issues: [], faces: [{ id: "supply" }] } });
  const local = { ...ctx, read: request } as unknown as ScriptContext;
  expect(thermal.roomTerminals(local, { spaceId: spec.spaceId }).mapping?.faces[0]?.id).toBe("supply");
  expect(request).toHaveBeenCalledWith("mechanical.room-terminals", { spaceId: spec.spaceId });
  const invalid = { spaceId: spec.spaceId, terminalOverride: [] };
  expect(() => thermal.roomTerminals(local, invalid)).toThrow(/terminalOverride/);
  const input = { ...spec, withModelTerminals: true, withTerminals: true };
  expect(thermal.planRoomExchange(local, { ...input, withTerminals: false })).toHaveProperty("refused");
  const plan = thermal.planRoomExchange(local, input);
  expect(plan).toMatchObject({ status: "review", spec: input });
  expect(plan).not.toHaveProperty("terminals");
  const blocked = { ...local, read: (id: string) => id === "mechanical.room-mesh" ? { mesh } : { mapping: { issues: ["Check flow."] } } } as unknown as ScriptContext;
  expect(thermal.planRoomExchange(blocked, input)).toEqual({ refused: "Check flow." });
});

it("requests model inputs without accepting script values or dropping the outdoor intake", () => {
  const input = { ...spec, withModelHVAC: true };
  const mapping = { spaceId: spec.spaceId, revision: 4, issues: [], faces: [{ id: "terminal", patch: "zMax", fromM: [1,1], toM: [1.6,1.6] }] };
  const hvac = { modelId: "branch", issues: [] as string[], modelTerminals: [{ id: "terminal", clearSizeM: [0.25,0.25], temperatureK: 290 }], sources: [{ id: "terminal", outdoorM3s: .005 }] };
  const local = { ...ctx, read: (id: string) => id === "mechanical.room-mesh" ? { mesh } : { mapping, hvac } } as unknown as ScriptContext;
  const plan = thermal.planRoomExchange(local, input);
  expect(plan).toMatchObject({ status: "review", modelId: "branch", spec: { adaptiveTimeStep: true, withModelHVAC: true, withTerminals: true, withModelTerminals: true, withOutdoorAir: true } });
  expect(thermal.planRoomExchange(local, { ...input, adaptiveTimeStep: false })).not.toHaveProperty("spec.adaptiveTimeStep");
  expect(JSON.stringify(plan)).not.toContain("temperatureK");
  expect(thermal.planRoomExchange(local, { ...input, withOutdoorAir: false })).toHaveProperty("refused");
  expect(thermal.planRoomExchange(local, { ...input, withModelTerminals: false })).toHaveProperty("refused");
  const override = { ...input, modelTerminals: hvac.modelTerminals };
  expect(() => thermal.planRoomExchange(local, override)).toThrow(/modelTerminals/);
  mapping.revision++;
  expect(thermal.planRoomExchange(local, input)).toHaveProperty("refused");
  hvac.issues.push("Supply temperature missing.");
  expect(thermal.planRoomExchange(local, input)).toEqual({ refused: "Supply temperature missing." });
});

it("only requests bounded air-step refinement by explicit choice for legacy plans", () => {
  const input = { ...spec, adaptiveTimeStep: true };
  expect(thermal.planRoomExchange(ctx, input)).toMatchObject({
    status: "review", spec: input, review: expect.arrayContaining([expect.stringContaining("Courant")]),
  });
  expect(thermal.planRoomExchange(ctx, spec)).not.toHaveProperty("spec.adaptiveTimeStep");
  expect(thermal.planRoomExchange(ctx, { ...input, adaptiveTimeStep: null as unknown as boolean })).toHaveProperty("refused");
  expect(() => thermal.planRoomExchange(ctx, { ...input, ...{maxCourant: 1} })).toThrow(/maxCourant/);
});

it("budgets the enclosing mesh without offering a solid cell as air", () => {
  const local = { ...ctx, read: () => ({ mesh: { ...mesh, domain: {
    footprintM: [[0,0],[4,0],[4,1],[1,1],[1,3],[0,3]],
    obstructions: [{ elementId: "desk" }], cutsM: [[0,0.25,1,4],[0,1,3],[0,3]],
  } } }) } as unknown as ScriptContext;
  expect(thermal.planRoomExchange(local,spec)).toMatchObject({
    counts:[17,15,15],review:expect.arrayContaining([expect.stringContaining("1 fixed insulated")]),
  });
  expect(thermal.planRoomExchange(local,{...spec,withRadiation:true})).toHaveProperty("refused");
});

it("fits opening edges with a modeled VAV and keeps approval and schedules with the host", () => {
  const faces = ["supply","return"].map((kind,i) => ({
    kind, id:kind, patch:"zMax", fromM:[i+1,1], toM:[i+1.5,1.5], flowM3s:0.05,
  }));
  const mapping = { spaceId:spec.spaceId, revision:4, issues:[], faces };
  const hvac = { modelId:"branch", issues:[], sources:faces.map(({id})=>({id,handlerId:"AHU",vavId:"VAV"})),
    modelTerminals:faces.map(({id})=>({id,clearSizeM:[0.5,0.5]})) };
  const shell = { mesh, openingMotion:[{elementId:"D",operation:"swing"},{elementId:"W",operation:"slide"}],
    openingCutsM:[[1,2],[],[0,1,2,0.5,1.5,2.5]] };
  const source = { ...ctx, read:(id:string) => id==="mechanical.room-mesh" ? shell : { mapping,hvac } } as unknown as ScriptContext;
  const options = { ...spec, withModelHVAC:true, withOpenings:true, playbackFrames:2 };
  const result = thermal.planRoomExchange(source,options);
  expect(result).toMatchObject({ status:"review", spec:{withAirLoops:true,withOpenings:true,withOutdoorAir:true} });
  expect(JSON.stringify(result)).toContain("same clock");
  expect(JSON.stringify(result)).not.toContain("pressurePa");
  for (const forbidden of [{withAirLoops:false},{withOutdoorAir:false},{withLiveJets:true},{withRadiation:true}]) {
    expect(thermal.planRoomExchange(source,{...options,...forbidden})).toHaveProperty("refused");
  }
  shell.openingMotion = [];
  expect(thermal.planRoomExchange(source,options)).toHaveProperty("refused");
});

it("derives detailed air loops for fitted doors and windows even with only one linked pair", () => {
  const faces = ["supply","return"].map((kind,i) => ({
    kind, id:kind, patch:"zMax", fromM:[i+1,1], toM:[i+1.5,1.5], flowM3s:0.05,
  }));
  const mapping = { spaceId:spec.spaceId, revision:4, issues:[], faces };
  const hvac = { modelId:"linked", issues:[], sources:faces.map(({id})=>({id,handlerId:"AHU"})),
    modelTerminals:faces.map(({id})=>({id,clearSizeM:[0.5,0.5]})) };
  const domain = {footprintM:[[0,0],[4,0],[4,2],[3,3],[0,3]],obstructions:[{elementId:"desk"}],
    cutsM:[[0,0.5,1,3,4],[0,1,2,3],[0,1,3]]};
  const fitted = {mesh:{...mesh,domain},openingMotion:[{elementId:"D",operation:"swing"},{elementId:"W",operation:"slide"}],
    openingCutsM:[[1,2,3.75,3.25],[0,0,2.25,2.75],[0,1,2,0.5,1.5,2.5]]};
  const source = {...ctx,read:(id:string) => id==="mechanical.room-mesh" ? fitted : {mapping,hvac}} as unknown as ScriptContext;
  const model: ModelState = {modelId:"linked",revision:asRevision(4),settings:DEFAULT_SETTINGS,elements:{},connections:[]};
  bindWorking(source,{model:()=>model,packs:undefined,slice:sliceModel(model,{all:true})});
  const proposal = thermal.proposeRoomStudy(source,{spaceId:spec.spaceId});
  // Half-metre spacing plus the quarter-metre jamb cuts and 12 wall cells.
  expect(proposal).toMatchObject({modelId:"linked",revision:4,
    plan:{status:"review",counts:[21,19,18],spec:{withOpenings:true,withAirLoops:true,withOutdoorAir:true,withModelHVAC:true}}});
  expect(JSON.stringify(proposal)).toContain("jamb positions");
  expect(JSON.stringify(proposal)).not.toContain("pressurePa");
  for (const flags of [{withModelHVAC:false},{withAirLoops:false},{withOpenings:false},{withRadiation:true}]) {
    expect(thermal.planRoomExchange(source,{...spec,withOpenings:true,withModelHVAC:true,...flags})).toHaveProperty("refused");
  }
});
