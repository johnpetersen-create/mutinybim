// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { domainFaces } from "./domain-faces.mjs";
import { domainGrid } from "./domain-grid.mjs";
import { domainProbes, occupiedPoints } from "./occupied-sampling.mjs";
import { thermalRoom } from "./thermal-foam.mjs";
import { fieldMesh } from "./field-plane.mjs";
import { projectPlayback } from "./project-playback.mjs";
import { solveWindow } from "./coupled-window.mjs";

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { roomSnapshot } from "./reviewed-exchange.mjs";
import { bimFixture } from "./bim-fixture.mjs";
import { planFromModel } from "./room-study-plan.mjs";

const dimensionsM = [3,3,2.5], originM = [0,0,0];
const footprintM = [[0,0],[3,0],[3,2],[1,2],[1,3],[0,3]];
const domain = {footprintM,cutsM:[[0,0.5,1,3],[0,1,1.5,2,3],[0,1,2.5]],
  obstructions:[{elementId:"cabinet",fromM:[0.5,1,0],toM:[1,1.5,1]}]};
const supply = {id:"S",kind:"supply",flowM3s:0.001,temperatureK:293,patch:"zMax",fromM:[0.5,0.5],toM:[1,1]};
const terminals = [supply,{id:"R",kind:"return",flowM3s:0.001,patch:"zMax",fromM:[2,1],toM:[2.5,1.5]}];

function shell(ring = footprintM) {
  const height = dimensionsM[2];
  const face = (surface_type,points)=>({surface_type,zone_name:"Study",construction_name:"slab",
    outside_boundary_condition:"Outdoors",sun_exposure:"NoSun",wind_exposure:"NoWind",
    vertices:points.map(([x,y,z])=>({vertex_x_coordinate:x,vertex_y_coordinate:y,vertex_z_coordinate:z}))});
  const surfaces = {bottom:face("Floor",[...ring].reverse().map(p=>[...p,0])),
    roof:face("Roof",ring.map(p=>[...p,height]))};
  ring.forEach((p,i)=>{
    const q = ring[(i+1)%ring.length];
    surfaces["Wall "+i] = face("Wall",[[...p,0],[...q,0],[...q,height],[...p,height]]);
  });
  return surfaces;
}

const mapping = domainFaces({"BuildingSurface:Detailed":shell()},domain,dimensionsM);
const grid = (ports=terminals)=>domainGrid(domain,dimensionsM,0.5,0,ports,true,mapping);

function splitSouth(left=1.17,right=left) {
  const surfaces = shell();
  const wall = surfaces["Wall 0"];
  const sub = (from,to)=>({...wall,vertices:wall.vertices.map(v=>({
    ...v,vertex_x_coordinate:v.vertex_x_coordinate===0 ? from : to,
  }))});
  surfaces["Wall 0"] = sub(0,left);
  surfaces["Wall 0 remainder"] = sub(right,3);
  return domainFaces({"BuildingSurface:Detailed":surfaces},domain,dimensionsM);
}

test("a compiler wall partition preserves both flux areas, cell identity and inlet depth",()=>{
  const side = [{...supply,patch:"yMin",fromM:[1,1],toM:[1.5,1.5]},terminals[1]];
  for (const layers of [0,4,6]) {
    const fitted = map=>domainGrid(domain,dimensionsM,0.5,layers,side,true,map);
    const plain = fitted(mapping), split = fitted(splitSouth());
    assert.deepEqual(split.activeCells,plain.activeCells);
    assert.deepEqual(split.volumes,plain.volumes);
    assert.deepEqual(split.ports,plain.ports);
    assert.ok(Math.abs(split.solidAreas.face2-(1.17*2.5-0.17*0.5))<1e-8);
    assert.ok(Math.abs(split.solidAreas.face8-(1.83*2.5-0.33*0.5))<1e-8);
  }
  for (const right of [1.16,1.18]) assert.throws(()=>splitSouth(1.17,right),/winding/);
});

test("six exterior walls and a floor cabinet leave 17.25 m³ and two fitted plates",()=>{
  // 7 m² x 2.5 m minus 0.5 m x 0.5 m x 1 m. Cells have 0.125 m³ each.
  const a = grid();
  assert.deepEqual(a.counts,[6,6,5]);
  assert.equal(a.activeCells.length,138);
  assert.equal(a.airVolumeM3,17.25);
  assert.equal(a.solidAreas.obstacle,2.25);
  assert.equal(a.solidAreas.face0,6.75);
  assert.equal(a.solidAreas.face1,6.5);
  const points = occupiedPoints(undefined,dimensionsM);
  const probes = domainProbes(points,a,originM,dimensionsM,false);
  assert.ok(probes.length>0 && probes.length<points.length);
  for (const {index,cell:[x,y,z]} of probes) assert.equal(a.activeCells[index],(6*z+y)*6+x);
  for (const localM of [[2,2.5,1],[0.75,1.25,0.5],[1,1.25,0.5]]) {
    assert.throws(()=>domainProbes([{id:"seat",localM}],a,originM,dimensionsM,true),/probe/);
  }
  assert.throws(()=>grid([{...supply,fromM:[2,2],toM:[2.5,2.5]},terminals[1]]),/outside/);
  assert.throws(()=>domainGrid(domain,dimensionsM,0.01,6,terminals,true,mapping),/50,000/);
});

