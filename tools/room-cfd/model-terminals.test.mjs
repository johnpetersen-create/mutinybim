// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { mechanicalStarterTypes } from "../../packages/bim-pack-mechanical/src/library/mechanical.ts";
import { roomTerminals, roomTerminalsRead } from "../../packages/bim-pack-mechanical/src/airflow/room-terminals.ts";
import { roomSnapshot, reviewedExchange } from "./reviewed-exchange.mjs";
import { patches,thermalRoom } from "./thermal-foam.mjs";

const spec = {spaceId:"study",caseId:"winter",maxCellM:0.25,intervals:1,start:0,substeps:250,
  withTerminals:true,withModelTerminals:true};
const plan = {status:"review",spec,revision:1,originM:[10,-3,3.5],dimensionsM:[3,3,2.5],
  counts:[24,24,22],cells:12672,review:[]};

function fixture() {
  const levelId = "l2";
  const outline = [[0,0],[3000,0],[3000,3000],[0,3000]].map(([x,y]) => ({x:10000+x,y:y-3000}));
  const elements = [
    {kind:"level",id:levelId,name:"Level",elevationMm:3500},
    {kind:"space",id:"study",name:"Study",number:"A",levelId,origin:{kind:"drawn"},
      bounds:{kind:"outline",outline},ceilingHeightMm:2500,slabToSlabMm:2500},
    {kind:"ceiling",id:"lid",levelId,outline,form:"flat",heightMm:2500},
    ...outline.map((start,i) => {
      const end = outline[(i+1)%4];
      return {kind:"wall",id:"side"+i,partition:{level:"Level",zone:"Z",discipline:"architecture"},
        placement:{kind:"line",levelId,start,end,startOffsetMm:0,endOffsetMm:0,lateral:"center",vertical:"bottom"},
        start,end,height:2500,thickness:200,wallType:"Exterior"};
    }),
  ];
  const library = mechanicalStarterTypes("test");
  for (const [id,name,airflow,x] of [["S","supply-diffuser-24",20,745],["R","return-grille-24",12,2245],["E","exhaust-grille-12",8,1495]]) {
    const typeId = "builtin:"+name+"@1";
    elements.push({kind:"part_type",id:typeId,definition:library.find(p=>p.id===typeId).definition});
    elements.push({kind:"part",id,typeId,levelId,position:{x:10000+x,y:-1505},rotationDeg:90,offsetMm:2500,values:{airflow}});
  }
  const model = {modelId:"synthetic",revision:1,settings:DEFAULT_SETTINGS,connections:[],
    elements:Object.fromEntries(elements.map(e => [e.id,{version:1,authoredRev:{},...e}]))};
  return {model,spaceId:"study",caseId:"winter",epJSON:{Zone:{Study:{}}},
    modelTerminals:[{id:"R",clearSizeM:[0.25,0.25]},{id:"S",clearSizeM:[0.25,0.25],temperatureK:293},{id:"E",clearSizeM:[0.25,0.25]}]};
}

test("map all three placed services and keep the protected clear areas separate from the model plates",()=>{
  const data = fixture();
  const before = JSON.stringify(data);
  const {model} = data;
  assert.match(roomTerminalsRead.run(model,spec,{complete:false}).refused,/complete/);
  const preflight = roomTerminalsRead.run(model,{spaceId:spec.spaceId},{complete:true});
  const receipt = roomSnapshot(plan,()=>data);
  assert.deepEqual(preflight.mapping.faces,receipt.modelTerminalFaces);
  assert.equal(JSON.stringify(data),before);
  const ports = receipt.terminals;
  assert.deepEqual(ports.map(p=>[p.id,p.kind,p.patch]),[["E","exhaust","zMax"],["R","return","zMax"],["S","supply","zMax"]]);
  assert.ok(Math.abs(ports[2].flowM3s-20*0.028316846592/60)<1e-12);
  assert.ok(Math.abs(ports[2].fromM[0]-0.62)<1e-10 && Math.abs(ports[2].toM[1]-1.62)<1e-10);
  assert.equal(ports[2].temperatureK,293);
  assert.ok(Math.abs(receipt.modelTerminalFaces[2].fromM[0]-0.4402)<1e-9);
});

test("reject ambiguous, unbalanced or incomplete project bindings and unsupported geometry",()=>{
  for (const change of [
    d=>d.modelTerminals.pop(), d=>d.modelTerminals[0].id="S", d=>d.modelTerminals[0].temperatureK=296,
    d=>d.modelTerminals[0].clearSizeM[1]=1,d=>d.modelTerminals[0].flowM3s=1,d=>d.terminals=[],
    d=>d.model.elements.R.rotationDeg=30,d=>d.model.elements.S.offsetMm=2400,d=>d.model.elements.R.values.airflow=0,
    d=>d.model.elements.S.values.airflow=19,d=>d.model.elements.S.position=d.model.elements.R.position,
    d=>d.model.elements.S.position.x=10005,d=>d.model.elements.S.deleted=true,
    d=>d.model.elements.another={...d.model.elements.study,id:"another"},
    d=>d.model.elements.point={kind:"terminal",id:"point",position:{x:11600,y:-1700},systemClass:"return"},
  ]) {
    const data=fixture();
    change(data);
    assert.throws(()=>roomSnapshot(plan,()=>data),String(change));
  }
  assert.throws(()=>roomSnapshot({...plan,spec:{...spec,withModelTerminals:false}},fixture));
  assert.throws(()=>reviewedExchange({...plan,modelTerminals:fixture().modelTerminals},{current:fixture}));
  const data = fixture();
  data.model.elements.next={...data.model.elements.S,id:"next",position:{x:20000,y:-1505}};
  assert.equal(roomTerminals(data.model,"study").mapping.faces.length,3);
});

test("changes to a type, a device or its clear area withdraw approval",async()=>{
  for (const change of [
    d=>d.model.elements.S.version++,d=>d.model.elements["builtin:return-grille-24@1"].version++,
    d=>d.model.elements.S.position.x+=5,d=>d.modelTerminals[1].temperatureK++,
    d=>d.modelTerminals[0].clearSizeM[0]-=0.01,
  ]) {
    const data=fixture();
    const job=reviewedExchange(plan,{current:()=>data,review:receipt=>{change(data);return receipt.fingerprint;}});
    assert.deepEqual(await job.done,{status:"stale"});
  }
});

test("OpenFOAM measures flow through all three model-derived patches",{skip:process.env.WM_PROJECT_VERSION!=="14"},async()=>{
  const {terminals,dimensionsM}=roomSnapshot(plan,fixture);
  const room=await thermalRoom({terminals,dimensionsM,initialK:293,layers:6,fitTerminals:true,maxCellM:spec.maxCellM});
  try {
    const {ventilation}=await room.trial({durationS:1,steps:40,internalW:0,
      temperatureK:Object.fromEntries(patches.map(p=>[p,293]))});
    for (const [i,cfm] of [8,12,-20].entries()) {
      const record=ventilation.records[i];
      assert.equal(record.id,terminals[i].id);
      assert.ok(Math.abs(record.massKg-1.2*cfm*0.028316846592/60)<1e-8);
    }
  } finally {await room.dispose();}
});
