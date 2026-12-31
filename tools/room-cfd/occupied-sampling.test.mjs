// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { occupiedPoints, occupiedCells, sampleOccupied } from "./occupied-sampling.mjs";
import { temperatureCells, thermalRoom, patches } from "./thermal-foam.mjs";
import { velocityCells } from "./openfoam.mjs";

const dims = [3,2,2];
const seat = {id:"aisle",localM:[0.25,1,1.5]};

test("generate bounded grids in room coordinates and reject ambiguous locations",() => {
  const points = occupiedPoints(undefined,dims);
  assert.equal(points.length,36);
  assert.deepEqual(points[4],{id:"grid-2-2-1",localM:[1.5,1,0.1]});
  assert.equal(occupiedPoints(undefined,[3,2,1.7]).length,27);
  const grid = {columns:2,rows:1,heightsM:[0.6]};
  assert.deepEqual(occupiedPoints(grid,dims).map(p => p.localM),[[0.75,1,0.6],[2.25,1,0.6]]);
  for (const bad of [null,{}, {...grid,columns:1.5},{...grid,heightsM:[0.6,0.6]},
    {...grid,columns:16,rows:9},{...grid,heightsM:[2]}, {seats:[]},
    {seats:[seat,{...seat,id:"other"}]}, {seats:[seat,{...seat,localM:[1,1,1]}]},
    ...[0,3,NaN,Infinity].map(x => ({seats:[{...seat,localM:[x,1,1]}]}))]) {
    assert.throws(() => occupiedPoints(bad,dims));
  }
});

test("read graded cells in X-fastest order and distinguish requested and cell coordinates",() => {
  const cells = occupiedCells([seat],[[0.125,2.75,0.125],[1,1],[1,1]],[-2,4,10],dims);
  const t = Array.from({length:12},(_,i) => 280+i).join(" ");
  const u = Array.from({length:12},(_,i) => `(${i/10} -2 2)`).join("\n");
  const air = temperatureCells(`internalField nonuniform List<scalar> 12 (${t});`,12);
  const velocity = velocityCells(`internalField nonuniform List<vector> 12 (${u});`,12);
  assert.deepEqual(sampleOccupied(cells,air,velocity),[{
    id:"aisle",cell:[1,1,1],positionM:[-1.75,5,11.5],centreM:[-0.5,5.5,11.5],
    airK:290,velocityMps:[1,-2,2],speedMps:3,
  }]);
  const still = sampleOccupied(cells,temperatureCells("internalField uniform 293;",12),
    velocityCells("internalField uniform (0 0 0);",12));
  assert.equal(still[0].airK,293);
  assert.equal(still[0].speedMps,0);
});

test("refuse incomplete or nonphysical checkpoint fields even outside the selected cells",() => {
  for (const bad of ["uniform 400","nonuniform List<scalar> 2 (300)","nonuniform List<scalar> 2 (300 NaN)"]) {
    assert.throws(() => temperatureCells("internalField "+bad+";",2));
  }
  assert.throws(() => velocityCells("internalField nonuniform List<vector> 2 ((0 0 0));",2));
  assert.throws(() => velocityCells("internalField uniform (0 NaN 0);",2));
});

test("sample the native checkpoint after retrying a nonuniform thermal trial",
  {skip:process.env.WM_PROJECT_VERSION !== "14"},async t => {
    const occupied = [{id:"warm",localM:[0.01,1,1]}, {id:"cool",localM:[2.99,1,1]}];
    const room = await thermalRoom({dimensionsM:dims,maxCellM:0.5,layers:4,initialK:293,occupied});
    t.after(() => room.dispose());
    const input = {temperatureK:Object.fromEntries(patches.map(p => [p,293])),internalW:0,durationS:2,steps:40};
    const still = await room.trial(input);
    assert.ok(still.occupied.every(s => Math.abs(s.airK-293) < 1e-8 && s.speedMps < 1e-8));
    const heat = {...input,temperatureK:{...input.temperatureK,xMin:295,xMax:291}};
    const warm = await room.trial(heat);
    const [left,right] = warm.occupied;
    assert.ok(left.airK > 293 && right.airK < 293);
    assert.ok(left.velocityMps[2] > 0 && right.velocityMps[2] < 0);
    assert.throws(() => room.accept(still));
    assert.deepEqual((await room.trial(heat)).occupied,warm.occupied);
  });
