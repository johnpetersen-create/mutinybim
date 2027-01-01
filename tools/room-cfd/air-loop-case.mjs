// SPDX-License-Identifier: Apache-2.0
// A loop is compiled by the thermal pack. Follow its named nodes and equipment
// records, never marks, positions, table order or a node name supplied by a client.
import { livePartType, paramValue } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { roomIntake } from "../../packages/bim-pack-thermal/src/airflow/room-intake.ts";
import { airSelection } from "./air-loop-report.mjs";

const vav = "AirTerminal:SingleDuct:VAV:Reheat";
const constant = "AirTerminal:SingleDuct:ConstantVolume:NoReheat";

function one(list,what) {
  if (list.length!==1) throw Error("Expected one "+what+". Check the compiled air paths.");
  return list[0];
}
const rows = (doc,kind) => Object.values(doc[kind] ?? {});
const select = (doc,kind,match) => one(rows(doc,kind).filter(match),kind);
const nodes = (doc,name) => doc.NodeList?.[name]?.nodes.map(row=>row.node_name) ?? [name];

function setBoxLimits(model,doc,id,box,flow) {
  const part = model.elements[id];
  const def = part?.kind==="part" && livePartType(model.elements,part)?.definition;
  if (!def || box.reheat_coil_object_type!=="Coil:Heating:Electric") {
    throw Error("Select a modeled single-duct VAV box with electric reheat.");
  }
  function read(key) {
    if (part.values[key]===undefined && def.typeValues[key]===undefined) {
      throw Error(id+" needs an authored "+key+".");
    }
    const value = paramValue(def,part.values,key);
    if (!Number.isFinite(value) || value<0) throw Error("Check "+id+" "+key+".");
    return value;
  }
  const max = convert(read("max_cfm"),"cfm","m3/s");
  const min = convert(read("min_cfm"),"cfm","m3/s");
  const reheat = read("heater_kw")*1000;
  if (Math.abs(max-flow)>1e-8 || min>max || !(reheat>0)) {
    throw Error("Match the diffuser design flows to VAV maximum, then check minimum and electric reheat.");
  }
  box.maximum_air_flow_rate = max;
  box.constant_minimum_air_flow_fraction = min/max;
  const coil = doc["Coil:Heating:Electric"]?.[box.reheat_coil_name];
  if (!coil || coil.air_outlet_node_name!==box.air_outlet_node_name ||
      coil.air_inlet_node_name!==box.damper_air_outlet_node_name) throw Error("Check the reheat connection.");
  coil.nominal_capacity = reheat;
  return {vavId:id,reheat:box.reheat_coil_name};
}

function bind(model,compiled,zone,terminals,sources,loop,connection,units) {
  const {name,equipmentId:handlerId} = loop;
  if (loop.hasEnergyRecovery || loop.hwPlantLoopName || loop.chwPlantLoopName || loop.cascadeFromAirLoop) {
    throw Error("Review an independent air loop without heat recovery, water plants or a cascade.");
  }
  const doc = compiled.epJson;
  const system = doc.AirLoopHVAC[name];
  const splitter = select(doc,"AirLoopHVAC:ZoneSplitter",s=>s.inlet_node_name===system.demand_side_inlet_node_names);
  const mixer = select(doc,"AirLoopHVAC:ZoneMixer",m=>m.outlet_node_name===system.demand_side_outlet_node_name);
  const returns = nodes(doc,connection.zone_return_air_node_or_nodelist_name);
  const returnNode = one(mixer.nodes.map(n=>n.inlet_node_name).filter(n=>returns.includes(n)),"zone return per loop");
  const record = one(compiled.hvacTopology.equipment.filter(e=>e.equipmentId===handlerId),"air handler");
  const {name:terminal,object} = one(record.terminals.filter(t=>t.zoneName===zone),"zone terminal per loop");
  if (![vav,constant].includes(object)) throw Error("Use single-duct VAV reheat or constant-volume supply.");
  const box = doc[object][terminal];
  const supplyNode = box.air_outlet_node_name;
  if (!splitter.nodes.some(n=>n.outlet_node_name===box.air_inlet_node_name) ||
      !nodes(doc,connection.zone_air_inlet_node_or_nodelist_name).includes(supplyNode)) {
    throw Error("Check the zone inlet and air loop splitter.");
  }
  const adu = one(units.map(u=>u.zone_equipment_name).filter(id=>{
    const row = doc["ZoneHVAC:AirDistributionUnit"][id];
    return row.air_terminal_object_type===object && row.air_terminal_name===terminal &&
      row.air_distribution_unit_outlet_node_name===supplyNode;
  }),"matching zone distribution unit");
  const group = sources.filter(s=>s.handlerId===handlerId);
  const subset = terminals.filter(p=>group.some(s=>s.id===p.id));
  function total(kind) {
    return subset.filter(p=>p.kind===kind).reduce((sum,p)=>sum+p.flowM3s,0);
  }
  const flow = total("supply");
  if (!(flow>0) || Math.abs(flow-total("return"))>1e-10 || subset.some(p=>p.kind==="exhaust")) {
    throw Error("Balance supply and return independently for each serving air handler.");
  }
  const boxes = new Set(subset.filter(p=>p.kind==="supply").map(p=>group.find(s=>s.id===p.id).vavId));
  const vavId = one([...boxes],"supply path per air handler in this zone");
  if (!!vavId!==(object===vav) || (vavId && !compiled.hvacTopology.zoneEquipments.some(
      e=>e.zoneName===zone && e.equipmentId===vavId && e.airLoopName===name))) {
    throw Error("Reconcile the modeled VAV box with its compiled zone and handler.");
  }
  const ports = subset.map(({id,kind,flowM3s})=>({id,kind,share:flowM3s/total(kind)}));
  const controller = select(doc,"Controller:OutdoorAir",c=>c.return_air_node_name===system.supply_side_inlet_node_name);
  if (group[0].supplyM3s && flow>group[0].supplyM3s+1e-8) throw Error("Room flow exceeds serving handler airflow.");
  if (group[0].outdoorM3s!==undefined) controller.minimum_outdoor_air_flow_rate = group[0].outdoorM3s;
  return {handlerId,name,adu,terminal,ports,supplyNode,returnNode,
    outdoorNode:controller.actuator_node_name,reliefNode:controller.relief_air_outlet_node_name,
    economizer:controller.economizer_control_type,
    ...(vavId && setBoxLimits(model,doc,vavId,box,flow))};
}

