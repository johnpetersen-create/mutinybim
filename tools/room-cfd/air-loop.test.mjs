// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { SITE_ID } from "@permitzip/bim-kernel";
import { airLoopFixture, parallelFixture } from "./air-loop-fixture.mjs";
import { roomSnapshot } from "./reviewed-exchange.mjs";
import { checkHVAC, checkLiveCase, hvacBalance } from "./live-hvac.mjs";
import { loopDifferences, returnTransfers } from "./air-loop-report.mjs";
import { operatingPorts, portVelocity } from "./terminal-ports.mjs";
import { projectPlayback } from "./project-playback.mjs";
import { replay, solveWindow } from "./coupled-window.mjs";

function snapshot({model,plan}) {
  return roomSnapshot(plan,()=>({model}));
}

test("derive the complete loop, VAV limits and port shares from the saved model",()=>{
  const fixture = airLoopFixture();
  const before = structuredClone(fixture);
  const review = snapshot(fixture);
  assert.deepEqual(fixture,before);
  const [loop] = review.liveHVAC.airLoops;
  assert.equal(loop.handlerId,"AHU");
  assert.equal(loop.vavId,"VAV");
  assert.equal(review.epJSON["ZoneHVAC:IdealLoadsAirSystem"],undefined);
  const box = review.epJSON["AirTerminal:SingleDuct:VAV:Reheat"][loop.terminal];
  assert.equal(box.constant_minimum_air_flow_fraction,0.25);
  assert.ok(Math.abs(box.maximum_air_flow_rate-0.056633693184)<1e-10);
  assert.equal(review.epJSON["Coil:Heating:Electric"][loop.reheat].nominal_capacity,3000);
  assert.deepEqual(loop.ports.map(p=>p.share),[0.5,0.5,1/3,2/3]);
  fixture.model.elements.VAV.values.min_cfm = 50;
  assert.notEqual(snapshot(fixture).fingerprint,review.fingerprint);
  fixture.model.elements.VAV.values.min_cfm = 130;
  assert.throws(()=>snapshot(fixture),/VAV/);
  for (const change of [{withAirLoops:false},{withOutdoorAir:false},{withOpenings:true},{withRadiation:true},{withLiveJets:true}]) {
    const f = airLoopFixture();
    Object.assign(f.spec,change);
    assert.throws(()=>snapshot(f));
  }
});

function point({liveHVAC},flows,sensible) {
  return {...liveHVAC,systemSteps:1,massFlowKgS:flows.reduce((a,b)=>a+b),sensibleW:sensible.reduce((a,b)=>a+b),
    temperatureK:flows.length===1 ? 290 : (290*flows[0]+300*flows[1])/(flows[0]+flows[1]),
    returnK:293,airLoops:liveHVAC.airLoops.map((b,i)=>({...b,
      massFlowKgS:flows[i],loopKgS:flows[i],sensibleW:sensible[i],temperatureK:i ? 300 : 290,returnK:293,
      ...(b.vavId && {reheatW:0,damper:0.5}),outdoorKgS:flows[i]/4,roomOutdoorKgS:flows[i]/4,
      reliefKgS:flows[i]/4,outdoorK:280,economizerFraction:0}))};
}

test("split operating mass exactly once on both sides, including off states and playback",()=>{
  const review = snapshot(airLoopFixture());
  const running = point(review,[0.036],[-108]);
  const off = point(review,[0],[0]);
  const ports = review.terminals.map(t=>({...t,velocityMps:[0,0,(t.kind==="supply"?-1:1)*t.flowM3s/0.25]}));
  assert.ok(checkHVAC(review.liveHVAC,running));
  const expected = [0.015,0.015,0.01,0.02];
  for (const [i,p] of operatingPorts(ports,running).entries()) {
    assert.ok(Math.abs(p.flowM3s-expected[i])<1e-12);
    assert.ok(Math.abs(Math.abs(p.velocityMps[2])-expected[i]/0.25)<1e-12);
  }
  assert.ok(operatingPorts(ports,off).every(p=>p.flowM3s===0));
  assert.throws(()=>checkLiveCase(review.liveHVAC,ports.slice(1)));
  assert.throws(()=>checkLiveCase(review.liveHVAC,ports,{}));
  const input = {...review,spec:{...review.spec,playbackFrames:1}};
  const air = {occupied:[],start:0,end:60};
  const data = projectPlayback(input,{frames:[{endS:60}]},[{air,appliedHVAC:running}]);
  data.frames[0].terminals.forEach((p,i)=>assert.ok(Math.abs(p.flowM3s-expected[i])<1e-12));
  assert.equal(data.frames[0].outdoorFlowKgS,0.009);
  assert.ok(!JSON.stringify(data).includes("AHU"));
});

