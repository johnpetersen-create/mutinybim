// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { solveWindow } from "./coupled-window.mjs";
import { jetAtFlow, liveJetSpec } from "./jet-profile.mjs";
import { liveJetChecks, prepareJets } from "./live-jet.mjs";
import { checkLiveCase } from "./live-hvac.mjs";
import { compilePorts } from "./terminal-ports.mjs";

const nodes = {supplyNode:"Supply",returnNode:"Return"};
const terminals = [
  {id:"west",kind:"supply",patch:"xMin",fromM:[1,1],toM:[2,1.5],flowM3s:0.008,temperatureK:293},
  {id:"east",kind:"return",patch:"xMax",fromM:[1,1],toM:[2,1.5],flowM3s:0.008},
];
const dimensionsM = [3,3,2.5];
const jets = [{
  profile:{elementId:"unit",connectorId:"neck",typeId:"type",manufacturer:"Synthetic",product:"Outlet",
    source:"Test profile",minM3s:0.005,maxM3s:0.05,jets:[{fraction:1,localDirection:[1,0,0],effectiveAreaM2:0.5}]},
  rotationDeg:0,observationSource:"Synthetic observations",
  outlets:[{portId:"west",operatingPoints:[
    {flowM3s:0.006,turbulenceIntensity:0.22,lengthScaleM:0.025,
      observations:[{distanceM:0.5,axialMps:0.01},{distanceM:1,axialMps:0.006}]},
    {flowM3s:0.04,turbulenceIntensity:0.16,lengthScaleM:0.045,
      observations:[{distanceM:0.5,axialMps:0.06},{distanceM:1,axialMps:0.038}]},
  ]}],
}];

