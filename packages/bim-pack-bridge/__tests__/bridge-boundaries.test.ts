/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, type BimElement, type Command, type Level, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { BRIDGE_COMMAND as cmd, BRIDGE_COMMANDS, BRIDGE_ELEMENT_KINDS, BRIDGE_PACK, BRIDGE_PACK_READS, BRIDGE_READ, BRIDGE_LINT, buildBearingSchedule, buildBridgeSummary, buildPileSchedule, decodeBridgeDeckSegment, decodeBridgeSubstructure } from "../src";
const pack = PackSet.create([BRIDGE_PACK]);
const level: Level = { id: asElementId("base"), kind: "level", version: 1, authoredRev: {}, name: "Base", elevationMm: 0 };
const base: ModelState = { modelId: "bridge-edge", revision: asRevision(0), elements: { base: level }, connections: [], settings: DEFAULT_SETTINGS };
const apply = (m: ModelState, data: object) => {
  const result = executeCommand(m, data as Command);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.model;
};
const axis = { type:cmd.createAlignment, id:"axis", levelId:"base", name:"Axis",
  horizontal:[{kind:"line", startPoint:{x:0,y:0}, startDirectionRad:0, lengthMm:10000}],
  stationEquations:[{distanceAlongMm:5000,outgoingStationMm:25000}] };
const square = (s:number,x=0) => [{x,y:x},{x:x+s,y:x},{x:x+s,y:x+s},{x,y:x+s}];
const sub = { type:cmd.placeSubstructure, id:"pier", levelId:"base", name:"Plinth", role:"bearing_plinth", baseOutlineMm:square(1000), baseZMm:0, topZMm:20 };
const girder = { type:cmd.createCompositeGirder, id:"g", alignmentId:"axis", levelId:"base", name:"Span", startDistanceMm:0, endDistanceMm:10000,
  deckWidthMm:8000, topSlabThicknessMm:250, webDepthMm:1600, designSoffitElevationMm:0 };
const deck = {type:cmd.createDeckSegment, id:"deck", alignmentId:"axis", levelId:"base", name:"Deck", minClearanceMm:2000, groundReferenceElevationMm:0,
  profileStations:[0,10000].map(distanceAlongMm => ({ distanceAlongMm,outer:square(1000) }))};
const pile = { type:cmd.placePile, id:"p", mark:"P", levelId:"base", xMm:100, yMm:0, cutOffElevationMm:0, designToeElevationMm:-4000, diameterMm:200 };
const bearing = { type:cmd.placeBearing, id:"b", mark:"B", levelId:"base", xMm:0, yMm:0, seatingElevationMm:150, heightMm:100,
  widthMm:500, lengthMm:400, bearingType:"pot", dof:"fixed", maxMovementMm:50 };
const solid = (el:BimElement, m:ModelState) => BRIDGE_ELEMENT_KINDS.find(row=>row.kind === el.kind)!.solid!(el,{ elements:m.elements, floorMm:0, whole:true });

