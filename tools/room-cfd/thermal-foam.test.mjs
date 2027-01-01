// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { thermalRoom, integrateHeat, patches, pressureSolvers, verifyClippedPressure, peakCourant } from "./thermal-foam.mjs";
import { cavityBenchmark } from "./cavity.mjs";

const faces = v => Object.fromEntries(patches.map(p => [p,v]));
test("keep absolute pressure convergence on every final pass and all orthogonal solves", () => {
  const orthogonal = pressureSolvers(false);
  assert.match(orthogonal,/"p_rgh\.\*" .*tolerance 1e-10; relTol 0;/);
  const clipped = pressureSolvers(true);
  assert.match(clipped,/p_rgh \{ .*tolerance 1e-10; maxIter 1000; relTol 0\.1;/);
  assert.match(clipped,/p_rghFinal \{ \$p_rgh; relTol 0; \}/);
});

test("reject missing, invalid and unconverged clipped-cell pressure solves within each step",()=>{
  const pass = residual=>"DICPCG:  Solving for p_rgh, Initial residual = 0.1, Final residual = "+residual+", No Iterations 12\n";
  const loop = pass("0.01").repeat(5)+pass("9.99e-11");
  const log = "Time = 30s\n"+loop.repeat(2)+"Time = 60s\n"+loop.repeat(2);
  verifyClippedPressure(log,2);
  for (const bad of [log.replace("9.99e-11","1.01e-10"),log.replace("0.01","nan"),
    log.replace("Iterations 12","Iterations 1000"),log.replace(loop,""),
    log.replace("Time = 60s\n"+loop,loop+"Time = 60s\n")]) {
    assert.throws(()=>verifyClippedPressure(bad,2),/pressure/);
  }
});

test("include the final flux peak and reject incomplete Courant evidence",()=>{
  const history = [0,0,0.3].map(n=>"Courant Number mean: 0 max: "+n+"\n").join("");
  const endpoint = "internalField nonuniform List<scalar> 2 (0.1 0.51);";
  assert.equal(peakCourant(history,2,endpoint,2),0.51);
  assert.equal(peakCourant(history,2,"internalField uniform 0.2;",2),0.3);
  assert.throws(()=>peakCourant(history,3,endpoint,2),/Courant/);
  assert.throws(()=>peakCourant(history,2,endpoint,3),/Courant/);
  for (const bad of ["nan","-0.1",""]) {
    assert.throws(()=>peakCourant(history,2,endpoint.replace("0.51",bad),2),/Courant/);
  }
});

test("integrate area-weighted rates at substep ends, never count the restart sample twice", () => {
  const text = [20,22,24].flatMap(t => patches.map(p => [t,p,1,12,2*(t-19),t-19].join(" "))).join("\n");
  assert.deepEqual(integrateHeat(text,faces(2),20,2,2),faces(32));
  for (const bad of [text.slice(text.indexOf("\n")),text+"\n22 xMin 1 12 6 3",text.replace("24 ","25 "),
    text.replace("22 xMax","22 missing"),text.replace("6 3","8 3"),text.replace("6 3","NaN 3")]) {
    assert.throws(() => integrateHeat(bad,faces(2),20,2,2));
  }
});

const native = { skip:process.env.WM_PROJECT_VERSION !== "14" };
test("a fitted room includes buoyancy at the first endpoint and restarts on the new clock",native,async ()=>{
  const domain = {footprintM:[[0,0],[3,0],[3,2],[2,3],[0,3]],cutsM:[[0,2,3],[0,2,3],[0,2.5]],obstructions:[]};
  const mapping = {faces:{shell:{areaM2:17+(10+Math.SQRT2)*2.5}},locate:()=>"shell"};
  const room = await thermalRoom({domain,mapping,dimensionsM:[3,3,2.5],initialK:293,maxCellM:0.5});
  const warm = {temperatureK:{shell:295},internalW:0,durationS:1,steps:1};
  try {
    const first = await room.trial(warm);
    // Before the single step there was no flux. The final field has flow.
    assert.ok(first.maxCo>0);
    room.accept(first);
    const next = await room.trial({...warm,steps:4});
    assert.equal(next.start,1);
    assert.ok(next.maxCo>0);
  } finally {
    await room.dispose();
  }
});

test("no artificial startup heat, same checkpoint for every trial, single advance",native,async () => {
  const room = await thermalRoom({dimensionsM:[3,3,2.5],initialK:293,maxCellM:0.5});
  try {
    const input = {temperatureK:faces(293),internalW:0,durationS:60,steps:60};
    const neutral = await room.trial(input);
    assert.ok(Math.abs(neutral.storageJ) < 1e-5);
    const warm = {...input,internalW:60,temperatureK:{...input.temperatureK,xMin:294}};
    const first = await room.trial(warm);
    const second = await room.trial(warm);
    assert.deepEqual(first,second);
    assert.ok(first.energyJ.xMin > 0 && first.energyJ.xMax < 0);
    assert.ok(Math.abs(first.residualJ) < 4);
    assert.throws(() => room.accept(first));
    room.accept(second);
    assert.throws(() => room.accept(second));
    const next = await room.trial(warm);
    assert.equal(next.start,60);
    assert.ok(next.meanK > second.meanK);
  } finally {
    await room.dispose();
  }
});

test("two meshes and two time steps resolve the reference cavity", native,async () => {
  const results = await cavityBenchmark();
  assert.equal(results.length,3);
  console.log(results);
});

test("wall layers preserve still air, volume and the total cell budget",native,async () => {
  await assert.rejects(thermalRoom({dimensionsM:[3,3,3],maxCellM:0.1,initialK:293,layers:6}),/50,000/);
  for (const layers of [4,6]) {
    const room = await thermalRoom({dimensionsM:[3,3,2.5],initialK:293,maxCellM:1,layers});
    try {
      assert.deepEqual(room.counts,Array(3).fill(3+2*layers));
      const trial = await room.trial({temperatureK:faces(293),internalW:0,durationS:1,steps:10});
      assert.ok(Math.abs(trial.storageJ) < 1e-5);
      assert.ok(trial.maxCo < 1e-6);
    } finally {
      await room.dispose();
    }
  }
});

test("fractional timesteps restart at the physical boundary despite directory round-off",native,async () => {
  const room = await thermalRoom({dimensionsM:[2,2,2],initialK:300,maxCellM:1});
  try {
    for (const start of [0,60,120]) {
      const result = await room.trial({temperatureK:faces(300),internalW:0,durationS:60,steps:600});
      assert.equal(result.start,start);
      assert.ok(Math.abs(result.meanK-300)<1e-8);
      room.accept(result);
    }
  } finally {
    await room.dispose();
  }
});

test("changing air-step counts preserves every intermediate field and the next restart",native,async ()=>{
  const room = await thermalRoom({dimensionsM:[2,2,2],initialK:293,maxCellM:1,captureFrames:4});
  try {
    // The cumulative index after 92 steps is not divisible by 60/4.
    for (const [i,steps] of [92,60,104].entries()) {
      const trial = await room.trial({temperatureK:faces(293),internalW:0,durationS:60,steps});
      const frames = await room.capture(trial);
      assert.deepEqual(frames.map(f=>f.endS),[15,30,45,60].map(t=>60*i+t));
      assert.ok(frames.every(f=>f.temperaturesK.length===8 && f.velocitiesMps.length===8));
      room.accept(trial);
    }
  } finally {
    await room.dispose();
  }
});
