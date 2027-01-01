// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { apertureFlow, apertureDifference } from "./dynamic-openings.mjs";
import { patches } from "./room-faces.mjs";
import { reviewedExchange, roomSnapshot, sensitivity, roomConverged } from "./reviewed-exchange.mjs";
import { solveWindow } from "./coupled-window.mjs";
import { checkInterzone } from "./interzone-window.mjs";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";

function site() {
  const levelId = "story";
  const outline = [[0,0],[3000,0],[3000,3000],[0,3000]].map(([x,y]) => ({x,y}));
  const elements = [
    {kind:"level",id:levelId,name:"Level",elevationMm:0},
    {kind:"space",id:"occupied",name:"Study",number:"A",levelId,origin:{kind:"drawn"},
      bounds:{kind:"outline",outline},ceilingHeightMm:2500,slabToSlabMm:2500},
    {kind:"ceiling",id:"lid",levelId,outline,form:"flat",heightMm:2500},
    ...["window","door"].map((openingType,i)=>({
      id: openingType,kind:"opening",openingType,hostId:"side"+(2*i),mark:"A"+i,offset:1500,
      width:1000,height:2000,position:{x:1500,y:3000*i},values:{"opening.sill_mm":i?0:500},
    })),
    ...outline.map((start,i) => {
      const end = outline[(i+1)%4];
      return {kind:"wall",id:"side"+i,partition:{level:"Level",zone:"Z",discipline:"architecture"},
        placement:{kind:"line",levelId,start,end,startOffsetMm:0,endOffsetMm:0,lateral:"center",vertical:"bottom"},
        start,end,height:2500,thickness:200,wallType:"Exterior"};
    }),
  ];
  return {modelId:"test",revision:1,settings:DEFAULT_SETTINGS,connections:[],
    elements:Object.fromEntries(elements.map(e => [e.id,{version:1,authoredRev:{},...e}]))};
}
const dimensionsM = [3,3,2.5];
const spec = {caseId:"design",spaceId:"occupied",maxCellM:0.5,start:0,intervals:3,substeps:600,withOpenings:true};
const plan = {status:"review",spec,revision:1,originM:[0,0,0],dimensionsM,counts:[18,18,17],cells:5508,review:[]};
const tick = (pressurePa,fraction=0.025,temperatureK=293) => ({pressurePa,fraction,temperatureK});
const fixture = () => ({model:site(),caseId:spec.caseId,spaceId:spec.spaceId,epJSON:{Zone:{Study:{}}},openings:[
  {elementId:"window",dischargeCoefficient:0.6,schedule:[tick(0.1),tick(0.1,0),tick(-0.1)]},
  {elementId:"door",dischargeCoefficient:0.6,schedule:[tick(-0.1),tick(0,0),tick(0.1)]},
]});

test("lower and upper bands permit two-way stack flow, wind reversal and closure",()=>{
  const {openings} = roomSnapshot(plan,fixture);
  assert.deepEqual(openings.map(p=>[p.patch,p.fromM,p.toM]),[["yMin",[1,0.5],[2,2.5]],["yMax",[1,0],[2,2]]]);
  const first = apertureFlow(openings,0,293);
  // Same pressure magnitude and identical 1 m² bands on both sides.
  const expected = 0.6*0.025*Math.sqrt(2*0.1/1.2);
  assert.ok(Math.abs(first.roomPressurePa)<1e-12);
  const reverse = apertureFlow(openings,2,293);
  for (const [i,p] of first.ports.entries()) {
    assert.ok(Math.abs(p.intoRoomM3s-(i<2?expected:-expected))<1e-12);
    assert.ok(Math.abs(p.intoRoomM3s+reverse.ports[i].intoRoomM3s)<1e-12);
  }
  assert.ok(apertureDifference(first,reverse)>1.99);
  const wind = structuredClone(openings);
  for (const [i,r] of wind.entries()) {
    r.schedule[0] = {...tick(0),wind:{speedMps:1,coefficient:i?-1/6:1/6}};
  }
  const driven = apertureFlow(wind,0,293);
  assert.ok(Math.abs(driven.ports[0].windPa-0.1)<1e-12);
  assert.ok(apertureDifference(first,driven)<1e-12);
  const shut = apertureFlow(openings,1,293);
  assert.equal(shut.roomPressurePa,null);
  assert.ok(shut.ports.every(p=>p.intoRoomM3s===0));
  const stack = apertureFlow(openings.slice(0,1),0,298);
  assert.ok(stack.ports[0].intoRoomM3s>0);
  assert.ok(Math.abs(stack.ports[0].intoRoomM3s+stack.ports[1].intoRoomM3s)<1e-12);
  assert.ok(apertureFlow(openings.slice(0,1),0,288).ports[0].intoRoomM3s<0);
});