test("small plinth, battered and survey-coordinate quantities agree with the drawn concrete", () => withPackSet(pack, () => {
  const m = apply(base,sub);
  expect(buildBridgeSummary(m.elements).substructureConcreteM3).toBe(0.02);
  expect(solid(m.elements.pier!,m)).toMatchObject({form:"prism",z0:0,z1:20});
  const high = apply(base,{...sub,baseOutlineMm:square(1000,1e10),topZMm:1000});
  expect(buildBridgeSummary(high.elements).substructureConcreteM3).toBe(1);
  // A 1 m square tapered to a 10 mm square over 1 mm is < 0.0005 m³.
  const taper = apply(base,{...sub,topZMm:1,topOutlineMm:square(10)});
  expect(buildBridgeSummary(taper.elements).substructureConcreteM3).toBe(0);
  expect(solid(taper.elements.pier!,taper)?.form).toBe("mesh");
  for (const bad of [ {topZMm:0}, {topOutlineMm:square(0)}, {baseOutlineMm:square(0)} ]) {
    expect(executeCommand(base,{...sub,...bad} as unknown as Command).ok).toBe(false);
  }
  const pier = decodeBridgeSubstructure(m.elements.pier)!;
  const damaged = {...pier,bridgeSubstructure:{...pier.bridgeSubstructure,topOutlineMm:square(0)}};
  expect(solid(damaged as unknown as BimElement,m)).toBeNull();
}));
test("commands refuse invalid payloads, unbound hosts and failed sweeps atomically", () => withPackSet(pack, () => {
  const m = apply(base,axis);
  for (const def of BRIDGE_COMMANDS) expect(def.execute(m,{type:def.type},{}).ok).toBe(false);
  for (const data of [
    {...axis,id:"bad",levelId:"missing"}, {...deck,alignmentId:"missing"}, {...girder,alignmentId:"missing"},
    {...girder,endDistanceMm:0}, {...girder,endDistanceMm:1e-8}, {...deck,profileStations:[deck.profileStations[0],deck.profileStations[0]]},
    {type:cmd.updateBearing,id:"missing",dof:"fixed"}, {type:cmd.updatePileAsBuilt,id:"missing",actualToeElevationMm:0},
  ]) expect(executeCommand(m,data as unknown as Command).ok).toBe(false);
  const sorted = apply(m,{...deck,profileStations:deck.profileStations.slice().reverse()});
  expect(decodeBridgeDeckSegment(sorted.elements.deck)?.bridgeDeck.profileStations?.map(p=>p.distanceAlongMm)).toEqual([0,10000]);
  expect(Object.keys(m.elements).sort()).toEqual(["axis","base"]);
  const read = BRIDGE_PACK_READS.find(r=>r.id===BRIDGE_READ.showcaseCommands)!;
  for (const input of [{},{levelId:"base",unknown:true}]) expect(read.run(m,input)).toHaveProperty("refused");
}));
test("equal marks are ordered by id, and guidance updates retain seating and flag excessive movement", () => withPackSet(pack, () => {
  let m = apply(apply(base,pile), bearing);
  for (const item of [bearing,pile]) m = apply(m,{...item,id:"a"+item.id});
  expect(buildPileSchedule(m.elements).map(p=>p.elementId)).toEqual(["ap","p"]);
  expect(buildBearingSchedule(m.elements).map(b=>b.elementId)).toEqual(["ab","b"]);
  expect(buildPileSchedule(m.elements)[0]?.actualToeElevationMm).toBeNull();
  m = apply(m,{type:cmd.updateBearing,id:"b",presetOffsetMm:-50,dof:"free"});
  expect(runPackLint(m,pack).some(f=>f.rule===BRIDGE_LINT.bearingSeatingLevel)).toBe(false);
  m = apply(m,{type:cmd.updateBearing,id:"b",presetOffsetMm:-51});
  expect(runPackLint(m,pack).some(f=>f.rule===BRIDGE_LINT.bearingSeatingLevel)).toBe(true);
}));
test("a single composite slab excludes web steel from concrete and checks the default soffit limit", () => withPackSet(pack, () => {
  const m = apply(apply(apply(base,axis),girder),deck);
  expect(decodeBridgeDeckSegment(m.elements.g)?.bridgeDeck.volumeM3).toBe(20);
  expect(buildBridgeSummary(m.elements).superstructureConcreteM3).toBe(30);
  const rules = runPackLint(m,pack).map(f=>f.rule);
  expect(rules).toContain(BRIDGE_LINT.precamberSoffit);
  expect(rules).toContain(BRIDGE_LINT.deckClearance);
}));
test("a collapsed tendon sibling cannot contribute to a steel takeoff", () => withPackSet(pack, () => {
  const point = {x:0,y:0,z:0};
  const data = {type:cmd.placeTendon,id:"pt",levelId:"base",mark:"pt",nominalDiameterMm:12,
    paths:[{radiusMm:7,pointsMm:[point,{...point,x:1000}]},{radiusMm:7,pointsMm:[point,point]}]};
  expect(executeCommand(base,data as unknown as Command).ok).toBe(false);
}));

import { BRIDGE_CLASS as cls, BRIDGE_IFC_IMPORT_RULES as rules, BRIDGE_KIND as kind, BRIDGE_PARAM as param, computeTendonSteelMassKg } from "../src";
import type { ImportProduct, ImportRuleContext } from "@permitzip/bim-pack/runtime";

