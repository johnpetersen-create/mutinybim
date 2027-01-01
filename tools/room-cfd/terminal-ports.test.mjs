// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compilePorts, portTemperature, seriesValues, terminalBudget } from "./terminal-ports.mjs";
import { patches, thermalRoom } from "./thermal-foam.mjs";
import { apertureFlow } from "./dynamic-openings.mjs";
import { solveWindow } from "./coupled-window.mjs";

const dimensionsM = [3,3,2.5];
const widths = dimensionsM.map(d => Array(d*2).fill(0.5));
const terminals = [
  {id:"S",kind:"supply",patch:"xMin",fromM:[1,1],toM:[2,1.5],flowM3s:0.01,temperatureK:292},
  {id:"R",kind:"return",patch:"xMax",fromM:[1,1],toM:[1.5,1.5],flowM3s:0.006},
  {id:"E",kind:"exhaust",patch:"xMax",fromM:[1.5,1],toM:[2,1.5],flowM3s:0.004},
];

test("align each port, preserve axes and reject ambiguous or unbalanced cases",() => {
  const compile = rows => compilePorts(rows,dimensionsM,widths);
  const [s,r,e] = terminals;
  const ports = compile(terminals);
  assert.deepEqual(ports.map(p => p.areaM2),[0.5,0.25,0.25]);
  assert.deepEqual(ports[0].velocityMps,[0.02,0,0]);
  assert.deepEqual(compile([{...s,patch:"zMax"},r,e])[0].velocityMps,[0,0,-0.02]);
  for (const change of [{id:"S"},{fromM:[1,1]},{toM:[2.3,1.5]},{toM:[4,1.5]},
    {flowM3s:0.002},{flowM3s:NaN},{temperatureK:295},{command:"unsafe"}]) {
    assert.throws(() => compile([s,r,{...e,...change}]));
  }
  assert.throws(() => compile([s,{...r,fromM:[0,0],toM:[3,2.5]},e]));
  assert.throws(() => compile([]));
  assert.deepEqual(seriesValues("# T phi\n30 3\n30.5 4\n31 5",30,0.5,2),[4,5]);
  for (const data of ["30.5 4","30 0\n30 0\n30.5 4\n31 4","30.5 4\n30.5 4","30.5 4\n31 nan","31 4\n31.5 5"]) {
    assert.throws(() => seriesValues(data,30,0.5,2));
  }
});

test("pressure inlets exchange heat with the reservoir in proportion to actual mass flow",()=>{
  const p = {kind:"supply",band:"low",flowM3s:0.01,areaM2:2,temperatureK:294};
  assert.equal(portTemperature(p),"type externalTemperature; Ta constant 294; h uniform 6.03; value uniform 294;");
  assert.match(portTemperature({...p,areaM2:1}),/h uniform 12.06;/);
  assert.match(portTemperature({...p,flowM3s:0.005}),/h uniform 3.015;/);
  assert.equal(portTemperature({...p,flowM3s:0}),"type zeroGradient;");
  assert.equal(portTemperature({...p,kind:"exhaust"}),"type zeroGradient;");
  assert.equal(portTemperature(terminals[0]),"type fixedValue; value uniform 292;");
  assert.throws(()=>portTemperature({...p,temperatureK:"294"}),/temperature/);
  assert.throws(()=>portTemperature({...p,areaM2:0}),/area/);
});

test("opposing heat errors across substeps cannot qualify an inlet",async t=>{
  const root = await mkdtemp(join(tmpdir(),"inlet-meter-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const ports = [];
  async function sample(key,first,last=first) {
    const dir = join(root,"postProcessing",key,"0");
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,"surfaceFieldValue.dat"),"# Area : 1\n1 "+first+"\n2 "+last+"\n");
  }
  for (const [name,kind,kgS] of [["low","supply",-0.01],["high","exhaust",0.01]]) {
    ports.push({id:name,name,kind,band:name,areaM2:1,flowM3s:0.01/1.2,temperatureK:294});
    await sample(name+"mass",kgS);
    await sample(name+"thermal",295*kgS);
  }
  // 295 K at the face and 294 K upstream require 10.05 W of outward diffusion.
  await sample("highq",0);
  await sample("lowq",10.05);
  const {openingJ} = await terminalBudget(root,ports,0,1,2);
  assert.ok(Math.abs(openingJ+20.1)<1e-9);
  await sample("lowq",10.11,9.99);
  await assert.rejects(terminalBudget(root,ports,0,1,2),/inlet band sensible heat/);
});

