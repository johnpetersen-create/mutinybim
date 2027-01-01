// SPDX-License-Identifier: Apache-2.0
// Local host only. Project the existing thermal compiler's zone into the
// isolated, sensible-only room protocol. Never accept a second HVAC owner.
import { z } from "zod";
import { siteOf } from "@permitzip/bim-kernel";
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { roomHVAC } from "../../packages/bim-pack-mechanical/src/airflow/room-terminals.ts";
import { compileModelToEpJson, resolveSpaceInternalLoads } from "../../packages/bim-pack-thermal/src/epjson/compiler.ts";
import { roomIntake } from "../../packages/bim-pack-thermal/src/airflow/room-intake.ts";
import { parseEpwHeader } from "../../packages/bim-pack-thermal/src/epjson/weather-catalog.ts";
import { openingSpec } from "./dynamic-openings.mjs";
import { jetSpec, liveJetSpec } from "./jet-profile.mjs";
import { checkLiveCase } from "./live-hvac.mjs";
import { modelPorts } from "./model-terminals.mjs";
import { radiationSpec } from "./occupied-radiation.mjs";
import { occupiedSelection } from "./occupied-sampling.mjs";
import { airLoopCase } from "./air-loop-case.mjs";
import { roomRequest } from "./room-request.mjs";

const supplemental = z.strictObject({
  epw:z.string().min(1).refine(s=>Buffer.byteLength(s)<=8_000_000 && parseEpwHeader(s).valid).optional(),
  openings:openingSpec.optional(), jets:z.union([jetSpec,liveJetSpec]).optional(),
  occupied:occupiedSelection.optional(), radiation:radiationSpec.optional(),
});

const idealSystem = "ZoneHVAC:IdealLoadsAirSystem";
const surfaceType = "BuildingSurface:Detailed";

// Follow named references from one zone. No global schedule library, output
// requests, unrelated zones, executable plugins or external files in the case.
function projection(doc,zone) {
  const result = {};
  function select(type,match) {
    const rows = Object.entries(doc[type] ?? {}).filter(([,row])=>match(row));
    if (rows.length) result[type] = Object.fromEntries(rows);
    return rows.map(([,row])=>row);
  }
  function single(type,match=()=>true) {
    const rows = select(type,match);
    if (rows.length!==1) throw Error("Expected one room "+type+".");
    return rows[0];
  }
  function reference(types,name) {
    const matches = types.filter(t=>name && Object.hasOwn(doc[t] ?? {},name));
    if (matches.length!==1) throw Error("Check the room's "+types.join(" or ")+" reference.");
    const type = matches[0];
    const row = doc[type][name];
    result[type] ??= {};
    result[type][name] = row;
    return row;
  }
  const room = reference(["Zone"],zone);
  if (room.multiplier!==1 || [room.x_origin,room.y_origin,room.z_origin,room.direction_of_relative_north]
      .some(v=>v!==0) || single("Building").north_axis!==0) {
    throw Error("This room solver needs a single unrotated zone aligned with true north.");
  }
  // Compiler vertices already use absolute model XYZ in metres. The zero
  // translations and rotations above make Relative and World identical.
  single("GlobalGeometryRules").coordinate_system = "World";
  for (const type of ["Site:Location","Version","Timestep"]) single(type);
  single("SimulationControl").do_zone_sizing_calculation = "No";
  const surfaces = select(surfaceType,s=>s.zone_name===zone);
  if (surfaces.length<6 || surfaces.length>256) throw Error("Select a room with 6 to 256 thermal faces.");
  for (const surface of surfaces) {
    if (surface.outside_boundary_condition==="Surface") {
      surface.outside_boundary_condition = "Adiabatic";
      delete surface.outside_boundary_condition_object;
    }
    const construction = reference(["Construction"],surface.construction_name);
    for (const layer of Object.values(construction)) reference(["Material","Material:NoMass"],layer);
  }
  for (const type of ["People","Lights","ElectricEquipment","OtherEquipment"]) {
    select(type,row=>row.zone_or_zonelist_or_space_or_spacelist_name===zone);
  }
  function schedules() {
    for (const group of Object.values(result)) for (const row of Object.values(group)) {
      for (const [key,name] of Object.entries(row)) if (key.endsWith("schedule_name")) {
        const schedule = reference(["Schedule:Constant","Schedule:Compact"],name);
        if (schedule.schedule_type_limits_name) reference(["ScheduleTypeLimits"],schedule.schedule_type_limits_name);
      }
    }
  }
  return {result,reference,single,schedules};
}

