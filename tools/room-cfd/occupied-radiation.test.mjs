// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { occupiedRadiation, reviewRadiation } from "./occupied-radiation.mjs";
import { patches } from "./room-faces.mjs";
import { solveWindow } from "./coupled-window.mjs";

const close = (a,b) => assert.ok(Math.abs(a-b)<1e-9,`${a} differs from ${b}`);
const input = {
  dimensionsM:[2,2,2],originM:[-4,2,10],occupied:[{id:"seat",localM:[1,1,1]}],
  radiation:reviewRadiation(true,{clothingSurfaceK:306}),
};

function step(x=1,speedMps=0) {
  const occupied = [{id:"seat",positionM:[x-4,3,11],airK:292,speedMps}];
  const faces = Object.fromEntries(patches.map(p => [p,{temperatureK:p==="xMin" ? 320 : 290}]));
  return {stepId:"1/0",air:{end:60,occupied},envelope:{faces}};
}
const report = (steps,options=input) => occupiedRadiation({mode:"two-way",steps},options);

test("equal solid angles in a cube, fourth-power wall average and two convection regimes",() => {
  const faster = step(1,0.25);
  faster.stepId = "1/1";
  faster.air.end = 120;
  const {locations,intervals} = report([step(),faster]);
  for (const p of patches) close(locations[0].viewFactors[p],1/6);
  assert.deepEqual(intervals.map(r => [r.stepId,r.endS]),[["1/0",60],["1/1",120]]);
  const [still,moving] = intervals.map(r => r.samples[0]);
  close(still.meanRadiantK,295.66272308348);
  close(still.hrWm2K,4.313727299917);
  close(still.hcWm2K,4.603720680237);
  close(still.operativeC,20.621806080888);
  close(moving.meanRadiantK,still.meanRadiantK);
  close(moving.hcWm2K,6.05);
  close(moving.operativeC,20.374546922165);
});

test("move toward the hot wall with the same air state, then reflect the room",() => {
  const at = x => report([step(x)],{...input,occupied:[{id:"seat",localM:[x,1,1]}]});
  const left = at(0.1),right = at(1.9);
  const f = left.locations[0].viewFactors;
  close(f.xMin,right.locations[0].viewFactors.xMax);
  close(f.xMin,Math.atan(1/(0.1*Math.sqrt(2.01)))/Math.PI);
  assert.ok(left.intervals[0].samples[0].operativeC > right.intervals[0].samples[0].operativeC);
});

test("remain finite when clothing, all surfaces and still air are isothermal",() => {
  const uniform = step();
  for (const f of Object.values(uniform.envelope.faces)) f.temperatureK = 306;
  uniform.air.occupied[0].airK = 306;
  const [s] = report([uniform]).intervals[0].samples;
  close(s.meanRadiantK,306);
  close(s.hrWm2K,4*3.96e-8*306**3);
  close(s.operativeC,32.85);
});

test("no estimate from fallback, malformed faces, missing air, mismatched probes or unreviewed assumptions",() => {
  assert.throws(() => occupiedRadiation({mode:"one-way",steps:[step()]},input));
  for (const update of [
    s => delete s.envelope.faces.yMin, s => s.envelope.faces.zMax.temperatureK=NaN,
    s => s.air.occupied.length=0, s => s.air.occupied[0].positionM[0]++,
    s => s.air.occupied[0].speedMps=-1, s => s.air.occupied[0].id="wrong",
  ]) {
    const s = step();
    update(s);
    assert.throws(() => report([s]));
  }
  for (const bad of [undefined,{},null,{clothingSurfaceK:20},{clothingSurfaceK:306,operativeC:23}]) {
    assert.throws(() => reviewRadiation(true,bad));
  }
  assert.equal(reviewRadiation(false,undefined),undefined);
});

test("pair native inside face temperatures with the accepted CFD air sample",{
  skip:process.env.RUN_ENERGYPLUS !== "1" || process.env.WM_PROJECT_VERSION !== "14",
},async () => {
  const model = JSON.parse(execFileSync("python3",["-B","-c",
    "from test_energyplus_exchange import room; import json; print(json.dumps(room()))"],
  {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
  const options = {...input,dimensionsM:[3,3,2.5],occupied:[{id:"seat",localM:[1.5,1.5,1.25]}]};
  const run = await solveWindow({...options,model,spec:{start:0,intervals:1,substeps:60,maxCellM:0.5,layers:0}});
  assert.equal(run.mode,"two-way",run.reason);
  const {air,envelope} = run.steps[0];
  const [s] = occupiedRadiation(run,options).intervals[0].samples;
  assert.equal(s.airK,air.occupied[0].airK);
  assert.equal(s.speedMps,air.occupied[0].speedMps);
  assert.deepEqual(s.positionM,[-2.5,3.5,11.25]);
  const walls = patches.map(p => envelope.faces[p].temperatureK);
  assert.ok(s.meanRadiantK>=Math.min(...walls) && s.meanRadiantK<=Math.max(...walls));
  assert.ok(s.operativeC+273.15>Math.min(s.airK,s.meanRadiantK));
  assert.ok(s.operativeC+273.15<Math.max(s.airK,s.meanRadiantK));
});
