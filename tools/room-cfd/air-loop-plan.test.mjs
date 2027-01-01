// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { airLoopFixture, parallelFixture } from "./air-loop-fixture.mjs";
import { planFromModel } from "./room-study-plan.mjs";
import { roomSnapshot } from "./reviewed-exchange.mjs";
import { domainFaces } from "./domain-faces.mjs";
import { thermalRoom } from "./thermal-foam.mjs";
import { roomFieldBinding } from "../../packages/bim-pack-mechanical/src/airflow/room-mesh.ts";

installFirstPartyAddOns();
function preview({model,spaceId}) {
  return planFromModel(model,{modelId:model.modelId,revision:model.revision,spaceId});
}

test("auto-select detailed controls and verify both paths without a case file",async ()=>{
  for (const fixture of [airLoopFixture,parallelFixture]) {
    const study = fixture();
    const before = structuredClone(study.model);
    const plan = await preview(study);
    assert.equal(plan.spec.withAirLoops,true);
    assert.equal(plan.spec.withOutdoorAir,true);
    assert.equal(plan.spec.adaptiveTimeStep,true);
    const review = roomSnapshot(plan,()=>({model:study.model}));
    assert.equal(review.hvacReview.airLoops.length,fixture===airLoopFixture ? 1 : 2);
    assert.equal(review.terminals.length,4);
    assert.equal(review.epJSON["ZoneHVAC:IdealLoadsAirSystem"],undefined);
    assert.deepEqual(study.model,before);
  }
});

test("withhold a plan for a disconnected box or opposing branch imbalances",async ()=>{
  const study = airLoopFixture();
  delete study.model.elements.trunk;
  await assert.rejects(preview(study),/HVAC/);
  const crossed = airLoopFixture();
  crossed.model.elements.return.source.port = "supply";
  await assert.rejects(preview(crossed),/HVAC/);
  const parallel = parallelFixture();
  parallel.model.elements.S.values.airflow = 70;
  parallel.model.elements.S2.values.airflow = 50;
  await assert.rejects(preview(parallel),/HVAC/);
});

test("retain all four VAV ports when cutting a recess and a cabinet from the air volume",async ()=>{
  const study = airLoopFixture();
  const e = study.model.elements;
  const outline = e.study.bounds.outline;
  outline.splice(2,1,{x:13000,y:-250},{x:12750,y:-250},{x:12750,y:0});
  const side = e.side0;
  for (let i=0;i<outline.length;i++) {
    const id = "side"+i, start = outline[i], end = outline[(i+1)%outline.length];
    e[id] = {...side,id,start,end,placement:{...side.placement,start,end}};
  }
  const position = {x:11500,y:-1500};
  e.cabinet = {kind:"component",id:"cabinet",version:1,authoredRev:{},partition:side.partition,position,
    placement:{kind:"point",levelId:"l2",offsetMm:0,position,rotationDeg:0},size:{x:500,y:500},
    typeName:"Cabinet",rotationDeg:0,category:"furniture",height:1000};
  const review = roomSnapshot(await preview(study),()=>({model:study.model}));
  assert.ok(Math.abs(review.domainReview.airVolumeM3-22.09375)<1e-7);
  assert.equal(review.hvacReview.airLoops[0].ports.length,4);
  assert.equal(review.hvacReview.airLoops[0].vavId,"VAV");
});

// A single 200 mm partition hosts two rooms. The floor and room shell
// remain rectangles, but an offset leaves part of the wall unmatched.
async function paired(shift,extension=0) {
  const study = airLoopFixture();
  const e = study.model.elements;
  const wall = e.side2;
  const outline = e.study.bounds.outline.map(({x,y})=>({x:x+shift+(x===wall.start.x ? extension : 0),y:y+3200}));
  e.north = {...e.study,id:"north",name:"North",number:"B",bounds:{kind:"outline",outline}};
  e.northLid = {...e.lid,id:"northLid",outline};
  const start = {x:wall.start.x+shift+extension,y:100}, end = {x:wall.end.x,y:100};
  e.side2 = {...wall,wallType:"Interior",start,end,placement:{...wall.placement,start,end}};
  const plan = await preview(study);
  const review = roomSnapshot(plan,()=>({model:study.model}));
  assert.deepEqual(review.counts,plan.counts);
  assert.equal(review.cells,plan.cells);
  assert.equal(Object.keys(review.epJSON.Zone).length,2);
  return {review,model:study.model};
}

test("fit only the selected zone's compiled wall split and keep the box cell budget",async ()=>{
  const {review:aligned} = await paired(0);
  assert.equal(aligned.domain,undefined);
  const {review:longer} = await paired(0,300);
  assert.equal(Object.keys(longer.epJSON["BuildingSurface:Detailed"]).length,13);
  assert.equal(longer.domain,undefined);
  const {review:split} = await paired(300);
  assert.deepEqual(split.counts,aligned.counts);
  assert.equal(Object.keys(split.epJSON["BuildingSurface:Detailed"]).length,14);
  assert.equal(split.domain?.splitBox,true);
  const faces = Object.values(split.domainReview.faces);
  assert.equal(faces.length,7);
  const north = faces.filter(f=>f.centreM[1]===3).map(f=>f.areaM2).sort((a,b)=>a-b);
  assert.equal(north.length,2);
  assert.ok(Math.abs(north[0]-0.75)<1e-7 && Math.abs(north[1]-6.75)<1e-7);
  assert.equal(split.domainReview.fluidCells,split.cells);
  assert.ok(Math.abs(split.domainReview.airVolumeM3-22.5)<1e-7);
});

test("retain dense box playback after splitting the compiled shared wall",
  {skip:process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
  const {review,model} = await paired(300);
  const {domain,dimensionsM,originM,epJSON,terminals,spec,liveHVAC,turbulence} = review;
  const mapping = domainFaces(epJSON,domain,dimensionsM,liveHVAC.zone,originM);
  const room = await thermalRoom({domain,mapping,dimensionsM,originM,terminals,turbulence,
    fitTerminals:true,initialK:293,maxCellM:spec.maxCellM,layers:6,captureFrames:spec.playbackFrames});
  try {
    assert.deepEqual(room.counts,review.counts);
    assert.equal(room.activeCells,undefined);
    assert.ok(roomFieldBinding(model,{modelId:model.modelId,revision:model.revision,
      spaceId:spec.spaceId,originM,widths:room.widths}));
  } finally {
    await room.dispose();
  }
});

// Exercise the whole coupled interval without qualifying a one-grid run.
test("exchange seven thermal faces with a VAV and keep each frame bound to the approved box",
  {skip:process.env.RUN_SPLIT_ROOM!=="1"},async ()=>{
    const {solveWindow} = await import("./coupled-window.mjs");
    const {projectPlayback} = await import("./project-playback.mjs");
    const {review,model} = await paired(300);
    const spec = {...review.spec,substeps:120,layers:4,intervals:1,playbackFrames:2};
    const input = {...review,model:review.epJSON,spec,captureFrames:2};
    const run = await solveWindow(input);
    assert.equal(run.mode,"two-way",run.reason);
    assert.equal(run.qualified,false);
    assert.equal(Object.keys(run.steps[0].envelope.faces).length,7);
    const field = projectPlayback(input,run.fields,run.steps);
    assert.equal(field.activeCells,undefined);
    assert.deepEqual(field.frames.map(frame=>frame.endS),[30,60]);
    assert.ok(roomFieldBinding(model,field));
  });