test("equal net heat and identical flow cannot hide opposite strip heat changes",()=>{
  const study = q=>{
    const ports = ["low","high"].map((band,i)=>({id:"opening-0-"+band,elementId:"window",intoRoomM3s:i?-0.01:0.01}));
    const records = ports.map(({id,intoRoomM3s},i)=>({
      id,kind:"opening",patch:"xMax",areaM2:1,massKg:-1.2*60*intoRoomM3s,heatJ:i?-q:q,
    }));
    return {steps:[{stepId:"A",durationS:60,
      air:{meanK:300,energyJ:Object.fromEntries(patches.map(p=>[p,0])),openings:{ports},ventilation:{netJ:0,openingJ:0,records}},
      envelope:{airK:300,faces:Object.fromEntries(patches.map(p=>[p,{temperatureK:300}]))}}]};
  };
  const fine = study(100);
  const within = (coarse,refined)=>roomConverged({
    mesh:sensitivity(coarse,fine),time:sensitivity(fine,refined),airDifferenceK:0,
  });
  assert.equal(sensitivity(study(80),fine)[0].terminalFraction,0.2);
  assert.equal(within(study(80),fine),false);
  assert.equal(within(fine,study(90)),false);
  assert.equal(within(study(99),study(101)),true);
  assert.equal(sensitivity(study(0.03),study(0))[0].terminalFraction,0.01);
  // Keep net mass and temperature fixed while both measured strip flows drift.
  const off = study(100);
  for (const row of off.steps[0].air.ventilation.records) row.massKg *= 0.8;
  assert.equal(within(off,fine),false);
  const bad = study(100), records = bad.steps[0].air.ventilation.records;
  records[0].id = records[1].id;
  assert.throws(()=>sensitivity(fine,bad),/opening heat/);
  records.pop();
  assert.throws(()=>sensitivity(bad,fine),/opening heat/);
});

