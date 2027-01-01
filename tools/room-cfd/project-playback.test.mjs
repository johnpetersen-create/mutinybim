// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { thermalRoom, patches } from "./thermal-foam.mjs";
import { projectPlayback } from "./project-playback.mjs";

test("the report follows actual inlet and opening history without including a host case",()=>{
  const west = {id:"west",kind:"supply",patch:"xMin",fromM:[0,1],toM:[1,2],flowM3s:0.1,temperatureK:305};
  const input = {modelId:"study",spaceId:"unused",revision:6,originM:[40,-2,1],epJSON:{secret:true},terminals:[west],
    spec:{spaceId:"desk",caseId:"mixed",intervals:2,playbackFrames:2}};
  const fields = {widths:[[1],[1],[2]],
    frames:[15,30,45,60].map(endS=>({endS,temperaturesK:[291],velocitiesMps:[[0,0,0]]}))};
  const steps = [0,1].map(i=>({air:{start:30*i,end:30*(i+1),
    occupied:[{id:"s",positionM:[40.25,-1.5,2],cell:[0,0,0]}]},
    appliedHVAC:{massFlowKgS:i*0.06,temperatureK:295,outdoorAir:{massFlowKgS:i*0.02}}}));
  const data = projectPlayback(input,fields,steps);
  assert.equal(data.spaceId,"desk");
  assert.deepEqual(data.occupied,[{id:"s",positionM:[40.25,-1.5,2]}]);
  assert.ok(!JSON.stringify(data).includes("secret"));
  assert.deepEqual(data.frames.map(f=>f.outdoorFlowKgS),[0,0,0.02,0.02]);
  assert.equal(data.frames[0].terminals[0].flowM3s,0);
  assert.equal(data.frames[3].terminals[0].flowM3s,0.05);
  assert.equal(data.frames[3].terminals[0].temperatureK,295);
  const natural = steps.map(({air},i)=>({air:{...air,openings:{ports:[
    {...west,elementId:"window",fraction:0.35,intoRoomM3s:i ? -0.1 : 0.1},
  ]}}}));
  const view = projectPlayback({...input,terminals:[]},fields,natural);
  assert.equal(view.frames[0].terminals[0].openingId,"window");
  assert.equal(view.frames[0].terminals[0].kind,"supply");
  assert.equal(view.frames[2].terminals[0].kind,"exhaust");
  assert.throws(()=>projectPlayback(input,fields,steps.slice(0,1)),/Incomplete/);
  fields.frames[1].endS = 28;
  assert.throws(()=>projectPlayback(input,fields,steps),/clock/);
});

test("capture only the accepted trial, with matching cell fields through fractional restarts",
  {skip:process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
  const room = await thermalRoom({dimensionsM:[3,3,2.5],initialK:293,maxCellM:1,captureFrames:3,
    occupied:[{id:"sample",localM:[1.6,0.75,1.2]}]});
  try {
    const input = {temperatureK:Object.fromEntries(patches.map(p=>[p,293])),internalW:40,durationS:5,steps:30};
    await assert.rejects(room.trial({...input,steps:10}),/cadence/);
    const discarded = await room.trial({...input,internalW:-40});
    const trial = await room.trial(input);
    await assert.rejects(room.capture(discarded),/current/);
    const first = await room.capture(trial);
    assert.deepEqual(first.map(f=>f.endS),[5/3,10/3,5]);
    assert.ok(first[0].temperaturesK.every(t=>t>293));
    room.accept(trial);
    await assert.rejects(room.capture(trial),/current/);
    const repeated = await room.trial(input);
    const next = await room.capture(repeated);
    assert.deepEqual(next.map(f=>f.endS),[5+5/3,5+10/3,10]);
    assert.deepEqual(room.widths.map(a=>a.length),room.counts);
    const {cell:[x,y,z],airK,velocityMps} = repeated.occupied[0];
    const index = x+room.counts[0]*(y+room.counts[1]*z);
    assert.equal(next[2].temperaturesK[index],airK);
    assert.deepEqual(next[2].velocitiesMps[index],velocityMps);
  } finally {
    await room.dispose();
  }
});
