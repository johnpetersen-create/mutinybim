// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { roomFieldBinding } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";
import { readRoomField, roomFieldGrid } from "../../packages/bim-pack-thermal/src/room-field.ts";
import { viewerFile } from "./room-review.mjs";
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
      width:1000,height:2000,position:{x:1500,y:3000*i},values:{"opening.sill_mm":0},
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

const frame = {temperaturesK:[290,291,292,293],velocitiesMps:[[1,0,0],[0,1,0],[0,0,1],[3,4,0]]};
const playback = {modelId:"test",revision:1,spaceId:"occupied",caseId:"design",originM:[0,0,0],
  widths:[[0.5,2.5],[3],[1,1.5]],occupied:[{id:"seat",positionM:[0.5,1,1]}],
  frames:[{...frame,endS:3},{...frame,endS:12}]};
const record = {status:"complete",fingerprint:"private",result:{mode:"two-way",qualified:true,playback}};

test("host releases only the graded field and reads the same room in project coordinates",()=>{
  const text = viewerFile(record,site());
  assert.doesNotMatch(text,/private|authoredRev|epJSON/);
  const data = readRoomField(JSON.parse(text),f=>roomFieldBinding(site(),f));
  const grid = roomFieldGrid(data);
  assert.equal(grid.probes[0].cell,3);
  assert.equal(grid.peak,5);
  const arrows = grid.arrows(data.frames[0],false);
  assert.deepEqual(arrows[0].centerMm,[250,1500,500]);
  assert.deepEqual(arrows[3].centerMm,[1750,1500,1750]);
  assert.deepEqual(arrows[3].direction,[3,4,0]);
  assert.notEqual(arrows[2].color,grid.arrows(data.frames[0],true)[2].color);
});

test("do not export failed runs or display stale, malformed or shifted fields",()=>{
  for (const r of [{status:"stale"},{...record,result:{...record.result,mode:"one-way"}},
    {...record,result:{...record.result,qualified:false}}]) assert.throws(()=>viewerFile(r,site()));
  const model = site();
  const file = JSON.parse(viewerFile(record,model));
  const open = input=>readRoomField(input,f=>roomFieldBinding(model,f));
  for (const change of [{modelId:"other"},{revision:2},{originM:[1,0,0]},{spaceId:"unknown"},
    {widths:[[1,1],[3],[1,1.5]]},{frames:[playback.frames[0],playback.frames[0]]}]) {
    assert.throws(()=>open({...file,playback:{...file.playback,...change}}));
  }
  assert.throws(()=>open({...file,binding:"different"}));
  assert.throws(()=>open({...file,epJSON:{}}));
  model.elements.occupied.version++;
  assert.throws(()=>open(file),/geometry changed/);
});

test("published fields are readable only for the exact saved model copy and revision",async t=>{
  const { mkdtemp, readdir, rm, writeFile, symlink, rename } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { publishRoomField, releasedRoomField } = await import("../../packages/bim-editor/demo/room-field-store.ts");
  const root = await mkdtemp(join(tmpdir(),"test-room-fields-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const model = site(), text = viewerFile(record,model);
  const read = (m=model,key="test")=>releasedRoomField(m,key,root);
  assert.equal(await read(),null);
  await publishRoomField(root,text);
  assert.deepEqual(JSON.parse(await read()),JSON.parse(text));
  assert.equal(await read(model,"test~copy"),null);
  assert.equal(await read({...model,revision:2}),null);
  const changed = site();
  changed.elements.occupied.ceilingHeightMm = 2230;
  assert.equal(await read(changed),null);
  const path = join(root,(await readdir(root))[0]);
  await rename(path,path+".bak");
  await symlink(path+".bak",path);
  assert.equal(await read(),null);
  await publishRoomField(root,text);
  await writeFile(path,"{}");
  assert.equal(await read(),null);
  await assert.rejects(publishRoomField(root,"{}"));
});