test("the solver receives the handler mass and its return ledger uses the same reference air",()=>{
  const review = snapshot(airLoopFixture());
  const hvac = point(review,[0.036],[-108]);
  const ports = review.terminals.map(t=>({...t,velocityMps:[0,0,0]}));
  let supplied = 0, returned = 0;
  const records = operatingPorts(ports,hvac).map(p=>{
    const boundary = portVelocity(p);
    assert.match(boundary,/rho(?:Inlet|Outlet) 1\.2;/);
    const kgS = Number(boundary.match(/massFlowRate ([^;]+);/)[1]);
    if (p.kind==="supply") {
      supplied += kgS;
      return {id:p.id,kind:p.kind};
    }
    returned += kgS;
    // 295.15 K is 2 K above the heat datum, or 2010 J/kg outward.
    return {id:p.id,kind:p.kind,massKg:kgS*60,temperatureK:295.15,advectiveJ:-2010*kgS*60};
  });
  assert.ok(Math.abs(supplied-0.036)<1e-12 && Math.abs(returned-0.036)<1e-12);
  const {watts} = returnTransfers(hvac,{records},60);
  // The 293 K handler return is 2.15 K cooler than the measured air.
  assert.ok(Math.abs(watts+0.036*1005*2.15)<1e-9);
});

test("opposing handler errors cannot cancel in convergence, refinement or heat balances",()=>{
  const review = snapshot(parallelFixture());
  const measured = point(review,[0.01,0.02],[-30,40]);
  const changed = structuredClone(measured);
  changed.airLoops[0].sensibleW += 8;
  changed.airLoops[1].sensibleW -= 8;
  assert.equal(checkHVAC(review.liveHVAC,measured,changed),false);
  assert.ok(loopDifferences(measured,changed).fraction>0.2);
  const records = [
    {id:"S",kind:"supply",massKg:-0.6,heatJ:-1800},{id:"R",kind:"return",massKg:0.6,heatJ:0},
    {id:"S2",kind:"supply",massKg:-1.2,heatJ:2400},{id:"R2",kind:"return",massKg:1.2,heatJ:0},
  ];
  const ventilation = {records,netJ:600};
  assert.equal(hvacBalance(measured,measured,ventilation,60).airLoops.length,2);
  records[0].heatJ += 600;
  records[2].heatJ -= 600;
  assert.throws(()=>hvacBalance(measured,measured,ventilation,60),/each air loop/);
  for (const mutate of [
    a=>a[0].handlerId="elsewhere",a=>a[0].returnNode=a[1].returnNode,a=>a[0].ports[0].share=0.5,
    a=>a[0].temperatureK++,a=>a[0].reliefKgS=0,a=>a[1].ports[0].id=a[0].ports[0].id,
  ]) {
    const invalid = structuredClone(measured);
    mutate(invalid.airLoops);
    assert.throws(()=>checkHVAC(review.liveHVAC,invalid));
  }
  const unbalanced = parallelFixture();
  unbalanced.model.elements.R.values.airflow = 55;
  unbalanced.model.elements.R2.values.airflow = 65;
  assert.throws(()=>snapshot(unbalanced),/independently/);
});

const native = {skip:!process.env.RUN_ENERGYPLUS};
async function operate({epJSON,liveHVAC},rate) {
  const loads = rate===undefined ? null : Object.fromEntries(["xMin","xMax","yMin","yMax","zMin","zMax"].map(p=>[p,rate]));
  const {steps:[step]} = await replay(epJSON,0,[loads],undefined,undefined,undefined,liveHVAC);
  assert.equal(step.terminalW,undefined);
  return step.hvac;
}