const native = process.env.WM_PROJECT_VERSION==="14";
test("OpenFOAM retains two wall temperatures within one grid edge",{skip:!native},async ()=>{
  const map = splitSouth();
  const room = await thermalRoom({domain,mapping:map,dimensionsM,originM,initialK:293,maxCellM:0.5,
    occupied:[{id:"seat",localM:[1.25,1.25,0.75]}]});
  try {
    const temperatureK = Object.fromEntries(Object.keys(map.faces).map(k=>[k,k==="face2"?294:k==="face8"?292:293]));
    const trial = await room.trial({temperatureK,internalW:0,durationS:2,steps:4});
    assert.ok(trial.energyJ.face2>0 && trial.energyJ.face8<0);
    assert.ok(Math.abs(trial.residualJ)<0.1);
  } finally {
    await room.dispose();
  }
});

test("OpenFOAM runs on the fluid subsequence with no cabinet heat or ghost samples",{skip:!native},async ()=>{
  const room = await thermalRoom({domain,mapping,dimensionsM,originM,initialK:293,maxCellM:0.5,
    captureFrames:2,terminals,fitTerminals:true,occupied:[{id:"seat",localM:[1.25,1.25,0.75]}]});
  try {
    const temperatureK = Object.fromEntries(Object.keys(mapping.faces).map(k=>[k,k==="face4"?294:293]));
    const trial = await room.trial({temperatureK,internalW:10,durationS:2,steps:4});
    assert.ok(trial.energyJ.face4>0);
    assert.equal(Object.keys(trial.energyJ).length,8);
    assert.ok(Math.abs(trial.residualJ)<0.1);
    const frames = await room.capture(trial);
    assert.deepEqual(frames.map(f=>f.temperaturesK.length),[138,138]);
    const seat = room.activeCells.indexOf((6+2)*6+2);
    assert.equal(trial.occupied[0].airK,frames[1].temperaturesK[seat]);
    assert.deepEqual(trial.occupied[0].velocityMps,frames[1].velocitiesMps[seat]);
  } finally {
    await room.dispose();
  }
});

