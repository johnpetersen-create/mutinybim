// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compilePorts, seriesValues } from "./terminal-ports.mjs";
import { patches, thermalRoom } from "./thermal-foam.mjs";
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

const native = process.env.WM_PROJECT_VERSION==="14";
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