const native = process.env.WM_PROJECT_VERSION==="14";
test("a closing door carries the same inlet enthalpy on both grids, including flow reversal",
  {skip:!native},async ()=>{
    const schedule = [[0.006,294],[0.00006,294],[0,294],[0.006,298]]
      .map(([fraction,temperatureK])=>({fraction,temperatureK,pressurePa:0}));
    const openings = [{elementId:"door",patch:"yMin",fromM:[1,0],toM:[2,2],dischargeCoefficient:0.6,schedule}];
    const trial = {temperatureK:Object.fromEntries(patches.map(x=>[x,296])),durationS:1,steps:10,internalW:0};
    const grids = [];
    for (const layers of [4,6]) {
      const room = await thermalRoom({dimensionsM,initialK:296,maxCellM:0.5,layers,openings});
      const heat = [];
      try {
        for (const [i,state] of schedule.entries()) {
          const flow = apertureFlow(openings,i,296);
          const {ventilation:v} = await room.trial({...trial,openingFlow:flow});
          if (!state.fraction) {
            assert.ok(v.records.every(p=>p.heatJ===0 && p.massKg===0));
            continue;
          }
          const inlet = v.records[i===3 ? 1 : 0];
          const expectedJ = -inlet.massKg*1005*(state.temperatureK-293.15);
          assert.ok(expectedJ>0 && Math.abs(inlet.heatJ-expectedJ)<0.001);
          assert.ok(Math.abs(inlet.advectiveJ+inlet.diffusiveJ-inlet.heatJ)<1e-9);
          heat.push(inlet.heatJ);
        }
      } finally { await room.dispose(); }
      assert.ok(Math.abs(heat[1]/heat[0]-0.01)<0.0001);
      grids.push(heat);
    }
    assert.ok(grids[0].every((value,i)=>Math.abs(value-grids[1][i])<0.001));
  });

test("OpenFOAM meters supply, return and exhaust even across retries and restart",{skip:!native},async () => {
  const room = await thermalRoom({dimensionsM,initialK:293,maxCellM:0.5,terminals});
  try {
    const trial = () => room.trial({temperatureK:Object.fromEntries(patches.map(x=>[x,293])),
      durationS:10,steps:20,internalW:0});
    const a = await trial(), b = await trial();
    assert.deepEqual(a,b);
    assert.throws(() => room.accept(a));
    room.accept(b);
    const c = await trial();
    assert.equal(c.start,10);
    for (const {ventilation:v,residualJ} of [a,c]) {
      assert.deepEqual(v.records.map(p=>Number(p.massKg.toFixed(6))),[-0.12,0.072,0.048]);
      assert.ok(Math.abs(v.imbalanceKg)<1e-9);
      // Supply one degree cooler than the room. The exhaust is still near 293 K.
      const advectiveJ = v.records.reduce((s,p) => s+p.advectiveJ,0);
      assert.ok(Math.abs(advectiveJ + 0.12*1005)<0.1);
      assert.ok(v.records[0].diffusiveJ<0);
      assert.ok(Math.abs(v.netJ-advectiveJ-v.records[0].diffusiveJ)<1e-6);
      assert.ok(Math.abs(residualJ)<0.6);
    }
  } finally { await room.dispose(); }
});

test("the native replay counts ventilation once, separately from people and walls",
  {skip:!native || !process.env.RUN_ENERGYPLUS},async () => {
    const model = JSON.parse(execFileSync("python3",["-B","-c",
      "from test_energyplus_exchange import room; import json; print(json.dumps(room()))"],
    {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
    const result = await solveWindow({model,dimensionsM,terminals,
      spec:{start:0,intervals:2,substeps:120,maxCellM:0.5,layers:0}});
    assert.equal(result.mode,"two-way",result.reason);
    assert.equal(result.steps.length,2);
    for (const {air,envelope,durationS} of result.steps) {
      assert.ok(Math.abs(envelope.internalW-60)<1e-6);
      assert.ok(envelope.terminalW<0);
      assert.ok(Math.abs(air.ventilation.netJ-durationS*envelope.terminalW)<1e-5);
      // Apply the existing 1% sensible throughput budget and independently
      // reconstruct storage. Counting the inlet as internal gain fails both.
      const walls = Object.values(air.energyJ);
      const expected = 60*durationS+walls.reduce((a,b)=>a+b,0)+air.ventilation.netJ;
      const throughput = 60*durationS+walls.reduce((a,b)=>a+Math.abs(b),0)+Math.abs(air.ventilation.netJ);
      assert.ok(Math.abs(air.storageJ-expected-air.residualJ)<1e-6);
      assert.ok(Math.abs(air.storageJ-expected)<0.01*throughput);
      assert.ok(Math.abs(air.storageJ-expected-air.ventilation.netJ)>0.01*throughput);
      assert.ok(Math.abs(air.storageJ-expected+air.ventilation.netJ)>0.01*throughput);
    }
  });
