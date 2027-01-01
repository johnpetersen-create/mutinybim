// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reviewedExchange, reviewedJob, roomConverged, roomDiagnostics, sensitivity } from "./reviewed-exchange.mjs";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { qty } from "@permitzip/bim-units";

function fixture() {
  const levelId = "story";
  const outline = [[0,0],[3000,0],[3000,3000],[0,3000]].map(([x,y]) => ({x,y}));
  const elements = [
    {kind:"level",id:levelId,name:"Level",elevationMm:0},
    {kind:"space",id:"occupied",name:"Study",number:"A",levelId,origin:{kind:"drawn"},
      bounds:{kind:"outline",outline},ceilingHeightMm:2500,slabToSlabMm:2500},
    {kind:"ceiling",id:"lid",levelId,outline,form:"flat",heightMm:2500},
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
const spec = {caseId:"design",spaceId:"occupied",maxCellM:1,start:0,intervals:2,substeps:900};
const plan = {status:"review",spec,revision:1,originM:[0,0,0],dimensionsM:[3,3,2.5],
  counts:[15,15,15],cells:3375,review:[]};
const binding = () => ({model:fixture(),caseId:spec.caseId,spaceId:spec.spaceId,epJSON:{Zone:{Study:{}}}});

test("ignore script advice and require an independent current approval",async () => {
  const current = binding;
  const review = receipt => {
    assert.equal(receipt.review,undefined);
    return "different";
  };
  const job = reviewedExchange({...plan,review:["approved"]},{current,review});
  assert.equal((await job.done).status,"declined");
  for (const invalid of [{approved:true},{cells:42},{originM:[1,0,0]},{spec:{...spec,substeps:1001}},
    {spec:{...spec,caseId:"other"}},{spec:{...spec,weather:"unsafe"}}]) {
    assert.throws(() => reviewedExchange({...plan,...invalid},{current,review}));
  }
  const cancelled = reviewedExchange(plan,{current,review},AbortSignal.abort());
  assert.equal((await cancelled.done).status,"cancelled");
});

test("label the study deadline separately from cancellation and never commit a late success",async t=>{
  const clock = new AbortController();
  t.mock.method(AbortSignal,"timeout",ms=>{
    assert.equal(ms,1800000);
    return clock.signal;
  });
  const job = reviewedJob(()=>({fingerprint:"approved"}),()=>"approved",()=>{
    clock.abort();
    return {qualified:true};
  },new AbortController().signal);
  const record = await job.done;
  assert.equal(record.status,"failed");
  assert.equal(record.failureCode,"study-timeout");
  assert.equal(record.result,undefined);
});

test("withdraw approval on revision, case, weather, access or model changes",async () => {
  for (const update of [b => b.model.revision++, b => b.model.modelId="other",
    b => b.epJSON.Zone.Study.multiplier=2, b => b.epw="updated", b => delete b.model]) {
    const data = binding();
    const job = reviewedExchange(plan,{current:() => data,review:receipt => {
      update(data);
      return receipt.fingerprint;
    }});
    assert.deepEqual(await job.done,{status:"stale"});
    assert.deepEqual(job.read(),{status:"stale"});
  }
});

test("only the approved host binding can select live HVAC nodes",async () => {
  const active = {...plan,spec:{...spec,withTerminals:true}};
  const liveHVAC = {supplyNode:"In",returnNode:"Out"};
  const terminals = [
    {id:"s",kind:"supply",patch:"zMax",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s:0.01,temperatureK:294},
    {id:"r",kind:"return",patch:"zMin",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s:0.01},
  ];
  const current = () => ({...binding(),terminals,liveHVAC});
  assert.throws(() => reviewedExchange({...active,liveHVAC},{current}));
  assert.throws(() => reviewedExchange(plan,{current:() => ({...binding(),liveHVAC})}));
  let shown;
  const job = reviewedExchange(active,{current,review:receipt => {
    shown = receipt;
    liveHVAC.returnNode = "Changed";
    return receipt.fingerprint;
  }});
  assert.deepEqual(await job.done,{status:"stale"});
  assert.equal(shown.liveHVAC.returnNode,"Out");
  assert.equal(shown.protocol.version,3);
});

test("review the exact host-selected probes and revoke when a seat moves",async () => {
  const data = binding();
  const current = () => data;
  const seat = {id:"window",localM:[1,1,0.6]};
  data.occupied = {seats:[seat]};
  assert.throws(() => reviewedExchange({...plan,occupied:data.occupied},{current}));
  const job = reviewedExchange(plan,{current,review:receipt => {
    assert.deepEqual(receipt.occupied,[seat]);
    seat.localM[2] = 1.1;
    return receipt.fingerprint;
  }});
  assert.deepEqual(await job.done,{status:"stale"});
});

test("only matching host and plan requests can review radiation, then recheck the assumptions",async () => {
  const request = {...plan,spec:{...spec,withRadiation:true}};
  const data = {...binding(),radiation:{clothingSurfaceK:306}};
  const current = () => data;
  assert.throws(() => reviewedExchange(request,{current:binding}),/radiation request/);
  assert.throws(() => reviewedExchange(plan,{current}),/radiation request/);
  assert.throws(() => reviewedExchange({...request,radiation:data.radiation},{current}));
  let shown;
  const job = reviewedExchange(request,{current,review:receipt => {
    shown = receipt.radiation;
    data.radiation.clothingSurfaceK++;
    return receipt.fingerprint;
  }});
  assert.deepEqual(await job.done,{status:"stale"});
  assert.equal(shown.clothingSurfaceK,306);
  assert.match(shown.weighting,/12.1/);
  assert.match(shown.enclosure,/grilles/);
});

test("completion access rechecks authorization even after a previous read",async () => {
  const data = binding();
  const job = reviewedExchange(plan,{current:() => data,review:() => "decline"});
  assert.equal((await job.done).status,"declined");
  delete data.model;
  assert.deepEqual(await job.done,{status:"stale"});
  assert.deepEqual(job.read(),{status:"stale"});
});

test("access revocation also withdraws a pending human review",async () => {
  const data = binding();
  let pending;
  const job = reviewedExchange(plan,{current:() => data,review:(_,signal) => {
    pending = signal;
    return new Promise(resolve => signal.addEventListener("abort",() => resolve("cancelled"),{once:true}));
  }});
  assert.equal(pending.aborted,false);
  delete data.model;
  assert.deepEqual(job.read(),{status:"stale"});
  assert.equal(pending.aborted,true);
  assert.deepEqual(await job.done,{status:"stale"});
});

test("opposing face changes cannot hide behind zero net heat",() => {
  const study = q => ({steps:[{stepId:"A",durationS:60,
    air:{meanK:300,energyJ:{xMin:q,xMax:-q,yMin:0,yMax:0,zMin:0,zMax:0}},
    envelope:{airK:300,faces:Object.fromEntries(["xMin","xMax","yMin","yMax","zMin","zMax"]
      .map(p => [p,{temperatureK:300}]))}}]});
  const [comparison] = sensitivity(study(40),study(50));
  assert.equal(comparison.heatFraction,0.2);
  assert.deepEqual(comparison.faceDeltaJ,{xMin:10,xMax:-10,yMin:0,yMax:0,zMin:0,zMax:0});
  assert.throws(() => sensitivity(study(40),study(NaN)));
});

test("check heat and mass at each port even when the room totals match",()=>{
  const energyJ = {xMin:0,xMax:0,yMin:0,yMax:0,zMin:0,zMax:0};
  const faces = Object.fromEntries(Object.keys(energyJ).map(p=>[p,{temperatureK:300}]));
  function study(q,mass=1) {
    const records = [
      {id:"s",kind:"supply",patch:"zMax",areaM2:1,massKg:-mass,heatJ:q},
      {id:"r",kind:"return",patch:"zMax",areaM2:1,massKg:mass,heatJ:-q},
      {id:"window",kind:"opening",patch:"xMax",areaM2:2,massKg:0,heatJ:0},
    ];
    return {steps:[{stepId:"A",durationS:60,air:{meanK:300,energyJ,
      ventilation:{netJ:0,openingJ:0,records}},envelope:{airK:300,faces}}]};
  }
  const base = study(100);
  const diagnostics = roomDiagnostics([study(80),base,base]);
  assert.equal(diagnostics.mesh[0].terminalFraction,0.2);
  assert.equal(roomConverged(diagnostics),false);
  assert.equal(roomConverged(roomDiagnostics([base,study(100,0.94),base])),false);
  assert.equal(roomConverged(roomDiagnostics([base,study(99),base])),true);
  // Tiny signals near shutdown use 0.05 W and 0.00001 kg/s scales.
  assert.equal(roomConverged(roomDiagnostics([study(0,0),study(0.1,1e-5),study(0,0)])),true);
  for (const alter of [rows=>rows.pop(),rows=>rows.reverse(),rows=>rows[1].id="s",
    rows=>rows[1].heatJ=NaN,rows=>rows[1].massKg=NaN,rows=>rows[1].areaM2=2]) {
    const invalid = study(100);
    alter(invalid.steps[0].air.ventilation.records);
    assert.throws(()=>sensitivity(base,invalid),/terminal/i);
  }
});

test("reference cavity, occupied room and post-run revocation", {skip:process.env.RUN_ROOM_REFINEMENT !== "1"}, async () => {
  const data = binding();
  data.epJSON = JSON.parse(execFileSync("python3",["-B","-c",
    "from test_energyplus_exchange import room; import json; print(json.dumps(room()))"],
  {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
  data.radiation = {clothingSurfaceK:306};
  const request = {...plan,spec:{...spec,withRadiation:true}};
  const job = reviewedExchange(request,{current:() => data,review:r => r.fingerprint});
  const {status,result,reason} = await job.done;
  assert.equal(status,"complete",reason);
  console.log(result.diagnostics ?? result.reason);
  assert.equal(result.mode,"two-way",result.reason);
  assert.equal(result.qualified,true);
  assert.equal(result.steps.length,spec.intervals);
  assert.equal(result.ledger.intervals.length,spec.intervals);
  for (const [i,row] of result.ledger.intervals.entries()) {
    const {occupied} = result.steps[i].air;
    const estimates = result.radiation.intervals[i];
    assert.equal(estimates.stepId,row.stepId);
    assert.equal(estimates.samples.length,36);
    assert.ok(estimates.samples.every((s,j) => s.id === occupied[j].id &&
      Number.isFinite(s.operativeC) && s.speedMps === occupied[j].speedMps));
    assert.equal(occupied.length,36);
    assert.deepEqual(occupied[0].positionM,[0.5,0.5,0.1]);
    assert.deepEqual(occupied[0].cell,[6,6,5]);
    assert.ok(occupied.some(s => s.speedMps > 0));
    assert.ok(occupied.every(s => s.airK >= 260 && s.airK <= 340 &&
      s.speedMps === Math.hypot(...s.velocityMps) && !("operativeC" in s)));
    assert.equal(row.gainsJ,result.steps[i].appliedGainsJ);
    assert.equal(new Set(row.faces.map(f => f.id)).size,6);
    assert.ok(Math.abs(row.unexplainedJ+result.steps[i].air.residualJ)<=1e-5);
  }
  data.model.revision++;
  assert.deepEqual(job.read(),{status:"stale"});
  assert.deepEqual(await job.done,{status:"stale"});
});

test("a terminal run requires explicit intent and a fresh host-owned flow schedule",async () => {
  const active = {...plan,spec:{...spec,withTerminals:true}};
  const data = {...binding(),terminals:[
    {id:"s",kind:"supply",patch:"zMax",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s:0.01,temperatureK:294},
    {id:"r",kind:"return",patch:"zMin",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s:0.01},
  ]};
  const current = () => data;
  assert.throws(()=>reviewedExchange(plan,{current}),/Terminal mode/);
  assert.throws(()=>reviewedExchange(active,{current:binding}),/Terminal mode/);
  assert.throws(()=>reviewedExchange({...active,terminals:data.terminals},{current}));
  let shown;
  const job = reviewedExchange(active,{current,review:receipt => {
    shown = receipt;
    data.terminals[0].temperatureK++;
    return receipt.fingerprint;
  }});
  assert.deepEqual(await job.done,{status:"stale"});
  assert.equal(shown.terminals[0].temperatureK,294);
  assert.match(shown.protocol.scope,/balanced/);
  data.terminals[0].fromM[0] = 0.93;
  assert.throws(()=>reviewedExchange(active,{current}),/Align/);
});

test("recheck jet evidence and the live connector before starting the reviewed job",async () => {
  const active = {...plan,spec:{...spec,withTerminals:true}};
  const flowM3s = qty("flow_air",100,"cfm");
  const data = {...binding(),terminals:[
    {id:"s",kind:"supply",patch:"zMax",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s,temperatureK:294},
    {id:"r",kind:"return",patch:"zMin",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s},
  ],jets:[{
    profile:{elementId:"unit",typeId:"type",connectorId:"neck",manufacturer:"Test",product:"Synthetic",source:"A",
      minM3s:0.01,maxM3s:0.1,jets:[{fraction:1,localDirection:[0,0,-1],effectiveAreaM2:0.92**2}]},
    rotationDeg:0,observationSource:"B",outlets:[{portId:"s",turbulenceIntensity:0.05,lengthScaleM:0.05,
      observations:[{distanceM:0.5,axialMps:0.04},{distanceM:1.5,axialMps:0.03}]}],
  }]};
  const {elements} = data.model;
  const base = {version:1,authoredRev:{}};
  const neck = {id:"neck",domain:"duct",systemKind:"supply_air",position:[0,0,100],direction:[0,0,1],
    shape:"round",diameter:200,flow:100};
  elements.type = {...base,id:"type",kind:"part_type",definition:{category:"air_terminal",typeParams:[],
    typeValues:{},instanceParams:[],geometry:[],connectors:[neck]}};
  elements.unit = {...base,id:"unit",kind:"part",typeId:"type",levelId:"story",position:{x:1500,y:1500},
    offsetMm:2500,rotationDeg:0,values:{}};
  const current = () => data;
  const job = reviewedExchange(active,{current,review:receipt => {
    assert.equal(receipt.protocol.jetTolerance,0.2);
    assert.equal(receipt.jets[0].observationSource,"B");
    data.jets[0].observationSource = "C";
    return receipt.fingerprint;
  }});
  assert.equal((await job.done).status,"stale");
  assert.throws(() => reviewedExchange({...active,jets:data.jets},{current}));
  const dynamic = {...active,spec:{...active.spec,withLiveJets:true}};
  assert.throws(() => reviewedExchange(dynamic,{current}),/Live jet mode/);
  data.liveHVAC = {supplyNode:"Supply",returnNode:"Return"};
  assert.throws(() => reviewedExchange(active,{current}),/Live jet mode/);
  assert.throws(() => reviewedExchange(dynamic,{current}),/fixed-flow/);
  const row = {turbulenceIntensity:0.1,lengthScaleM:0.02};
  const operatingPoints = [
    {...row,flowM3s:0.03,observations:[{distanceM:0.5,axialMps:0.02},{distanceM:1.5,axialMps:0.01}]},
    {...row,flowM3s:0.06,observations:[{distanceM:0.5,axialMps:0.05},{distanceM:1.5,axialMps:0.03}]},
  ];
  data.jets[0].outlets = [{portId:"s",operatingPoints}];
  const live = reviewedExchange(dynamic,{current,review:receipt => {
    assert.equal(receipt.protocol.version,5);
    assert.match(receipt.protocol.hvac,/convergence/);
    assert.deepEqual(receipt.jets[0].outlets[0].operatingPoints,operatingPoints);
    operatingPoints[1].observations[0].axialMps = 0.055;
    return receipt.fingerprint;
  }});
  assert.equal((await live.done).status,"stale");
  neck.flow = 120;
  assert.throws(() => reviewedExchange(dynamic,{current}),/Match each diffuser/);
});

test("review the host outdoor air schedule and invalidate that approval after an edit",async () => {
  const request = {...plan,spec:{...spec,withTerminals:true,withOutdoorAir:true}};
  const data = {...binding(),liveHVAC:{supplyNode:"Supply",returnNode:"Return",outdoorNode:"Intake"},terminals:[
    {id:"s",kind:"supply",patch:"zMax",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s:0.01,temperatureK:294},
    {id:"r",kind:"return",patch:"zMin",fromM:[1.04,1.04],toM:[1.96,1.96],flowM3s:0.01},
  ]};
  Object.assign(data.epJSON,{
    "ZoneHVAC:IdealLoadsAirSystem":{Fan:{zone_supply_air_node_name:"Supply",
      outdoor_air_inlet_node_name:"Intake",design_specification_outdoor_air_object_name:"Vent"}},
    "OutdoorAir:Node":{Intake:{}},
    "DesignSpecification:OutdoorAir":{Vent:{outdoor_air_method:"Flow/Zone",outdoor_air_flow_per_zone:0.004,
      outdoor_air_schedule_name:"Fresh"}},
    "Schedule:Constant":{Fresh:{hourly_value:0.5}},
  });
  const current = () => data;
  assert.throws(() => reviewedExchange({...request,spec:{...spec,withTerminals:true}},{current}),/Outdoor air/);
  assert.throws(() => reviewedExchange({...request,spec:{...request.spec,outdoorNode:"Other"}},{current}));
  let shown;
  const job = reviewedExchange(request,{current,review:receipt => {
    shown = receipt.protocol.outdoorAir;
    data.epJSON["Schedule:Constant"].Fresh.hourly_value = 0.8;
    return receipt.fingerprint;
  }});
  assert.deepEqual(await job.done,{status:"stale"});
  assert.equal(shown.schedule.hourly_value,0.5);
  assert.equal(shown.intake,"Intake");
});

test("a field export requires a matching host grant, bounded cadence and current authorization",async ()=>{
  const request = {...plan,spec:{...spec,playbackFrames:6}};
  const data = binding();
  const current = ()=>data;
  assert.throws(()=>reviewedExchange(request,{current}),/field export/);
  data.playbackFrames=6;
  assert.throws(()=>reviewedExchange(plan,{current}),/field export/);
  assert.throws(()=>reviewedExchange({...request,spec:{...request.spec,intervals:48}},{current}),/frames/);
  data.playbackFrames=7;
  assert.throws(()=>reviewedExchange({...request,spec:{...spec,playbackFrames:7}},{current}),/frames/);
  data.playbackFrames=6;
  const job = reviewedExchange(request,{current,review:r=>{
    assert.equal(r.playback.frames,12);
    assert.equal(r.playback.samples,40500);
    data.playbackFrames=undefined;
    return r.fingerprint;
  }});
  assert.deepEqual(await job.done,{status:"stale"});
});

test("adaptive stepping binds the host policy and cannot reuse fixed-step approval",async () => {
  const current = binding;
  let fixed;
  const original = reviewedExchange(plan,{current,review:r=>{ fixed = r; return null; }});
  assert.equal((await original.done).status,"declined");
  assert.equal(fixed.timeControl,undefined);
  const active = {...plan,spec:{...spec,adaptiveTimeStep:true}};
  let shown;
  const job = reviewedExchange(active,{current,review:r=>{ shown = r; return fixed.fingerprint; }});
  assert.equal((await job.done).status,"declined");
  assert.notEqual(shown.fingerprint,fixed.fingerprint);
  assert.equal(shown.timeControl.requested,spec.substeps);
  assert.equal(shown.timeControl.refinedLimit,2000);
  assert.equal(shown.timeControl.maxCo,0.5);
  assert.equal(shown.timeControl.trialsPerInterval,12);
  for (const invalid of [{adaptiveTimeStep:"yes"},{maxCo:2},{timeControl:{trialsPerInterval:50}}]) {
    assert.throws(()=>reviewedExchange({...active,spec:{...active.spec,...invalid}},{current}));
  }
});
