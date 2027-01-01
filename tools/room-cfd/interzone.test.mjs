// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { localInterzone } from "./interzone-review.mjs";
import { reviewedInterzone } from "./reviewed-interzone.mjs";
import { solveInterzone, transferLinks } from "./interzone-window.mjs";

function fixture(count=2) {
  const levelId = "story";
  const elements = [{kind:"level",id:levelId,name:"Level",elevationMm:0}];
  const model = {modelId:"test",revision:1,settings:DEFAULT_SETTINGS,connections:[],elements:{}};
  const plans = [], bindings = [];
  for (let i=0;i<count;i++) {
    const spaceId = "room"+i, caseId = "case"+i;
    const outline = [[0,0],[3000,0],[3000,3000],[0,3000]].map(([x,y])=>({x:x+i*5000,y}));
    elements.push(
      {kind:"space",id:spaceId,name:"Study",number:String(i),levelId,origin:{kind:"drawn"},
        bounds:{kind:"outline",outline},ceilingHeightMm:2500,slabToSlabMm:2500},
      {kind:"ceiling",id:spaceId+"lid",levelId,outline,form:"flat",heightMm:2500},
      ...outline.map((start,j) => {
        const end = outline[(j+1)%4];
        return {kind:"wall",id:spaceId+"side"+j,partition:{level:"Level",zone:"Z",discipline:"architecture"},
          placement:{kind:"line",levelId,start,end,startOffsetMm:0,endOffsetMm:0,lateral:"center",vertical:"bottom"},
          start,end,height:2500,thickness:200,wallType:"Exterior"};
      }));
    const spec = {caseId,spaceId,maxCellM:1,start:0,intervals:1,substeps:600,withTerminals:true};
    plans.push({status:"review",spec,revision:1,originM:[5*i,0,0],dimensionsM:[3,3,2.5],
      counts:[15,15,15],cells:3375,review:[]});
    const terminals = [
      {id:"S",kind:"supply",patch:"xMin",fromM:[1.04,0.873333333333],toM:[1.96,1.62666666667],flowM3s:0.006,temperatureK:293},
      {id:"R",kind:"return",patch:"xMax",fromM:[1.04,0.873333333333],toM:[1.96,1.62666666667],flowM3s:0.006},
    ];
    bindings.push({spaceId,caseId,model,terminals,epJSON:{Zone:{Study:{}}}});
  }
  model.elements = Object.fromEntries(elements.map(e=>[e.id,{version:1,authoredRev:{},...e}]));
  return {plan:{status:"review",plans},bindings};
}

