// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { apertureFlow, runApertures, apertureBands, wallClearance } from "./dynamic-openings.mjs";
import { inletTurbulence } from "./jet-rans.mjs";
import { compilePorts } from "./terminal-ports.mjs";
import { operatingRans, reviewTurbulence, roomRansEvidence, turbulenceSensitivity, turbulenceSummary } from "./room-rans.mjs";
import { patches, thermalRoom } from "./thermal-foam.mjs";

const dimensionsM = [3,3,2.5];
const terminals = [
  {kind:"supply",id:"S",patch:"xMin",fromM:[1,1],toM:[1.5,1.5],flowM3s:0.025,temperatureK:292},
  {kind:"return",id:"R",patch:"xMax",fromM:[1,1],toM:[1.5,1.5],flowM3s:0.025},
];
const openings = [{elementId:"W",patch:"xMax",wallM:[[3,2],[2,3]],fromM:[0,0.5],toM:[Math.SQRT2,2],
  dischargeCoefficient:0.6,schedule:[290,310,300].map(temperatureK=>({temperatureK,pressurePa:0,fraction:0.2}))}];

test("derive normal inlet energy and mixing lengths from the BIM plates and both diagonal bands",()=>{
  const review = reviewTurbulence(terminals,openings);
  const [s,,w] = review.ports;
  assert.equal(s.hydraulicDiameterM,0.5);
  assert.equal(s.lengthScaleM,0.035);
  assert.equal(w.hydraulicDiameterM,2*Math.SQRT2*0.75/(Math.SQRT2+0.75));
  const ports = compilePorts(terminals,dimensionsM,dimensionsM.map(d=>Array(d*2).fill(0.5)),apertureBands(openings));
  const model = index=>operatingRans(review,runApertures(ports,apertureFlow(openings,index,300)),["face1","obstacle"],300);
  const first = model(0).files["0/k"], reverse = model(1).files["0/k"];
  const expected = 1.5*(0.1/(1+8/300)*0.05)**2;
  assert.equal(Number(/port0 .*?value uniform (\S+);/.exec(first)[1]),expected);
  assert.match(first,/port2 \{ type fixedValue;/);
  assert.match(first,/port3 \{ type inletOutlet;/);
  assert.match(reverse,/port2 \{ type inletOutlet;/);
  assert.match(reverse,/port3 \{ type fixedValue;/);
  assert.doesNotMatch(model(2).files["0/epsilon"],/port[23] \{ type fixedValue;/);
  assert.throws(()=>operatingRans(review,ports.toReversed(),["face1"],300),/changed/);
  assert.throws(()=>reviewTurbulence([terminals[0],{...terminals[1],id:"S"}]));
  assert.throws(()=>reviewTurbulence([{...terminals[0],toM:[1,2]},terminals[1]]),/dimensions/);
  const slow = {...w,velocityMps:[0.001,0,0]};
  assert.throws(()=>inletTurbulence(slow));
  assert.equal(inletTurbulence(slow,true).k,1e-5);
});

test("require both transport solves per step and every wall in the endpoint y+ evidence",()=>{
  const row = field=>"DILUPBiCGStab:  Solving for "+field+", Initial residual = 0.1, Final residual = 1e-12, No Iterations 2\n";
  const step = row("epsilon")+row("k");
  const log = "Selecting RAS turbulence model realizableKE\nTime = 1s\n"+step+"Time = 2s\n"+step+
    "    patch face0 y+ : min = 2, max = 88, average = 41\n";
  assert.deepEqual(roomRansEvidence(log,2,["face0"]),{min:2,max:88});
  for (const bad of [log.replace(row("k"),""),log.replace(step,step+step),log.replace("1e-12","0.01"),
    log.replace("1e-12","NaN"),log.replace("face0","face1"),log.replace("88","3")]) {
    assert.throws(()=>roomRansEvidence(bad,2,["face0"]));
  }
});

test("compare volume-weighted turbulent kinetic energy and speed independently",()=>{
  const a = turbulenceSummary([1,3],[[1,0,0],[0,0,3]],[0.01,0.05],[0.1,0.04],{min:1,max:110});
  assert.equal(a.meanSpeedMps,2.5);
  assert.ok(Math.abs(a.meanKineticM2s2-0.04)<1e-12);
  assert.equal(turbulenceSensitivity(a,a),0);
  assert.equal(turbulenceSensitivity({...a,meanSpeedMps:2},a),0.2);
  assert.ok(turbulenceSensitivity({...a,meanKineticM2s2:0.08},a)>0.9);
  assert.throws(()=>turbulenceSensitivity({...a,meanKineticM2s2:0},a));
  assert.throws(()=>turbulenceSensitivity(a,undefined));
  assert.equal(turbulenceSensitivity(),0);
});

test("turbulent wall layers stop at the nearest terminal edge or band",()=>{
  const near = {...terminals[0],fromM:[0.16,0.17],toM:[0.66,0.67]};
  assert.equal(wallClearance([], [near],0,3),3);
  assert.equal(wallClearance([], [near],1,3),0.16);
  assert.equal(wallClearance([], [near],2,2.5),0.17);
  const doorway = {...openings[0],fromM:[0.6,0],toM:[1.6,2.4]};
  assert.ok(Math.abs(wallClearance([doorway], [near],2,2.5)-0.1)<1e-9);
});

test("rectangular room turbulence restarts at changed flow and preserves trial isolation",
  {skip:process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
    const turbulence = reviewTurbulence(terminals);
    const hvac = {supplyNode:"s",returnNode:"r",massFlowKgS:0.03,temperatureK:292,returnK:293,sensibleW:-30.15,systemSteps:1};
    const options = {dimensionsM,initialK:293,maxCellM:0.5,terminals,fitTerminals:true,turbulence};
    await assert.rejects(thermalRoom({...options,turbulence:{...turbulence,model:"other"}}),/review/);
    const room = await thermalRoom(options);
    const trial = {temperatureK:Object.fromEntries(patches.map(p=>[p,293])),internalW:0,durationS:1,steps:4,hvac};
    try {
      await assert.rejects(room.trial({...trial,hvac:undefined}),/live HVAC/);
      const first = await room.trial(trial);
      const retry = await room.trial(trial);
      assert.deepEqual(first,retry);
      room.accept(retry);
      const off = await room.trial({...trial,hvac:{...hvac,massFlowKgS:0,sensibleW:0}});
      assert.equal(off.start,1);
      assert.ok(off.ventilation.records.every(r=>r.massKg===0));
      assert.ok(off.turbulence.maxDissipationM2s3>0);
      assert.ok(off.turbulence.meanKineticM2s2!==first.turbulence.meanKineticM2s2);
    } finally {
      await room.dispose();
    }
  });

test("BIM turbulence follows the live VAV and both opening states through adaptive two-way exchange",
  {skip:!process.env.RUN_ENERGYPLUS || process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
    const { installFirstPartyAddOns } = await import("@permitzip/bim-first-party");
    const { fittedFixture } = await import("./mixed-fixture.mjs");
    const { roomSnapshot } = await import("./reviewed-exchange.mjs");
    const { planFromModel } = await import("./room-study-plan.mjs");
    const { solveWindow } = await import("./coupled-window.mjs");
    installFirstPartyAddOns();
    const {model,spaceId,openings} = fittedFixture();
    const study = {withTurbulence:true,withHumidity:false,withSolar:false,start:0,intervals:2};
    const plan = await planFromModel(model,{modelId:model.modelId,revision:model.revision,spaceId,study});
    const room = roomSnapshot(plan,()=>({model,openings}));
    assert.equal(room.turbulence.ports.length,8);
    assert.ok(room.turbulence.assumptions.includes("intensity"));
    const spec = {...room.spec,layers:0,substeps:60,playbackFrames:2};
    const input = {...room,model:room.epJSON,spec,captureFrames:2};
    await assert.rejects(solveWindow({...input,turbulence:undefined}),/turbulence/);
    const run = await solveWindow(input);
    assert.equal(run.mode,"two-way",run.reason);
    assert.equal(run.qualified,false);
    assert.equal(run.fields.frames.length,4);
    for (const {air,appliedHVAC} of run.steps) {
      assert.ok(appliedHVAC.airLoops[0].roomOutdoorKgS>0);
      assert.equal(air.ventilation.records.length,8);
      assert.ok(air.maxCo<=0.5);
      assert.equal(air.turbulence.model,"realizableKE");
      assert.ok(air.turbulence.meanKineticM2s2>0);
      assert.ok(air.turbulence.maxDissipationM2s3>0);
      assert.ok(air.turbulence.wallYPlus.max>0);
      assert.equal(air.jetValidation,undefined);
    }
    assert.notEqual(run.steps[0].air.ventilation.openingJ,0);
    assert.equal(run.steps[1].air.ventilation.openingJ,0);
  });

test("turbulent rectangular pressure solves retain the reviewed wall refinements",
  {skip:process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
    const hvac = {supplyNode:"s",returnNode:"r",massFlowKgS:0.03,temperatureK:292,returnK:293,sensibleW:-30.15,systemSteps:1};
    const temperatureK = Object.fromEntries(patches.map(p=>[p,293]));
    const first = [];
    for (const layers of [4,6]) {
      const room = await thermalRoom({dimensionsM,initialK:293,maxCellM:0.5,layers,terminals,
        fitTerminals:true,turbulence:reviewTurbulence(terminals),captureFrames:1});
      try {
        const dx = room.widths[0];
        assert.equal(dx.length,6+2*layers);
        assert.ok(Math.abs(dx[layers-1]/dx[0]-(layers===4 ? 2.25 : 1.5))<1e-8);
        first.push(dx[0]);
        const air = await room.trial({temperatureK,internalW:0,durationS:1,steps:20,hvac});
        assert.ok(air.maxCo<0.5);
        assert.equal(air.ventilation.records.length,2);
      } finally {
        await room.dispose();
      }
    }
    assert.ok(first[1]<first[0]);
  });