const origin = {x:0,y:0,z:0};
const bounds = { min:origin,max:{x:1000,y:1000,z:1000} };
const mesh = { positionsMm:[0,0,0,100,0,0,0,100,0,0,0,100],indices:[0,2,1,0,1,3,1,2,3,2,0,3] };
const prism = {base:square(1000).map(pt=>({...pt,z:0})),along:{x:0,y:0,z:1000}};
const disk = {pointsMm:[origin,{...origin,z:1000}],radiusMm:150};
const product = (geometry:object={},extra:object={}) => ({
  sourceId:"object", name:null, tag:null, predefinedType:null, storeyId:"base", entity:"IfcColumn", properties:{}, openings:0,
  geometry:{ extrusions:[], unread:null, bounds, ...geometry }, ...extra,
} as unknown as ImportProduct);
function convert(id:string,p:ImportProduct,mapped=true) {
  const ctx = { cls: {id}, level:()=>mapped ? level : null, idFor:asElementId, partition:()=>({level:"Base",discipline:"structure"}),
    provenance:()=>({source:"test",ifcGlobalId:p.sourceId}) } as unknown as ImportRuleContext;
  return rules.find(r=>r.id===id)!.convert(p,ctx);
}
function kept(id:string,p:ImportProduct) {
  const result = convert(id,p);
  if (!result.ok) throw new Error(result.reason);
  return result.records[0]!;
}
const properties = (params:object) => ({ properties:{MutinyBIM_Parameters:params} });
test("unmapped levels, bad face indices and bounds-only objects cannot supply native solids", () => {
  for (const id of [cls.alignment, cls.deckSegment, cls.pile, cls.bearing, cls.tendon, cls.substructure, cls.fastener, cls.geotechStratum]) {
    const result = convert(id,product({meshes:[mesh]},{alignment:axis}),false);
    expect(result).toMatchObject({ok:false,reason:expect.stringMatching(/storey/)});
  }
  for (const id of [cls.deckSegment, cls.bearing, cls.substructure, cls.geotechStratum]) {
    expect(convert(id,product({meshes:[{...mesh,indices:[0,1,40]}]})).ok).toBe(false);
  }
  for (const id of [cls.pile,cls.substructure,cls.alignment,cls.bearing,cls.accessory,cls.tendon]) {
    expect(convert(id,product({bounds:null})).ok).toBe(false);
  }
  for (const id of [cls.bearing,cls.substructure]) expect(convert(id,product()).ok).toBe(false);
  const beam = rules.find(r=>r.id===cls.deckSegment)!;
  expect(beam.canFallback!(product({},{storeyId:null}),"no level",{storeys:[]} as unknown as Parameters<NonNullable<typeof beam.canFallback>>[2])).toBe(false);
});
test("a concave pier keeps its true profile, a cut or skew cannot be replaced by a box", () => {
  const outline = [{x:0,y:0},{x:1000,y:0},{x:1000,y:300},{x:400,y:300},{x:400,y:1000},{x:0,y:1000}];
  const cut = {...prism,base:outline.map(p=>({...p,z:0}))};
  const record = kept(cls.substructure,product({extrusions:[cut]},properties({[param.volumeM3]:0.58})));
  expect(solid(record,base)).toMatchObject({form:"prism",outline});
  expect(buildBridgeSummary({record}).substructureConcreteM3).toBe(0.58);
  const hole = {...prism,holes:[square(100,50).map(p=>({...p,z:0}))]};
  const skew = {...prism,along:{x:1,y:0,z:1000}};
  for (const e of [hole,skew]) expect(convert(cls.substructure,product({extrusions:[e]})).ok).toBe(false);
  const item = kept(cls.substructure, product({meshes:[mesh],bounds:null,unread:"partial"}));
  expect(solid(item,base)?.form).toBe("mesh");
  expect(buildBridgeSummary({item}).substructureConcreteM3).toBe(0);
  expect(kept(cls.deckSegment,product({meshes:[mesh],bounds:null}))).toMatchObject({bridgeDeck:{name:"IfcColumn"}});
});
test("preserves pile classifications while rejecting incompatible or impossible measurements", () => {
  const input = (attrs:object={},pt:string|null=null) => product({sweptDisks:[disk]},{entity:"IfcPile",predefinedType:pt,...properties(attrs)});
  for (const method of ["cfa","caisson","micropile","unknown"]) {
    const attrs = method === "unknown" ? {} : {[param.pileType]:method};
    expect(kept(cls.pile,input(attrs))).toMatchObject({bridgePile:{pileType:method,mark:"object"}});
  }
  for (const attrs of [
    {[param.pileType]:"sheet"},{[param.pileMark]:" "},{[param.concreteGrade]:" "},
    {[param.pileMaxEccentricityMm]:0},{[param.pileEccentricityMm]:-1},{[param.pileRequiredSocketMm]:-1},
    {[param.pileActualToeMm]:0,[param.pileDesignToeMm]:1200},
  ]) expect(convert(cls.pile,input(attrs)).ok).toBe(false);
  expect(convert(cls.pile,input({[param.pileType]:"bored"},"DRIVEN")).ok).toBe(false);
});
test("preserves every standard bearing and withholds cut, tilted or zero-height seats", () => {
  const bearingProduct = (geometry:object, attrs:object={},pt="NOTDEFINED") => product(geometry,{entity:"IfcBearing",predefinedType:pt,...properties(attrs)});
  for (const type of ["pot","elastomeric","spherical","rocker","roller","guide","cylindrical","disk"]) {
    expect(kept(cls.bearing,bearingProduct({extrusions:[prism]},{[param.bearingType]:type}))).toMatchObject({bridgeBearing:{bearingType:type,mark:"object"}});
  }
  for (const shape of [
    {extrusions:[{...prism,footCuts:[{}]}]}, {extrusions:[{...prism,topCuts:[{}]}]}, {extrusions:[{...prism,holes:[prism.base]}]},
    {extrusions:[{...prism,along:{x:1,y:0,z:1000}}]}, {extrusions:[{...prism,base:[origin]}]},
    {sweptDisks:[{...disk,pointsMm:[origin,bounds.max]}]}, {extrusions:[prism],bounds:{min:origin,max:origin}},
  ]) expect(convert(cls.bearing,bearingProduct(shape,{},"POT")).ok).toBe(false);
  for (const attrs of [{[param.bearingType]:"bogus"},{[param.bearingType]:"disk",[param.bearingMark]:" "}]) {
    expect(convert(cls.bearing,bearingProduct({extrusions:[prism]},attrs)).ok).toBe(false);
  }
});
test("tendon steel uses measured net area and optional force, rejecting nonfinite attributes", () => {
  const input = (attrs:object) => product({sweptDisks:[disk]},{entity:"IfcTendon",properties:{IfcTendon:attrs}});
  for (const value of [0, -1, NaN, Infinity, undefined]) {
    expect(convert(cls.tendon,input({NominalDiameter:value,CrossSectionArea:200})).ok).toBe(false);
    expect(convert(cls.tendon,input({NominalDiameter:16,CrossSectionArea:value})).ok).toBe(false);
  }
  const pt = kept(cls.tendon,input({NominalDiameter:16,CrossSectionArea:200,MinCurvatureRadius:7000}));
  expect(pt).toMatchObject({bridgeTendon:{minBendRadiusMm:7000}});
  expect(computeTendonSteelMassKg({mark:"T",nominalDiameterMm:16,paths:[disk]})).toBeCloseTo(1.58);
  expect(buildBridgeSummary({pt}).totalTendonSteelKg).toBeCloseTo(1.57);
});
test("strata and fasteners preserve exact geometry for full detail and skip tiny display parts", () => {
  for (const type of ["WATER","VOID"]) {
    const record = kept(cls.geotechStratum,product({meshes:[mesh],bounds:null},{predefinedType:type}));
    expect(record).toMatchObject({bridgeStratum:{name:"Stratum",stratumKind:type.toLowerCase()}});
  }
  const fastener = BRIDGE_ELEMENT_KINDS.find(r=>r.kind===kind.accessory)!;
  const item = kept(cls.fastener,product({meshes:[{...mesh,indices:Array(7).fill(mesh.indices).flat()}],bounds:{min:origin,max:{x:100,y:100,z:100}}},{entity:"IfcMechanicalFastener"}));
  for (const detail of ["coarse","medium","fine"] as const) {
    const context = {floorMm:0,elements:base.elements,detail};
    expect(fastener.solid!(item,{...context,whole:true})?.form).toBe("mesh");
    expect(fastener.solid!(item,context)?.form).toBe(detail==="coarse" ? undefined : detail==="medium" ? "prism" : "mesh");
  }
});
test("missing records cannot supply a shape, station or check result", () => withPackSet(pack, () => {
  const elements: Record<string,BimElement> = {};
  for (const row of BRIDGE_ELEMENT_KINDS) {
    const broken = {...level,id:asElementId(row.kind),kind:row.kind} as unknown as BimElement;
    elements[broken.id] = broken;
    expect(row.anchor?.(broken)).toEqual({x:0,y:0});
    if (row.solid) expect(row.solid(broken,{elements,floorMm:0})).toBeNull();
    if (row.ifcAlignment) expect(row.ifcAlignment(broken)).toBeNull();
    if (row.ifcAttributes) expect(row.ifcAttributes(broken,"IfcTendon")).toBeNull();
    if (row.planGraphics) {
      const ctx = { elements,scale:100,levelId:"base",detail:"fine",drawing:"view",lookingUp:false,connectedTo:()=>null } as const;
      expect(row.planGraphics(broken,ctx)).toBeNull();
      const empty = {...broken,alignmentSpec:{horizontal:[]}};
      expect(row.planGraphics(empty,ctx)).toBeNull();
    }
  }
  expect(runPackLint({...base,elements},pack)).toHaveLength(0);
}));
test("fallback shapes keep measured meshes and check locations when optional data is missing", () => withPackSet(pack, () => {
  const elements: Record<string,BimElement> = {};
  function item(id:string,kind:string,fields:object) {
    const el = {id,kind,levelId:"base",version:1,authoredRev:{},values:{},...fields} as unknown as BimElement;
    elements[id] = el;
    return el;
  }
  const m = {...base,elements};
  const meta = {requireAssetData:true};
  const d = item("deck",kind.deckSegment, { bridgeDeck:{name:"D",meta,soffitElevationMm:0,groundReferenceElevationMm:0,minClearanceMm:1000,designSoffitElevationMm:100} });
  expect(solid(d,m)).toBeNull();
  const post = item("post",kind.substructure,{bridgeSubstructure:{...sub,baseOutlineMm:undefined}});
  expect(solid(post,m)).toBeNull();
  expect(solid(item("bad",kind.substructure,{bridgeSubstructure:{...sub,baseOutlineMm:undefined,topOutlineMm:square(1)}}),m)).toBeNull();
  expect(solid(item("pile",kind.pile,{bridgePile:{...pile,mesh}}),m)?.form).toBe("mesh");
  const pt = item("pt",kind.tendon,{bridgeTendon:{paths:[],mesh,nominalDiameterMm:10}});
  expect(solid(pt,m)?.form).toBe("mesh");
  expect(solid(item("empty",kind.tendon,{bridgeTendon:{paths:[],nominalDiameterMm:12}}),m)).toBeNull();
  const row = BRIDGE_ELEMENT_KINDS.find(r=>r.kind===kind.tendon)!;
  expect(row.solid!(pt,{elements,floorMm:0,detail:"coarse"})).toBeNull();
  expect(row.ifcAttributes!(pt,"IfcTendon")).not.toHaveProperty("TensionForce");
  const accessory = item("s",kind.accessory,{bridgeAccessory:{category:"fastener",xMm:0,yMm:0,zMm:0,widthMm:100,depthMm:100,heightMm:100}});
  expect(BRIDGE_ELEMENT_KINDS.find(r=>r.kind===kind.accessory)!.solid!(accessory,{elements,floorMm:0,detail:"medium"})?.form).toBe("prism");
  const arcs = [{start:0,end:4,sweepRad:Math.PI}];
  const pointsMm = [0,1,2,3,4].map(i=>({x:100*Math.cos(i*Math.PI/4),y:100*Math.sin(i*Math.PI/4),z:0}));
  pointsMm.push({x:-100,y:-500,z:0});
  item("arc",kind.tendon,{bridgeTendon:{mark:"PT",nominalDiameterMm:12,paths:[{radiusMm:7,pointsMm,arcs}]}});
  const checks = runPackLint(m,pack);
  for (const rule of [BRIDGE_LINT.deckClearance,BRIDGE_LINT.precamberSoffit,BRIDGE_LINT.uniclassAssetData,BRIDGE_LINT.tendonMinRadius]) {
    expect(checks.map(f=>f.rule)).toContain(rule);
  }
  const noCache = apply(apply(base,axis),deck);
  const rec = decodeBridgeDeckSegment(noCache.elements.deck)!;
  const legacy = {...rec,bridgeDeck:{...rec.bridgeDeck,stepMm:undefined,mesh:undefined}};
  expect(solid(legacy as unknown as BimElement,noCache)?.form).toBe("mesh");
}));
test("a vertical section cut cannot validate a horizontal concrete subtotal", () => {
  const side = {base:square(1000).map(pt=>({x:0,y:pt.x,z:pt.y})),along:{x:1000,y:0,z:0}};
  const post = kept(cls.substructure,product({extrusions:[side]},properties({[param.volumeM3]:10})));
  expect(solid(post,base)?.form).toBe("mesh");
  expect(buildBridgeSummary({post}).substructureConcreteM3).toBe(0);
});

