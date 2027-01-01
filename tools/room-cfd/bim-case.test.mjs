// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SITE_ID } from "@permitzip/bim-kernel";
import { mechanicalStarterTypes } from "../../packages/bim-pack-mechanical/src/library/mechanical.ts";
import { bimFixture } from "./bim-fixture.mjs";
import { buildBimCase } from "./bim-case.mjs";
import { roomSnapshot } from "./reviewed-exchange.mjs";

function withIntake(cfm=12) {
  const data = bimFixture();
  const {model,spaceId,spec} = data;
  model.elements.S.values.airflow = model.elements.R.values.airflow = 120;
  model.elements[spaceId].values = {"mechanical.cooling_setpoint_c":25,"mechanical.heating_setpoint_c":18};
  model.elements.fresh = {kind:"load_point",id:"fresh",version:1,authoredRev:{},basis:"manual",
    anchor:{kind:"space",id:spaceId},service:"outside_air",values:{cfm}};
  spec.withOutdoorAir = true;
  return data;
}

test("derive an isolated prescribed case from a real offset BIM room without mutating it",()=>{
  const {model,spec,plan} = bimFixture();
  const room = model.elements.study;
  room.values = {"mechanical.lighting_w_per_m2":6,"mechanical.plug_load_w_per_m2":8};
  const before = JSON.stringify(model);
  const data = buildBimCase(model,spec);
  assert.equal(JSON.stringify(model),before);
  const {epJSON,source,modelTerminals} = data;
  assert.deepEqual(Object.keys(epJSON.Zone),[source.zone]);
  assert.equal(Object.keys(epJSON["BuildingSurface:Detailed"]).length,6);
  assert.equal(Object.values(epJSON["Site:Location"])[0].latitude,40);
  assert.equal(Object.values(epJSON["SizingPeriod:DesignDay"])[0].maximum_dry_bulb_temperature,32);
  assert.equal(Object.values(epJSON.Lights)[0].lighting_level,54);
  assert.equal(Object.values(epJSON.ElectricEquipment)[0].design_level,72);
  assert.ok(epJSON["Schedule:Compact"][Object.values(epJSON.Lights)[0].schedule_name]);
  assert.equal(epJSON["ZoneHVAC:IdealLoadsAirSystem"],undefined);
  assert.equal(epJSON["DesignSpecification:OutdoorAir"],undefined);
  assert.equal(modelTerminals.find(t=>t.id==="S").temperatureK,287.15);
  assert.equal(roomSnapshot(plan,()=>({model})).terminals.length,2);
});

test("follow real room thermostat schedules and outdoor-air load to live nodes",()=>{
  const {model,spec,plan} = withIntake();
  const data = buildBimCase(model,spec);
  const {epJSON,liveHVAC,hvacReview} = data;
  assert.equal(hvacReview.outdoorSource,"load_point");
  const setpoints = Object.values(epJSON["ThermostatSetpoint:DualSetpoint"])[0];
  assert.equal(epJSON["Schedule:Constant"][setpoints.heating_setpoint_temperature_schedule_name].hourly_value,18);
  assert.equal(epJSON["Schedule:Constant"][setpoints.cooling_setpoint_temperature_schedule_name].hourly_value,25);
  assert.ok(epJSON["OutdoorAir:Node"][liveHVAC.outdoorNode]);
  const unit = Object.values(epJSON["ZoneHVAC:IdealLoadsAirSystem"])[0];
  assert.equal(unit.zone_supply_air_node_name,liveHVAC.supplyNode);
  assert.equal(unit.dehumidification_control_type,"None");
  assert.equal(unit.heating_limit,"LimitFlowRate");
  assert.equal(unit.minimum_cooling_supply_air_temperature,14);
  const receipt = roomSnapshot(plan,()=>({model}));
  assert.equal(unit.maximum_cooling_air_flow_rate,receipt.terminals.find(t=>t.kind==="supply").flowM3s);
  assert.ok(receipt.protocol.outdoorAir);
  assert.throws(()=>buildBimCase(model,{...spec,withOutdoorAir:false}),/outdoor air/);
  assert.throws(()=>buildBimCase(withIntake(150).model,spec),/exceeds supply/);
});

