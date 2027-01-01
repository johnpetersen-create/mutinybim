// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { airLoopFixture } from "./air-loop-fixture.mjs";
import { roomSnapshot } from "./reviewed-exchange.mjs";
import { replay } from "./coupled-window.mjs";
import { hvacBalance, returnTransfers, returnsSettled } from "./live-hvac.mjs";
import { faceLedger } from "./face-ledger.mjs";
import { patches } from "./room-faces.mjs";

const duration = 60;
function port(id,kind,massKg,temperatureK,diffusiveJ=0) {
  const advectiveJ = massKg===0 ? 0 : -1005*massKg*(temperatureK-293.15);
  return {id,kind,massKg,temperatureK,advectiveJ,diffusiveJ,heatJ:advectiveJ+diffusiveJ};
}

function pair() {
  const airLoops = [1,2].map(i=>({
    name:"loop"+i,handlerId:"h"+i,adu:"a"+i,terminal:"t"+i,supplyNode:"s"+i,returnNode:"r"+i,
    outdoorNode:"oa"+i,reliefNode:"ex"+i,economizer:"NoEconomizer",
    ports:[{id:"s"+i,kind:"supply",share:1},{id:"r"+i,kind:"return",share:1}],
    massFlowKgS:0.02,temperatureK:290,returnK:295,sensibleW:-100.5,loopKgS:0.02,
    outdoorKgS:0.005,reliefKgS:0.005,roomOutdoorKgS:0.005,outdoorK:284,economizerFraction:0,
  }));
  const hvac = {zone:"room",airLoops,massFlowKgS:0.04,temperatureK:290,returnK:295,sensibleW:-201,systemSteps:1};
  const records = [port("s1","supply",-1.2,290),port("r1","return",1.2,297),
    port("s2","supply",-1.2,290),port("r2","return",1.2,294),
    port("opening","opening",-0.8,286),port("other","opening",0.8,296)];
  const sum = list=>list.reduce((n,p)=>n+p.heatJ,0);
  const ventilation = {records,netJ:sum(records),openingJ:sum(records.slice(4))};
  return {hvac,ventilation};
}

test("meter only the signed return difference for each handler, with outdoor and opening heat kept separate",()=>{
  const {hvac,ventilation} = pair();
  const watts = returnTransfers(hvac,ventilation,duration).watts;
  assert.ok(Math.abs(watts+20.1)<1e-9);
  assert.throws(()=>hvacBalance(hvac,hvac,ventilation,duration));
  const result = hvacBalance(hvac,hvac,ventilation,duration,watts);
  assert.ok(Math.abs(result.rawDifferenceJ+1206)<1e-9);
  assert.ok(Math.abs(result.differenceJ)<1e-9);
  assert.deepEqual(result.airLoops.map(b=>Math.round(b.returnJ)),[-2412,1206]);
  assert.equal(result.limitJ,0.05*201*60);
  assert.throws(()=>hvacBalance(hvac,hvac,ventilation,duration,watts+1));
  const off = {airLoops:[{returnK:294,ports:[{id:"r",kind:"return"}]}]};
  assert.equal(returnTransfers(off,{records:[port("r","return",0,null)]},duration).watts,0);
});

test("opposing return shifts cannot converge on zone watts alone or reuse a previous clock",()=>{
  const {hvac,ventilation} = pair();
  const before = returnTransfers(hvac,ventilation,duration);
  ventilation.records[1] = port("r1","return",1.2,298);
  ventilation.records[3] = port("r2","return",1.2,293);
  const after = returnTransfers(hvac,ventilation,duration);
  assert.ok(Math.abs(before.watts-after.watts)<1e-9);
  assert.equal(returnsSettled(before,after),false);
  assert.equal(returnsSettled(undefined,after),false);
  assert.equal(returnsSettled({...after,durationS:30},after),false);
  assert.equal(returnsSettled(after,structuredClone(after)),true);
});

test("a return adjustment cannot conceal corrupted readings or opposing delivery errors",()=>{
  for (const corrupt of [
    ([s])=>{s.temperatureK+=2;},
    ([,r])=>{r.advectiveJ+=5;},
    ([,r])=>{r.massKg*=-1;},
    ([,r])=>{r.heatJ++;},
    rows=>{rows.push(rows[1]);},
    rows=>{rows.splice(1,1);},
    ([a,,b])=>{a.heatJ+=900;a.diffusiveJ+=900;b.heatJ-=900;b.diffusiveJ-=900;},
  ]) {
    const {hvac,ventilation} = pair();
    const watts = returnTransfers(hvac,ventilation,duration).watts;
    corrupt(ventilation.records);
    assert.throws(()=>hvacBalance(hvac,hvac,ventilation,duration,watts));
  }
});

test("the room ledger keeps native delivery and return transfer separate and counts CFD heat once",()=>{
  const {hvac,ventilation} = pair();
  const air = {start:0,end:60,turbulence:{},ventilation,openings:{},storageJ:ventilation.netJ,residualJ:0,
    energyJ:Object.fromEntries(patches.map(p=>[p,0]))};
  const envelope = {hvac,internalW:0,returnW:returnTransfers(hvac,ventilation,duration).watts,openingW:ventilation.openingJ/duration,
    faces:Object.fromEntries(patches.map(p=>[p,{id:p,areaM2:4,temperatureK:295,
      coefficient:0,nativeToAirW:0,toSolidW:0,toAirW:0}]))};
  const run = {mode:"two-way",steps:[{stepId:"1/0",durationS:duration,appliedHVAC:hvac,air,envelope}]};
  const read = ()=>faceLedger([run,run,run],[0,0,0],[2,2,2],{meshFraction:0.15,timeFraction:0.05}).intervals[0];
  assert.equal(read().unexplainedJ,0);
  assert.ok(Math.abs(read().hvac.returnJ+1206)<1e-9);
  delete envelope.returnW;
  assert.throws(read,/return heat/);
});

test("native EnergyPlus confirms signed return transfer, resets to zero and keeps internal gains independent",
  {skip:process.env.RUN_ENERGYPLUS!=="1"},async()=>{
    const {model,plan} = airLoopFixture();
    const {epJSON,liveHVAC} = roomSnapshot(plan,()=>({model}));
    const walls = Object.fromEntries(patches.map(p=>[p,0]));
    const native = returns=>replay(epJSON,0,[walls,walls,null],undefined,undefined,
      undefined,liveHVAC,undefined,undefined,undefined,false,returns);
    const {steps} = await native([-30,20,null]);
    const control = await native([0,0,null]);
    assert.deepEqual(steps.map(s=>s.returnW),[-30,20,0]);
    assert.ok(steps[0].airK<control.steps[0].airK);
    // Native gains change with thermal history. Compare like prefixes
    // before varying only the pulse at the candidate minute.
    assert.ok(Math.abs(steps[0].internalW-control.steps[0].internalW)<1e-6);
    const firstOnly = await native([-30,0,null]);
    assert.deepEqual(steps[0],firstOnly.steps[0]);
    assert.ok(steps[1].airK>firstOnly.steps[1].airK);
    assert.ok(Math.abs(steps[1].internalW-firstOnly.steps[1].internalW)<1e-6);
    for (const invalid of [[-30,20],[-30,20,10],[true,20,null],[null,20,null]]) {
      await assert.rejects(native(invalid));
    }
  });