const native = process.env.RUN_ENERGYPLUS && process.env.WM_PROJECT_VERSION==="14";
function parentModel() {
  return JSON.parse(execFileSync("python3",["-B","-c",
    "from test_energyplus_exchange import room; import json; print(json.dumps(room()))"],
    {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
}
test("two engines transfer measured heat once across open, shut and reversed intervals",{skip:!native},async ()=>{
  const {openings} = roomSnapshot(plan,fixture);
  const run = await solveWindow({model:parentModel(),dimensionsM,openings,spec:{...spec,layers:0,substeps:120}});
  assert.equal(run.mode,"two-way",run.reason);
  for (const [i,{air,envelope,durationS}] of run.steps.entries()) {
    const {records,netJ,imbalanceKg} = air.ventilation;
    assert.equal(records.length,4);
    assert.ok(Math.abs(imbalanceKg)<1e-6);
    assert.ok(Math.abs(envelope.terminalW-netJ/durationS)<1e-6);
    for (const [j,r] of records.entries()) {
      assert.equal(r.kind,"opening");
      const p = air.openings.ports[j];
      assert.equal(r.id,p.id);
      assert.ok(Math.abs(r.massKg+1.2*durationS*p.intoRoomM3s)<1e-6);
      if (i===1) assert.equal(r.massKg,0);
      else assert.ok(r.massKg*(j<2?-1:1)*(1-i)>0);
    }
    if (i===1) assert.equal(netJ,0);
    else assert.ok(Math.abs(netJ)>1);
  }
});

test("the operator can review the cavity, both meshes and the time refinement",
  {skip:process.env.RUN_OPENING_REFINEMENT!=="1"},async ()=>{
    const data = fixture();
    data.epJSON=parentModel();
    data.epJSON.People.seated.number_of_people = 0.1;
    for (const panel of Object.values(data.epJSON["BuildingSurface:Detailed"])) panel.outside_boundary_condition="Ground";
    for (const row of data.openings) row.schedule = [tick(row.schedule[0].pressurePa,0.025,291.45)];
    const job = reviewedExchange({...plan,spec:{...spec,intervals:1,substeps:650}},
      {current:()=>data,review:receipt=>receipt.fingerprint});
    const record = await job.done;
    assert.equal(record.status,"complete",record.reason);
    const {result} = record;
    assert.equal(result.mode,"two-way",result.reason);
    assert.equal(result.qualified,true);
    assert.equal(result.ledger.intervals[0].terminalJ,result.steps[0].air.ventilation.netJ);
    data.openings[0].schedule[0].fraction=0;
    assert.deepEqual(job.read(),{status:"stale"});
  });

test("refuse incomplete, unbound or unauthorized openings before review",()=>{
  assert.throws(()=>roomSnapshot({...plan,spec:{...spec,withOpenings:false}},fixture),/mode/);
  assert.throws(()=>reviewedExchange({...plan,openings:fixture().openings},{current:fixture}));
  assert.throws(()=>roomSnapshot(plan,()=>({...fixture(),openings:undefined})),/mode/);
  assert.throws(()=>roomSnapshot(plan,()=>({...fixture(),liveHVAC:{}})),/passive/);
  assert.throws(()=>roomSnapshot(plan,()=>({...fixture(),jets:[]})),/passive/);
  assert.throws(()=>roomSnapshot(plan,()=>({...fixture(),radiation:{}})),/passive/);
  assert.throws(()=>roomSnapshot({...plan,spec:{...spec,withOpenings:false}},()=>({...fixture(),openings:undefined})),/opaque/);
  for (const change of [
    data=>data.openings.pop(),data=>data.openings[1].elementId="window",
    data=>data.openings[0].elementId="adjacent",data=>data.openings[0].schedule.pop(),
    data=>data.openings[0].dischargeCoefficient=0,data=>data.openings[0].patch="xMax",
    data=>data.openings[1].schedule[0].fraction=1.1,data=>data.openings[0].schedule[0].pressurePa=NaN,
    data=>data.openings[0].schedule[0].temperatureK=10,data=>delete data.model.elements.door,
    data=>data.openings[0].schedule[0].wind={speedMps:-1,coefficient:0.1},
  ]) {
    const data = fixture();
    change(data);
    assert.throws(()=>roomSnapshot(plan,()=>data));
  }
  const room = roomSnapshot(plan,fixture);
  assert.throws(()=>checkInterzone([room,{...room,spec:{...spec,spaceId:"next"}}]),/opening/);
});

test("the binding rechecks opening identity, free area and reservoir conditions on approval",async ()=>{
  for (const change of [
    data=>data.model.elements.window.version++,data=>data.model.elements.door.width=800,
    data=>data.openings[0].schedule[2].fraction=0,data=>data.openings[0].schedule[1].temperatureK=295,
    data=>data.openings[1].schedule[0].pressurePa=2,
  ]) {
    const data = fixture();
    const job = reviewedExchange(plan,{current:()=>data,review:receipt=>{
      assert.equal(receipt.openings[0].adjacency.kind,"outside");
      change(data);
      return receipt.fingerprint;
    }});
    assert.deepEqual(await job.done,{status:"stale"});
  }
});

test("fit prescribed terminals and openings together or refuse the whole mesh",()=>{
  const supply = {id:"s",kind:"supply",patch:"zMax",fromM:[1,1],toM:[2,2],flowM3s:0.01,temperatureK:294};
  const outlet = {id:"r",kind:"return",patch:"zMin",fromM:[1,1],toM:[2,2],flowM3s:0.01};
  const active = {...plan,spec:{...spec,withTerminals:true}};
  const request = s=>roomSnapshot(active,()=>({...fixture(),terminals:[s,outlet]}));
  assert.equal(request(supply).openings.length,2);
  assert.throws(()=>request({...supply,patch:"yMin"}),/Overlapping/);
  assert.throws(()=>request({...supply,id:"opening-0-high"}),/distinct ports/);
  assert.throws(()=>request({...supply,fromM:[1.25,1]}),/cell spacing/);
});

test("one aperture exchanges in both directions beside balanced mechanical flow",{skip:!native},async ()=>{
  const data = fixture();
  const terminals = [
    {id:"s",kind:"supply",patch:"zMax",fromM:[1,1],toM:[2,2],flowM3s:0.01,temperatureK:292},
    {id:"r",kind:"return",patch:"zMin",fromM:[1,1],toM:[2,2],flowM3s:0.01},
  ];
  data.terminals=terminals;
  data.openings[0].schedule=[tick(0,0.015,292)];
  data.openings[1].schedule=[tick(0,0)];
  const request = {...spec,withTerminals:true,intervals:1};
  const {openings} = roomSnapshot({...plan,spec:request},()=>data);
  const run = await solveWindow({model:parentModel(),dimensionsM,openings,terminals,spec:{...request,layers:0,substeps:120}});
  assert.equal(run.mode,"two-way",run.reason);
  const {air,envelope,durationS} = run.steps[0];
  const [s,r,low,high,...closed] = air.ventilation.records;
  assert.equal(s.kind,"supply");
  assert.equal(r.kind,"return");
  assert.ok(Math.abs(s.massKg+0.72)<1e-6 && Math.abs(r.massKg-0.72)<1e-6);
  assert.ok(low.massKg<0 && high.massKg>0 && Math.abs(low.massKg+high.massKg)<1e-6);
  assert.ok(closed.every(c=>c.massKg===0 && c.heatJ===0));
  assert.ok(Math.abs(envelope.terminalW-(low.heatJ+high.heatJ+s.heatJ+r.heatJ)/durationS)<1e-6);
});

test("mixed outdoor air goes through the supply and only aperture heat is imposed",{skip:!native},async ()=>{
  const data = fixture();
  const liveHVAC = {supplyNode:"Supply",returnNode:"Return",outdoorNode:"Intake"};
  const model = JSON.parse(execFileSync("python3",["-B","-c",
    "from test_outdoor_air import mixed_room; import json; print(json.dumps(mixed_room()))"],
    {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
  const terminals = [
    {id:"s",kind:"supply",patch:"zMax",fromM:[1,1],toM:[2,2],flowM3s:0.01,temperatureK:294},
    {id:"r",kind:"return",patch:"xMax",fromM:[1,1],toM:[2,2],flowM3s:0.01},
  ];
  const request = {...spec,withTerminals:true,withOutdoorAir:true};
  const {openings} = roomSnapshot({...plan,spec:request},()=>({...data,epJSON:model,terminals,liveHVAC}));
  const run = await solveWindow({model,liveHVAC,terminals,dimensionsM,openings,spec:{...request,layers:0,substeps:120}});
  assert.equal(run.mode,"two-way",run.reason);
  for (const [i,{air,envelope,durationS}] of run.steps.entries()) {
    const {openingJ,records,netJ} = air.ventilation;
    assert.equal(envelope.terminalW,undefined);
    assert.ok(Math.abs(envelope.openingW*durationS-openingJ)<1e-5);
    assert.ok(Math.abs(netJ-openingJ-records[0].heatJ-records[1].heatJ)<1e-6);
    assert.equal(envelope.hvac.outdoorAir.massFlowKgS===0,i===1);
    assert.equal(openingJ===0,i===1);
  }
});

test("review and release separate mechanical travel for model-bound leaves without changing flow",async()=>{
  const {installFirstPartyAddOns} = await import("@permitzip/bim-first-party");
  const {projectPlayback} = await import("./project-playback.mjs");
  const {viewerFile} = await import("./room-review.mjs");
  installFirstPartyAddOns();
  const data = fixture();
  data.playbackFrames = 1;
  const request = {...plan,spec:{...spec,playbackFrames:1}};
  const {window,door} = data.model.elements;
  window.classId = "arch.window";
  window.values["architecture.window_operation"] = "CASEMENT_RIGHT";
  door.classId = "arch.door";
  door.values["architecture.door_operation"] = "SLIDING_TO_LEFT";
  const baseline = roomSnapshot(request,()=>data);
  for (const row of data.openings) row.schedule.forEach((t,i)=>t.travel=[0.4,0,1][i]);
  const input = roomSnapshot(request,()=>data);
  assert.notEqual(input.fingerprint,baseline.fingerprint);
  assert.deepEqual(input.openings.map(p=>p.operation),["swing","slide"]);
  const frames = [1,2,3].map(endS=>({endS,temperaturesK:[294],velocitiesMps:[[0,0,0]]}));
  const steps = frames.map(({endS},i)=>{
    const openings = apertureFlow(input.openings,i,293);
    assert.deepEqual(openings.ports.map(p=>p.intoRoomM3s),apertureFlow(baseline.openings,i,293).ports.map(p=>p.intoRoomM3s));
    return {air:{start:i,end:endS,occupied:[],openings}};
  });
  const playback = projectPlayback(input,{frames,widths:[[3],[3],[2.5]]},steps);
  const release = ()=>viewerFile({status:"complete",result:{mode:"two-way",qualified:true,playback}},data.model);
  const released = JSON.parse(release());
  assert.deepEqual(released.playback.frames.map(f=>f.terminals.map(p=>p.travel)),[[.4,.4,.4,.4],[0,0,0,0],[1,1,1,1]]);
  assert.doesNotMatch(JSON.stringify(released),/pivotMm|shiftMm|architecture\./);
  const low = playback.frames[0].terminals[0];
  low.travel = .9;
  assert.throws(release,/bands/);
  low.travel = .4;
  for (const f of playback.frames) for (const p of f.terminals) if (p.openingId==="window") p.openingId="outside";
  assert.throws(release,/outside/);
  delete data.openings[0].schedule[0].travel;
  assert.throws(()=>roomSnapshot(request,()=>data),/travel/);
  data.openings[0].schedule[0].travel = 0;
  assert.throws(()=>roomSnapshot(request,()=>data),/closed/);
  data.openings[0].schedule[0].travel = 1;
  window.values["architecture.window_operation"] = "FIXED";
  assert.throws(()=>roomSnapshot(request,()=>data),/modeled/);
});