test("use the connected handler's outside fraction and temperature, not the whole building flow",()=>{
  const {model,spec} = bimFixture();
  const typeId = "builtin:rtu-5-ton@3";
  const {elements} = model;
  elements[typeId] = {kind:"part_type",id:typeId,version:1,authoredRev:{},
    definition:mechanicalStarterTypes("test").find(p=>p.id===typeId).definition};
  elements.unit = {kind:"part",id:"unit",typeId,version:1,authoredRev:{},levelId:"l2",
    position:{x:15000,y:-1505},rotationDeg:0,offsetMm:3500,values:{"mechanical.supply_temperature":13}};
  elements.zone = {kind:"zone",id:"zone",version:1,authoredRev:{},name:"Z",purpose:"thermal",spaceIds:["study"],servedBy:"unit"};
  delete elements.S.values["mechanical.supply_temperature"];
  assert.throws(()=>buildBimCase(model,spec),/outdoor air/);
  const result = buildBimCase(model,{...spec,withOutdoorAir:true});
  assert.equal(result.modelTerminals.find(t=>t.id==="S").temperatureK,286.15);
  const intake = Object.values(result.epJSON["DesignSpecification:OutdoorAir"])[0];
  assert.ok(Math.abs(intake.outdoor_air_flow_per_zone-4*0.028316846592/60)<1e-10);
});

test("retain a smaller authored intake than the fallback, select the matching project design day",()=>{
  const {model,spec} = withIntake(3);
  model.elements[SITE_ID].designConditions.push({id:"cold",season:"winter",dryBulbC:-10});
  const {epJSON} = buildBimCase(model,{...spec,caseId:"cold"});
  const intake = Object.values(epJSON["DesignSpecification:OutdoorAir"])[0];
  assert.ok(Math.abs(intake.outdoor_air_flow_per_zone-3*0.028316846592/60)<1e-10);
  assert.deepEqual(Object.values(epJSON["SizingPeriod:DesignDay"]).map(d=>d.maximum_dry_bulb_temperature),[-10]);
});

test("refuse overrides, unresolved design inputs and incompatible room assumptions",()=>{
  const {model,spec} = bimFixture();
  for (const inputs of [{epJSON:{}},{modelTerminals:[]},{terminals:[]},{liveHVAC:{}}]) {
    assert.throws(()=>buildBimCase(model,spec,inputs));
  }
  assert.throws(()=>buildBimCase(model,{...spec,withModelHVAC:false}),/BIM HVAC/);
  assert.throws(()=>buildBimCase(model,{...spec,withOutdoorAir:true}),/outdoor rate/);
  for (const [mutate,error] of [
    [m=>delete m.elements[SITE_ID],/site/],
    [m=>m.elements[SITE_ID].trueNorthDeg=32,/north/],
    [m=>m.elements.study.values={"mechanical.infiltration_ach":0.2},/infiltration/],
    [m=>delete m.elements.S.values["mechanical.supply_temperature"],/temperature/i],
  ]) {
    const copy = structuredClone(model);
    mutate(copy);
    assert.throws(()=>buildBimCase(copy,spec),error);
  }
});

test("native EnergyPlus accepts both BIM projections",{skip:!process.env.RUN_ENERGYPLUS},()=>{
  for (const {model,spec} of [bimFixture(),withIntake()]) {
    const {source,epJSON,liveHVAC} = buildBimCase(model,spec);
    const result = JSON.parse(execFileSync("python3",["-B",fileURLToPath(new URL("./energyplus_exchange.py",import.meta.url))],
      {input:JSON.stringify({model:epJSON,start:0,loads:[null],liveHVAC}),encoding:"utf8",timeout:30000}));
    assert.equal(result.zone,source.zone);
    assert.deepEqual(result.dimensionsM,[3,3,2.5]);
    assert.equal(Boolean(result.steps[0].hvac),Boolean(liveHVAC));
  }
});
