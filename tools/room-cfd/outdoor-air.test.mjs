// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { solveWindow } from "./coupled-window.mjs";
import { checkHVAC, hvacBalance } from "./live-hvac.mjs";
import { outdoorSensitivity, reviewOutdoorAir } from "./outdoor-air.mjs";

const liveHVAC = {supplyNode:"Supply",returnNode:"Return",outdoorNode:"Intake"};
const outdoorAir = {massFlowKgS:0.02,reliefKgS:0.02,recirculatedKgS:0.08,
  fraction:0.2,temperatureK:301.15,conditioningW:-160,coilW:-760};
const report = {...liveHVAC,outdoorAir,massFlowKgS:0.1,temperatureK:287.15,returnK:293.15,sensibleW:-600,systemSteps:1};
const spec = {start:0,intervals:3,substeps:120,maxCellM:0.5,layers:0,withTerminals:true,withOutdoorAir:true};

test("review names, equipment, intake and the actual schedule together",() => {
  const ideal = {zone_supply_air_node_name:"Supply",outdoor_air_inlet_node_name:"Intake",
    design_specification_outdoor_air_object_name:"Vent"};
  const model = {
    "ZoneHVAC:IdealLoadsAirSystem":{Fan:ideal},
    "OutdoorAir:Node":{Intake:{}},
    "DesignSpecification:OutdoorAir":{Vent:{outdoor_air_method:"Sum",outdoor_air_schedule_name:"Fresh",
      outdoor_air_flow_per_person:0.002,outdoor_air_flow_per_zone_floor_area:0.0003}},
    "Schedule:Constant":{Fresh:{hourly_value:0.7}},
  };
  const review = reviewOutdoorAir(spec,liveHVAC,model);
  assert.equal(review.schedule.hourly_value,0.7);
  assert.equal(review.rates.outdoor_air_flow_per_person,0.002);
  assert.throws(() => reviewOutdoorAir(spec,undefined,model));
  assert.throws(() => reviewOutdoorAir({},undefined,model));
  assert.throws(() => reviewOutdoorAir(spec,liveHVAC,{...model,"DesignSpecification:OutdoorAir":{
    Vent:{outdoor_air_method:"Sum",outdoor_air_flow_per_zone:0.01}}}));
  assert.throws(() => reviewOutdoorAir({...spec,withOutdoorAir:false},liveHVAC,model));
  assert.throws(() => reviewOutdoorAir({...spec,withTerminals:false},liveHVAC,model));
  for (const change of [{"OutdoorAir:Node":{Other:{}}},{"Schedule:Constant":{}},{"Schedule:Compact":{Fresh:{}}},
    {"ZoneHVAC:IdealLoadsAirSystem":{Fan:{...ideal,heat_recovery_type:"Sensible"}}},
    {"ZoneHVAC:IdealLoadsAirSystem":{Fan:{...ideal,outdoor_air_inlet_node_name:"Other"}}}]) {
    assert.throws(() => reviewOutdoorAir(spec,liveHVAC,{...model,...change}));
  }
});

test("reject mismatched intake, relief and coil values even when total room delivery matches",() => {
  assert.ok(checkHVAC(liveHVAC,report,report));
  assert.throws(() => checkHVAC(liveHVAC,{...report,outdoorAir:undefined}));
  assert.throws(() => checkHVAC(liveHVAC,{...report,outdoorNode:"Other"}));
  assert.throws(() => checkHVAC({...liveHVAC,outdoorNode:"SUPPLY"},report));
  for (const change of [{reliefKgS:0},{fraction:1},{temperatureK:Infinity},{massFlowKgS:0.101},
    {recirculatedKgS:0.07},{coilW:-600},{conditioningW:160}]) {
    assert.throws(() => checkHVAC(liveHVAC,{...report,outdoorAir:{...outdoorAir,...change}}));
  }
  const hotter = {...outdoorAir,temperatureK:302.15,conditioningW:-180,coilW:-780};
  assert.equal(checkHVAC(liveHVAC,report,{...report,outdoorAir:hotter}),false);
  assert.equal(checkHVAC(liveHVAC,report,{...report,outdoorAir:{...outdoorAir,
    massFlowKgS:0.03,reliefKgS:0.03,recirculatedKgS:0.07,fraction:0.3}}),false);
  assert.deepEqual(outdoorSensitivity(hotter,outdoorAir),{temperatureK:1,fraction:0.125});
  assert.throws(() => outdoorSensitivity(undefined,outdoorAir));
  // Only the zone's 600 W reaches the room. 160 W goes to intake conditioning.
  const budget = hvacBalance(report,report,{netJ:-6000},10);
  assert.equal(budget.nativeJ,-6000);
  assert.deepEqual(budget.outdoorAir,{intakeKg:0.2,reliefKg:0.2,recirculatedKg:0.8,conditioningJ:-1600,coilJ:-7600});
  assert.throws(() => hvacBalance(report,report,{netJ:-7600},10));
});

const native = process.env.RUN_ENERGYPLUS && process.env.WM_PROJECT_VERSION==="14";
test("actual scheduled outdoor flow changes the applied supply without another room source",{skip:!native},async () => {
  const model = JSON.parse(execFileSync("python3",["-B","-c",
    "from test_outdoor_air import mixed_room; import json; print(json.dumps(mixed_room()))"],
  {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:10000}));
  const terminals = [
    {id:"west",kind:"supply",patch:"xMin",fromM:[1,1],toM:[2,1.5],flowM3s:0.008,temperatureK:293},
    {id:"east",kind:"return",patch:"xMax",fromM:[1,1],toM:[2,1.5],flowM3s:0.008},
  ];
  const input = {dimensionsM:[3,3,2.5],spec,model,terminals,liveHVAC};
  await assert.rejects(solveWindow({...input,spec:{...spec,withOutdoorAir:false}}),/Outdoor air/);
  const study = await solveWindow(input);
  assert.equal(study.mode,"two-way",study.reason);
  const [mixed,closed,all] = study.steps.map(s => s.envelope.hvac);
  assert.ok(mixed.outdoorAir.fraction>0 && mixed.outdoorAir.fraction<1);
  assert.equal(closed.outdoorAir.fraction,0);
  assert.equal(all.outdoorAir.fraction,1);
  assert.ok(all.temperatureK>mixed.temperatureK);
  assert.ok(all.massFlowKgS>mixed.massFlowKgS);
  assert.notEqual(study.parent.steps[0].hvac.outdoorAir.fraction,mixed.outdoorAir.fraction);
  for (const {air,envelope,appliedHVAC,durationS} of study.steps) {
    assert.ok(checkHVAC(liveHVAC,envelope.hvac,appliedHVAC));
    assert.equal(envelope.terminalW,undefined);
    assert.ok(Math.abs(envelope.internalW-60)<1e-8);
    assert.equal(air.ventilation.records.length,2);
    const [supply,outlet] = air.ventilation.records;
    const oa = appliedHVAC.outdoorAir;
    assert.ok(Math.abs(supply.massKg+(oa.massFlowKgS+oa.recirculatedKgS)*durationS)<1e-6);
    assert.ok(Math.abs(outlet.massKg-(oa.reliefKgS+oa.recirculatedKgS)*durationS)<1e-6);
    assert.ok(Math.abs(supply.temperatureK-appliedHVAC.temperatureK)<1e-6);
  }
});