function liveSystem(project,zone,supply,air,warnings) {
  const {single,reference} = project;
  const controls = single("ZoneControl:Thermostat",r=>r.zone_or_zonelist_name===zone);
  const thermostat = reference(["ThermostatSetpoint:DualSetpoint"],controls.control_1_name);
  const nodes = single("ZoneHVAC:EquipmentConnections",r=>r.zone_name===zone);
  const list = reference(["ZoneHVAC:EquipmentList"],nodes.zone_conditioning_equipment_list_name);
  if (list.equipment.length!==1 || list.equipment[0].zone_equipment_object_type!==idealSystem) {
    throw Error("Select one ideal loads system for live room exchange.");
  }
  const unit = reference([idealSystem],list.equipment[0].zone_equipment_name);
  unit.dehumidification_control_type = "None";
  delete unit.cooling_sensible_heat_ratio;
  // These are upper bounds. Live EnergyPlus flow and temperature replace
  // nominal port conditions at each exchange, including fan-off intervals.
  for (const mode of ["heating","cooling"]) {
    unit[mode+"_limit"] = "LimitFlowRate";
    unit["maximum_"+mode+"_air_flow_rate"] = supply.flowM3s;
  }
  const setpoint = mode => reference(["Schedule:Constant"],thermostat[mode+"_setpoint_temperature_schedule_name"]).hourly_value;
  const heating = setpoint("heating"), cooling = setpoint("cooling");
  if (!(heating<cooling)) throw Error("Resolve the room thermostat deadband.");
  const supplyC = supply.temperatureK-273.15;
  if (supplyC<heating) unit.minimum_cooling_supply_air_temperature = supplyC;
  if (supplyC>cooling) unit.maximum_heating_supply_air_temperature = supplyC;
  warnings.push("Heating and cooling setpoints (°C): "+heating+", "+cooling+
    ". Ideal supply limits (°C): "+unit.maximum_heating_supply_air_temperature+", "+unit.minimum_cooling_supply_air_temperature+
    ". Use the nominal temperature below the deadband for cooling or above it for heating. Other limits follow the thermal compiler.");
  const live = {supplyNode:unit.zone_supply_air_node_name,returnNode:nodes.zone_return_air_node_or_nodelist_name};
  if (air) {
    live.outdoorNode = unit.outdoor_air_inlet_node_name;
    reference(["OutdoorAir:Node"],live.outdoorNode);
    const name = unit.design_specification_outdoor_air_object_name;
    reference(["DesignSpecification:OutdoorAir"],name);
    if (air.constant) project.result["DesignSpecification:OutdoorAir"][name] =
      {outdoor_air_method:"Flow/Zone",outdoor_air_flow_per_zone:air.flow};
  } else {
    delete unit.outdoor_air_inlet_node_name;
    delete unit.design_specification_outdoor_air_object_name;
  }
  return live;
}

function outdoorAir(spec,roomRate,supply,sources) {
  // A handler may serve several zones. A room rate is authoritative.
  // Otherwise use its mixed-air fraction, never the entire plant intake.
  const handler = sources.find(r=>r.id===supply.id);
  const hasIntake = sources.some(r=>r.outdoorM3s>0);
  if (!spec.withOutdoorAir) {
    if (hasIntake || roomRate?.m3PerS>0) throw Error("Request outdoor air for the model's intake.");
    return;
  }
  if (roomRate?.m3PerS>0) {
    if (roomRate.m3PerS>supply.flowM3s) throw Error("Room outdoor airflow exceeds supply.");
    return {source:roomRate.source,flow:roomRate.m3PerS,constant:roomRate.source==="load_point"};
  }
  if (roomRate || !(handler?.outdoorM3s>0 && handler.supplyM3s>=supply.flowM3s &&
      handler.outdoorM3s<=handler.supplyM3s)) {
    throw Error("Resolve a positive room outdoor rate or the serving handler's supply and outdoor flows.");
  }
  return {source:"Serving handler outdoor fraction at design supply",constant:true,
    flow:supply.flowM3s*(handler.outdoorM3s/handler.supplyM3s)};
}