test("EnergyPlus and OpenFOAM exchange all eight faces on the same net volume",
  {skip:!native || !process.env.RUN_ENERGYPLUS},async ()=>{
    const model = JSON.parse(execFileSync("python3",["-B","-c",
      "from test_energyplus_exchange import room; import json; print(json.dumps(room()))"],
      {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
    model["BuildingSurface:Detailed"] = shell();
    model.Zone.Study.volume = 17.25;
    const result = await solveWindow({domain,dimensionsM,model,originM,captureFrames:2,
      spec:{maxCellM:0.5,start:0,intervals:1,substeps:60,layers:0}});
    assert.equal(result.mode,"two-way",result.reason);
    assert.equal(result.fields.activeCells.length,138);
    assert.equal(result.steps[0].envelope.faces.face4.id,"Wall 2");
    assert.equal(Object.keys(result.steps[0].air.energyJ).length,8);
  });


test("a saved L-shaped room keeps terminal edges, net zone volume and obstruction identity through review",async ()=>{
  installFirstPartyAddOns();
  const { model,spaceId } = bimFixture();
  const e = model.elements;
  const ol = e.study.bounds.outline;
  ol.splice(2,1,{x:13000,y:-1000},{x:11000,y:-1000},{x:11000,y:0});
  const side = e.side0;
  for (let i=0;i<ol.length;i++) {
    const id = "side"+i, start = ol[i], end = ol[(i+1)%ol.length];
    e[id] = {...side,id,start,end,placement:{...side.placement,start,end}};
  }
  const position={x:10750,y:-1750};
  e.cabinet = {kind:"component",id:"cabinet",version:1,authoredRev:{},partition:side.partition,position,
    placement:{kind:"point",levelId:"l2",offsetMm:0,position,rotationDeg:0},size:{x:500,y:500},
    typeName:"Cabinet",rotationDeg:0,category:"furniture",height:1000};
  const intent = {modelId:model.modelId,revision:model.revision,spaceId};
  const plan = await planFromModel(model,intent);
  const receipt = roomSnapshot(plan,()=>({model}));
  assert.ok(Math.abs(receipt.domainReview.airVolumeM3-17.25)<1e-7);
  assert.equal(receipt.domainReview.fluidCells,5800);
  assert.equal(receipt.domainReview.omittedGridPoints,10);
  assert.equal(receipt.occupied.length,26);
  assert.equal(receipt.domain.obstructions[0].elementId,"cabinet");
  assert.equal(Object.values(receipt.epJSON.Zone)[0].volume,receipt.domainReview.airVolumeM3);
  assert.equal(Object.keys(receipt.domainReview.faces).length,8);
  assert.equal(receipt.terminals.length,2);
  const copy = structuredClone(model);
  copy.elements.cabinet.height = 999;
  const changed = await planFromModel(copy,intent);
  assert.notEqual(roomSnapshot(changed,()=>({model:copy})).fingerprint,receipt.fingerprint);
});

const bevel = {...domain,footprintM:[[0,0],[3,0],[3,2],[2,3],[0,3]],
  cutsM:[[0,0.5,1,2,3],[0,1,1.5,2,3],[0,1,2.5]]};
const angled = domainFaces({"BuildingSurface:Detailed":shell(bevel.footprintM)},bevel,dimensionsM);
const seat = {id:"bevel",localM:[2.7,2.2,1.25]};

test("clip prisms at a diagonal, keeping true face area, centroids and exact occupied locations",()=>{
  // 9 - 1/2 = 8.5 m². Two half cells are triangles and one cell disappears
  // in each layer. The cabinet removes two more half-metre cubes.
  for (const layers of [0,4,6]) {
    const g = domainGrid(bevel,dimensionsM,0.5,layers,terminals,true,angled);
    assert.ok(Math.abs(g.airVolumeM3-21)<1e-7);
    assert.ok(Math.abs(g.solidAreas.face4-2.5*Math.SQRT2)<1e-7);
    assert.ok(Math.abs(g.solidAreas.face1-8)<1e-7);
    const [p] = domainProbes([seat],g,originM,dimensionsM,true);
    if (!layers) {
      assert.equal(g.activeCells.length,173);
      assert.ok(Math.abs(g.volumes[p.index]-0.0625)<1e-8);
      assert.ok(Math.abs(p.centreM[0]-8/3)<1e-8);
      assert.ok(Math.abs(p.centreM[1]-13/6)<1e-8);
    }
    for (const localM of [[2.7,2.3,1.25],[2.7,2.4,1.25]]) {
      assert.throws(()=>domainProbes([{id:"outside",localM}],g,originM,dimensionsM,true),/probe/);
    }
  }
  const partial = {...supply,fromM:[2.5,2],toM:[3,2.5]};
  assert.throws(()=>domainGrid(bevel,dimensionsM,0.5,0,[partial,terminals[1]],true,angled),/outside/);
  const mismatch = shell(bevel.footprintM);
  mismatch["Wall 2"].vertices.reverse();
  assert.throws(()=>domainFaces({"BuildingSurface:Detailed":mismatch},bevel,dimensionsM),/winding/);
});

test("EnergyPlus and OpenFOAM exchange the diagonal and release only the solved part of a cut cell",
  {skip:!native || !process.env.RUN_ENERGYPLUS},async ()=>{
    const model = JSON.parse(execFileSync("python3",["-B","-c",
      "from test_energyplus_exchange import room; import json; print(json.dumps(room()))"],
      {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
    model["BuildingSurface:Detailed"] = shell(bevel.footprintM);
    model.Zone.Study.volume = 21;
    const spec = {spaceId:"study",caseId:"angled",maxCellM:0.5,start:0,intervals:1,substeps:60,layers:0,playbackFrames:2};
    const input = {modelId:"angled",revision:1,domain:bevel,dimensionsM,model,originM,captureFrames:2,spec,occupied:[seat]};
    const result = await solveWindow(input);
    assert.equal(result.mode,"two-way",result.reason);
    const {air,envelope} = result.steps[0];
    assert.equal(envelope.faces.face4.id,"Wall 2");
    assert.ok(Number.isFinite(air.energyJ.face4));
    const report = projectPlayback(input,result.fields,result.steps);
    assert.deepEqual(report.footprintM,bevel.footprintM);
    const mesh = fieldMesh(report);
    const id = mesh.index(seat.localM);
    assert.equal(report.frames[1].temperaturesK[id],air.occupied[0].airK);
    assert.equal(mesh.index([2.7,2.4,1.25]),-1);
    const slice = mesh.section(2,2);
    assert.equal(slice.bilinear(slice.across(2.7),slice.up(2.2),i=>i),id);
    assert.ok(Number.isNaN(slice.bilinear(slice.across(2.7),slice.up(2.4),i=>i)));
  });