test("every authored item supplies a drawing anchor, including updated foundations", () => withPackSet(pack, () => {
  const meta = {assetId:"A",uniclassCode:"Ss_20_05",requireAssetData:true};
  let m = apply(base,axis);
  for (const data of [
    {...girder,meta,stiffenerSpacingMm:500}, {...deck,meta}, sub, {...pile,toeOffsetMm:{x:50,y:0}}, {...bearing,pierId:"pier"},
    {type:cmd.placeTendon,id:"pt",mark:"T",levelId:"base",hostId:"deck",paths:[disk],nominalDiameterMm:16,meta},
    {type:cmd.updatePileAsBuilt,id:"p",cutOffElevationMm:500,actualToeElevationMm:-4500,asBuiltEccentricityMm:1},
  ]) m=apply(m,data);
  expect(buildPileSchedule(m.elements)[0]).toMatchObject({actualToeElevationMm:-4500,cutOffElevationMm:500,eccentricityMm:1});
  for (const row of BRIDGE_ELEMENT_KINDS) {
    const el = Object.values(m.elements).find(e=>e.kind === row.kind);
    if (el) {
      expect(row.anchor!(el)).toMatchObject({x:expect.any(Number),y:expect.any(Number)});
      if (row.tagText) expect(row.tagText(el,m.elements)).toEqual(expect.any(String));
    }
  }
  for (const data of [axis,{...pile,id:"extra",designToeElevationMm:10},{type:cmd.updatePileAsBuilt,id:"p",actualToeElevationMm:600}]) {
    expect(executeCommand(m,data as unknown as Command).ok).toBe(false);
  }
  const attrs = {NominalDiameter:16,CrossSectionArea:200,TensionForce:150000};
  const item = kept(cls.tendon,product({sweptDisks:[disk]},{entity:"IfcTendon",properties:{IfcTendon:attrs}}));
  expect(item).toMatchObject({bridgeTendon:{jackingForceKn:150}});
}));