// Native exterior glass is retained only when it stays fully closed for the
// entire solar study. Preserve unrelated native glazing on other zones.
// Only compiler-owned inserts bound to the scheduled BIM IDs may be
// projected away, including the matching side of an interzone door.
function projectApertures({epJson:doc,surfaceSources},zone,spaceId,openings,solar) {
  const type = "FenestrationSurface:Detailed";
  const inserts = doc[type] ?? {};
  const remaining = new Set(openings.map(o=>o.elementId));
  const remove = new Set();
  const panes = [];
  for (const [name,insert] of Object.entries(inserts)) {
    const wall = doc["BuildingSurface:Detailed"][insert.building_surface_name];
    if (wall.zone_name!==zone) continue;
    const source = surfaceSources.get(type+"."+name);
    if (source?.spaceId!==spaceId || !remaining.delete(source.openingId)) {
      throw Error("Match every room insert to a scheduled BIM window or door.");
    }
    const row = openings.find(o=>o.elementId===source.openingId);
    if (solar && insert.surface_type==="Window" && wall.outside_boundary_condition==="Outdoors" &&
        row.schedule.every(t=>t.fraction===0 && !t.travel)) {
      panes.push({id:name,elementId:row.elementId});
      continue;
    }
    remove.add(name);
    const partner = insert.outside_boundary_condition_object;
    if (partner) {
      if (inserts[partner]?.outside_boundary_condition_object!==name ||
          inserts[partner].building_surface_name!==wall.outside_boundary_condition_object ||
          surfaceSources.get(type+"."+partner)?.openingId!==source.openingId) {
        throw Error("Review the paired thermal opening on the adjacent room.");
      }
      remove.add(partner);
    }
  }
  if (remaining.size || new Set(openings.map(o=>o.elementId)).size!==openings.length) {
    throw Error("Check that each scheduled opening compiled exactly once in the selected room.");
  }
  for (const name of remove) delete inserts[name];
  if (!Object.keys(inserts).length) delete doc[type];
  return panes;
}