export function buildBimCase(model,request,inputs={}) {
  const spec = roomRequest.shape.spec.parse(request);
  const extra = supplemental.parse(inputs);
  return withDefaultModelStatePacks(model,()=>deriveCase(model,spec,extra));
}

function deriveCase(model,spec,extra) {
  const {spaceId,caseId} = spec;
  const space = model.elements[spaceId];
  if (!spec.withModelHVAC || !spec.withModelTerminals || !spec.withTerminals ||
      space?.kind!=="space" || space.id!==spaceId) throw Error("Select a space and request BIM HVAC.");
  const {issues,modelTerminals,sources} = roomHVAC(model,spaceId);
  if (issues.length || !modelTerminals) throw Error(issues.join(" ") || "Resolve the model terminals.");
  const {terminals} = modelPorts(model,spaceId,modelTerminals);
  if (!spec.withAirLoops && (sources.some(p=>p.vavId) || (terminals.length>2 && sources.some(p=>p.handlerId)))) {
    throw Error("Keep the modeled VAV and multi-terminal paths in the live study.");
  }
  const supply = terminals.find(t=>t.kind==="supply");
  if (!supply) throw Error("Select a room with a supply.");
  const live = spec.withOutdoorAir || spec.withLiveJets;
  if (!spec.withAirLoops && live && (terminals.length!==2 || !terminals.some(t=>t.kind==="return"))) {
    throw Error("Live HVAC requires one supply and one return.");
  }
  const site = siteOf(model);
  if (!extra.epw && (!site.location || !site.designConditions?.length)) {
    throw Error("Author site location and design conditions or attach trusted weather.");
  }
  const compiled = compileModelToEpJson(model,{timestepsPerHour:60,hvacMode:spec.withAirLoops ? "detailed" : "ideal_loads",
    ...(extra.epw && {annual:{epwText:extra.epw}})});
  const zone = compiled.spaceToZoneName.get(spaceId);
  if (!zone) throw Error("The space did not compile to a single thermal zone.");
  const loads = resolveSpaceInternalLoads(model,space,compiled.epJson.Zone[zone].floor_area);
  if (loads.sources.infiltration==="authored" && loads.infiltrationAch>0) {
    throw Error("The sealed exchange cannot represent authored infiltration.");
  }
  if (spec.withAirLoops) {
    const detailed = airLoopCase(model,compiled,zone,terminals,sources,spec,extra);
    checkLiveCase(detailed.liveHVAC,terminals);
    return {model,source:{modelId:model.modelId,revision:model.revision,spaceId,caseId,zone},
      ...detailed,modelTerminals,...extra,playbackFrames:spec.playbackFrames};
  }
  const project = projection(compiled.epJson,zone);
  const {result:epJSON} = project;
  const warnings = [...compiled.warnings];
  if (extra.epw) project.single("RunPeriod");
  else {
    const day = site.designConditions.find(d=>d.id===caseId) ?? site.designConditions[0];
    const name = [...compiled.designDayNameToConditionId].find(([,id])=>id===day.id)?.[0];
    project.reference(["SizingPeriod:DesignDay"],name);
    warnings.push("Selected project design day "+name+".");
  }
  const air = outdoorAir(spec,roomIntake(model,spaceId,epJSON.Zone[zone].floor_area),supply,sources);
  if (live && (loads.heatingSetpointC===undefined || loads.coolingSetpointC===undefined)) {
    warnings.push("Missing room setpoints take the thermal compiler defaults.");
  }
  const liveHVAC = live ? liveSystem(project,zone,supply,air,warnings) : undefined;
  checkLiveCase(liveHVAC,terminals,extra.jets);
  project.schedules();
  const scope = "Isolated dry opaque room. Interzone faces are adiabatic. No infiltration, shading or glazing gains. "+
    (live ? "Sensible ideal loads with terminal design flow limits, no detailed equipment simulation."
      : "Prescribed design terminal conditions. No thermostat or air handler simulation.");
  const hvacReview = {sources,warnings,scope,outdoorSource:air?.source ?? "No intake"};
  return {model,source:{modelId:model.modelId,revision:model.revision,spaceId,caseId,zone},
    epJSON,modelTerminals,hvacReview,...extra,...(liveHVAC && {liveHVAC}),playbackFrames:spec.playbackFrames};
}
