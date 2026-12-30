// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { thermalRoom, integrateHeat, patches } from "./thermal-foam.mjs";
import { cavityBenchmark } from "./cavity.mjs";

const faces = v => Object.fromEntries(patches.map(p => [p,v]));
test("integrate area-weighted rates at substep ends, never count the restart sample twice", () => {
  const text = [20,22,24].flatMap(t => patches.map(p => [t,p,1,12,2*(t-19),t-19].join(" "))).join("\n");
  assert.deepEqual(integrateHeat(text,faces(2),20,2,2),faces(32));
  for (const bad of [text.slice(text.indexOf("\n")),text+"\n22 xMin 1 12 6 3",text.replace("24 ","25 "),
    text.replace("22 xMax","22 missing"),text.replace("6 3","8 3"),text.replace("6 3","NaN 3")]) {
    assert.throws(() => integrateHeat(bad,faces(2),20,2,2));
  }
});

const native = { skip:process.env.WM_PROJECT_VERSION !== "14" };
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
