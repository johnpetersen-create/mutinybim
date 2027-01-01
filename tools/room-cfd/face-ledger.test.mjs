// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { faceLedger } from "./face-ledger.mjs";
import { patches } from "./room-faces.mjs";

function trial(q) {
  const energyJ = {xMin:100,xMax:-50,yMin:0,yMax:0,zMin:0,zMax:q};
  const faces = Object.fromEntries(patches.map(p => [p,{id:"surface "+p,areaM2:4,temperatureK:295,
    coefficient:0,nativeToAirW:0,toSolidW:-energyJ[p]/10,toAirW:energyJ[p]/10}]));
  return {mode:"two-way",steps:[{stepId:"3/9",durationS:10,
    air:{start:0,end:10,energyJ,storageJ:69+q,residualJ:-1},envelope:{faces,internalW:2}}]};
}
const read = runs => faceLedger(runs,[3,4,9],[2,2,2],{meshFraction:0.15,timeFraction:0.05});

test("room totals count heat once and identify a locally sensitive ceiling",() => {
  const {review,intervals:[row]} = read([trial(-8),trial(-10),trial(-10)]);
  assert.deepEqual(review,[{stepId:"3/9",patch:"zMax",id:"surface zMax",mesh:true,time:false}]);
  assert.deepEqual([row.gainsJ,row.wallInJ,row.wallOutJ,row.storedJ,row.unexplainedJ],[20,100,60,59,1]);
  const ceiling = row.faces[5];
  assert.deepEqual(ceiling.centreM,[4,5,11]);
  assert.deepEqual([ceiling.toSolidJ,ceiling.toAirJ,ceiling.interfaceJ,ceiling.meanToAirWm2],[10,-10,0,-0.25]);
  assert.equal(ceiling.mesh.fraction,0.2);
  assert.equal(row.faces[2].time.fraction,0);
  assert.equal(read([trial(1),trial(1),trial(-1)]).review[0].time,true);
});

test("native HVAC and CFD heat stay separate in the ledger",() => {
  const runs = [trial(0),trial(0),trial(0)];
  for (const {steps:[step]} of runs) {
    step.appliedHVAC = step.envelope.hvac = {supplyNode:"A",returnNode:"B",massFlowKgS:0.01,
      temperatureK:286.15,returnK:292.15,sensibleW:-61,systemSteps:1};
    step.air.ventilation = {netJ:-600};
    step.air.storageJ -= 600;
  }
  const [row] = read(runs).intervals;
  assert.equal(row.terminalJ,-600);
  assert.equal(row.hvac.nativeJ,-610);
  assert.equal(row.hvac.differenceJ,10);
  assert.equal(row.unexplainedJ,1);
  runs[2].steps[0].envelope.terminalW = -60;
  assert.throws(() => read(runs),/Ambiguous/);
});

test("reject partial, mismatched, nonfinite or unbalanced studies",() => {
  for (const change of [
    r => r.mode="one-way",r => r.steps[0].stepId="3/8",r => r.steps[0].envelope.faces.xMax.id="other",
    r => r.steps[0].air.energyJ.yMin=NaN,r => r.steps[0].envelope.faces.xMin.toSolidW=0,
    r => r.steps[0].air.storageJ=8,r => r.steps[0].envelope.faces.xMin.coefficient=0.1,
  ]) {
    const last=trial(0);
    change(last);
    assert.throws(() => read([trial(0),trial(0),last]));
  }
});

test("account for the applied gain without magnifying an accepted rate discrepancy",() => {
  const runs=[trial(0),trial(0),trial(0)];
  const row=runs[2].steps[0];
  row.appliedGainsJ=20;
  row.envelope.internalW+=0.000005;
  assert.equal(read(runs).intervals[0].gainsJ,20);
  row.envelope.internalW+=0.01;
  assert.throws(() => read(runs), /gain readback/);
});

test("reject duplicate surfaces or intervals and clocks that shifted between runs",() => {
  const runs=() => [trial(0),trial(0),trial(0)];
  const duplicate=runs();
  for (const r of duplicate) r.steps[0].envelope.faces.yMin.id="surface xMin";
  assert.throws(() => read(duplicate), /surfaces/);
  const repeated=runs();
  for (const r of repeated) r.steps.push(r.steps[0]);
  assert.throws(() => read(repeated), /intervals/);
  const shifted=runs();
  shifted[0].steps[0].air.start=5;
  shifted[0].steps[0].air.end=15;
  assert.throws(() => read(shifted), /intervals/);
});

test("window convection enters the ledger once while transmitted radiation stays in the surface balance",()=>{
  const runs = [trial(0),trial(0),trial(0)];
  for (const {steps:[step]} of runs) {
    step.envelope.faces.xMin.opaqueAreaM2 = 2;
    step.appliedSolar = {windowW:5,windows:[{id:"w",host:"xMin",areaM2:2,toAirW:5,transmittedW:500}]};
    step.envelope.solar = structuredClone(step.appliedSolar);
    step.air.storageJ += 50;
  }
  const [row] = read(runs).intervals;
  assert.equal(row.windowJ,50);
  assert.equal(row.unexplainedJ,1);
  assert.equal(row.faces[0].meanToAirWm2,5);
  runs[2].steps[0].envelope.solar.windowW = 4;
  runs[2].steps[0].envelope.solar.windows[0].toAirW = 4;
  assert.throws(()=>read(runs),/Window heat readback/);
});
