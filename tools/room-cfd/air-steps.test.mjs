// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { airSchedule, boundaryRate, timeReview, AirStepError } from "./air-steps.mjs";
import { roomRefinements } from "./reviewed-exchange.mjs";
import { checkAir, solveWindow } from "./coupled-window.mjs";

const spec = {adaptiveTimeStep:true,substeps:12,intervals:2,playbackFrames:8};
const signal = new AbortController().signal;
const port = {patch:"zMax",velocityMps:[0,0,-0.01]};
const grid = [[1],[1],[0.25,0.05]];

test("use normal speed on the actual side, round up for playback and reset the trial",async () => {
  assert.equal(boundaryRate([{...port,patch:"zMin"}],grid),0.04);
  assert.throws(()=>boundaryRate([{...port,patch:"wrong"}],grid));
  const clock = airSchedule(spec);
  const interval = clock.interval(0,0,60);
  const budgets = [];
  await interval.run(async limits => {
    budgets.push(limits);
    try {
      interval.before([port],grid);
      interval.measured(0.5);
    } catch (error) {
      assert.ok(error instanceof AirStepError);
    }
  });
  // 0.01 m/s x 60 s / (0.05 m x 0.4) = 30. Double the resulting
  // integer count and keep eight evenly spaced playback frames.
  assert.equal(interval.steps(),32);
  assert.deepEqual(budgets.map(r=>r.iterations),[12,11]);
  assert.ok(budgets[1].timeoutMs<=budgets[0].timeoutMs);
  assert.equal(clock.interval(0,2,60).steps(),64);
  assert.equal(clock.interval(1,0,60).steps(),12);
  assert.equal(interval.report().deltaS,1.875);
  assert.equal(interval.report().adjustments[0].source,"boundary");
});

test("a late peak invalidates both earlier grids and preserves an independent next interval",async () => {
  const order = [];
  const {runs} = await roomRefinements({spec},signal,async ({captureFrames},s,clock,stage)=>{
    assert.equal(captureFrames,stage===2 ? 8 : undefined);
    order.push(stage);
    const interval = clock.interval(0,stage,60);
    let first = true;
    await interval.run(async () => {
      interval.before([],[]);
      try { interval.measured(first && stage===2 ? 1.1 : 0.25); }
      catch (error) { assert.ok(error instanceof AirStepError); }
      first = false;
    });
    return {mode:"two-way",parent:{id:1},steps:[{timeStep:interval.report()},{timeStep:clock.interval(1,stage,60).report()}]};
  });
  assert.deepEqual(order,[0,1,2,0,1]);
  assert.deepEqual(runs.map(r=>r.steps.map(s=>s.timeStep.steps)),[[36,12],[36,12],[72,24]]);
  assert.deepEqual(runs.map(r=>r.steps[0].timeStep.attempts),[2,2,2]);
  assert.equal(runs[2].steps[0].timeStep.adjustments[0].source,"measured");
  await assert.rejects(roomRefinements({spec},AbortSignal.abort(),()=>assert.fail()),/abort/i);
  await assert.rejects(roomRefinements({spec},signal,()=>({mode:"two-way",steps:[]})),/schedule/);
});

test("retain sharp limits on air steps, total attempts, sensible storage and Courant number",async () => {
  for (const invalid of [{substeps:1001},{substeps:0},{playbackFrames:7}]) {
    assert.throws(()=>airSchedule({...spec,...invalid}));
  }
  const high = airSchedule({...spec,substeps:1000}).interval(0,0,60);
  assert.throws(()=>high.measured(0.51),/reviewed limit/);
  assert.deepEqual(high.report().stepLimit,{minimum:1020,ceiling:1000});
  assert.throws(()=>high.measured(NaN),/Courant/);
  const interval = airSchedule(spec).interval(0,0,60);
  const result = await interval.run(async () => {
    interval.before([],[]);
    try { interval.measured(0.51); }
    catch (error) { assert.ok(error instanceof AirStepError); }
  });
  assert.equal(result.mode,"one-way");
  assert.match(result.reason,/budget/);
  assert.equal(result.failureCode,"trial-limit");
  assert.ok(interval.report().attempts<=12);
  const stable = {start:0,end:60,energyJ:{},residualJ:0,maxCo:0.5};
  checkAir(stable,0,60,0);
  assert.throws(()=>checkAir({...stable,residualJ:4},0,60,0),/storage/);
  assert.throws(()=>checkAir({...stable,maxCo:0.50001},0,60,0),/Courant/);
});

test("both engines restart on measured instability and meter only the accepted trajectory",
  {skip:process.env.WM_PROJECT_VERSION!=="14" || !process.env.RUN_ENERGYPLUS},async () => {
    const model = JSON.parse(execFileSync("python3",["-B","-c",
      "from test_energyplus_exchange import room; import json; print(json.dumps(room()))"],
    {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
    const terminals = [
      {id:"S",kind:"supply",patch:"zMax",fromM:[0.5,1],toM:[1,1.5],flowM3s:0.01,temperatureK:293},
      {id:"R",kind:"return",patch:"zMax",fromM:[2,1],toM:[2.5,1.5],flowM3s:0.01},
    ];
    const input = {model,terminals,dimensionsM:[3,3,2.5],captureFrames:2};
    const request = {start:0,intervals:1,maxCellM:0.5,layers:0,substeps:2};
    const result = await solveWindow({...input,spec:{...request,adaptiveTimeStep:true}});
    assert.equal(result.mode,"two-way",result.reason);
    assert.equal(result.qualified,false);
    const [{air,timeStep,history}] = result.steps;
    assert.deepEqual(timeStep.adjustments.map(a=>a.source),["boundary","measured"]);
    assert.equal(timeStep.adjustments[0].to,12);
    assert.ok(timeStep.steps>12 && timeStep.steps<=1000);
    assert.ok(air.maxCo<=0.5 && history.length>=2);
    assert.deepEqual(result.fields.frames.map(f=>f.endS),[30,60]);
    assert.ok(Math.abs(air.ventilation.records[0].massKg+0.72)<1e-7);
    const fixed = await solveWindow({...input,spec:{...request,substeps:12}});
    assert.equal(fixed.mode,"one-way");
    assert.match(fixed.reason,/Courant/);
    assert.equal(fixed.fields,undefined);
  });


test("reserve the reviewed cadence on fitted grids for high design rates without increasing limits",()=>{
  const timing = {step:{number_of_timesteps_per_hour:60}};
  const requested = {...spec,substeps:600,playbackFrames:12};
  const high = timeReview(requested,5,timing,true);
  assert.equal(high.nominalBoundaryCo,0.5);
  assert.equal(high.initialBaseSteps,996);
  assert.equal(high.nominalAboveLimit,false);
  assert.equal(timeReview(requested,4,timing,true).initialBaseSteps,600);
  assert.equal(timeReview(requested,5,timing).initialBaseSteps,600);
  assert.equal(timeReview(requested,10,timing,true).nominalAboveLimit,true);
  for (const n of [0,599,997,998,1000,1002,Infinity]) {
    assert.throws(()=>airSchedule(requested,undefined,false,n),/starting/);
  }
  const schedule = airSchedule(requested,undefined,false,high.initialBaseSteps);
  assert.equal(schedule.interval(0,0,60).steps(),996);
  assert.equal(schedule.interval(0,2,60).steps(),1992);
  assert.throws(()=>schedule.interval(0,0,60).measured(0.51),/reviewed limit/);
});