export function airLoopCase(model,compiled,zone,terminals,sources,spec,extra) {
  if (!spec.withOutdoorAir || spec.withLiveJets || spec.withRadiation ||
      extra.jets || extra.radiation) {
    throw Error("Use the modeled outdoor air controls and review jet and radiation cases separately.");
  }
  if (Boolean(extra.openings)!==Boolean(spec.withOpenings)) throw Error("Match opening schedules to the study mode.");
  const solarWindows = extra.openings ? projectApertures(compiled,zone,spec.spaceId,extra.openings,spec.withSolar) : [];
  const {epJson:doc,hvacTopology:topology} = compiled;
  const selected = topology.airLoops.filter(a=>a.servedZoneNames.includes(zone));
  if (!selected.length || selected.length>4 || sources.some(p=>!selected.some(a=>a.equipmentId===p.handlerId))) {
    throw Error("Connect every supply and return to the compiled serving air handler. Review up to four air loops.");
  }
  const rate = roomIntake(model,spec.spaceId,doc.Zone[zone].floor_area);
  const handlers = selected.map(a=>sources.find(p=>p.handlerId===a.equipmentId));
  const supply = terminals.reduce((sum,p)=>sum+(p.kind==="supply" ? p.flowM3s : 0),0);
  if (rate?.m3PerS>0 && (rate.m3PerS>supply+1e-8 || (handlers.every(h=>h?.outdoorM3s!==undefined) &&
      rate.m3PerS>handlers.reduce((sum,h)=>sum+h.outdoorM3s,0)+1e-8))) {
    throw Error("Reconcile room ventilation with the modeled supply and serving outdoor intakes.");
  }
  const connection = select(doc,"ZoneHVAC:EquipmentConnections",c=>c.zone_name===zone);
  const units = doc["ZoneHVAC:EquipmentList"][connection.zone_conditioning_equipment_list_name].equipment;
  if (units.length!==selected.length || units.some(u=>u.zone_equipment_object_type!=="ZoneHVAC:AirDistributionUnit") ||
      connection.zone_air_exhaust_node_or_nodelist_name) {
    throw Error("Use only balanced ducted air distribution units in the selected room.");
  }
  const airLoops = selected.map(loop=>bind(model,compiled,zone,terminals,sources,loop,connection,units));
  const liveHVAC = airSelection.parse({zone,airLoops});
  // Preserve the native controls, sizing and remaining zones on a shared
  // loop. Only the target zone exchanges wall heat with the room worker.
  for (const z of rows(doc,"Zone")) {
    if (z.multiplier!==1 || z.direction_of_relative_north || z.x_origin || z.y_origin || z.z_origin) {
      throw Error("Use unrotated zones with unit multipliers and absolute model coordinates.");
    }
  }
  if (one(rows(doc,"Building"),"building").north_axis) throw Error("Check true north.");
  one(rows(doc,"GlobalGeometryRules"),"world coordinate system").coordinate_system = "World";
  delete doc["Output:Table:SummaryReports"];
  delete doc["Output:Variable"];
  delete doc["OutputControl:Table:Style"];
  const infiltration = doc["ZoneInfiltration:DesignFlowRate"] ?? {};
  for (const [id,row] of Object.entries(infiltration)) {
    if (row.zone_or_zonelist_or_space_or_spacelist_name===zone) delete infiltration[id];
  }
  if (!Object.keys(infiltration).length) delete doc["ZoneInfiltration:DesignFlowRate"];
  const warnings = [...compiled.warnings,
    "The thermal compiler sizes central coils and fans by design day. Check the sizing assumptions, zone thermostats and outdoor air controls.",
    "Review proportional outdoor air minimums at part load. Measured mixed-air fractions cannot establish ventilation compliance.",
    "Within each duct branch, supply and return flows follow their separate design proportions. Review the neck flows and any simultaneous operation."];
  if (spec.withSolar) {
    const retained = new Set(solarWindows.map(w=>w.elementId));
    const excluded = extra.openings?.filter(o=>!retained.has(o.elementId)).map(o=>o.elementId) ?? [];
    warnings.push("Check solar exposure, shading, design day or weather, and glazing properties. "+
      "Native closed exterior windows use their measured glass convection at the adjacent CFD cells."+
      (excluded.length ? " The following scheduled inserts use gross opaque walls throughout the study, "+
        "without glass transmission or closed leaf conduction, including closed intervals. "+excluded.join(", ") : ""));
  }
  if (extra.openings) warnings.push(
    (spec.withSolar ? "" : "Scheduled openings and their paired inserts use gross opaque walls. No glazing gains or closed leaf heat. ")+
    "The reservoir is prescribed. Adjacent rooms receive no opening airflow. Only measured opening heat enters the selected zone separately.");
  if (!extra.epw) {
    const pairs = [...compiled.designDayNameToConditionId];
    const [day] = pairs.find(([,id])=>id===spec.caseId) ?? pairs[0];
    doc["SizingPeriod:DesignDay"] = {[day]:doc["SizingPeriod:DesignDay"][day]};
    warnings.push("The selected design day supplies sizing and operation: "+day+".");
  }
  const scope = "Detailed EnergyPlus air loops with native return paths. "+
    (spec.withHumidity ? "The CFD room uses sensible heat and no infiltration. Zone moisture is metered in EnergyPlus." :
      "The CFD room uses dry sensible heat and no infiltration.")+
    (spec.withSolar ? " EnergyPlus resolves solar gains and exterior shading." : "")+
    (extra.openings ? " Check the simultaneous opening and intake schedules." : " Other zones remain native.");
  const hvacReview = {sources,warnings,scope,airLoops,...(spec.withSolar && {solarWindows}),outdoorSource:"Compiled outdoor air controllers and live intake nodes"};
  return {epJSON:doc,liveHVAC,hvacReview};
}