test("native economizer, reheat and VAV control react to actual design days",native,async ()=>{
  const f = airLoopFixture();
  const hot = snapshot(f);
  const [cooling] = (await operate(hot)).airLoops;
  assert.equal(cooling.economizerFraction,0);
  assert.equal(cooling.reheatW,0);
  assert.ok(cooling.sensibleW<0 && Math.abs(cooling.damper-0.25)<1e-5);
  const [response] = (await operate(hot,20)).airLoops;
  assert.notEqual(response.sensibleW,cooling.sensibleW);
  Object.assign(f.model.elements[SITE_ID].designConditions[0],{dryBulbC:20,wetBulbC:14});
  const [mild] = (await operate(snapshot(f))).airLoops;
  assert.equal(mild.economizerFraction,1);
  assert.ok(mild.reheatW>0 && Math.abs(mild.roomOutdoorKgS-mild.massFlowKgS)<1e-8);
  assert.ok(Math.abs(mild.outdoorKgS-mild.reliefKgS)<1e-8);
  hot.liveHVAC.airLoops[0].returnNode = "unrelated";
  await assert.rejects(operate(hot),/replay/);
});

test("native parallel handlers meter distinct deliveries, checked against the zone total",native,async ()=>{
  const review = snapshot(parallelFixture());
  const result = await operate(review);
  const [a,b] = result.airLoops;
  assert.notEqual(a.handlerId,b.handlerId);
  assert.notEqual(a.temperatureK,b.temperatureK);
  assert.ok(Math.abs(a.massFlowKgS+b.massFlowKgS-result.massFlowKgS)<1e-8);
  assert.ok(Math.abs(a.sensibleW+b.sensibleW-result.sensibleW)<0.05);
});

for (const mild of [false,true]) {
  test("both engines exchange wall heat and meter each VAV outlet during "+(mild?"free cooling":"mechanical cooling"),
  {skip:!process.env.RUN_ENERGYPLUS || process.env.WM_PROJECT_VERSION!=="14"},async ()=>{
    const fixture = airLoopFixture();
    if (mild) Object.assign(fixture.model.elements[SITE_ID].designConditions[0],{dryBulbC:20,wetBulbC:14});
    const room = snapshot(fixture);
    // Diagnostic uniform core. Approval still requires the independent
    // reference cavity and all three wall and time refinement passes.
    const spec = {...room.spec,intervals:1,substeps:60,layers:0,maxCellM:0.51,adaptiveTimeStep:true};
    const result = await solveWindow({...room,model:room.epJSON,spec,captureFrames:2});
    assert.equal(result.mode,"two-way",result.reason);
    assert.equal(result.qualified,false);
    const [step] = result.steps;
    const {air,envelope,appliedHVAC,timeStep} = step;
    assert.ok(checkHVAC(room.liveHVAC,envelope.hvac,appliedHVAC));
    assert.notEqual(result.parent.steps[0].hvac.sensibleW,envelope.hvac.sensibleW);
    assert.equal(envelope.hvac.airLoops[0].economizerFraction,mild?1:0);
    assert.ok(timeStep.steps>60 && air.maxCo<=0.5);
    assert.equal(air.ventilation.records.length,4);
    assert.ok(Math.abs(air.ventilation.imbalanceKg)<1e-6);
    const s = air.ventilation.records.filter(r=>r.kind==="supply");
    assert.ok(Math.abs(s[0].massKg*2-s[1].massKg)<1e-6);
    assert.ok(Math.abs(s[0].massKg+s[1].massKg+appliedHVAC.massFlowKgS*60)<1e-6);
    const balance = hvacBalance(appliedHVAC,envelope.hvac,air.ventilation,60);
    assert.ok(Math.abs(balance.differenceJ)<balance.limitJ);
    assert.deepEqual(result.fields.frames.map(f=>f.endS),[30,60]);
  });
}
