// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHVAC, checkLiveCase, hvacBalance } from "./live-hvac.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { solveWindow } from "./coupled-window.mjs";
import { operatingPorts } from "./terminal-ports.mjs";

const nodes = {supplyNode:"Supply",returnNode:"Return"};
const measured = {...nodes,massFlowKgS:0.01,temperatureK:286.15,returnK:292.15,sensibleW:-61,systemSteps:2};

test("HVAC must still match the reviewed nodes, even when off", () => {
  assert.ok(checkHVAC(nodes,measured));
  for (const invalid of [{massFlowKgS:NaN},{massFlowKgS:-1},{massFlowKgS:0},{temperatureK:0},
    {systemSteps:0},{returnK:Infinity},{supplyNode:"Other"},{returnNode:"Supply"}]) {
    assert.throws(() => checkHVAC(nodes,{...measured,...invalid}));
    assert.throws(() => checkHVAC(nodes,measured,{...measured,...invalid}));
  }
  assert.throws(() => checkHVAC(nodes,measured,undefined));
  assert.throws(() => checkHVAC({...nodes,returnNode:"SUPPLY"},measured));
});

test("flow, temperatures, sensible heat and on/off state must all settle", () => {
  assert.ok(checkHVAC(nodes,measured,{...measured,massFlowKgS:0.010009,temperatureK:286.154,sensibleW:-61.04}));
  for (const changed of [{massFlowKgS:0.010011},{temperatureK:286.16},{returnK:292.14},{sensibleW:-61.06}]) {
    assert.equal(checkHVAC(nodes,measured,{...measured,...changed}),false);
  }
  const off = {...measured,massFlowKgS:0,sensibleW:0};
  assert.ok(checkHVAC(nodes,off,off));
  assert.equal(checkHVAC(nodes,off,{...off,massFlowKgS:1e-6}),false);
});

const terminals = [
  {id:"west",kind:"supply",patch:"xMin",fromM:[1,1],toM:[2,1.5],flowM3s:0.008,temperatureK:293},
  {id:"east",kind:"return",patch:"xMax",fromM:[1,1],toM:[2,1.5],flowM3s:0.008},
];

test("refuse missing geometry, exhaust substitutions, excessive speed and inconsistent heat", () => {
  assert.throws(() => checkLiveCase(nodes,undefined));
  assert.throws(() => checkLiveCase(nodes,terminals,[{}]),/fixed-flow/);
  assert.throws(() => checkLiveCase(nodes,[terminals[0],{...terminals[1],kind:"exhaust"}]));
  const ports = terminals.map(p => ({...p,velocityMps:[0.1,0,0]}));
  assert.throws(() => operatingPorts(ports,{...measured,massFlowKgS:2}));
  assert.throws(() => operatingPorts(ports,{...measured,massFlowKgS:13}));
  assert.throws(() => hvacBalance(measured,measured,{netJ:-500},10));
  assert.deepEqual(hvacBalance(measured,measured,{netJ:-600},10),{nativeJ:-610,differenceJ:10,limitJ:30.5});
});

const native = process.env.RUN_ENERGYPLUS && process.env.WM_PROJECT_VERSION === "14";
test("both engines iterate on live conditions and restart with the system off",{skip:!native},async () => {
  const model = JSON.parse(execFileSync("python3",["-B","-c",
    "from test_energyplus_exchange import conditioned_room; import json; print(json.dumps(conditioned_room()))"],
  {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
  model["Schedule:Compact"] = {available:{data:[
    "Through: 12/31","For: AllDays","Until: 00:01",1,"Until: 00:02",0,"Until: 24:00",1,
  ].map(field => ({field}))}};
  model["ZoneHVAC:IdealLoadsAirSystem"].Fan.availability_schedule_name = "available";
  const spec = {start:0,intervals:2,substeps:120,maxCellM:0.5,layers:0,withTerminals:true};
  const occupied = [{id:"desk",localM:[1.5,1.5,1.1]}];
  const input = {dimensionsM:[3,3,2.5],spec,model,terminals,liveHVAC:nodes,occupied,originM:[5,8,2]};
  const study = await solveWindow(input);
  assert.equal(study.mode,"two-way",study.reason);
  const [on,off] = study.steps;
  assert.ok(checkHVAC(nodes,on.envelope.hvac,on.appliedHVAC));
  assert.notEqual(study.parent.steps[0].hvac.massFlowKgS,on.appliedHVAC.massFlowKgS);
  assert.equal(on.envelope.terminalW,undefined);
  assert.equal(on.envelope.internalW,60);
  const [supply,outlet] = on.air.ventilation.records;
  assert.ok(Math.abs(supply.massKg+on.appliedHVAC.massFlowKgS*60)<1e-6);
  assert.ok(Math.abs(supply.temperatureK-286.15)<1e-6);
  assert.ok(Math.abs(supply.massKg+outlet.massKg)<1e-6);
  assert.deepEqual(on.air.occupied[0].positionM,[6.5,9.5,3.1]);
  assert.deepEqual(off.air.occupied[0].positionM,on.air.occupied[0].positionM);
  assert.notEqual(off.air.occupied[0].airK,on.air.occupied[0].airK);
  assert.equal(off.air.start,60);
  assert.equal(off.appliedHVAC.massFlowKgS,0);
  assert.equal(off.air.ventilation.netJ,0);
  assert.ok(off.air.ventilation.records.every(p => p.massKg === 0 && p.temperatureK === null));
  await assert.rejects(solveWindow({...input,liveHVAC:{...nodes,supplyNode:"Unrelated"}}),/replay/);
});