function exportsForRooms(a=1,b=0.65) {
  return JSON.parse(execFileSync("python3",["-B","-c",
    "from test_energyplus_exchange import room; import json,sys; print(json.dumps([room(occupants=float(v)) for v in sys.argv[1:]]))",
    String(a),String(b)],{cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
}

test("bind the entire ordered loop to one review and withdraw every room together",async () => {
  const {plan,bindings} = fixture(4);
  const current = () => bindings;
  let shown;
  const job = reviewedInterzone(plan,{current,review:receipt => {
    shown = receipt;
    bindings[3].terminals[0].temperatureK++;
    return receipt.fingerprint;
  }});
  assert.deepEqual(await job.done,{status:"stale"});
  assert.deepEqual(shown.route.map(r=>[r.from,r.to]),[
    ["room0","room1"],["room1","room2"],["room2","room3"],["room3","room0"]]);
  assert.equal(shown.rooms[3].terminals[0].temperatureK,293);
  const denied = reviewedInterzone(plan,{current,review:r=>r.rooms[0].fingerprint});
  assert.deepEqual(await denied.done,{status:"declined"});
  bindings.pop();
  assert.deepEqual(denied.read(),{status:"stale"});
});

test("refuse a bad plan, mismatched clock, duplicate space or incompatible terminal before review",() => {
  for (const change of [
    (p,b)=>b.reverse(), (p,b)=>b[1].model={...b[1].model,modelId:"other"},
    (p,b)=>b[1].terminals.forEach(t=>{t.flowM3s*=2;}),
    (p,b)=>b[1].terminals[1].kind="exhaust", (p,b)=>b[1].epw="different",
    (p,b)=>b[1].epJSON.Timestep={Clock:{number_of_timesteps_per_hour:10}},
    p=>p.plans[0].spec.adaptiveTimeStep=true,
    p=>p.plans[0].spec.intervals++,p=>p.approved=true,p=>p.plans[1].spec.withTerminals=false,
    (p,b)=>{p.plans[1]=p.plans[0];b[1]=b[0];},
  ]) {
    const {plan,bindings} = fixture();
    change(plan,bindings);
    assert.throws(()=>reviewedInterzone(plan,{current:()=>bindings,review:()=>null}));
  }
  for (const n of [1,5]) {
    const {plan,bindings} = fixture(n);
    assert.throws(()=>reviewedInterzone(plan,{current:()=>bindings,review:()=>null}));
  }
});

test("withdraw a pending group review when one authorization disappears",async () => {
  const {plan,bindings} = fixture(3);
  let aborted = false;
  const job = reviewedInterzone(plan,{current:()=>bindings,review:(_,signal) =>
    new Promise(resolve=>signal.addEventListener("abort",()=>{aborted=true;resolve(null);})),
  });
  delete bindings[1].model;
  assert.deepEqual(job.read(),{status:"stale"});
  assert.ok(aborted);
  assert.deepEqual(await job.done,{status:"stale"});
});

test("a pipe cannot approve the ordered operator files",{skip:!!process.stdin.isTTY},async t => {
  const {plan,bindings} = fixture();
  const dir = mkdtempSync(join(tmpdir(),"loop-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"plan.json");
  writeFileSync(path,JSON.stringify(plan));
  const files = bindings.map(({model,caseId,spaceId,epJSON,terminals}) => {
    const file = join(dir,spaceId+".json");
    const source = {modelId:model.modelId,revision:model.revision,spaceId,caseId,zone:"Study"};
    writeFileSync(file,JSON.stringify({source,model,epJSON,terminals}));
    return file;
  });
  assert.equal((await localInterzone(path,files)).status,"failed");
  await assert.rejects(localInterzone(path,files.reverse()),/authorized/);
});

test("opposing link errors stay visible and include diffusive heat",() => {
  const {plan,bindings} = fixture();
  const rooms = plan.plans.map((p,i)=>({...p,terminals:bindings[i].terminals}));
  const air = [0,1].map(i=>({ventilation:{records:[
    {id:"R",kind:"return",massKg:1,temperatureK:293.15,heatJ:0},
    {id:"S",kind:"supply",massKg:-1,temperatureK:293.15,advectiveJ:0,heatJ:i ? 1 : -1},
  ]}}));
  const links = transferLinks(rooms,air,60);
  assert.deepEqual(links.map(l=>l.residualJ),[1,-1]);
  assert.equal(links[0].nextK,293.15-1/1005);
  air[0].ventilation.records[0].massKg *= 0.9;
  assert.throws(()=>transferLinks(rooms,air,60),/mass/);
});

const native = process.env.RUN_ENERGYPLUS && process.env.WM_PROJECT_VERSION==="14";

test("exchange two native checkpoints and refuse delivery after either room fails",{skip:!native},async () => {
  const terminals = [
    {id:"S",kind:"supply",patch:"xMin",fromM:[1,1],toM:[2,1.5],flowM3s:0.01,temperatureK:293},
    {id:"R",kind:"return",patch:"xMax",fromM:[1,1],toM:[2,1.5],flowM3s:0.01},
  ];
  const inputs = exportsForRooms().map((epJSON,i)=>({epJSON,terminals,originM:[i*5,0,0],dimensionsM:[3,3,2.5],
    spec:{spaceId:"room"+i,caseId:"study",maxCellM:0.5,layers:0,intervals:2,start:0,substeps:120,withTerminals:true}}));
  const result = await solveInterzone(inputs);
  assert.equal(result.mode,"two-way",result.reason);
  assert.equal(result.qualified,false);
  assert.equal(result.intervals.length,2);
  for (const [i,{links,linkHistory}] of result.intervals.entries()) {
    assert.ok(Math.abs(linkHistory[0][0].residualJ)>0.1);
    for (const link of links) {
      assert.ok(Math.abs(link.massKg-1.2*0.01*60)<1e-6);
      assert.ok(Math.abs(link.sentJ-link.receivedJ)<=0.0006);
    }
    const [hot,cold] = result.rooms.map(room=>room.steps[i]);
    assert.equal(hot.air.start,60*i);
    assert.equal(cold.air.end,60*(i+1));
    assert.ok(hot.envelope.terminalW<-1 && cold.envelope.terminalW>1);
    assert.ok(Math.abs(hot.envelope.terminalW+cold.envelope.terminalW)<=2e-5);
    assert.ok(Math.abs(hot.envelope.terminalW-hot.air.ventilation.netJ/60)<1e-6);
  }
  // A terminal on the second room misses a mesh line.
  inputs[1].terminals = structuredClone(terminals);
  inputs[1].terminals[1].fromM[0]+=0.01;
  const failed = await solveInterzone(inputs);
  assert.equal(failed.mode,"one-way");
  assert.deepEqual(failed.parent,result.parent);
  assert.equal(failed.rooms,undefined);
  assert.equal(failed.intervals,undefined);
});

test("full cavity, paired grids, halved timestep and shared ledger",
  {skip:process.env.RUN_INTERZONE_REFINEMENT!=="1"},async () => {
    const {plan,bindings} = fixture();
    const models = exportsForRooms(0.2,0.1);
    for (const [i,model] of models.entries()) {
      for (const panel of Object.values(model["BuildingSurface:Detailed"])) panel.outside_boundary_condition="Ground";
      bindings[i].epJSON = model;
    }
    const job = reviewedInterzone(plan,{current:()=>bindings,review:receipt=>receipt.fingerprint});
    const record = await job.done;
    assert.equal(record.status,"complete",record.reason);
    assert.equal(record.result.mode,"two-way",record.result.reason);
    assert.equal(record.result.qualified,true);
    assert.ok(Math.abs(record.result.balance[0].transferredJ)<=0.0012);
    bindings.pop();
    assert.deepEqual(job.read(),{status:"stale"});
  });