const native = process.env.RUN_ENERGYPLUS && process.env.WM_PROJECT_VERSION==="14";
test("native live supply changes, turns off and resumes with new turbulence and evidence",{skip:!native},async () => {
  const model = JSON.parse(execFileSync("python3",["-B","-c",
    "from test_energyplus_exchange import conditioned_room; import json; print(json.dumps(conditioned_room()))"],
  {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
  model["Schedule:Compact"] = {available:{data:[
    "Through: 12/31","For: AllDays","Until: 00:01",1,"Until: 00:02",0,"Until: 24:00",1,
  ].map(field => ({field}))}};
  model["ZoneHVAC:IdealLoadsAirSystem"].Fan.availability_schedule_name = "available";
  const spec = {start:0,intervals:3,substeps:120,maxCellM:0.5,layers:0,withTerminals:true};
  const input = {dimensionsM,spec,model,terminals,liveHVAC:nodes,jets};
  const study = await solveWindow(input);
  assert.equal(study.mode,"two-way",study.reason);
  const [on,off,restarted] = study.steps;
  assert.equal(study.qualified,false);
  assert.equal(off.air.jetValidation.state,"off");
  assert.equal(off.air.jetValidation.passed,null);
  assert.equal(off.air.ventilation.netJ,0);
  assert.ok(off.air.ventilation.records.every(r => r.massKg===0));
  assert.equal(restarted.air.start,120);
  assert.ok(restarted.appliedHVAC.massFlowKgS>on.appliedHVAC.massFlowKgS);
  assert.ok(restarted.air.jetValidation.k>on.air.jetValidation.k);
  assert.ok(restarted.air.jetValidation.epsilon>on.air.jetValidation.epsilon);
  for (const {air,appliedHVAC} of [on,restarted]) {
    const {flowM3s,bracketM3s,results} = air.jetValidation;
    assert.equal(flowM3s,appliedHVAC.massFlowKgS/1.2);
    assert.deepEqual(bracketM3s,[0.006,0.04]);
    const expected = 0.01+(flowM3s-0.006)*0.05/0.034;
    assert.ok(Math.abs(results[0].samples[0].axialMps-expected)<1e-12);
    assert.ok(Math.abs(air.ventilation.records[0].massKg+appliedHVAC.massFlowKgS*60)<1e-6);
    assert.ok(Math.abs(air.ventilation.records[0].temperatureK-appliedHVAC.temperatureK)<1e-6);
  }
  // The first coarse, cold supply recirculates at the selected probes.
  // Advancing the two solvers must never count as matching the synthetic curve.
  assert.equal(liveJetChecks([study])[0].passed,false);
  const narrow = structuredClone(jets);
  narrow[0].outlets[0].operatingPoints[1].flowM3s = 0.0081;
  const refused = await solveWindow({...input,jets:narrow});
  assert.equal(refused.mode,"one-way");
  assert.match(refused.reason,/outside the measured diffuser range/);
  assert.equal(refused.steps,undefined);
});

test("interpolate each observation and inlet condition without extrapolating",() => {
  checkLiveCase(nodes,terminals,jets);
  const table = liveJetSpec.parse(jets);
  const {jets:mid,bracketM3s} = jetAtFlow(table,0.023);
  assert.deepEqual(bracketM3s,[0.006,0.04]);
  const [outlet] = mid[0].outlets;
  assert.ok(Math.abs(outlet.turbulenceIntensity-0.19)<1e-12);
  assert.ok(Math.abs(outlet.lengthScaleM-0.035)<1e-12);
  assert.ok(Math.abs(outlet.observations[0].axialMps-0.035)<1e-12);
  assert.ok(Math.abs(outlet.observations[1].axialMps-0.022)<1e-12);
  for (const flow of [0.006,0.04]) assert.deepEqual(jetAtFlow(table,flow).bracketM3s,[flow,flow]);
  for (const flow of [0,0.005999,0.040001,NaN]) assert.throws(() => jetAtFlow(table,flow),/outside/);
  assert.throws(() => checkLiveCase(nodes,terminals,mid),/fixed-flow/);
  assert.throws(() => checkLiveCase(undefined,terminals,jets));
  for (const edit of [
    rows => rows.pop(), rows => rows.reverse(), rows => rows[1].flowM3s=0.06,
    rows => rows[1].observations[0].distanceM=0.49,
    rows => rows[1].observations[1].axialMps=0.08,
    rows => rows[1].observations=rows[0].observations,
    rows => rows[1].turbulenceIntensity=0,
  ]) {
    const bad = structuredClone(jets);
    edit(bad[0].outlets[0].operatingPoints);
    assert.throws(() => checkLiveCase(nodes,terminals,bad));
  }
});

test("reference density round-trip preserves a measured endpoint without extrapolation",() => {
  const widths = dimensionsM.map(d => Array(d*2).fill(0.5));
  const nominal = compilePorts(terminals,dimensionsM,widths);
  const table = structuredClone(jets);
  table[0].profile.maxM3s = 0.11;
  table[0].outlets[0].operatingPoints[1].flowM3s = 0.11;
  const {operate} = prepareJets(table,nominal,widths,293);
  // 0.132 / 1.2 gives 0.11000000000000001 m³/s in binary64.
  const report = {...nodes,massFlowKgS:0.132,temperatureK:290,returnK:293,sensibleW:-90,systemSteps:1};
  const last = operate(report);
  assert.equal(last.ports[0].turbulenceIntensity,0.16);
  assert.equal(last.ports[0].flowM3s,last.ports[1].flowM3s);
  assert.throws(() => operate({...report,massFlowKgS:0.132000000001}),/outside/);
});

test("oblique retries use the current temperature and replace both turbulence conditions",() => {
  const widths = dimensionsM.map(d => Array(d*2).fill(0.5));
  const nominal = compilePorts(terminals,dimensionsM,widths);
  const angled = structuredClone(jets);
  angled[0].profile.jets[0] = {fraction:1,localDirection:[1,0.25,0],effectiveAreaM2:0.5/Math.hypot(1,0.25)};
  const {operate} = prepareJets(angled,nominal,widths,293);
  const report = {...nodes,massFlowKgS:0.023*1.2,temperatureK:290,returnK:293,sensibleW:-90,systemSteps:1};
  const first = operate(report);
  const [x,y] = first.ports[0].velocityMps;
  assert.ok(Math.abs(x-0.046/1.01)<1e-12 && y===x/4);
  const k = 1.5*(Math.hypot(x,y)*0.19)**2;
  const epsilon = 0.09**0.75*k**1.5/0.035;
  for (const [field,value] of Object.entries({k,epsilon})) {
    const text = first.rans.files["0/"+field];
    const match = /port0 \{ type fixedValue; value uniform ([^;]+);/.exec(text);
    assert.ok(Math.abs(Number(match[1])-value)<1e-12);
  }
  const off = operate({...report,massFlowKgS:0,sensibleW:0});
  assert.equal(off.compare().passed,null);
  for (const field of ["k","epsilon"]) assert.match(off.rans.files["0/"+field],/port0 \{ type zeroGradient;/);
  assert.deepEqual(operate(report).ports,first.ports);
  assert.notDeepEqual(operate({...report,temperatureK:296}).rans.files,first.rans.files);
  assert.throws(() => operate({...report,massFlowKgS:0.05}),/outside/);
  assert.throws(() => operate(undefined),/live operating point/);
});

test("an off interval cannot rescue an earlier mismatch or qualify an all-off run",() => {
  const step = (flowM3s,passed) => ({
    appliedHVAC:{massFlowKgS:flowM3s*1.2},air:{jetValidation:{state:flowM3s ? "on" : "off",flowM3s,passed}},
  });
  const active = step(0.01,true), off = step(0,null);
  const runs = [[active,off],[step(0.01,false),off,active],[off],[active,step(0,false)]];
  assert.deepEqual(liveJetChecks(runs.map(steps => ({steps}))).map(r => r.passed),[true,false,false,false]);
});