import { exportIfc, importIfc } from "@permitzip/bim-ifc";
test("an L-shaped abutment keeps its missing corner across a real IFC cycle", () => withPackSet(pack, () => {
  const baseOutlineMm = [{x:0,y:0},{x:1000,y:0},{x:1000,y:300},{x:400,y:300},{x:400,y:1000},{x:0,y:1000}];
  const model = apply(base,{...sub,baseOutlineMm,topZMm:1000,role:"abutment"});
  const {text} = exportIfc({model,project:{id:"L",name:"Concave"},facility:{kind:"bridge"},timeStamp:"2026-12-20T00:00:00Z"});
  const plan = importIfc(text,{model:base,referenceId:"ref",sourceId:"src",sourceKey:"L",label:"L",disciplines:["structure","civil"]});
  const rec = plan.records.map(decodeBridgeSubstructure).find(Boolean)!;
  expect(rec.bridgeSubstructure.baseOutlineMm).toEqual(expect.arrayContaining(baseOutlineMm));
  expect(rec.values[param.volumeM3]).toBe(0.58);
}));

import { BRIDGE_CALCS, BRIDGE_CALC, BRIDGE_CLASS_SOLIDS } from "../src";
test("bridge read and class interfaces agree with native geometry and the tendon mass formula", () => withPackSet(pack, () => {
  const m = apply(apply(apply(base,axis),deck),pile);
  expect(BRIDGE_PACK_READS.find(r=>r.id===BRIDGE_READ.bridgeSummary)!.run(m,{})).toEqual(buildBridgeSummary(m.elements));
  expect(BRIDGE_PACK_READS.find(r=>r.id===BRIDGE_READ.pileSchedule)!.run(m,{})).toEqual({rows:buildPileSchedule(m.elements)});
  const ctx = {elements:m.elements,floorMm:0,whole:true};
  const row = BRIDGE_CLASS_SOLIDS.find(r=>r.classId===cls.deckSegment)!;
  expect(row.solids(m.elements.deck!,ctx)?.[0]?.shape).toEqual(solid(m.elements.deck!,m));
  expect(row.solids(level,ctx)).toBeNull();
  for (const kind of BRIDGE_ELEMENT_KINDS) {
    if (kind.tagText) expect(kind.tagText(level,m.elements)).toBeNull();
  }
  const calc = BRIDGE_CALCS.find(c=>c.info.id===BRIDGE_CALC.tendonSteelMass)!;
  const result = calc.execute({lengthM:1,strandCount:1,strandDiameterMm:16},{model:m,code:null} as Parameters<typeof calc.execute>[1]);
  expect(result).toMatchObject({ok:true,output:{detail:{massKg:1.58}}});
}));
